import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable, Logger, type OnModuleInit, Optional } from "@nestjs/common";
import {
  AUTOMATION_KEYS,
  AUTOMATION_LEVEL_RANK,
  AUTONOMY_ACTION_IDS,
  AUTOPILOT_SCOPE_TOGGLE,
  type Agent,
  type Approval,
  type AutomationLevel,
  AutomationLevelSchema,
  type AutomationToggles,
  type AutonomyActionOverride,
  type AutonomyActions,
  AutonomyActionsSchema,
  type AutopilotActor,
  type AutopilotAutomation,
  type AutopilotLocation,
  type AutopilotMode,
  type AutopilotScope,
  type AutopilotScopeKey,
  type AutopilotState,
  AutopilotStateSchema,
  type AutopilotStatus,
  type DepartmentId,
  type IntendedAction,
  NO_ACTION_OVERRIDES,
  type Project,
  type Workflow,
  actionsFromGateRules,
  resolveActionLevel,
  resolveAutopilotAutomation,
  resolveAutopilotCells,
  resolveAutopilotLevels,
} from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { ensureDir, safeJson, writeFileAtomic } from "../shared/file-storage";
import { TeamsStorageService } from "../teams/teams.storage.service";

/**
 * The capabilities whose `auto` cell turns the gate overlay on. `autoDecideGoals` and `initiative`
 * have no gate class, so a goals- or initiative-only `auto` cell never wakes the push overlay (the
 * master switch still covers it: the mode cap, see `isOn`).
 */
const OVERLAY_KEYS = AUTOMATION_KEYS.filter((k) => k !== "autoDecideGoals" && k !== "initiative");

/** DI token for the directory holding `autopilot.json`. */
export const AUTOPILOT_DIR = "AUTOPILOT_DIR";

const FILE = "autopilot.json";

/**
 * DI token for the directory holding `gate-rules.json`, the one-shot migration's input. Provided
 * by `AutopilotModule` (same env as the gate-rules module) so autopilot never imports gate-rules.
 */
export const AUTOPILOT_GATE_RULES_DIR = "AUTOPILOT_GATE_RULES_DIR";

/**
 * The action modes live in their own file, never in `autopilot.json`: an older desktop build
 * sharing the data dir parses that one `.strict()` and would overwrite it.
 */
const ACTIONS_FILE = "autonomy-actions.json";

const emptyActions = (): AutonomyActions => structuredClone(NO_ACTION_OVERRIDES);

/** Fail-closed actions: every action `manual` at the root, which nearest-wins applies everywhere. */
const allManual = (): AutonomyActions => ({
  ...emptyActions(),
  defaults: Object.fromEntries(AUTONOMY_ACTION_IDS.map((id) => [id, "manual"])),
});

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A stored level, or `manual` when it is not one (an unreadable value never loosens). */
const levelOr = (v: unknown): AutomationLevel => {
  const parsed = AutomationLevelSchema.safeParse(v);
  return parsed.success ? parsed.data : "manual";
};

/** A stored node: unknown action ids dropped (a newer build's), bad levels `manual`. */
function salvageNode(v: unknown): AutonomyActionOverride {
  const node: AutonomyActionOverride = {};
  for (const id of AUTONOMY_ACTION_IDS) {
    if (!isRecord(v)) node[id] = "manual";
    else if (id in v) node[id] = levelOr(v[id]);
  }
  return node;
}

/**
 * Read a stored `autonomy-actions.json` without ever loosening it: the strict schema first, then a
 * lenient salvage (unknown keys dropped, bad levels `manual`, a non-object node all `manual`), and
 * `null` when the root is not even an object (the caller then fails closed).
 */
