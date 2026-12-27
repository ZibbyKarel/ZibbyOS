import { Injectable, Optional } from "@nestjs/common";
import {
  type InboxEpic,
  type InboxItemsResponse,
  type InboxPrsResponse,
  type InboxRoadmapItem,
  type InboxSourceError,
  type Integration,
  type JiraConfig,
  type Project,
  type RoadmapItem,
  type RoadmapItemLifecycle,
  type RoadmapLinkedPr,
  type RoadmapTaskOverride,
  gitlabRepoFor,
  roadmapItemIdForSource,
} from "@zibby/contracts";
import { GitlabClient } from "../git-host/gitlab-client";
import { CredentialsStore } from "../integrations/credentials.store";
import { type JiraIssue, jiraAuthHeader, searchJira, tokenOf } from "../integrations/jira-client";
import { resolveGithubToken } from "../projects/project-pr.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { ResolvedProjectService } from "../projects/resolved-project.service";
import { adfToMarkdown } from "../roadmap/adf-to-markdown";
import { RoadmapGateService } from "../roadmap/roadmap-gate.service";
import { RoadmapItemConflictError } from "../roadmap/roadmap.errors";
import { RoadmapStore } from "../roadmap/roadmap.store";
import { InboxStateStore } from "./inbox-state.store";
import { type GitlabMr, listGitlabAssignedIssues } from "./inbox.gitlab";

const GITHUB_API = "https://api.github.com";
const ISSUES_TTL_MS = 5 * 60_000;
/** ZIBBY's own lifecycle states: once a local record is in one of these it beats the remote status. */
const ZIBBY_LIFECYCLES: readonly RoadmapItemLifecycle[] = [
  "enqueued",
  "running",
  "awaiting-merge",
  "failed",
];

/** A record ZIBBY owns: it is working on it, or the operator closed it here. */
const isOwnState = (record: RoadmapItem) =>
  ZIBBY_LIFECYCLES.includes(record.lifecycle) || record.resolution !== undefined;

/** The live list has no item with this project + id (never fetched, no longer assigned, or hidden by a failure). */
export class InboxItemNotFoundError extends Error {
  constructor(projectId: string, itemId: string) {
    super(`Inbox item "${itemId}" (project "${projectId}") is not in the live issue list`);
    this.name = "InboxItemNotFoundError";
  }
}

/** A tracker issue as fetched; the local record and the hidden flag are laid over it per read. */
type LiveItem = RemoteIssue & Pick<InboxRoadmapItem, "project" | "companyId" | "teamId">;
type LiveList = Omit<InboxItemsResponse, "items"> & { items: LiveItem[] };
type JiraIntegration = Integration & { config: JiraConfig };

/** The fields the live fetch owns; everything else on an item is local or defaulted. */
type RemoteIssue = Pick<
  RoadmapItem,
  | "id"
  | "projectId"
  | "level"
  | "parentId"
  | "name"
  | "description"
  | "source"
  | "lifecycle"
  | "sourceStatus"
  | "linkedPr"
  | "scopeReasons"
> & { updatedAt?: string };

const hiddenKey = (integrationId: string, externalId: string) =>
  `${integrationId}\u0000${externalId}`;

/** A PR candidate for pairing: an open inbox PR, or a recently merged one (no head branch). */
interface PairPr {
  number: number;
  title: string;
  url: string;
  headRef?: string;
  body?: string;
  repo?: string;
  merged?: true;
}

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The first PR mentioning the issue: open ones before merged ones, so an open PR wins. A Jira key
 * is a whole token, case-insensitive, in the title, body or head branch (`PROJ-1` never matches
 * `PROJ-12`); a GitHub/GitLab issue number is `#N` in the title or body (`#12` never matches
 * `#123`) or a branch starting `N-` / `issue-N`.
 */
