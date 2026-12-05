import { randomUUID } from "node:crypto";
import { externalSkillPrompt } from "../external-skills/skill-repo";
import { type ChildProcess, spawn } from "node:child_process";
import { agentBaseEnv } from "../shared/agent-env";
import { resolveVaultDir } from "../shared/data-dir";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from "@nestjs/common";
import {
  type Agent,
  type AiEngine,
  type Attachment,
  type ChatAbout,
  ChatAboutRefSchema,
  type ChatMentionTarget,
  type ChatMessage,
  type ChatModel,
  ChatModelSchema,
  type ChatToolEvent,
  type Project,
  type SendChatMessageBody,
  type SendChatMessageResult,
  type TaskTarget,
  gitRemoteInfo,
  repoFromGitRemote,
} from "@zibby/contracts";
import { parsePrUrl } from "../git-host/git-host-url";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { assertOpencodeReady, opencodeBin, resolveRunEngine } from "../runner/ai-engine";
import { CompaniesStorageService } from "../companies/companies.storage.service";
import { resolveClaudeLocations } from "../inventory/claude-locations";
import { chatBrowserMcpServer } from "../browser-live/browser-live";
import { type OperatorMcpServer, readOperatorMcpServers } from "../inventory/operator-mcp-servers";
import { KbMcpAuthService } from "../kb/kb-mcp-auth.service";
import { AutopilotService } from "../autopilot/autopilot.service";
import { ProjectLocalService } from "../projects/project-local.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { SkillsStorageService } from "../skills/skills.storage.service";
import { collisionResistantId, ensureDir } from "../shared/file-storage";
import { SystemConfigStore } from "../system/system-config.store";
import { TeamsStorageService } from "../teams/teams.storage.service";
import { AttachmentStorageService } from "../tasks/attachment-storage.service";
import { buildAboutPromptSection } from "./chat-about-prompt";
import { buildAttachmentPromptSection } from "./chat-attachment-prompt";
import { ChatEventsService } from "./chat-events.service";
import { CHAT_APPROVAL_WAIT_MS, ChatGateService } from "./chat-gate.service";
import { ChatMcpAuthService } from "./chat-mcp-auth.service";
import { buildAgentChatPrompt, chatAgentReadTools } from "./chat-agent-prompt";
import { buildChatPrompt } from "./chat-persona";
import {
  OPENCODE_CHAT_EXCLUDED_SERVERS,
  OPENCODE_CHAT_NOTE,
  OPENCODE_CHAT_REMOTE_SERVERS,
  buildOpencodeChatConfig,
  opencodeChatArgs,
  opencodeChatEnv,
  parseOpencodeChatLine,
} from "./chat-opencode";
import { type ChatStreamEvent, parseChatStreamLine } from "./chat-stream-parser";
import { type ChatTurnProfile, DEFAULT_TURN_PROFILE } from "./chat-turn-profile";
import {
  type OpencodeEventServer,
  startOpencodeEventServer,
  sweepOrphanEventServers,
} from "./opencode-event-stream";
import { type ChatCreateTaskMeta, ChatToolResultRegistry } from "./chat-tool-result.registry";
import { describeTarget } from "./chat-tools.service";
import { CHAT_DIR, ChatTranscriptStore } from "./chat-transcript.store";

/** How to spawn a non-default (opencode) turn; absent = `claude` with the API's env. */
export interface ChatSpawnOptions {
  command: string;
  env: NodeJS.ProcessEnv;
}

/** Minimal shape of the spawned `claude` process — the test seam overrides this. */
export interface ClaudeProcess {
  /** Set for a real (detached) child — its pid is also its process group id. */
  pid?: number;
  stdout: NodeJS.ReadableStream | null;
  on(event: "close", cb: (code: number | null) => void): void;
  on(event: "error", cb: (err: Error) => void): void;
  kill(signal?: NodeJS.Signals): boolean;
}

/** TODO 13 — the resolved `#project` / `#company` / `/skill` tags of one turn. */
export interface ChatTurnTags {
  skill?: { name: string; instructions: string };
  project?: { id: string; name: string; path?: string };
  company?: { id: string; name: string };
  /** todo-29 — the thing the chat was opened about (full descriptor incl. `details`). */
  about?: ChatAbout;
  /** todo-30 — the model the operator picked for this turn. */
  model?: ChatModel;
}

/** Hard ceiling on one turn; a stuck `claude` is killed and the turn ends in error. */
const TURN_TIMEOUT_MS = 120_000;
/** Hard ceiling of one turn however many approval cards re-arm its timer (review #8). */
export const TURN_MAX_MS = 20 * 60_000;

/** Grace after SIGTERM before a killed turn's process group gets SIGKILL. */
const KILL_GRACE_MS = 3_000;

/** The per-turn secret configs `writeSecretFile` spills (`<prefix>_<ms>_<hex>.json`). */
const TURN_SECRET_FILE = /^(mcp-config|opencode-chat)_\d+_[0-9a-f]+\.json$/;

/**
 * Kill a turn's process: SIGTERM to its whole process group (a real child is spawned
 * detached, so grandchildren — opencode's `claude`, Claude's MCP stdio servers, a Bash
 * command — go too), SIGKILL after {@link KILL_GRACE_MS}. Nothing may outlive a turn
 * holding its bearer tokens. Mirrors `RunnerCore`'s group kill + shutdown escalation.
 */
export function killTurnProcess(proc: ClaudeProcess): void {
  const signal = (sig: NodeJS.Signals): void => {
    try {
      if (!proc.pid) throw new Error("no pid");
      process.kill(-proc.pid, sig);
    } catch {
      try {
        proc.kill(sig);
      } catch {
        // already gone
      }
    }
  };
  signal("SIGTERM");
  setTimeout(() => signal("SIGKILL"), KILL_GRACE_MS).unref?.();
}

/** Built-in CLI tools a chat turn must never see (see `--disallowedTools` in buildArgs). */
export const CHAT_HIDDEN_BUILTIN_TOOLS = [
  "Agent",
  "Task",
  "Read",
  "Glob",
  "Grep",
  "Edit",
  "Write",
  "NotebookEdit",
  "LSP",
  "WebFetch",
  "WebSearch",
  "Skill",
  "Workflow",
  "TodoWrite",
  "ListAgents",
  "SendMessage",
  "TaskStop",
  "Monitor",
  "ScheduleWakeup",
  "CronCreate",
  "CronDelete",
  "CronList",
  "RemoteTrigger",
  "PushNotification",
  "EnterWorktree",
  "ExitWorktree",
  "EnterPlanMode",
  "ExitPlanMode",
  "ReportFindings",
  "ShareOnboardingGuide",
  "PublishPlugin",
  "DesignSync",
  "ListMcpResourcesTool",
  "ReadMcpResourceTool",
  "ReadMcpResourceDirTool",
].join(",");