export function readActions(raw: unknown): AutonomyActions | null {
  const strict = AutonomyActionsSchema.safeParse(raw);
  if (strict.success) return strict.data;
  if (!isRecord(raw)) return null;
  const nodes = (v: unknown): Record<string, AutonomyActionOverride> | null =>
    v === undefined
      ? {}
      : isRecord(v)
        ? Object.fromEntries(Object.entries(v).map(([k, n]) => [k, salvageNode(n)]))
        : null;
  const companies = nodes(raw.companies);
  const teams = nodes(raw.teams);
  const projects = nodes(raw.projects);
  const branches = raw.pushBranches ?? {};
  if (!companies || !teams || !projects || !isRecord(branches)) return null;
  return {
    defaults: raw.defaults === undefined ? {} : salvageNode(raw.defaults),
    companies,
    teams,
    projects,
    pushBranches: Object.fromEntries(
      Object.entries(branches)
        .filter(([b]) => b)
        .map(([b, l]) => [b, levelOr(l)]),
    ),
  };
}

/** ZIBBY's own run branches (`WorkspaceService`: `zibby/<runId>-<slug>`). */
export function isZibbyBranch(branch: string | undefined): boolean {
  return !!branch && branch.startsWith("zibby/") && branch.length > "zibby/".length;
}

/**
 * What a caller established about the intent, beyond the intent itself. Never part of
 * `IntendedAction`, so a hook-posted intent can't claim it.
 * - `ownedBranch` — the head of a PR the operator authored (ZIBBY opens its PRs with the
 *   operator's token, so this is "ZIBBY's or the operator's" branch); a push onto it is
 *   covered like a `zibby/*` one.
 * - `scope` — the class the caller acts for; a hook intent (none given) counts as `comments`.
 * - `at` — where in the tree the class is read (any of several = covered); none = any node (a hook intent).
 */
export interface AutopilotContext {
  ownedBranch?: string;
  scope?: AutopilotScopeKey;
  at?: AutopilotAt;
}

/** One place, or several (a PR of several teams: covered when any of them has the toggle on). */
export type AutopilotAt = AutopilotLocation | readonly AutopilotLocation[];

/** A push target autopilot covers: a `zibby/*` branch, or the given operator-owned PR head. */
function isOwnBranch(branch: string | undefined, ownedBranch?: string): boolean {
  return isZibbyBranch(branch) || (!!branch && branch === ownedBranch);
}

/**
 * Gate side of the allowlist: the system rule ids whose `ask` autopilot may turn into
 * act-then-report, each with the intent it covers (checked too, so a rule whose match
 * was edited never widens the overlay). Everything else — merge, deploy, payments,
 * spend past cap, deletes, force push, the generic `gh.api_write`, a push to a branch
 * that is neither ZIBBY's nor the operator's, operator questions — is not here and is untouched.
 */
export const AUTOPILOT_COVERED_RULES: Readonly<
  Record<string, (action: IntendedAction, context: AutopilotContext) => boolean>
> = {
  "floor-gh.pr_comment": (a) => a.action === "gh.pr_comment",
  // A comment also matches its parent class's system rule (`gh.pr_comment` ⊂ `gh.api_write`);
  // only that rule's `ask` is lifted, and only for a comment — a deny there still wins.
  "floor-gh.api_write": (a) => a.action === "gh.pr_comment",
  "floor-git.push": (a, c) => a.action === "git.push" && isOwnBranch(a.branch, c.ownedBranch),
};

/** The scope toggle an approval kind falls under; `null` = covered whenever autopilot is on. */
export function autopilotScopeFor(kind: Approval["kind"]): AutopilotScopeKey | null {
  switch (kind) {
    case "pr-review":
    case "workflow-gate":
      return "reviews";
    case "pr-address-comments":
      return "comments";
    case "channel":
    case "goal-message":
      return "communication";
    case "pr-fix-ci":
    case "pr-ci-rerun":
      return "ci";
    default:
      return null;
  }
}