function findLinkedPr(
  ref: { key: string } | { number: number },
  pulls: readonly PairPr[],
): RoadmapLinkedPr | undefined {
  const text =
    "key" in ref
      ? new RegExp(`(^|[^A-Za-z0-9])${escapeRe(ref.key)}(?![0-9])`, "i")
      : new RegExp(`(^|[^A-Za-z0-9&])#${ref.number}(?![0-9])`);
  const branch = "key" in ref ? text : new RegExp(`(^|/)(issue[-_]?)?${ref.number}([-_/]|$)`, "i");
  const hit = (p: PairPr) =>
    text.test(p.title) || text.test(p.body ?? "") || branch.test(p.headRef ?? "");
  const pr = pulls.find((p) => !p.merged && hit(p)) ?? pulls.find((p) => p.merged && hit(p));
  return pr
    ? { number: pr.number, url: pr.url, title: pr.title, ...(pr.merged ? { merged: true } : {}) }
    : undefined;
}

const sameRepo = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

const isEpic = (type: { name?: string; hierarchyLevel?: number } | undefined) =>
  type?.hierarchyLevel === 1 || /^epic$/i.test(type?.name ?? "");

/**
 * The project that owns a Jira issue: the one whose team `board` (`boards`, by project id) is
 * the key prefix, else a routing rule's `projectKey` matching it, else the first.
 */
function ownerOf(
  key: string,
  integration: JiraIntegration,
  projects: readonly Project[],
  boards: ReadonlyMap<string, string | undefined>,
): Project {
  const prefix = key.replace(/-\d+$/, "").toLowerCase();
  const owner =
    projects.find((p) => boards.get(p.id)?.toLowerCase() === prefix) ??
    projects.find((p) =>
      (p.integrationRouting ?? []).some(
        (rule) =>
          rule.integrationId === integration.id &&
          rule.match.kind === "jira" &&
          rule.match.projectKey?.toLowerCase() === prefix,
      ),
    );
  return owner ?? (projects[0] as Project);
}

/** A live issue with ZIBBY's own record of it laid over. */
function overlay(
  remote: LiveItem,
  local: RoadmapItem | undefined,
  syncedAt = new Date().toISOString(),
): Omit<InboxRoadmapItem, "hidden"> {
  const lifecycle = local && isOwnState(local) ? local.lifecycle : remote.lifecycle;
  return {
    ...remote,
    lifecycle,
    attachments: [],
    dependsOn: local?.dependsOn ?? [],
    dependsOnFromSource: [],
    runs: local?.runs ?? [],
    syncNotes: [],
    ...(local?.lastFailureReason ? { lastFailureReason: local.lastFailureReason } : {}),
    ...(local?.overrideBlocked !== undefined ? { overrideBlocked: local.overrideBlocked } : {}),
    ...(local?.enqueuedAt ? { enqueuedAt: local.enqueuedAt } : {}),
    ...(local?.output ? { output: local.output } : {}),
    ...(local?.resolution ? { resolution: local.resolution } : {}),
    ...(local?.duplicateOf ? { duplicateOf: local.duplicateOf } : {}),
    ...(local?.requestedChange ? { requestedChange: local.requestedChange } : {}),
    ...(local?.triageRecommendation ? { triageRecommendation: local.triageRecommendation } : {}),
    ...(local?.assignee ? { assignee: local.assignee } : {}),
    hasRecord: local !== undefined,
    createdAt: local?.createdAt ?? remote.updatedAt ?? syncedAt,
    updatedAt: remote.updatedAt ?? syncedAt,
  };
}

/**
 * The Issues widget's data (docs/plans/live-issues-plan.md): issues assigned to the operator,
 * fetched live from Jira and GitHub, never copied to disk. A roadmap-store item with the same id
 * is ZIBBY's own work record and overlays the remote fields. `fetchImpl` is injectable.
 */
@Injectable()
export class InboxIssuesService {
  private readonly fetchImpl: typeof fetch;
  private readonly gitlab: GitlabClient;
  private cache: { at: number; value: Promise<LiveList> } | null = null;

  constructor(
    private readonly projects: ProjectsStorageService,
    private readonly resolvedProjects: ResolvedProjectService,
    private readonly credentials: CredentialsStore,
    private readonly roadmap: RoadmapStore,
    private readonly state: InboxStateStore,
    private readonly gate: RoadmapGateService,
    @Optional() fetchImpl?: typeof fetch,
    @Optional() gitlabClient?: GitlabClient,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
    this.gitlab = gitlabClient ?? new GitlabClient();
  }