/** {@link CHAT_HIDDEN_BUILTIN_TOOLS} minus the read-only tools an `@agent` turn keeps. */
function hiddenBuiltinTools(keep: readonly string[]): string {
  return CHAT_HIDDEN_BUILTIN_TOOLS.split(",")
    .filter((t) => !keep.includes(t))
    .join(",");
}

/**
 * A30 — the Claude chat turn loads the operator's user-level setup (`--setting-sources
 * user`: claude.ai connectors, user MCP servers, enabled plugins' MCP servers) but none
 * of the context it would inject into the butler: `disableAllHooks` stops every hook
 * (SessionStart "You have superpowers", tool-usage hooks, hook-registered tools), and
 * these env flags stop `~/.claude/CLAUDE.md` / project CLAUDE.md files and the per-cwd
 * auto-memory (`~/.claude/projects/<cwd>/memory/MEMORY.md`). Verified on claude 2.1.322.
 */
export const CHAT_CLAUDE_SETTINGS = JSON.stringify({ disableAllHooks: true });
export const CHAT_CLAUDE_ENV = {
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
} as const;

/**
 * The operator's claude.ai Slack connector (loaded from the login via user settings,
 * A30), read + draft only — pre-approved. Under `--permission-mode auto` the tools off
 * this list (send, schedule, canvas/list edits) are no longer hard-denied: the CLI's
 * classifier decides them.
 */
export const CHAT_SLACK_TOOLS = [
  "slack_read_channel",
  "slack_read_thread",
  "slack_read_user_profile",
  "slack_read_canvas",
  "slack_read_file",
  "slack_read_list",
  "slack_search_public",
  "slack_search_public_and_private",
  "slack_search_users",
  "slack_search_channels",
  "slack_list_user_channels",
  "slack_list_channel_members",
  "slack_get_reactions",
  "slack_send_message_draft",
].map((name) => `mcp__claude_ai_Slack__${name}`);

/** D-020 — the only kinds a chat `@mention` may carry (mirrors `ChatMentionTargetSchema`);
 *  narrows the legacy, broader `SendChatMessageBody.target` before folding it into
 *  `mentions`, which the contract types strictly. */
function isChatMentionTarget(target: TaskTarget): target is ChatMentionTarget {
  return target.kind === "agent" || target.kind === "workflow" || target.kind === "department";
}

/**
 * Merge a newly emitted {@link ChatToolEvent} into the turn's accumulated (and
 * eventually persisted) list. When the event carries a `callId` that matches an
 * existing entry, it REPLACES that entry in place — this is how a `create_task`
 * two-phase dispatch (`started` → `ok`) collapses to a single persisted event
 * instead of leaving both the started and the finished announcement in the
 * transcript. An event without a matching `callId` (no correlation, or the
 * first sighting of one) is appended. Exported for direct unit testing.
 */
export function mergeToolEvent(events: ChatToolEvent[], event: ChatToolEvent): ChatToolEvent[] {
  if (event.callId) {
    const index = events.findIndex((existing) => existing.callId === event.callId);
    if (index !== -1) {
      const next = events.slice();
      next[index] = event;
      return next;
    }
  }
  return [...events, event];
}

/**
 * The conversational engine. One operator message = one streaming `claude` CLI
 * turn (spec §4.1): `claude -p <msg> --resume <sid> --setting-sources user
 * --settings {"disableAllHooks":true} --append-system-prompt <persona>
 * --output-format stream-json --include-partial-messages --model sonnet`. Token deltas
 * are forwarded live over {@link ChatEventsService}; the finished turn is appended to
 * the JSONL transcript; the threaded session id is persisted for `--resume` on the next
 * turn.
 *
 * A30 (supersedes the old `--setting-sources ""` isolation, which on CLI 2.1.322 also
 * drops every claude.ai connector): the turn loads the operator's USER settings — so
 * connectors, user MCP servers and plugins' MCP servers are there, exactly as in the
 * terminal — with hooks, CLAUDE.md files and auto-memory switched off (see
 * {@link CHAT_CLAUDE_SETTINGS} / {@link CHAT_CLAUDE_ENV}), so nothing foreign ("You have
 * superpowers", the operator's tool-usage rules) reaches the butler. Project/local
 * settings are still not loaded.
 *
 * Spawning is isolated behind {@link createProcess} so unit tests drive the full
 * turn (parse → emit → persist) with canned CLI lines and never touch a process.
 */