/**
 * Approval side of the allowlist: the approvals ZIBBY's own outbound flows raise for
 * the covered classes. Approved by autopilot at creation (never one already pending).
 * `headBranch` is the PR head a push approval would push to; `ownPr` = the operator
 * authored that PR. Scope toggles are the service's ({@link AutopilotService.coversApproval}).
 *
 * - `pr-review` "github.pr.review" — post a finished code review (as COMMENT);
 * - `workflow-gate` carrying `suggestedReviewEvent` — the pr-review workflow's sign-off gate;
 * - `pr-address-comments` "github.pr.comment" — post review-thread replies;
 * - `pr-address-comments` / `pr-fix-ci` "git.push" — only onto a `zibby/*` head or the operator's own PR;
 * - `channel` "channel-reply" — send a researched (concrete) reply draft.
 */
export function autopilotCoversApproval(
  approval: Pick<Approval, "kind" | "action" | "suggestedReviewEvent">,
  headBranch?: string,
  ownPr?: boolean,
): boolean {
  const ownPush =
    approval.action === "git.push" &&
    (isZibbyBranch(headBranch) || (ownPr === true && !!headBranch));
  switch (approval.kind) {
    case "pr-review":
      return approval.action === "github.pr.review";
    case "workflow-gate":
      return approval.suggestedReviewEvent !== undefined;
    case "pr-address-comments":
      return approval.action === "github.pr.comment" || ownPush;
    case "pr-fix-ci":
      return ownPush;
    case "channel":
      return approval.action === "channel-reply";
    default:
      return false;
  }
}

/**
 * The gate intent a covered approval stands for, so the approval side can ask the gate
 * evaluator the same question the hook side does (operator, agent and department rules
 * included). `null` → no intent can be built, and autopilot leaves the approval alone.
 */
export function autopilotIntentFor(
  approval: Pick<Approval, "kind" | "action">,
  headBranch?: string,
  ownPr?: boolean,
): IntendedAction | null {
  if (approval.action === "git.push") {
    return headBranch && (isZibbyBranch(headBranch) || ownPr === true)
      ? { action: "git.push", branch: headBranch }
      : null;
  }
  if (approval.kind === "pr-review" || approval.kind === "workflow-gate") {
    return { action: "gh.pr_comment" };
  }
  if (approval.kind === "pr-address-comments" && approval.action === "github.pr.comment") {
    return { action: "gh.pr_comment" };
  }
  return null;
}

/** The {@link AutopilotContext} the gate check of a covered approval runs with. */
export function autopilotContextFor(
  approval: Pick<Approval, "kind">,
  headBranch?: string,
  ownPr?: boolean,
  at?: AutopilotAt,
): AutopilotContext {
  const scope = autopilotScopeFor(approval.kind);
  return {
    ...(scope ? { scope } : {}),
    ...(ownPr === true && headBranch ? { ownedBranch: headBranch } : {}),
    ...(at ? { at } : {}),
  };
}

export type { AutopilotLocation };

/** The gate rules of a run's acting unit: its agents' own rules and every department involved. */
export interface AutopilotActors {
  agents: Pick<Agent, "gates" | "requires_approval">[];
  /** Every department whose rules apply; the gate check takes the strictest over all. */
  departments: DepartmentId[];
}

/**
 * Resolve the agents and departments a task target acts as: an agent (its own rules and
 * all its departments, as its mid-run gate check uses them) or a workflow (every phase
 * agent and the workflow's own department — a stage's gate check uses the workflow's
 * department, not the shared phase agent's). Any other target, or a missing
 * agent/workflow, throws — the caller then fails closed.
 */
export async function autopilotActors(
  target: { kind: string; id?: string } | undefined,
  stores: {
    agents: { get(id: string): Promise<Agent> };
    workflows?: { get(id: string): Promise<Workflow> };
  },
): Promise<AutopilotActors> {
  if (target?.kind === "agent" && target.id) {
    const agent = await stores.agents.get(target.id);
    return { agents: [agent], departments: agent.departments ?? [] };
  }
  if (target?.kind === "workflow" && target.id && stores.workflows) {
    const workflow = await stores.workflows.get(target.id);
    const ids = workflow.phases.flatMap((p) => (p.agent ? [p.agent] : []));
    return {
      agents: await Promise.all(ids.map((id) => stores.agents.get(id))),
      departments: workflow.department ? [workflow.department] : [],
    };
  }
  throw new Error(`autopilot: no gate actors for a ${target?.kind ?? "missing"} target`);
}