  dropCache(): void {
    this.cache = null;
  }

  /** `getPrs` supplies the (cached) PR list for `linkedPr`; its failure only drops the links. */
  async list(
    refresh: boolean,
    getPrs: () => Promise<InboxPrsResponse>,
  ): Promise<InboxItemsResponse> {
    let live = this.cache;
    if (refresh || !live || Date.now() - live.at >= ISSUES_TTL_MS) {
      const value = this.fetchLive(getPrs);
      this.cache = live = { at: Date.now(), value };
      value.catch(() => {
        if (this.cache === live) this.cache = null;
      });
    }
    const [base, state] = await Promise.all([live.value, this.state.read()]);
    const hidden = new Set(state.hidden.map((k) => hiddenKey(k.integrationId, k.externalId)));
    // Local records are read per request, not cached with the fetch: any write shows at once.
    const projectIds = [...new Set(base.items.map((i) => i.projectId))];
    const records = new Map(
      await Promise.all(
        projectIds.map(
          async (id) => [id, new Map((await this.roadmap.list(id)).map((i) => [i.id, i]))] as const,
        ),
      ),
    );
    return {
      ...base,
      items: base.items.map((item) => ({
        ...overlay(item, records.get(item.projectId)?.get(item.id), base.syncedAt),
        hidden: hidden.has(
          hiddenKey(item.source.integrationId ?? "", item.source.externalId ?? ""),
        ),
      })),
    };
  }

  /**
   * Write (or refresh) the local work record for a live issue, then play it. The record is a
   * snapshot of the live issue — nothing refreshes it from the source anymore — so an existing
   * one outside a ZIBBY lifecycle takes the live name/description/lifecycle first. `item.lifecycle`
   * is already the overlay: a ZIBBY state when ZIBBY is on it, else the live `todo`/`external`
   * (fail-closed: an issue someone else is on stays `external`, so play refuses it).
   */
  async process(item: InboxRoadmapItem, override?: RoadmapTaskOverride): Promise<RoadmapItem> {
    const now = new Date().toISOString();
    // An empty override (the list's quick action) is none; `taskOverride: undefined` on a
    // refresh drops a stale override from an earlier attempt.
    const taskOverride =
      override?.title || override?.text || override?.target ? override : undefined;
    // `archived` only ever comes from a record closed here. The caller's list may predate a
    // reopen, so it is never written back.
    const lifecycle = item.lifecycle === "archived" ? undefined : item.lifecycle;
    const snapshot = {
      name: item.name,
      description: item.description,
      updatedAt: now,
      taskOverride,
    };
    // Whether THIS call wrote the override — only then may a refused play take it back (a
    // record ZIBBY is already on keeps its own, e.g. one parked for a routing decision).
    let wrote = true;
    try {
      await this.roadmap.put({
        id: item.id,
        projectId: item.projectId,
        level: "task",
        source: item.source,
        attachments: [],
        dependsOn: [],
        dependsOnFromSource: [],
        lifecycle: lifecycle ?? "todo",
        runs: [],
        syncNotes: [],
        createdAt: now,
        ...snapshot,
      });
    } catch (error) {
      if (!(error instanceof RoadmapItemConflictError)) throw error;
      await this.roadmap.update(item.projectId, item.id, (current) => {
        wrote = !isOwnState(current);
        return wrote
          ? { ...current, ...snapshot, lifecycle: lifecycle ?? current.lifecycle }
          : current;
      });
    }
    try {
      return await this.gate.play(item.projectId, item.id);
    } catch (error) {
      // An unconfirmed override must not linger on a record the gate refused (409/external).
      if (wrote && taskOverride) {
        await this.roadmap.update(item.projectId, item.id, (current) => ({
          ...current,
          taskOverride: undefined,
        }));
      }
      throw error;
    }
  }

