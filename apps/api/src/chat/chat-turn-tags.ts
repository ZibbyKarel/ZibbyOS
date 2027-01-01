import {
  type ChatAbout,
  type Project,
  type SendChatMessageBody,
  gitRemoteInfo,
  repoFromGitRemote,
} from "@zibby/contracts";
import { parsePrUrl } from "../git-host/git-host-url";
import { CompaniesStorageService } from "../companies/companies.storage.service";
import { ProjectLocalService } from "../projects/project-local.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { resolveSkills } from "../skills/resolve-skills";
import { SkillsStorageService } from "../skills/skills.storage.service";
import { TeamsStorageService } from "../teams/teams.storage.service";
import { type ChatTurnTags } from "./chat-turn-config";

/** Resolves a message's `/skill`, `#project`, `#company` and `#team` tags. */
export class ChatTurnTagResolver {
  constructor(
    private readonly skills: SkillsStorageService,
    private readonly projects: ProjectsStorageService,
    private readonly companies: CompaniesStorageService,
    private readonly teams: TeamsStorageService,
    private readonly projectLocal: ProjectLocalService | undefined,
  ) {}

  /** The turn's project: the `#project` tag, else the project whose `gitRemote` is the
   *  repo of the GitHub URL the chat is about. Its path is THIS machine's checkout. */
  private async resolveTurnProject(
    project: Project | undefined,
    about: ChatAbout | undefined,
  ): Promise<ChatTurnTags["project"]> {
    const aboutRepo = /github\.com\/([^/]+\/[^/]+)/i.exec(about?.href ?? "")?.[1]?.toLowerCase();
    // A GitLab MR url names host + full path; match it against the projects' remotes.
    const aboutMr = parsePrUrl(about?.href ?? "");
    const gitlabMr = aboutMr?.kind === "gitlab" ? aboutMr : undefined;
    const matchesRemote = (p: Project): boolean => {
      if (gitlabMr) {
        const remote = gitRemoteInfo(p.gitRemote);
        return (
          remote?.host === gitlabMr.host &&
          remote.path.toLowerCase() === gitlabMr.repo.toLowerCase()
        );
      }
      return repoFromGitRemote(p.gitRemote) === aboutRepo;
    };
    const target =
      project ??
      (aboutRepo || gitlabMr ? (await this.projects.list()).find(matchesRemote) : undefined);
    if (!target) return undefined;
    const local = await this.projectLocal?.resolve(target).catch(() => undefined);
    const dir = local?.resolvedPath ?? target.path;
    return { id: target.id, name: target.name, ...(dir ? { path: dir } : {}) };
  }

  /** Resolve a body's `/skill`, `#project`, `#company`, `#team` tags (unknown id throws). */
  async resolveTurnTags(
    body: SendChatMessageBody,
  ): Promise<{ tags: ChatTurnTags; teamId: string | undefined }> {
    const [skills, project, company] = await Promise.all([
      resolveSkills(this.skills, body.skillIds),
      body.projectId ? this.projects.get(body.projectId) : undefined,
      body.companyId ? this.companies.get(body.companyId) : undefined,
      body.teamId ? this.teams.get(body.teamId) : undefined,
    ]);
    const turnProject = await this.resolveTurnProject(project, body.about);
    const tags: ChatTurnTags = {
      ...(skills.length
        ? { skills: skills.map((s) => ({ name: s.name, instructions: s.body })) }
        : {}),
      ...(turnProject ? { project: turnProject } : {}),
      ...(company ? { company: { id: company.id, name: company.name } } : {}),
      ...(body.about ? { about: body.about } : {}),
      ...(body.model ? { model: body.model } : {}),
    };
    // A tagged project scopes the KB to its own team unless a team is tagged explicitly.
    return { tags, teamId: body.teamId ?? project?.teamId };
  }
}