/** A company › team › project tree: the capability table or the action modes. */
interface PlaceTree {
  companies?: Record<string, unknown>;
  teams?: Record<string, unknown>;
  projects?: Record<string, unknown>;
}

/** Every node of a tree (each company, each team, each project) plus the empty place. */
function nodesOf(automation: PlaceTree | undefined): AutopilotLocation[] {
  const { companies = {}, teams = {}, projects = {} } = automation ?? {};
  return [
    {},
    ...Object.keys(companies).map((companyId) => ({ companyId })),
    ...Object.keys(teams).map((teamId) => ({ teamId })),
    ...Object.keys(projects).map((projectId) => ({ projectId })),
  ];
}

/** The ids of one tree level across both trees, plus `undefined` for "no node at this level". */
function idsOf(
  prev: PlaceTree | undefined,
  next: PlaceTree,
  level: "companies" | "teams" | "projects",
): (string | undefined)[] {
  return [
    undefined,
    ...new Set([...Object.keys(prev?.[level] ?? {}), ...Object.keys(next[level] ?? {})]),
  ];
}

/** Above this many places {@link automationRaises} stops enumerating and asks for the token. */
export const AUTOMATION_RAISE_MAX_PLACES = 20_000;

/**
 * Every combination of company, team and project the two trees know (each also absent, so the
 * root is included), or `null` past {@link AUTOMATION_RAISE_MAX_PLACES} (the caller fails closed).
 */
function placesOf(prev: PlaceTree | undefined, next: PlaceTree): AutopilotLocation[] | null {
  const companies = idsOf(prev, next, "companies");
  const teams = idsOf(prev, next, "teams");
  const projects = idsOf(prev, next, "projects");
  if (companies.length * teams.length * projects.length > AUTOMATION_RAISE_MAX_PLACES) return null;
  const places: AutopilotLocation[] = [];
  for (const companyId of companies)
    for (const teamId of teams)
      for (const projectId of projects)
        places.push({
          ...(companyId ? { companyId } : {}),
          ...(teamId ? { teamId } : {}),
          ...(projectId ? { projectId } : {}),
        });
  return places;
}

/**
 * Whether `next` raises any cell over `prev` anywhere in the tree (manual < semi < auto). Raising
 * needs the operator token; lowering and re-arranging at the same or a lower level never does.
 * Every combination of company, team and project the two trees know (each also absent) is
 * checked, so an override that only shows under another node is never missed. An id in neither
 * tree resolves like an absent one, so this covers every place a caller can pass.
 * The places grow as companies x teams x projects and the tree comes from a tokenless `PUT`, so
 * past {@link AUTOMATION_RAISE_MAX_PLACES} it fails closed: counted as a raise (token needed).
 */
export function automationRaises(
  prev: AutopilotAutomation | undefined,
  next: AutopilotAutomation,
): boolean {
  const places = placesOf(prev, next);
  if (!places) return true;
  return places.some((at) => {
    // Cells, not effective levels: the mode cap must not hide a raise of the stored table.
    const before = resolveAutopilotCells({ automation: prev }, at);
    const after = resolveAutopilotCells({ automation: next }, at);
    return AUTOMATION_KEYS.some(
      (k) => AUTOMATION_LEVEL_RANK[after[k]] > AUTOMATION_LEVEL_RANK[before[k]],
    );
  });
}

const rank = (l: AutomationLevel) => AUTOMATION_LEVEL_RANK[l];

/**
 * Whether `next` raises any action's effective level over `prev` at any place (root, any node or
 * combination of them), or any `pushBranches` entry (an absent entry counts as `auto`: removing
 * one loosens). Effective levels are ceiling-capped, so a stored `auto` on a locked action is
 * inert, not a raise. Past {@link AUTOMATION_RAISE_MAX_PLACES} places it fails closed.
 */