  private async fetchLive(getPrs: () => Promise<InboxPrsResponse>): Promise<LiveList> {
    const projects = await this.projects.list();
    const errors: InboxSourceError[] = [];
    const syncProjectIds: string[] = [];
    const jira = new Map<string, { integration: JiraIntegration; projects: Project[] }>();
    const repos = new Map<string, { project: Project; integrationId: string; token: string }>();
    // GitLab keeps its login in `glab`, so there is no stored credential to read or to skip on.
    const gitlabRepos = new Map<
      string,
      { project: Project; integrationId: string; host: string; repo: string; username?: string }
    >();
    for (const project of projects) {
      const integrations = await this.resolvedProjects.resolveIntegrations(project);
      if (
        integrations.some(
          (i) =>
            i.config.kind === "jira" || i.config.kind === "github" || i.config.kind === "gitlab",
        )
      ) {
        syncProjectIds.push(project.id);
      }
      for (const integration of integrations) {
        if (integration.config.kind === "jira") {
          const entry = jira.get(integration.id);
          if (entry) entry.projects.push(project);
          else
            jira.set(integration.id, {
              integration: integration as JiraIntegration,
              projects: [project],
            });
        }
      }
      for (const integration of integrations) {
        if (integration.config.kind !== "gitlab") continue;
        const repo = gitlabRepoFor(integration, project);
        const key = repo && `${integration.config.host.toLowerCase()}/${repo.toLowerCase()}`;
        if (!repo || !key || gitlabRepos.has(key)) continue;
        gitlabRepos.set(key, {
          project,
          integrationId: integration.id,
          host: integration.config.host,
          repo,
          ...(integration.config.username ? { username: integration.config.username } : {}),
        });
      }
      const github = integrations.find((i) => i.config.kind === "github");
      const link = github
        ? await resolveGithubToken(this.resolvedProjects, this.credentials, project)
        : null;
      if (github && link && !repos.has(link.repo)) {
        repos.set(link.repo, { project, integrationId: github.id, token: link.token });
      }
    }

    const items: LiveItem[] = [];
    const epics = new Map<string, InboxEpic>();
    const prs = await getPrs().then(
      (r) => r.prs,
      () => [],
    );
    // Recently merged PRs of the operator (one search per repo per refresh) so an already-merged
    // fix still pairs; a failed read only drops those links.
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const mergedGithub: PairPr[] = [];
    for (const [repo, { token }] of repos) {
      try {
        const params = new URLSearchParams({
          q: `is:pr is:merged author:@me repo:${repo} merged:>=${since}`,
          per_page: "50",
        });
        const res = await this.fetchImpl(`${GITHUB_API}/search/issues?${params}`, {
          headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
        });
        if (!res.ok) continue;
        const body = (await res.json()) as {
          items?: {
            number?: number;
            title?: string;
            body?: string | null;
            html_url?: string;
            pull_request?: unknown;
          }[];
        };
        for (const pr of body.items ?? []) {
          if (pr.number === undefined || !pr.html_url || pr.pull_request === undefined) continue;
          mergedGithub.push({
            number: pr.number,
            title: pr.title ?? "",
            url: pr.html_url,
            ...(pr.body ? { body: pr.body } : {}),
            repo,
            merged: true,
          });
        }
      } catch {
        // links only
      }
    }
    const mergedGitlab: PairPr[] = [];
    for (const link of gitlabRepos.values()) {
      try {
        const mrs =
          (await this.gitlab.api<GitlabMr[] | undefined>(
            link.host,
            `${this.gitlab.projectPath(link.repo)}/merge_requests?state=merged&scope=created_by_me&updated_after=${since}T00:00:00Z&per_page=50`,
          )) ?? [];
        for (const mr of mrs) {
          if (mr.iid === undefined || !mr.web_url) continue;
          mergedGitlab.push({
            number: mr.iid,
            title: mr.title ?? "",
            url: mr.web_url,
            ...(mr.description ? { body: mr.description } : {}),
            ...(mr.source_branch ? { headRef: mr.source_branch } : {}),
            repo: link.repo,
            merged: true,
          });
        }
      } catch {
        // links only
      }
    }
    const push = (project: Project, remote: RemoteIssue) => {
      items.push({
        ...remote,
        project: { id: project.id, name: project.name },
        ...(project.companyId ? { companyId: project.companyId } : {}),
        ...(project.teamId ? { teamId: project.teamId } : {}),
      });
    };

    for (const { integration, projects: owners } of jira.values()) {
      try {
        const token = tokenOf(await this.credentials.read(integration.id));
        if (!token) continue; // no credentials configured — nothing to fetch
        const { baseUrl } = integration.config;
        const auth = jiraAuthHeader(integration.config, token);
        const issues = await searchJira(
          this.fetchImpl,
          baseUrl,
          auth,
          "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC",
          "summary,description,issuetype,parent,status,updated",
        );
        const progress = await this.epicProgress(baseUrl, auth, issues);
        const boards = new Map<string, string | undefined>();
        for (const p of owners) boards.set(p.id, await this.resolvedProjects.jiraProjectKey(p));
        for (const issue of issues) {
          const key = issue.key;
          if (!key) continue;
          const project = ownerOf(key, integration, owners, boards);
          const fields = issue.fields;
          const parent = fields?.parent;
          const epicKey = parent?.key && isEpic(parent.fields?.issuetype) ? parent.key : undefined;
          const epicId = epicKey ? roadmapItemIdForSource(integration.id, epicKey) : undefined;
          if (epicKey && epicId && !epics.has(`${project.id}/${epicId}`)) {
            const counts = progress.get(epicKey) ?? { done: 0, total: 0 };
            epics.set(`${project.id}/${epicId}`, {
              id: epicId,
              projectId: project.id,
              key: epicKey,
              title: parent?.fields?.summary ?? epicKey,
              source: "jira",
              url: `${baseUrl}/browse/${epicKey}`,
              ...counts,
            });
          }
          const id = roadmapItemIdForSource(integration.id, key);
          const status = fields?.status;
          // This project's open PRs first, then any other open PR, then the merged ones.
          const linkedPr = findLinkedPr({ key }, [
            ...prs.filter((p) => p.projectId === project.id),
            ...prs.filter((p) => p.projectId !== project.id),
            ...mergedGithub,
            ...mergedGitlab,
          ]);
          push(project, {
            id,
            projectId: project.id,
            level: "task",
            ...(epicId ? { parentId: epicId } : {}),
            name: (fields?.summary ?? key).slice(0, 512),
            description: adfToMarkdown(fields?.description ?? null),
            source: {
              kind: "jira",
              integrationId: integration.id,
              externalId: key,
              externalKey: key,
              url: `${baseUrl}/browse/${key}`,
            },
            lifecycle: status?.statusCategory?.key === "new" ? "todo" : "external",
            ...(status?.name ? { sourceStatus: { name: status.name, done: false } } : {}),
            ...(linkedPr ? { linkedPr } : {}),
            scopeReasons: ["assigned"],
            ...(fields?.updated ? { updatedAt: new Date(fields.updated).toISOString() } : {}),
          });
        }
      } catch (error) {
        errors.push({
          projectId: owners[0]?.id ?? "",
          source: "jira",
          message: `${integration.id}: ${(error as Error).message || "unknown error"}`,
        });
      }
    }

    for (const [repo, { project, integrationId, token }] of repos) {
      try {
        const params = new URLSearchParams({
          q: `is:issue is:open assignee:@me repo:${repo}`,
          per_page: "100", // ponytail: first 100 assigned issues per repo
        });
        const res = await this.fetchImpl(`${GITHUB_API}/search/issues?${params}`, {
          headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
        });
        if (!res.ok) throw new Error(`github issues: HTTP ${res.status}`);
        const body = (await res.json()) as {
          items?: {
            number?: number;
            title?: string;
            body?: string | null;
            html_url?: string;
            updated_at?: string;
            pull_request?: unknown;
          }[];
        };
        for (const issue of body.items ?? []) {
          if (issue.number === undefined || issue.pull_request !== undefined) continue;
          const externalId = `issue:${issue.number}`;
          const linkedPr = findLinkedPr({ number: issue.number }, [
            ...prs.filter((p) => p.source === "github" && sameRepo(p.repo, repo)),
            ...mergedGithub.filter((p) => sameRepo(p.repo, repo)),
          ]);
          push(project, {
            id: roadmapItemIdForSource(integrationId, externalId),
            projectId: project.id,
            level: "task",
            name: (issue.title ?? `#${issue.number}`).slice(0, 512),
            description: issue.body ?? "",
            source: {
              kind: "github",
              integrationId,
              externalId,
              externalKey: `#${issue.number}`,
              ...(issue.html_url ? { url: issue.html_url } : {}),
            },
            lifecycle: "todo",
            sourceStatus: { name: "open", done: false },
            ...(linkedPr ? { linkedPr } : {}),
            scopeReasons: ["assigned"],
            ...(issue.updated_at ? { updatedAt: new Date(issue.updated_at).toISOString() } : {}),
          });
        }
      } catch (error) {
        errors.push({
          projectId: project.id,
          source: "github",
          message: `${repo}: ${(error as Error).message || "unknown error"}`,
        });
      }
    }

    for (const { project, integrationId, ...link } of gitlabRepos.values()) {
      try {
        for (const issue of await listGitlabAssignedIssues(this.gitlab, link)) {
          if (issue.iid === undefined) continue;
          const externalId = `issue:${issue.iid}`;
          const linkedPr = findLinkedPr({ number: issue.iid }, [
            ...prs.filter((p) => p.source === "gitlab" && sameRepo(p.repo, link.repo)),
            ...mergedGitlab.filter((p) => sameRepo(p.repo, link.repo)),
          ]);
          push(project, {
            id: roadmapItemIdForSource(integrationId, externalId),
            projectId: project.id,
            level: "task",
            name: (issue.title ?? `#${issue.iid}`).slice(0, 512),
            description: issue.description ?? "",
            source: {
              kind: "gitlab",
              integrationId,
              externalId,
              externalKey: `#${issue.iid}`,
              ...(issue.web_url ? { url: issue.web_url } : {}),
            },
            lifecycle: "todo",
            sourceStatus: { name: "open", done: false },
            ...(linkedPr ? { linkedPr } : {}),
            scopeReasons: ["assigned"],
            ...(issue.updated_at ? { updatedAt: new Date(issue.updated_at).toISOString() } : {}),
          });
        }
      } catch (error) {
        errors.push({
          projectId: project.id,
          source: "gitlab",
          message: `${link.repo}: ${(error as Error).message || "unknown error"}`,
        });
      }
    }

    return {
      items,
      epics: [...epics.values()],
      syncProjectIds,
      syncedAt: new Date().toISOString(),
      errors,
    };
  }