@Injectable()
export class ChatSessionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ChatSessionService.name);
  /** Turn processes still running — reaped on shutdown (they are detached). */
  private readonly live = new Set<ClaudeProcess>();
  /** Per-turn `opencode serve` processes (they hold the turn's bearer tokens too). */
  private readonly liveEventServers = new Set<OpencodeEventServer>();
  protected readonly model = process.env.ZIBBY_CHAT_MODEL ?? "sonnet";

  constructor(
    private readonly store: ChatTranscriptStore,
    private readonly events: ChatEventsService,
    private readonly systemConfig: SystemConfigStore,
    private readonly toolResults: ChatToolResultRegistry,
    private readonly mcpAuth: ChatMcpAuthService,
    @Inject(CHAT_DIR) private readonly chatDir: string,
    // Task 8: the KB auth service's CHAT token (never the run token — see
    // `kbMcpUrl`/`toolArgs`'s docblocks) for the `zibby-kb` MCP server this
    // service also mounts.
    private readonly kbMcpAuth: KbMcpAuthService,
    // D-020: resolves a turn's `attachmentSetId` into its metadata (for the
    // persisted `ChatMessage.attachments`) and reads the files themselves off
    // disk (for the prompt's inline text section) — the same store the task
    // composer's upload already writes to (no second upload path).
    private readonly attachmentStorage: AttachmentStorageService,
    // TODO 13: resolve the `/skill`, `#project` and `#company` tags of a turn.
    private readonly skills: SkillsStorageService,
    private readonly projects: ProjectsStorageService,
    private readonly companies: CompaniesStorageService,
    // Resolves a `#team` tag so an unknown teamId 404s like the other tags.
    private readonly teams: TeamsStorageService,
    // An `@agent` mention runs that agent inline in the chat (see `buildArgs`).
    private readonly agents: AgentsStorageService,
    // The turn runs inside the project's local checkout (path or `<cloneRoot>/<id>`).
    private readonly projectLocal?: ProjectLocalService,
    @Optional() private readonly autopilot?: AutopilotService,
    // Inline approvals: rejects the turn's pending chat approvals when it ends.
    @Optional() private readonly chatGate?: ChatGateService,
  ) {}

  /** Remove per-turn secret configs a crash left behind. Only files older than any live
   *  turn could be, so a second API on the same chat dir keeps its in-flight configs.
   *  Also kills the per-turn `opencode serve`s a crashed API orphaned (pid files). */
  async onModuleInit(): Promise<void> {
    await sweepOrphanEventServers(this.chatDir);
    const cutoff = Date.now() - TURN_TIMEOUT_MS - KILL_GRACE_MS;
    const names = await fs.readdir(this.chatDir).catch(() => [] as string[]);
    for (const name of names.filter((n) => TURN_SECRET_FILE.test(n))) {
      const file = path.join(this.chatDir, name);
      const stat = await fs.stat(file).catch(() => undefined);
      if (stat && stat.mtimeMs < cutoff) await fs.rm(file, { force: true }).catch(() => undefined);
    }
  }

  onModuleDestroy(): void {
    for (const proc of this.live) killTurnProcess(proc);
    for (const server of this.liveEventServers) server.close();
  }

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

  /**
   * Append the operator's turn and kick off the streaming assistant response. Returns
   * immediately with `{ conversationId, turnId }`; tokens arrive on the SSE stream.
   *
   * D-020: `body.mentions` (0–8 units) is the normalised form of "who the operator
   * addressed"; the legacy single `body.target` (Fáze 14.2) is folded into it here —
   * `mentions ?? (target ? [target] : [])` — so every downstream reader (the registry,
   * `create_task`'s routing rule, the persisted transcript) only ever has to look at
   * ONE list. Both the mentions and any `body.attachmentSetId` are held in the
   * tool-result registry BEFORE the turn starts, so `create_task` can read them, and
   * the prompt built in `buildArgs` can tell the model who was addressed and what was
   * attached.
   */
  async sendMessage(
    body: SendChatMessageBody,
    now: Date = new Date(),
    profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
  ): Promise<SendChatMessageResult> {
    // TODO 13: resolve every tag BEFORE anything is written — an unknown id must fail
    // the request (404 in ChatController) without minting a conversation or leaving an
    // orphan user turn.
    const [skill, project, company] = await Promise.all([
      body.skillId ? this.skills.get(body.skillId) : undefined,
      body.projectId ? this.projects.get(body.projectId) : undefined,
      body.companyId ? this.companies.get(body.companyId) : undefined,
      body.teamId ? this.teams.get(body.teamId) : undefined,
    ]);
    const turnProject = await this.resolveTurnProject(project, body.about);
    const tags: ChatTurnTags = {
      ...(skill
        ? {
            skill: {
              name: skill.name ?? skill.id,
              instructions: skill.source
                ? externalSkillPrompt(skill, this.skills.externalFolder(skill.id))
                : skill.instructions,
            },
          }
        : {}),
      ...(turnProject ? { project: turnProject } : {}),
      ...(company ? { company: { id: company.id, name: company.name } } : {}),
      ...(body.about ? { about: body.about } : {}),
      ...(body.model ? { model: body.model } : {}),
    };
    // A tagged project scopes the KB to its own team unless a team is tagged explicitly.
    const teamId = body.teamId ?? project?.teamId;
    const conversationId = await this.store.ensureConversation(body.conversationId, now);
    const mentions: ChatMentionTarget[] =
      body.mentions ?? (body.target && isChatMentionTarget(body.target) ? [body.target] : []);
    if (mentions.length > 0) {
      this.toolResults.setMentions(conversationId, mentions);
      // Kept for the single-mention case: every existing reader of the (older,
      // singular) explicit target keeps working unchanged.
      if (mentions.length === 1 && mentions[0]) {
        this.toolResults.setExplicitTarget(conversationId, mentions[0]);
      }
    }
    let attachments: Attachment[] = [];
    if (body.attachmentSetId) {
      this.toolResults.setAttachmentSetId(conversationId, body.attachmentSetId);
      attachments = await this.attachmentStorage.list(body.attachmentSetId).catch(() => []);
    }
    const userMessage: ChatMessage = {
      id: collisionResistantId("msg"),
      role: "user",
      text: body.text,
      at: now.toISOString(),
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(body.about ? { about: ChatAboutRefSchema.parse(body.about) } : {}),
      ...(attachments.length > 0 ? { attachments, attachmentSetId: body.attachmentSetId } : {}),
    };
    await this.store.appendMessage(conversationId, userMessage);

    const turnId = collisionResistantId("turn");
    // Fire-and-forget: the turn streams over SSE and persists itself. Failures are
    // surfaced as an `error` turn event and logged, never thrown at the caller.
    // `now` is passed explicitly as `undefined` so `runTurn` keeps minting its OWN
    // fresh timestamp (unchanged behaviour) while `body.teamId` threads through as
    // the turn's KB scope tag — Task 8, mirrors how `conversationId` already threads.
    void this.runTurn(conversationId, turnId, body.text, undefined, teamId, tags, profile).catch(
      (error) => {
        this.logger.error(`chat turn ${turnId} failed: ${String(error)}`);
        this.events.emit({ conversationId, turnId, type: "error", message: "Něco se pokazilo." });
      },
    );

    return { conversationId, turnId };
  }

  /** Build the verified CLI argument vector for one turn. Exposed for the args test.
   * Async since {@link toolArgs} spills the `--mcp-config` (now secret-bearing —
   * see its docblock) to a file before returning the path. */
  async buildArgs(
    text: string,
    sessionId: string | null,
    conversationId: string,
    teamId?: string,
    tags?: ChatTurnTags,
    profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
  ): Promise<string[]> {
    const agent = await this.turnAgent(conversationId);
    const prompt = await this.buildPrompt(conversationId, agent, tags);
    const interactive = profile === "interactive";
    const args = [
      "-p",
      text,
      // A30: the operator's user setup (connectors, MCP servers, plugins) minus hooks;
      // CLAUDE.md + auto-memory are off via CHAT_CLAUDE_ENV (see createProcess).
      "--setting-sources",
      // Interactive = terminal parity: user hooks and project commands/CLAUDE.md load.
      interactive ? "user,project,local" : "user",
      ...(interactive ? [] : ["--settings", CHAT_CLAUDE_SETTINGS]),
      // Hide the built-in tools (Bash/Write/Edit/…). ZIBBY chat is a conversational
      // butler, not a coding agent: its only way to ACT is the `zibby` MCP tools
      // (create_task delegates real work to the workflow). Without this the model
      // tries to build things itself with Bash/Write instead of dispatching a task.
      // A denylist, not `--tools ""`: a `--tools` value also dropped the claude.ai
      // connectors (verified 2026-10-26, not re-checked under A30), which the Slack
      // allowlist below needs. Read-only built-ins (Read/Glob/Grep) run
      // without a permission prompt, so they MUST stay on this list; everything else
      // is left to the `auto` permission classifier.
      // Interactive: no builtin denylist (the terminal has Bash/Write/Edit); an `@agent`
      // turn still never spawns a task.
      ...(interactive && !agent
        ? []
        : [
            "--disallowedTools",
            // Inline delegation, not a run: an `@agent` turn may read, but never spawn a task.
            interactive
              ? "mcp__zibby__create_task"
              : agent
                ? `${hiddenBuiltinTools(chatAgentReadTools(agent))},mcp__zibby__create_task`
                : CHAT_HIDDEN_BUILTIN_TOOLS,
          ]),
      // Persona (tone) is operator-selectable and read live from SystemConfig; the
      // answer/ask/act governor inside is constant across personas.
      "--append-system-prompt",
      prompt,
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--verbose",
      "--model",
      this.effectiveModel(tags, agent?.model),
      // Operator's call (2026-11-05): `auto`, not `dontAsk` — the chat is a window onto
      // the operator's terminal and may use every claude.ai connector (Jira, …). The CLI's
      // classifier decides off-list calls, so connector WRITES (Slack send, Jira
      // create/transition) are no longer hard-denied; `--disallowedTools` still is.
      "--permission-mode",
      interactive ? "bypassPermissions" : "auto",
    ];
    if (sessionId) args.push("--resume", sessionId);
    args.push(...(await this.toolArgs(conversationId, teamId)));
    return args;
  }

  /**
   * A single `@agent` mention hands the turn to that agent: its own instructions
   * replace the persona/governor, it answers in the chat, and `create_task` is off.
   * A vanished agent falls back to the normal ZIBBY turn.
   */
  private async turnAgent(conversationId: string): Promise<Agent | undefined> {
    const mentions = this.toolResults.getMentions(conversationId);
    const mentioned =
      mentions.length === 1 && mentions[0]?.kind === "agent" ? mentions[0] : undefined;
    return mentioned ? await this.agents.get(mentioned.id).catch(() => undefined) : undefined;
  }

  /** The turn's system prompt (persona or `@agent`, mentions, tags, about, attachments, skill). */
  private async buildPrompt(
    conversationId: string,
    agent: Agent | undefined,
    tags?: ChatTurnTags,
  ): Promise<string> {
    const mentions = this.toolResults.getMentions(conversationId);
    const persona = agent
      ? buildAgentChatPrompt(agent)
      : buildChatPrompt(this.systemConfig.current().chatPersona);
    // D-020: when the operator @mentioned one or more units, tell the model plainly —
    // it still decides WHETHER to call `create_task` (rule 3 of the governor), but if
    // it does, routing is already decided (mentions skip the classifier server-side).
    // With a SINGLE mention it's exactly the Fáze 14.2 line; with several the model is
    // told it must pass `mention` (`create_task`'s optional arg) naming which one.
    const mentionLine = agent
      ? undefined
      : mentions.length === 1 && mentions[0]
        ? `Operátor v této zprávě výslovně oslovil ${describeTarget(mentions[0])} (@mention). ` +
          "Pokud zavoláš create_task, tato volba už má přednost před klasifikací — nemusíš " +
          "znovu vybírat cíl."
        : mentions.length > 1
          ? `Operátor v této zprávě výslovně oslovil více jednotek: ${mentions
              .map((m) => `${describeTarget(m)} (id: ${"id" in m ? m.id : m.kind})`)
              .join(", ")}. Pokud zavoláš create_task pro některou z nich, MUSÍŠ zadat ` +
            "argument mention s jejím id — bez něj nebo s jiným id volání skončí chybou. " +
            "Můžeš create_task zavolat i vícekrát, jednou pro každou oslovenou jednotku."
          : undefined;

    const attachmentSetId = this.toolResults.getAttachmentSetId(conversationId);
    const attachments = attachmentSetId
      ? await this.attachmentStorage.list(attachmentSetId).catch(() => [])
      : [];
    const attachmentSection =
      attachments.length > 0 && attachmentSetId
        ? await buildAttachmentPromptSection(
            attachments,
            this.attachmentStorage.dir(attachmentSetId),
          )
        : undefined;

    const scopeParts = [
      tags?.company ? `firmu "${tags.company.name}" (id: ${tags.company.id})` : undefined,
      tags?.project
        ? `projekt "${tags.project.name}" (id: ${tags.project.id}${tags.project.path ? `, cesta: ${tags.project.path}` : ""})`
        : undefined,
    ].filter(Boolean);
    const scopeLine =
      scopeParts.length > 0
        ? `Operátor tuto zprávu vztáhl k: ${scopeParts.join(", ")} (#tag). Odpovídej v jeho kontextu; ` +
          "pokud zavoláš create_task pro projekt, předej jeho cestu v argumentu paths."
        : undefined;
    const skillSection = tags?.skill
      ? `Operátor pro tuto zprávu vybral skill "${tags.skill.name}" (/skill). Řiď se jeho instrukcemi — ` +
        `doplňují pravidla výše, nikdy je nenahrazují:\n\n${tags.skill.instructions}`
      : undefined;
    return [
      persona,
      mentionLine,
      scopeLine,
      tags?.about ? buildAboutPromptSection(tags.about) : undefined,
      attachmentSection,
      skillSection,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  /** The base URL the spawned `claude` reaches the in-process MCP server at, scoped to
   * this conversation so the (stateless, one-request-per-call) MCP controller can queue
   * `create_task` results and read the explicit target for the right conversation. */
  protected mcpBaseUrl(conversationId: string): string {
    const base = process.env.ZIBBY_API_BASE ?? `http://localhost:${process.env.PORT ?? 3333}`;
    return `${base}/api/chat/mcp?conversationId=${encodeURIComponent(conversationId)}`;
  }

  /** The inline-approval gate the opencode chat plugin POSTs to (and polls under). */
  protected gateUrl(conversationId: string): string {
    const base = process.env.ZIBBY_API_BASE ?? `http://localhost:${process.env.PORT ?? 3333}`;
    return `${base}/api/chat/gate?conversationId=${encodeURIComponent(conversationId)}`;
  }

  /** The base URL the spawned `claude` reaches the `zibby-kb` MCP server at
   * (Task 8) — mirrors {@link mcpBaseUrl}'s shape. `teamId` (the operator's
   * `@`-mention tag for this turn) rides as the `?teamId=` query param, exactly
   * like `conversationId` does above, and is OMITTED entirely when the turn
   * carries no tag — `KbMcpController` reads its absence as "no ceiling", not
   * as an empty-string team id. */
  protected kbMcpUrl(teamId?: string): string {
    const base = process.env.ZIBBY_API_BASE ?? `http://localhost:${process.env.PORT ?? 3333}`;
    const query = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
    return `${base}/api/kb/mcp${query}`;
  }

  /**
   * MCP tool wiring (`--mcp-config` + `--allowedTools`): point the turn at the
   * in-process HTTP MCP server (server id `zibby`), carrying the per-boot bearer
   * token (see {@link ChatMcpAuthService}) the new {@link ChatMcpAuthGuard} requires,
   * and allow its six tools. The CLI round-trips tool-use against this under the
   * verified chat spawn config.
   *
   * Task 8 adds a SECOND server entry, `zibby-kb` — the load-bearing part of that
   * task: without it, `KbScopeService.rootsForChat` is unreachable dead code and a
   * chat turn can never read any team's knowledge base, no matter how the KB
   * endpoint itself is guarded/scoped. It carries the KB auth service's **chat**
   * token (`KbMcpAuthService.chatBearerToken`) — never the run token, and never
   * `ChatMcpAuthService.bearerToken` (that's the unrelated `zibby` server's own
   * guard). The token is what `KbMcpAuthGuard` uses to decide the caller path
   * (`req.kbCaller`), NOT the presence of `X-Zibby-Run-Id` — see
   * `KbMcpAuthService`'s and `KbMcpController`'s class docs for the full
   * rationale and the four-row truth table this depends on.
   *
   * The token must never land on argv (`ps`-visible to any local user — the exact
   * bug class T5c/`68de5655` fixed for the runner's `--mcp-config`, which this
   * service's inline-JSON shape had NOT yet picked up). So the whole config —
   * including BOTH servers' `Authorization: Bearer …` headers — is spilled to a
   * `0600` file under the chat dir (`resolveChatDir()`, gitignored) and passed as
   * `--mcp-config <path>`; only the file PATH goes on argv. A fresh, collision-safe
   * filename per call (mirrors the runner's `buildMcpConfigArgs`, minus a shared
   * per-run sandbox dir chat doesn't have). {@link runTurn} deletes it on every exit
   * path of the turn, and {@link onModuleInit} sweeps any a crash left. Since A30 it
   * holds ZibbyOS's own servers only: the operator's servers load natively from user
   * settings, so their secrets are never copied into this file.
   *
   * `--allowedTools` widens to cover both servers (`mcp__zibby__*,mcp__zibby-kb__*`).
   * Per commit `eb525567`, this list is a PROMPTING hint, not a toolset filter — a
   * tool left off it still exists and still executes — so what actually makes the
   * KB tools reachable at all is the `mcpServers` entry above, not this list.
   * (Under the former `dontAsk` an off-list claude.ai connector tool was denied;
   * since 2026-11-05 the chat runs `auto`, so off-list connector tools reach the
   * classifier instead — that is how the chat gets Jira & co.)
   *
   * {@link CHAT_SLACK_TOOLS} adds the operator's claude.ai Slack connector, which the
   * CLI loads from the operator's login + user settings (not from `mcpServers`), read +
   * draft only.
   */
  protected async toolArgs(conversationId: string, teamId?: string): Promise<string[]> {
    const config = {
      mcpServers: {
        ...this.mcpServers(conversationId, teamId),
        // Headless browser the side panel mirrors live (todo 63); Claude engine only for now.
        "zibby-browser": chatBrowserMcpServer(this.chatDir),
      },
    };
    const file = await this.writeSecretFile("mcp-config", config);
    return [
      "--mcp-config",
      file,
      "--allowedTools",
      // Bash runs without a prompt (operator's call: chat gets the same shell as `cla`).
      [
        "Bash",
        "mcp__zibby__*",
        "mcp__zibby-kb__*",
        ...CHAT_SLACK_TOOLS,
        "mcp__zibby-browser__*",
      ].join(","),
    ];
  }

  /**
   * ZibbyOS's own `zibby` / `zibby-kb` servers (both engines). Both bearer tokens ride in
   * here, so it only ever goes to a 0600 file.
   */
  private mcpServers(
    conversationId: string,
    teamId?: string,
  ): Record<string, Record<string, unknown>> {
    return {
      zibby: {
        type: "http",
        url: this.mcpBaseUrl(conversationId),
        headers: { Authorization: `Bearer ${this.mcpAuth.bearerToken}` },
      },
      "zibby-kb": {
        type: "http",
        url: this.kbMcpUrl(teamId),
        headers: { Authorization: `Bearer ${this.kbMcpAuth.chatBearerToken}` },
      },
    };
  }

  /** Spill a secret-bearing JSON config to a fresh 0600 file under the chat dir. */
  private async writeSecretFile(prefix: string, content: unknown): Promise<string> {
    await ensureDir(this.chatDir);
    const file = path.join(this.chatDir, `${collisionResistantId(prefix)}.json`);
    await fs.writeFile(file, JSON.stringify(content), { mode: 0o600 });
    return file;
  }

  /**
   * A24 — one opencode chat turn: the chat prompt (plus {@link OPENCODE_CHAT_NOTE}) as the
   * config's `zibby` agent, the turn's MCP servers ({@link opencodeTurnServers}), the
   * fail-closed permissions + fail-fast chat gate plugin (A33), `--session` resume. The
   * config holds bearer tokens and operator secrets, so it is a 0600 file the caller
   * deletes when the turn ends.
   */
  async buildOpencodeTurn(
    text: string,
    sessionId: string | null,
    conversationId: string,
    model: string,
    teamId?: string,
    tags?: ChatTurnTags,
    profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
  ): Promise<{ args: string[]; env: NodeJS.ProcessEnv; configFile: string; serverIds: string[] }> {
    const agent = await this.turnAgent(conversationId);
    const prompt = await this.buildPrompt(conversationId, agent, tags);
    const cwd = tags?.project?.path ?? process.cwd();
    const servers = await this.opencodeTurnServers(conversationId, cwd, teamId);
    // Inline delegation, not a run: an `@agent` turn never spawns a task (as on Claude).
    // Denied by the config AND by the chat gate plugin (defence in depth).
    const denyTools = agent ? ["zibby_create_task"] : [];
    const { config, serverIds } = buildOpencodeChatConfig(
      `${prompt}\n\n${OPENCODE_CHAT_NOTE}`,
      servers,
      denyTools,
      profile,
    );
    const configFile = await this.writeSecretFile("opencode-chat", config);
    return {
      args: opencodeChatArgs(model, sessionId, text),
      env: opencodeChatEnv(
        configFile,
        cwd,
        serverIds,
        denyTools,
        {
          url: this.gateUrl(conversationId),
          token: this.mcpAuth.bearerToken,
          deadlineS: (CHAT_APPROVAL_WAIT_MS + 30_000) / 1000,
        },
        profile,
      ),
      configFile,
      serverIds,
    };
  }

  /**
   * A33 — the MCP servers an opencode chat turn mounts, later entries winning a name:
   * the OAuth remotes ({@link OPENCODE_CHAT_REMOTE_SERVERS}), the operator's own Claude
   * Code servers (user scope + enabled plugins, minus the ones disabled for `cwd` and
   * {@link OPENCODE_CHAT_EXCLUDED_SERVERS}), then ZibbyOS's own `zibby` / `zibby-kb`,
   * which nothing may shadow. The chat gate plugin judges the operator's calls (reads
   * run, writes are refused with "delegate via create_task").
   */
  private async opencodeTurnServers(
    conversationId: string,
    cwd: string,
    teamId?: string,
  ): Promise<Record<string, Record<string, unknown>>> {
    const operator = await this.operatorMcpServers(cwd).catch((): OperatorMcpServer[] => []);
    return {
      ...OPENCODE_CHAT_REMOTE_SERVERS,
      ...Object.fromEntries(
        operator
          .filter((s) => !OPENCODE_CHAT_EXCLUDED_SERVERS.has(s.id))
          .map((s) => [s.id, s.config]),
      ),
      ...this.mcpServers(conversationId, teamId),
    };
  }

  /** The operator's own MCP servers for `cwd` (A23 reader); overridden in tests. */
  protected operatorMcpServers(cwd: string): Promise<OperatorMcpServer[]> {
    return readOperatorMcpServers(resolveClaudeLocations(), cwd);
  }

  /** The turn's own `opencode serve` for live text deltas (null = none); overridden in tests. */
  protected startEventServer(
    env: NodeJS.ProcessEnv,
    cwd: string | undefined,
  ): Promise<OpencodeEventServer | null> {
    return startOpencodeEventServer({ env, cwd: cwd ?? process.cwd(), pidDir: this.chatDir });
  }

  /** Env of a Claude turn. Interactive keeps CLAUDE.md + auto-memory on (terminal parity). */
  protected claudeTurnEnv(profile: ChatTurnProfile): NodeJS.ProcessEnv {
    return agentBaseEnv({
      ...(profile === "interactive" ? {} : CHAT_CLAUDE_ENV),
      // ZIBBY_VAULT: where the zibby:todo script finds `projects/<id>/TODO.md` (same vault ZibbyOS uses).
      ZIBBY_VAULT: resolveVaultDir(),
    });
  }

  /** The real spawn; overridden in tests. Isolated stdin, piped stdout/stderr. Detached
   *  (own process group) so {@link killTurnProcess} takes the grandchildren down too. */
  protected createProcess(
    args: string[],
    cwd?: string,
    opts?: ChatSpawnOptions,
    profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
  ): ClaudeProcess {
    return spawn(opts?.command ?? process.env.CLAUDE_BIN ?? "claude", args, {
      ...(cwd ? { cwd } : {}),
      detached: true,
      // opencode's stderr is never read; an unread pipe could stall it.
      stdio: ["ignore", "pipe", opts ? "ignore" : "pipe"],
      // ZIBBY_VAULT: where the zibby:todo script finds `projects/<id>/TODO.md` (same vault ZibbyOS uses).
      env: opts?.env ?? this.claudeTurnEnv(profile),
    }) as ChildProcess;
  }

  /**
   * Run one turn end-to-end: spawn, parse the stream line-by-line, emit live events,
   * then persist the assistant message + session id. Resolves when the process ends.
   *
   * Two-phase `create_task` emission (the ordering fix): the `tool_use` stream line
   * always arrives BEFORE the MCP handler has actually run the tool (the CLI emits it
   * as it decides to call the tool, not once the call returns), so an enrichment read
   * at that moment would always see an empty registry. Instead: on the `tool` stream
   * event, emit a `started` announcement immediately and remember its `callId`
   * (`tool_use`'s block id) in arrival order; separately, subscribe to the registry
   * for the conversation's `create_task` results for the duration of the turn — when
   * one is pushed (whenever the MCP handler actually finishes, which races the rest
   * of the stream), pair it with the OLDEST pending callId and emit the enriched `ok`
   * event with the same `callId`. The turn's persisted `toolEvents` collapse the pair
   * into one entry (see {@link mergeToolEvent}) rather than keeping both.
   */
  async runTurn(
    conversationId: string,
    turnId: string,
    text: string,
    now: Date = new Date(),
    // Task 8: the operator's `@`-mention team tag for this turn, threaded straight
    // through into `buildArgs` → `toolArgs` → `kbMcpUrl` — the same explicit-parameter
    // threading `conversationId` already gets, not new registry state.
    teamId?: string,
    tags?: ChatTurnTags,
    profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
  ): Promise<void> {
    const interactive = profile === "interactive";
    const clearTurnState = (): void => {
      // The @mention target(s) and any attachment set (if any) are one-shot per turn —
      // discard them now so nothing stale leaks into the conversation's next turn.
      this.toolResults.clearExplicitTarget(conversationId);
      this.toolResults.clearMentions(conversationId);
      this.toolResults.clearAttachmentSetId(conversationId);
    };
    // A24: the turn's engine = the `@agent`'s override ?? the global `aiEngine`; on
    // opencode the picked tier maps through `opencodeTierModels` (the agent's exact
    // `engineModel` wins).
    const agent = await this.turnAgent(conversationId);
    const defaultTier = ChatModelSchema.safeParse(this.model);
    const tier =
      tags?.model ?? agent?.model ?? (defaultTier.success ? defaultTier.data : undefined);
    const engine = await resolveRunEngine(
      { engine: agent?.engine, engineModel: agent?.engineModel, model: tier },
      this.systemConfig.current(),
    );
    const stored = await this.store.getSession(conversationId);
    // A session id only resumes on the engine that minted it; switching engines starts a
    // fresh session (the transcript on disk is unchanged).
    const sessionId = stored.engine === engine.engine ? stored.sessionId : null;
    if (stored.sessionId && !sessionId) {
      this.logger.log(
        `chat ${conversationId}: engine ${stored.engine} → ${engine.engine}, fresh session`,
      );
    }
    let opencodeTurn: Awaited<ReturnType<ChatSessionService["buildOpencodeTurn"]>> | undefined;
    if (engine.engine === "opencode") {
      try {
        // A7: an unusable opencode fails the turn with the reason, never falls back to Claude.
        await assertOpencodeReady(engine.model);
      } catch (error) {
        clearTurnState();
        const message = error instanceof Error ? error.message : String(error);
        this.events.emit({ conversationId, turnId, type: "error", message });
        return;
      }
      opencodeTurn = await this.buildOpencodeTurn(
        text,
        sessionId,
        conversationId,
        engine.model ?? "",
        teamId,
        tags,
        profile,
      );
    }
    const claudeArgs = opencodeTurn
      ? undefined
      : await this.buildArgs(text, sessionId, conversationId, teamId, tags, profile);
    // The turn's secret-bearing config (ZibbyOS's bearer tokens): deleted
    // once the turn ends, whatever way it ends.
    const secretFile =
      opencodeTurn?.configFile ?? claudeArgs?.[claudeArgs.indexOf("--mcp-config") + 1];
    // opencode: the turn's own `opencode serve` (same per-turn env) streams the reply's
    // text deltas live; the run attaches to it. Killed with the turn, however it ends.
    let eventServer: OpencodeEventServer | null = null;
    const cleanupTurn = (): Promise<void> => {
      if (eventServer) {
        eventServer.close();
        this.liveEventServers.delete(eventServer);
      }
      return secretFile
        ? fs.rm(secretFile, { force: true }).catch(() => undefined)
        : Promise.resolve();
    };
    // Set by the first live delta: the run's whole `text` parts then only feed `accumulated`.
    let liveStreamed = false;
    let proc: ClaudeProcess;
    try {
      // Interactive opencode runs --standalone: no per-turn server, text arrives per part.
      eventServer =
        opencodeTurn && !interactive
          ? await this.startEventServer(opencodeTurn.env, tags?.project?.path)
          : null;
      if (eventServer) {
        this.liveEventServers.add(eventServer);
        // Subscribe before the run spawns, so no early frame is missed.
        eventServer.subscribe((delta) => {
          liveStreamed = true;
          this.events.emit({ conversationId, turnId, type: "delta", text: delta });
        });
      }
      proc = opencodeTurn
        ? this.createProcess(
            eventServer
              ? opencodeChatArgs(engine.model ?? "", sessionId, text, eventServer.url)
              : opencodeTurn.args,
            tags?.project?.path,
            {
              command: opencodeBin(),
              env: eventServer
                ? { ...opencodeTurn.env, OPENCODE_SERVER_PASSWORD: eventServer.password }
                : opencodeTurn.env,
            },
            profile,
          )
        : this.createProcess(claudeArgs ?? [], tags?.project?.path, undefined, profile);
    } catch (error) {
      await cleanupTurn();
      await this.chatGate?.settleTurn(conversationId).catch(() => {});
      throw error;
    }
    const parseLine = opencodeTurn
      ? (line: string) => parseOpencodeChatLine(line, opencodeTurn.serverIds)
      : parseChatStreamLine;

    let accumulated = "";
    let capturedSession: string | null = null;
    let errored: string | null = null;
    let toolEvents: ChatToolEvent[] = [];
    // FIFO of `create_task` callIds awaiting their structured result, in the order
    // their `started` events were emitted.
    const pendingCreateTaskCallIds: string[] = [];

    /** Pair a structured create_task result with the oldest pending callId and emit
     * (+ persist-merge) the enriched `ok` event. Used both for a live push during the
     * turn and for the turn-end sweep of anything left in the fallback queue. */
    const emitCreateTaskOk = (result: ChatCreateTaskMeta): void => {
      const callId = pendingCreateTaskCallIds.shift();
      const tool: ChatToolEvent = {
        name: "create_task",
        status: "ok",
        // `!== undefined` (not truthy) — a shifted "" callId (the parser's fallback
        // for a `tool_use` block with no id) must still round-trip so `mergeToolEvent`
        // can pair it with the started entry that also carries "".
        ...(callId !== undefined ? { callId } : {}),
        summary: `Spustil jsem úkol — ${describeTarget(result.target)}.`,
        // F8d (D17): `/activity/runs` replaced `/runs` as the task archive — stop minting
        // new `/runs` links. `/runs` itself stays a redirect shim (preserving
        // `?run=`) so already-persisted transcript JSONL carrying the old href
        // still lands on the right run; this is the one live call site that used
        // to mint it, so from here on every NEW event points straight at `/activity/runs`.
        href: result.runRef ? `/activity/runs/${result.runRef}` : "/activity/runs",
        target: result.target,
        ...(result.runRef ? { runRef: result.runRef } : {}),
        taskId: result.taskId,
      };
      toolEvents = mergeToolEvent(toolEvents, tool);
      this.events.emit({ conversationId, turnId, type: "tool", tool });
    };

    const unsubscribe = this.toolResults.onCreateTaskResult(conversationId, emitCreateTaskOk);
    // `show_widget` / `publish_canvas` — the MCP handler pushes the validated widget; it becomes its
    // own tool event (unique callId, so two cards never collapse into one).
    let rearm: (ms: number) => void = () => {};
    const unsubscribeWidgets = this.toolResults.onWidget(conversationId, (widget) => {
      const tool: ChatToolEvent = {
        name: "show_widget",
        status: "ok",
        callId: `w-${randomUUID()}`,
        widget,
      };
      toolEvents = mergeToolEvent(toolEvents, tool);
      this.events.emit({ conversationId, turnId, type: "tool", tool });
      if (widget.kind === "approval") rearm(CHAT_APPROVAL_WAIT_MS + TURN_TIMEOUT_MS);
    });

    const apply = (event: ChatStreamEvent): void => {
      switch (event.type) {
        case "session":
          capturedSession = event.sessionId;
          break;
        case "delta": {
          const text = event.block && accumulated ? `\n\n${event.text}` : event.text;
          accumulated += text;
          if (!liveStreamed) this.events.emit({ conversationId, turnId, type: "delta", text });
          break;
        }
        case "tool": {
          const name = event.name.split("__").pop() ?? event.name;
          if (event.failed) {
            const tool: ChatToolEvent = { name, status: "error", callId: event.id };
            toolEvents = mergeToolEvent(toolEvents, tool);
            this.events.emit({ conversationId, turnId, type: "tool", tool });
            break;
          }
          // opencode reports a tool call only once it has finished, after the registry
          // already delivered create_task's result — that result is the event.
          if (opencodeTurn && name === "create_task") break;
          // The widget itself is the event (emitted when the handler pushes it).
          if (
            name === "show_widget" ||
            name === "propose_pr_replies" ||
            name === "publish_canvas" ||
            name === "open_url" ||
            name === "show_file" ||
            name === "open_page" ||
            name === "set_canvas_params"
          )
            break;
          const tool = this.describeToolStarted(event.name, event.id);
          if (tool.status === "started") pendingCreateTaskCallIds.push(event.id);
          toolEvents = mergeToolEvent(toolEvents, tool);
          this.events.emit({ conversationId, turnId, type: "tool", tool });
          break;
        }
        case "done":
          if (event.text) accumulated = event.text;
          break;
        case "error":
          errored = event.message;
          break;
      }
    };

    this.live.add(proc);
    await new Promise<void>((resolve) => {
      let buffer = "";
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const onTimeout = () => {
        errored = errored ?? "Odpověď trvala příliš dlouho.";
        killTurnProcess(proc);
        finish();
      };
      // Interactive turns have no inactivity timeout and no hard cap: the operator stops them.
      let timer = setTimeout(onTimeout, TURN_TIMEOUT_MS);
      timer.unref?.();
      if (interactive) clearTimeout(timer);
      // An approval card is waiting on the operator: give the turn the wait plus a fresh budget,
      // but never past TURN_MAX_MS from the turn's start (a card flood can't keep it alive).
      const hardDeadline = Date.now() + TURN_MAX_MS;
      rearm = (ms) => {
        if (settled || interactive) return;
        clearTimeout(timer);
        timer = setTimeout(onTimeout, Math.max(0, Math.min(ms, hardDeadline - Date.now())));
        timer.unref?.();
      };

      const consumeLine = (line: string): void => {
        for (const event of parseLine(line)) apply(event);
      };

      proc.stdout?.on("data", (chunk: Buffer | string) => {
        buffer += chunk.toString();
        let newlineAt = buffer.indexOf("\n");
        while (newlineAt !== -1) {
          consumeLine(buffer.slice(0, newlineAt));
          buffer = buffer.slice(newlineAt + 1);
          newlineAt = buffer.indexOf("\n");
        }
      });
      proc.on("error", (err) => {
        this.live.delete(proc);
        errored = errored ?? String(err);
        finish();
      });
      proc.on("close", (code) => {
        this.live.delete(proc);
        if (buffer.trim()) consumeLine(buffer);
        if (code && !errored && !accumulated) {
          errored = `${opencodeTurn ? "opencode" : "claude"} skončil s kódem ${code}.`;
        }
        finish();
      });
    });
    await cleanupTurn();
    // Every exit path (reply, error, timeout kill): a still-pending card can no longer release anything.
    await this.chatGate?.settleTurn(conversationId).catch(() => {});

    // The turn is over: stop reacting to live pushes, then sweep anything that was
    // queued because it arrived with no subscriber listening (e.g. it landed in the
    // gap after this turn's own subscription above but is only drained now) — each
    // leftover result is still paired with the oldest remaining pending callId. A
    // `started` create_task that never got a result (the tool errored) is left as-is.
    unsubscribe();
    unsubscribeWidgets();
    let leftover: ChatCreateTaskMeta | undefined;
    while ((leftover = this.toolResults.drainCreateTaskResult(conversationId))) {
      emitCreateTaskOk(leftover);
    }

    if (capturedSession) {
      await this.store.setSessionId(conversationId, capturedSession, now, engine.engine);
    }

    clearTurnState();

    // opencode can exit 0 with neither text nor an error event — never store an empty reply.
    if (opencodeTurn && !errored && !accumulated.trim() && toolEvents.length === 0) {
      errored = "opencode skončil bez odpovědi.";
    }
    if (errored && !accumulated) {
      this.events.emit({ conversationId, turnId, type: "error", message: errored });
      return;
    }

    // A non-enum ZIBBY_CHAT_MODEL env value still runs, but is not recorded.
    const model = ChatModelSchema.safeParse(opencodeTurn ? tier : this.effectiveModel(tags));
    const assistant: ChatMessage = {
      id: collisionResistantId("msg"),
      role: "assistant",
      text: accumulated,
      at: now.toISOString(),
      ...(model.success ? { model: model.data } : {}),
      ...(opencodeTurn ? { engine: "opencode" as AiEngine, engineModel: engine.model } : {}),
      ...(toolEvents.length > 0 ? { toolEvents } : {}),
    };
    await this.store.appendMessage(conversationId, assistant);
    this.events.emit({ conversationId, turnId, type: "done", text: accumulated });
  }

  private effectiveModel(tags?: ChatTurnTags, agentModel?: string): string {
    return tags?.model ?? agentModel ?? this.model;
  }

  /**
   * Map a raw tool name (e.g. `mcp__zibby__create_task`) to its FIRST-phase inline
   * announcement, emitted the instant the `tool_use` stream line is parsed (i.e.
   * before the tool has actually run). `create_task` gets a `started` event carrying
   * `callId` — its enrichment (`target`/`runRef`/`taskId`/deep `href`) arrives later
   * as a second, correlated `ok` event once the registry delivers the structured
   * result (see {@link runTurn}'s `emitCreateTaskOk`). Every other tool has no
   * completion signal available to this seam, so it keeps the old single-phase
   * behaviour unchanged: one `ok` event, no `callId`, no regression.
   */
  private describeToolStarted(rawName: string, callId: string): ChatToolEvent {
    const name = rawName.split("__").pop() ?? rawName;
    if (name === "create_task") {
      return { name, status: "started", callId, summary: "Spouštím úkol…" };
    }
    return { name, status: "ok" };
  }
}