export function actionsRaise(prev: AutonomyActions, next: AutonomyActions): boolean {
  const places = placesOf(prev, next);
  if (!places) return true;
  const raisedAt = (at: AutopilotLocation) =>
    AUTONOMY_ACTION_IDS.some(
      (id) => rank(resolveActionLevel(next, id, at)) > rank(resolveActionLevel(prev, id, at)),
    );
  // Raw entries, not min(push row, entry): conservative on purpose (a non-effective rise still asks
  // for the token), never "optimise" it into an effective-only compare.
  const branches = new Set([...Object.keys(prev.pushBranches), ...Object.keys(next.pushBranches)]);
  return (
    places.some(raisedAt) ||
    [...branches].some(
      (b) => rank(next.pushBranches[b] ?? "auto") > rank(prev.pushBranches[b] ?? "auto"),
    )
  );
}

/** Every explicit change between two action trees, as `<action> @ <node> → <level>`. */
function actionChanges(prev: AutonomyActions, next: AutonomyActions): string[] {
  const out: string[] = [];
  const node = (label: string, a: AutonomyActionOverride = {}, b: AutonomyActionOverride = {}) => {
    for (const id of AUTONOMY_ACTION_IDS)
      if (a[id] !== b[id]) out.push(`${id} @ ${label} → ${b[id] ?? "inherit"}`);
  };
  node("root", prev.defaults, next.defaults);
  for (const [level, kind] of [
    ["companies", "company"],
    ["teams", "team"],
    ["projects", "project"],
  ] as const) {
    for (const key of new Set([...Object.keys(prev[level]), ...Object.keys(next[level])]))
      node(`${kind}:${key}`, prev[level][key], next[level][key]);
  }
  for (const b of new Set([...Object.keys(prev.pushBranches), ...Object.keys(next.pushBranches)]))
    if (prev.pushBranches[b] !== next.pushBranches[b])
      out.push(`push @ branch:${b} → ${next.pushBranches[b] ?? "removed"}`);
  return out;
}

/**
 * The place an action happens for a project: its company (the resolved one when given), its own
 * team and itself. No project, or the runners' `"unregistered"` stand-in, is the root.
 */
export function actionPlace(
  project: Pick<Project, "id" | "companyId" | "teamId"> | null,
  companyId?: string,
): AutopilotLocation {
  if (!project || project.id === "unregistered") return {};
  const company = companyId ?? project.companyId;
  return {
    ...(company ? { companyId: company } : {}),
    ...(project.teamId ? { teamId: project.teamId } : {}),
    projectId: project.id,
  };
}

/** A `set` change; omitted keeps the stored value, a present `actions` replaces the whole tree. */
export interface AutopilotChange {
  paused?: boolean;
  mode?: AutopilotMode;
  automation?: AutopilotAutomation;
  actions?: AutonomyActions;
}

/**
 * Phase 4 — the autopilot switch. `autopilot.json` is the truth; it is read once at
 * boot and cached, because the gate evaluator asks synchronously on every intent.
 * ponytail: a hand edit of the file applies on the next restart; the API is the way to switch.
 *
 * The overlay itself lives with its callers (the gate evaluator for intents, the
 * approval park sites for approvals); this service only answers "is it on, and is
 * this covered" and records the switch.
 */
@Injectable()
export class AutopilotService implements OnModuleInit {
  private state: AutopilotState = { paused: false, mode: "manual" };
  /** `autonomy-actions.json`, kept apart from {@link state} so `autopilot.json` keeps its shape. */
  private actionTree: AutonomyActions = emptyActions();
  private readonly log = new Logger(AutopilotService.name);

  constructor(
    @Inject(AUTOPILOT_DIR) private readonly dir: string,
    @Optional() private readonly approvals?: ApprovalsService,
    @Optional() private readonly activity?: ActivityLogService,
    @Optional() @Inject(AUTOPILOT_GATE_RULES_DIR) private readonly gateRulesDir?: string,
    // A project's company may come through its team (`actionAt`). Optional for bare unit tests:
    // absence = a team-only project resolves at the strictest of every node.
    @Optional() private readonly teams?: TeamsStorageService,
  ) {}