  /** done/total per epic key over every child (one `parent in (...)` JQL; done = status category "done"). */
  private async epicProgress(
    baseUrl: string,
    auth: string,
    issues: readonly JiraIssue[],
  ): Promise<Map<string, { done: number; total: number }>> {
    const keys = [
      ...new Set(
        issues.flatMap((i) =>
          i.fields?.parent?.key && isEpic(i.fields.parent.fields?.issuetype)
            ? [i.fields.parent.key]
            : [],
        ),
      ),
    ];
    const progress = new Map<string, { done: number; total: number }>();
    if (keys.length === 0) return progress;
    // ponytail: one query for every epic; split by chunks if an operator ever has hundreds of epics.
    // Progress is decoration: its failure leaves 0/0 rather than dropping the issues themselves.
    const children = await searchJira(
      this.fetchImpl,
      baseUrl,
      auth,
      `parent in (${keys.join(",")})`,
      "status,parent",
    ).catch((): JiraIssue[] => []);
    for (const child of children) {
      const parentKey = child.fields?.parent?.key;
      if (!parentKey) continue;
      const counts = progress.get(parentKey) ?? { done: 0, total: 0 };
      counts.total += 1;
      if (child.fields?.status?.statusCategory?.key === "done") counts.done += 1;
      progress.set(parentKey, counts);
    }
    return progress;
  }
}