  async onModuleInit(): Promise<void> {
    const raw = await fs
      .readFile(path.join(this.dir, FILE), "utf8")
      .catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : e));
    // A legacy (pre-redesign) file is migrated on read and rewritten on the next switch.
    const parsed =
      raw === null || raw instanceof Error ? null : AutopilotStateSchema.safeParse(safeJson(raw));
    if (raw === null) {
      this.state = { paused: false, mode: "manual" };
    } else if (parsed?.success) {
      this.state = parsed.data;
    } else {
      // Fail closed: a pause state that can't be read is a pause (resuming rewrites the file).
      this.log.error(`${FILE} is unreadable or invalid: ZIBBY starts paused until resumed`);
      this.state = { paused: true, mode: "manual" };
    }
    this.actionTree = await this.loadActions();
  }

  /**
   * The stored actions; when the file is missing (and only then), the one-shot migration from
   * `gate-rules.json`, written so it never runs again. An unreadable file fails closed (every
   * action `manual`), is logged and left as is for the operator to fix.
   */
  private async loadActions(): Promise<AutonomyActions> {
    const file = path.join(this.dir, ACTIONS_FILE);
    const raw = await fs
      .readFile(file, "utf8")
      .catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : e));
    if (raw instanceof Error) {
      this.log.error(`${ACTIONS_FILE} unreadable (${raw.message}): every action is manual`);
      return allManual();
    }
    if (raw !== null) {
      const actions = readActions(safeJson(raw));
      if (actions) return actions;
      this.log.error(`${ACTIONS_FILE} is not an action tree: every action is manual until fixed`);
      return allManual();
    }
    if (!this.gateRulesDir) return emptyActions();
    const rules = await fs
      .readFile(path.join(this.gateRulesDir, "gate-rules.json"), "utf8")
      .catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : e));
    if (rules === null) return emptyActions();
    // A corrupt input would migrate to empty (the looser built-ins) for good: fail closed instead
    // and write nothing, so the next boot migrates once the file is fixed.
    const input = rules instanceof Error ? undefined : safeJson(rules);
    if (!Array.isArray(input)) {
      this.log.error(
        `gate-rules.json unreadable or not a rule list${rules instanceof Error ? ` (${rules.message})` : ""}: every action is manual, migration retried at the next boot`,
      );
      return allManual();
    }
    const migrated = actionsFromGateRules(input);
    await ensureDir(this.dir);
    await writeFileAtomic(file, `${JSON.stringify(migrated, null, 2)}\n`);
    this.log.log(`migrated gate-rules.json into ${ACTIONS_FILE}`);
    return migrated;
  }

  /** The stored action modes, for the gate floor and the controller's raise check. */
  actions(): AutonomyActions {
    return this.actionTree;
  }

  /**
   * The root plus every company, team and project the action tree names, each on its own: an
   * intent whose project ref fails to resolve takes the strictest of these.
   */
  allActionPlaces(): AutopilotLocation[] {
    return nodesOf(this.actionTree);
  }

  /**
   * Where an intent's actions resolve (the one place helper every gate caller routes through):
   * - no project ref (chat, a projectless run) is the root, by design;
   * - a ref that did not resolve (or the runners' `"unregistered"` stand-in) is the strictest of
   *   every node, so a lookup error never lifts a node set below the root;
   * - else the project's place, its company being `companyId ?? project.companyId ?? team's`
   *   (`resolveEffectiveCompanyId`). A team lookup that fails is the strictest of every node too.
   */
  async actionAt(
    ref: string | undefined,
    project: Pick<Project, "id" | "companyId" | "teamId"> | null,
    companyId?: string,
  ): Promise<AutopilotAt> {
    if (!ref) return {};
    if (!project || project.id === "unregistered") return this.allActionPlaces();
    const company = companyId ?? project.companyId;
    if (company || !project.teamId) return actionPlace(project, company);
    const team = await this.teams?.get(project.teamId).catch(() => null);
    if (!team) return this.allActionPlaces();
    return actionPlace(project, team.companyId);
  }

  /** Whether the mode is `auto`, nothing is paused and some cell is `auto`: the overlay can act at all. */
  isOn(): boolean {
    const a = this.state.automation;
    if (this.state.paused || this.state.mode !== "auto" || !a) return false;
    return [
      ...Object.values(a.companies),
      ...Object.values(a.teams),
      ...Object.values(a.projects ?? {}),
    ].some((node) => OVERLAY_KEYS.some((k) => node[k] === "auto"));
  }

  /** {@link scope} at any node of the tree — for an action that has no location of its own. */
  scopeAnywhere(): AutopilotScope {
    return this.scope(nodesOf(this.state.automation));
  }

  /** ZIBBY's mode, the TopBar switch (manual is the master off). */
  mode(): AutopilotMode {
    return this.state.mode;
  }

  isPaused(): boolean {
    return this.state.paused;
  }

  private readonly listeners = new Set<() => void>();

  /** Called after the stored state changed (pause, resume, mode, table); returns an unsubscribe. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The classes the overlay covers at a place (global when `at` is empty): the class's
   * capability is `auto` there (any of several places), and nothing is paused.
   */
  scope(at: AutopilotAt = {}): AutopilotScope {
    const places: readonly AutopilotLocation[] = Array.isArray(at) ? at : [at as AutopilotLocation];
    const all = (places.length ? places : [{}]).map((p) => resolveAutopilotLevels(this.state, p));
    const out: AutopilotScope = {
      reviews: false,
      comments: false,
      communication: false,
      ci: false,
    };
    if (this.state.paused) return out;
    for (const k of Object.keys(out) as AutopilotScopeKey[])
      out[k] = all.some((levels) => levels[AUTOPILOT_SCOPE_TOGGLE[k]] === "auto");
    return out;
  }

  /** The stored level of every capability at a place (pause not applied: check {@link isPaused}). */
  levelsAt(at: AutopilotLocation): ReturnType<typeof resolveAutopilotLevels> {
    return resolveAutopilotLevels(this.state, at);
  }

  /**
   * The highest effective level of every capability at any node of the table, for work that has
   * no place of its own (a goal without a project). Mode-capped like {@link levelsAt}.
   */
  levelsAnywhere(): ReturnType<typeof resolveAutopilotLevels> {
    const out = resolveAutopilotLevels(this.state, {});
    for (const at of nodesOf(this.state.automation)) {
      const levels = resolveAutopilotLevels(this.state, at);
      for (const k of AUTOMATION_KEYS) {
        if (AUTOMATION_LEVEL_RANK[levels[k]] > AUTOMATION_LEVEL_RANK[out[k]]) out[k] = levels[k];
      }
    }
    return out;
  }

  /** Which capabilities start work at a place (`semi` or `auto`); all false while paused. */
  automationFor(at: AutopilotLocation): AutomationToggles {
    return resolveAutopilotAutomation(this.state, at);
  }

  /** Whether the overlay turns this system rule's `ask` into act-then-report right now. */
  coversRule(ruleId: string, action: IntendedAction, context: AutopilotContext = {}): boolean {
    if (!this.isOn()) return false;
    // A PR comment belongs to whichever class posts it; a push is never toggled off.
    // A hook-posted intent has no place of its own: it counts as covered where any node is.
    const scope = context.at ? this.scope(context.at) : this.scopeAnywhere();
    if (action.action === "gh.pr_comment" && !scope[context.scope ?? "comments"]) {
      return false;
    }
    return AUTOPILOT_COVERED_RULES[ruleId]?.(action, context) ?? false;
  }

  /** Whether autopilot approves this freshly requested approval right now (`at` = where it acts). */
  coversApproval(
    approval: Pick<Approval, "kind" | "action" | "suggestedReviewEvent">,
    headBranch?: string,
    ownPr?: boolean,
    at: AutopilotAt = {},
  ): boolean {
    if (!this.isOn()) return false;
    const key = autopilotScopeFor(approval.kind);
    if (key && !this.scope(at)[key]) return false;
    return autopilotCoversApproval(approval, headBranch, ownPr);
  }

  async status(): Promise<AutopilotStatus> {
    const pending = (await this.approvals?.list("pending").catch(() => [])) ?? [];
    return { ...this.state, actions: this.actionTree, pendingApprovals: pending.length };
  }

  /**
   * Switch pause / mode / table. Authorization is the caller's: only the operator-token route
   * may raise the mode or a cell. A no-op (no file write) only when nothing changed.
   * On/off is never pushed to Slack.
   */
  /** The stored tree, for the controller's raise check. */
  automation(): AutopilotAutomation | undefined {
    return this.state.automation;
  }

  /** Serializes {@link set}, so its `allowed` check and its write see the same stored state. */
  private writes: Promise<unknown> = Promise.resolve();

  /**
   * `allowed` (the route's token check) runs under the write lock against the stored state right
   * before the write; `false` → nothing is written and `null` is returned. Without it a tokenless
   * change checked against an older tree could land after an operator's lowering.
   */
  set(change: AutopilotChange, by: AutopilotActor): Promise<AutopilotStatus>;
  set(
    change: AutopilotChange,
    by: AutopilotActor,
    allowed: () => boolean,
  ): Promise<AutopilotStatus | null>;
  set(
    change: AutopilotChange,
    by: AutopilotActor,
    allowed?: () => boolean,
  ): Promise<AutopilotStatus | null> {
    const run = this.writes.then(() => (allowed && !allowed() ? null : this.apply(change, by)));
    this.writes = run.catch(() => undefined);
    return run;
  }

  private async apply(change: AutopilotChange, by: AutopilotActor): Promise<AutopilotStatus> {
    // Omitted keeps the stored value; a present `actions` replaces the whole tree.
    const paused = change.paused ?? this.state.paused;
    const mode = change.mode ?? this.state.mode;
    const nextAutomation = change.automation ?? this.state.automation;
    const stateChanged =
      paused !== this.state.paused ||
      mode !== this.state.mode ||
      JSON.stringify(nextAutomation) !== JSON.stringify(this.state.automation);
    const actionDiff = change.actions ? actionChanges(this.actionTree, change.actions) : [];
    if (!stateChanged && !actionDiff.length) return this.status();
    await ensureDir(this.dir);
    // Actions first: they carry the raises, so a failed second write never leaves them behind.
    if (change.actions && actionDiff.length) {
      await writeFileAtomic(
        path.join(this.dir, ACTIONS_FILE),
        `${JSON.stringify(change.actions, null, 2)}\n`,
      );
      this.actionTree = change.actions;
    }
    if (stateChanged) {
      const next: AutopilotState = {
        paused,
        mode,
        since: new Date().toISOString(),
        by,
        ...(nextAutomation ? { automation: nextAutomation } : {}),
      };
      await writeFileAtomic(path.join(this.dir, FILE), `${JSON.stringify(next, null, 2)}\n`);
      this.state = next;
      for (const listener of this.listeners) listener();
    }
    const status = await this.status();
    const auto = (Object.keys(AUTOPILOT_SCOPE_TOGGLE) as AutopilotScopeKey[]).filter(
      (k) => this.scopeAnywhere()[k],
    );
    // Every action change is named (Law 5): a merge raise always leaves a trace.
    const actionsNote = actionDiff.length ? `; actions: ${actionDiff.join(", ")}` : "";
    void this.activity?.record({
      kind: "autopilot-changed",
      summary: !stateChanged
        ? `autonomy actions changed (${by})${actionsNote}`
        : paused
          ? `ZIBBY paused (${by}) — nothing new starts or is sent${actionsNote}`
          : `autonomy changed (${by}; mode: ${mode}; auto: ${auto.length ? auto.join(", ") : "none"}${actionsNote}) — ${status.pendingApprovals} approvals still pending, not auto-decided`,
      refs: { status: paused ? "paused" : "running", decision: by },
    });
    return status;
  }
}
