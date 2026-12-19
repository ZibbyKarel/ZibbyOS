import { sandboxAgentCommand } from "../shared/agent-sandbox";
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { agentBaseEnv } from "../shared/agent-env";
import { recipesDir, resolveVaultDir } from "../shared/data-dir";
import { isPrimaryInstance } from "../shared/instance-role";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  ConflictException,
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
  type ChatQueue,
  type ChatResumeQueueResult,
  type ChatSessionState,
  type ChatTurnOutcome,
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
import { browserProfilesDir, chatBrowserMcpServer } from "../browser-live/browser-live";
import { connectedServiceBrowsers } from "../connected-services/connected-services.service";
import { type OperatorMcpServer, readOperatorMcpServers } from "../inventory/operator-mcp-servers";
import { KbMcpAuthService } from "../kb/kb-mcp-auth.service";
import { AutonomyService } from "../autonomy/autonomy.service";
import { ProjectLocalService } from "../projects/project-local.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { resolveSkills } from "../skills/resolve-skills";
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
import { toSessionState } from "./chat-session-state";
import { buildAgentChatPrompt, chatAgentReadTools } from "./chat-agent-prompt";
import { buildChatPrompt } from "./chat-persona";
import {
  OPENCODE_CHAT_EXCLUDED_SERVERS,
  OPENCODE_CHAT_NOTE,
  OPENCODE_CHAT_REMOTE_SERVERS,
  buildOpencodeChatConfig,
  isPlaywrightMcpServer,
  opencodeChatArgs,
  opencodeChatEnv,
  parseOpencodeChatLine,
} from "./chat-opencode";
import { parseChatStreamLine } from "./chat-stream-parser";
import { ChatTurnPipeline, mergeToolEvent } from "./chat-turn-pipeline";
import { type ChatTurnRecord, ChatTurnStore, processFingerprint } from "./chat-turn.store";
import { tailFile } from "./chat-turn-tail";
import { type ChatTurnProfile, DEFAULT_TURN_PROFILE } from "./chat-turn-profile";
import {
  type OpencodeEventServer,
  startOpencodeEventServer,
  sweepOrphanEventServers,
} from "./opencode-event-stream";
import { ChatToolResultRegistry } from "./chat-tool-result.registry";
import { describeTarget } from "./chat-tools.service";
import { CHAT_DIR, ChatTranscriptStore, type QueuedTurn } from "./chat-transcript.store";
import type { ChatTurnEvent } from "./chat-events.service";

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
  /** The `/`-picked skills, in the order the operator typed them. */
  skills?: { name: string; instructions: string }[];
  project?: { id: string; name: string; path?: string };
  company?: { id: string; name: string };
  /** todo-29 — the thing the chat was opened about (full descriptor incl. `details`). */
  about?: ChatAbout;
  /** todo-30 — the model the operator picked for this turn. */
  model?: ChatModel;
}

/** An interactive turn running detached from this API: its record, pipeline and tailer. */
interface DurableTurn {
  record: ChatTurnRecord;
  pipeline: ChatTurnPipeline;
  tailer?: { stop(): Promise<void>; drain(): Promise<void> };
  poll?: NodeJS.Timeout;
  unsubscribe: () => void;
  /** Set once settling began — settle is idempotent. */
  settling?: Promise<void>;
}

/** Context handed from `runTurn` to {@link ChatSessionService.startDurableTurn}. */
interface DurableTurnStart {
  conversationId: string;
  turnId: string;
  text: string;
  teamId?: string;
  tags?: ChatTurnTags;
  engine: Awaited<ReturnType<typeof resolveRunEngine>>;
  sessionId: string | null;
  tier?: ChatModel;
  clearTurnState: () => void;
}

/** Deterministic id of a turn's user message, so a replayed queue entry is recognisable. */
const userMessageId = (turnId: string): string => `msg_${turnId}`;

/** How a `runTurn` call ended: `started` = a durable turn now runs on its own and settles later. */
type TurnRunOutcome = "done" | "error" | "started";

/** How often a detached turn's liveness is checked (no `close` event after a re-attach). */
const DURABLE_POLL_MS = 500;
const DURABLE_FINGERPRINT_MS = 15_000;
/** A provisional (pid 0) turn record counts as a running turn for this long. */
const PROVISIONAL_BUSY_MS = 60_000;

/** Hard ceiling on one turn; a stuck `claude` is killed and the turn ends in error. */
const TURN_TIMEOUT_MS = 120_000;
/** Hard ceiling of one turn however many approval cards re-arm its timer (review #8). */
export const TURN_MAX_MS = 20 * 60_000;

/** Grace after SIGTERM before a killed turn's process group gets SIGKILL. */
const KILL_GRACE_MS = 3_000;

/** Reply text of an interactive turn whose process vanished without a result. */
const PROCESS_LOST = "Odpověď byla přerušena — proces se ztratil (process lost).";

/** A turn's own config files the CLI must read: its `--mcp-config` and its `OPENCODE_CONFIG`. */
export function turnConfigFiles(
  args: readonly string[],
  env?: Record<string, string | undefined>,
): string[] {
  const i = args.indexOf("--mcp-config");
  return [i >= 0 ? (args[i + 1] ?? "") : "", env?.OPENCODE_CONFIG ?? ""].filter(Boolean);
}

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
 * Browser server rules (every tool of each) denied on a remote turn as defence in depth: the chat
 * browser, plus the usual ids of a Playwright server from the operator's own user settings, which
 * a remote Claude turn still loads natively.
 */
export const CHAT_BROWSER_SERVER =
  "mcp__zibby-browser,mcp__playwright,mcp__plugin_playwright_playwright";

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

export { mergeToolEvent };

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
  /** Interactive turns running detached from this API, keyed by conversation. */
  private readonly durable = new Map<string, DurableTurn>();
  /**
   * Conversations an interactive turn has claimed (value = its turnId) from the moment the
   * send is accepted until the turn is attached — durable.set only happens after several
   * awaits, so this closes the race between two near-simultaneous sends.
   */
  private readonly reserved = new Map<string, string>();
  private readonly settledListeners = new Set<() => void>();
  /** todo-4: run-watch chain depth of each conversation's current turn (absent = 0). */
  private readonly chains = new Map<string, number>();
  protected readonly model = process.env.ZIBBY_CHAT_MODEL ?? "sonnet";
  /** Liveness-poll and tail cadence of durable turns; tests shorten them. */
  protected durablePollMs = DURABLE_POLL_MS;
  /** How often a live turn's process start time is re-verified with `ps` (the poll is `kill 0`). */
  protected durableFingerprintMs = DURABLE_FINGERPRINT_MS;
  protected durableTailMs = 150;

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
    @Optional() private readonly autonomy?: AutonomyService,
    // Inline approvals: rejects the turn's pending chat approvals when it ends.
    @Optional() private readonly chatGate?: ChatGateService,
    // Durable interactive turns (records on disk); required to run an interactive turn.
    @Optional() private readonly turns?: ChatTurnStore,
  ) {}

  /**
   * Re-attach to the interactive turns a previous API left running (a live record is
   * tailed again; a dead one is settled from its output file), then remove per-turn
   * secret configs a crash left behind — sparing everything a live record owns. Only
   * files older than any remote turn could be go, so a second API on the same chat dir
   * keeps its in-flight configs. Also kills the per-turn `opencode serve`s a crashed API
   * orphaned (pid files), except the ones a live record owns.
   */
  async onModuleInit(): Promise<void> {
    // A secondary instance (shared/instance-role) shares this chat dir with the primary,
    // whose turns are alive right now: re-attaching, settling, signalling a superseded
    // record or draining a queue here would double-run a turn. Only the primary recovers.
    if (!isPrimaryInstance()) return;
    const attach: {
      record: ChatTurnRecord;
      alive: boolean;
      proven: boolean;
      superseded?: boolean;
    }[] = [];
    const keepFiles = new Set<string>();
    const keepPids = new Set<number>();
    for (const record of (await this.turns?.list()) ?? []) {
      if (record.status === "settled") {
        await this.removeTurnFiles(record);
        continue;
      }
      // Unknown liveness (ps failed) is treated as alive: never settle a maybe-running turn.
      const state = await this.turns?.liveness(record);
      const alive = state !== "dead";
      if (alive) {
        for (const f of record.secretFiles) keepFiles.add(f);
        if (record.eventServerPid) keepPids.add(record.eventServerPid);
      }
      attach.push({ record, alive: !!alive, proven: state === "alive" });
    }
    // One turn per conversation: of several running records keep the newest, supersede the rest.
    attach.sort((a, b) => a.record.startedAt.localeCompare(b.record.startedAt));
    const newest = new Map<string, string>();
    for (const { record } of attach) newest.set(record.conversationId, record.turnId);
    for (const entry of attach) {
      if (newest.get(entry.record.conversationId) !== entry.record.turnId) {
        entry.superseded = true;
        for (const f of entry.record.secretFiles) keepFiles.delete(f);
        if (entry.record.eventServerPid) keepPids.delete(entry.record.eventServerPid);
      }
    }
    await sweepOrphanEventServers(this.chatDir, keepPids);
    const cutoff = Date.now() - TURN_TIMEOUT_MS - KILL_GRACE_MS;
    const names = await fs.readdir(this.chatDir).catch(() => [] as string[]);
    for (const name of names.filter((n) => TURN_SECRET_FILE.test(n))) {
      const file = path.join(this.chatDir, name);
      if (keepFiles.has(file)) continue;
      const stat = await fs.stat(file).catch(() => undefined);
      if (stat && stat.mtimeMs < cutoff) await fs.rm(file, { force: true }).catch(() => undefined);
    }
    for (const { record, alive, proven, superseded } of attach) {
      try {
        if (superseded) {
          // Only a proven-alive process is signalled (never on unknown liveness).
          if (proven) this.terminateGroup(record);
          await this.attachDurable(record, false, false, "superseded");
          continue;
        }
        // The settle only counts for the conversation's current turn: make this record it.
        await this.store.updateMeta(record.conversationId, (meta) =>
          meta.lastTurnId ? meta : { ...meta, lastTurnId: record.turnId },
        );
        await this.attachDurable(record, alive);
      } catch (error) {
        this.logger.error(`re-attach of turn ${record.turnId} failed: ${String(error)}`);
      }
    }
    // Queues a crash left behind (settled but not yet handed over): start them now.
    for (const conversationId of await this.store.drainableConversationIds().catch(() => [])) {
      await this.drainQueue(conversationId);
    }
  }

  /**
   * Remote turns are reaped (they are the API's own children). Interactive turns are NOT
   * signalled: they keep running detached and the next boot re-attaches to them — only
   * this process's tailers and pollers stop.
   */
  onModuleDestroy(): void {
    for (const proc of this.live) killTurnProcess(proc);
    for (const server of this.liveEventServers) server.close();
    for (const d of this.durable.values()) {
      if (d.poll) clearInterval(d.poll);
      void d.tailer?.stop();
      d.unsubscribe();
    }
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
    internal?: { origin?: "run-watch"; chain?: number },
  ): Promise<SendChatMessageResult> {
    // Validate every tag BEFORE anything is written or queued: an unknown id fails the
    // request (404 in ChatController) without minting a conversation or an orphan entry.
    const resolved = await this.resolveTurnTags(body);
    const conversationId = await this.store.ensureConversation(body.conversationId, now);
    const turnId = collisionResistantId("turn");
    const entry: QueuedTurn = { turnId, body, profile, at: now.toISOString(), ...internal };
    // One turn per conversation. Check-and-claim is synchronous (no await between them),
    // so of two near-simultaneous sends exactly one claims and the other queues.
    if (this.isConversationBusy(conversationId)) return this.enqueue(conversationId, entry);
    // A secondary must not start a turn the primary is running: persist the message for the primary.
    if (!isPrimaryInstance() && (await this.isBusy(conversationId))) {
      return this.enqueue(conversationId, entry);
    }
    if (this.isConversationBusy(conversationId)) return this.enqueue(conversationId, entry);
    this.reserved.set(conversationId, turnId);
    let waiting: { queue: QueuedTurn[]; held: boolean };
    try {
      waiting = await this.store.getQueue(conversationId);
      // A held or non-empty queue means this message goes behind it, never ahead.
      if (waiting.held || waiting.queue.length > 0) {
        return await this.enqueue(conversationId, entry, turnId);
      }
    } catch (error) {
      this.releaseReservation(conversationId, turnId);
      throw error;
    }
    return this.beginTurn(conversationId, entry, now, resolved);
  }

  /** How many run-watch continuations led to the conversation's current turn (0 = operator). */
  currentChain(conversationId: string): number {
    return this.chains.get(conversationId) ?? 0;
  }

  /**
   * Persist `entry` at the back of the conversation's queue and report its place. The caller
   * may hold a reservation (`ownReservation` = its turnId): it is handed back here, after
   * the entry is stored. A queue that is neither held nor behind a running turn is drained.
   */
  private async enqueue(
    conversationId: string,
    entry: QueuedTurn,
    ownReservation?: string,
  ): Promise<SendChatMessageResult> {
    let position = 0;
    let held = false;
    try {
      await this.store.updateMeta(conversationId, (meta) => {
        const queue = [...(meta.queue ?? []), entry];
        position = queue.length;
        held = meta.queueHeld ?? false;
        return { ...meta, queue };
      });
    } finally {
      if (ownReservation) this.releaseReservation(conversationId, ownReservation);
    }
    // The running turn may have settled between our busy check and the write above.
    if (!held && !this.isConversationBusy(conversationId)) void this.drainQueue(conversationId);
    return {
      conversationId,
      turnId: entry.turnId,
      queued: true,
      queuePosition: position,
    };
  }

  /** Resolve a body's `/skill`, `#project`, `#company`, `#team` tags (unknown id throws). */
  private async resolveTurnTags(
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

  /**
   * Start `entry` as a turn. The caller holds the reservation for `entry.turnId`; it is
   * released here on failure and after `runTurn` returns (a durable turn then holds the
   * conversation until it settles). `resolved` skips re-resolving tags already validated.
   */
  private async beginTurn(
    conversationId: string,
    entry: QueuedTurn,
    now: Date,
    resolved?: { tags: ChatTurnTags; teamId: string | undefined },
    fromQueue = false,
  ): Promise<SendChatMessageResult> {
    try {
      const { tags, teamId } = resolved ?? (await this.resolveTurnTags(entry.body));
      return await this.dispatchTurn(
        entry.body,
        now,
        entry.profile,
        conversationId,
        entry.turnId,
        tags,
        teamId,
        fromQueue,
        entry.origin,
        entry.chain,
      );
    } catch (error) {
      this.releaseReservation(conversationId, entry.turnId);
      throw error;
    }
  }

  /**
   * Start the first queued message when the conversation is idle and the queue is not
   * held. The entry stays in the persisted queue until its user message is in the
   * transcript (see `dispatchTurn`), so a crash in between loses nothing; an entry whose
   * user message is already there was started before a crash and is just dropped. Never
   * throws: a message that cannot start (its tag vanished, spawn failed) stays queued,
   * the queue is held and the failure surfaces as an `error` event of that message's
   * turn. Returns whether a turn was started.
   */
  private async drainQueue(conversationId: string): Promise<boolean> {
    if (this.isConversationBusy(conversationId)) return false;
    // On a secondary the primary's running turn owns the queue: leave it persisted.
    if (!isPrimaryInstance() && (await this.isBusy(conversationId))) return false;
    if (this.isConversationBusy(conversationId)) return false;
    const claim = collisionResistantId("claim");
    this.reserved.set(conversationId, claim);
    let entry: QueuedTurn | undefined;
    try {
      for (;;) {
        const { queue, held } = await this.store.getQueue(conversationId);
        entry = held ? undefined : queue[0];
        if (!entry || !(await this.store.hasMessage(conversationId, userMessageId(entry.turnId)))) {
          break;
        }
        const startedAlready = entry.turnId;
        await this.removeQueued(conversationId, startedAlready);
      }
    } catch (error) {
      this.releaseReservation(conversationId, claim);
      this.logger.error(`queue read of ${conversationId} failed: ${String(error)}`);
      return false;
    }
    if (!entry) {
      this.releaseReservation(conversationId, claim);
      return false;
    }
    const next: QueuedTurn = entry;
    this.reserved.set(conversationId, next.turnId);
    try {
      await this.beginTurn(conversationId, next, new Date(), undefined, true);
      return true;
    } catch (error) {
      this.logger.error(`queued turn ${next.turnId} failed to start: ${String(error)}`);
      this.events.emit({
        conversationId,
        turnId: next.turnId,
        type: "error",
        message: "Zprávu z fronty se nepodařilo odeslat.",
      });
      await this.store
        .updateMeta(conversationId, (meta) =>
          meta.queueHeld ? meta : { ...meta, queueHeld: true },
        )
        .catch((holdError: unknown) =>
          this.logger.error(`holding the queue of ${conversationId} failed: ${String(holdError)}`),
        );
      return false;
    }
  }

  private async removeQueued(conversationId: string, turnId: string): Promise<void> {
    await this.store.updateMeta(conversationId, (meta) => {
      const queue = (meta.queue ?? []).filter((q) => q.turnId !== turnId);
      if (queue.length === (meta.queue ?? []).length) return meta;
      // An emptied queue has nothing left to hold.
      return { ...meta, queue, ...(queue.length === 0 ? { queueHeld: false } : {}) };
    });
  }

  /**
   * A turn of this conversation ended: after a successful one the queue moves on; after a
   * stop or an error it is HELD (the operator decides). Never throws.
   */
  private async onTurnEnded(
    conversationId: string,
    outcome: ChatTurnOutcome,
    /** The turn that ended; omitted for a superseded one (a newer turn owns the status). */
    turnId?: string,
  ): Promise<void> {
    try {
      if (turnId) {
        // Recorded BEFORE the queue moves on, so the next turn's start never races this write.
        // A stale settle (a newer turn already owns the meta) changes nothing and ends here:
        // it must neither overwrite the status nor hold the queue of the newer turn.
        let stale = false;
        await this.store.updateMeta(conversationId, (meta) => {
          if (meta.lastTurnId !== turnId) {
            stale = true;
            return meta;
          }
          return { ...meta, lastOutcome: outcome, runningSince: undefined };
        });
        if (stale) return;
      }
      if (outcome === "done") {
        await this.drainQueue(conversationId);
      } else {
        await this.store.updateMeta(conversationId, (meta) =>
          meta.queue?.length && !meta.queueHeld ? { ...meta, queueHeld: true } : meta,
        );
      }
    } catch (error) {
      this.logger.error(`queue hand-over of ${conversationId} failed: ${String(error)}`);
    }
  }

  /**
   * `/clear`: forget the CLI session (the next turn starts without `--resume`) and leave a
   * `clear` divider in the transcript. Title, messages and queue stay. Refused (`cleared:
   * false`) while a turn runs or for an unknown conversation. The conversation is reserved
   * for the duration, so a send landing meanwhile queues behind the reset.
   */
  async clearSession(conversationId: string): Promise<{ cleared: boolean }> {
    if (this.isConversationBusy(conversationId)) return { cleared: false };
    if (!(await this.store.conversationExists(conversationId))) return { cleared: false };
    // Re-checked: the existence read yielded, a send may have claimed the conversation.
    if (this.isConversationBusy(conversationId)) return { cleared: false };
    const claim = collisionResistantId("clear");
    this.reserved.set(conversationId, claim);
    try {
      await this.store.resetSession(conversationId);
    } finally {
      this.releaseReservation(conversationId, claim);
    }
    // A message queued while the reset ran is not stuck behind a claim that no longer exists.
    void this.drainQueue(conversationId);
    return { cleared: true };
  }

  /** The conversation's queue as the API returns it (never exposes the stored body). */
  async getQueue(conversationId: string): Promise<ChatQueue> {
    const { queue, held } = await this.store.getQueue(conversationId);
    return {
      held,
      queue: queue.map((q) => ({
        turnId: q.turnId,
        text: q.body.text,
        at: q.at,
        profile: q.profile,
      })),
    };
  }

  /** Drop a queued message. Idempotent: unknown, or already sent, is a no-op. */
  async removeQueuedMessage(conversationId: string, turnId: string): Promise<void> {
    await this.removeQueued(conversationId, turnId);
  }

  /** Release a held queue and start its first message (a running turn just takes its turn). */
  async resumeQueue(conversationId: string): Promise<ChatResumeQueueResult> {
    await this.store.updateMeta(conversationId, (meta) =>
      meta.queueHeld ? { ...meta, queueHeld: false } : meta,
    );
    return { conversationId, resumed: await this.drainQueue(conversationId) };
  }

  /**
   * Mark an engine change in the transcript: a stored session of another engine will not
   * resume, so the operator sees where the conversation switched. Written before the turn's
   * user message (and idempotent per turn). A turn whose engine cannot be resolved writes
   * nothing here — `runTurn` meets the same error and reports it.
   */
  private async appendEngineSwitchDivider(
    conversationId: string,
    turnId: string,
    tags: ChatTurnTags,
  ): Promise<void> {
    const stored = await this.store.getSession(conversationId);
    if (!stored.sessionId) return;
    let engine: AiEngine;
    try {
      engine = (await this.resolveTurnEngine(conversationId, tags)).engine.engine;
    } catch {
      return;
    }
    if (engine === stored.engine) return;
    await this.store.appendMessageOnce(conversationId, {
      id: `div_${turnId}`,
      role: "assistant",
      text: "",
      at: new Date().toISOString(),
      divider: { kind: "engine-switch", engine },
    });
  }

  private async dispatchTurn(
    body: SendChatMessageBody,
    now: Date,
    profile: ChatTurnProfile,
    conversationId: string,
    turnId: string,
    tags: ChatTurnTags,
    teamId: string | undefined,
    fromQueue = false,
    origin?: "run-watch",
    chain = 0,
  ): Promise<SendChatMessageResult> {
    // todo-4: how many run-watch continuations led to this turn (0 = an operator turn).
    this.chains.set(conversationId, origin ? chain : 0);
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
      id: userMessageId(turnId),
      role: "user",
      text: body.text,
      at: now.toISOString(),
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(body.about ? { about: ChatAboutRefSchema.parse(body.about) } : {}),
      ...(origin ? { origin } : {}),
      ...(attachments.length > 0 ? { attachments, attachmentSetId: body.attachmentSetId } : {}),
    };
    await this.appendEngineSwitchDivider(conversationId, turnId, tags);
    await this.store.appendMessage(conversationId, userMessage);
    // Only now is the queued entry safe to drop: the message is in the transcript. A failed
    // removal is not fatal — the next drain recognises the entry as already started.
    if (fromQueue) {
      await this.removeQueued(conversationId, turnId).catch((error: unknown) =>
        this.logger.error(`dropping queued ${turnId} failed: ${String(error)}`),
      );
    }

    // The turn is now the session's running one (status `running` while it is live).
    await this.store.updateMeta(conversationId, (meta) => ({
      ...meta,
      lastOutcome: undefined,
      lastTurnId: turnId,
      runningSince: new Date().toISOString(),
    }));

    // Fire-and-forget: the turn streams over SSE and persists itself. Failures are
    // surfaced as an `error` turn event and logged, never thrown at the caller.
    // `now` is passed explicitly as `undefined` so `runTurn` keeps minting its OWN
    // fresh timestamp (unchanged behaviour) while `body.teamId` threads through as
    // the turn's KB scope tag — Task 8, mirrors how `conversationId` already threads.
    void this.runTurn(conversationId, turnId, body.text, undefined, teamId, tags, profile)
      .catch((error): "error" => {
        this.logger.error(`chat turn ${turnId} failed: ${String(error)}`);
        this.events.emit({ conversationId, turnId, type: "error", message: "Něco se pokazilo." });
        return "error";
      })
      .then(async (outcome) => {
        // Once runTurn returns an interactive turn is in `durable` (or failed): hand over.
        this.releaseReservation(conversationId, turnId);
        // A durable turn settles (and moves the queue) later; any other end is final now.
        if (outcome !== "started") await this.onTurnEnded(conversationId, outcome, turnId);
      });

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
    /** An interactive turn's own bearer token (replaces the boot tokens in the MCP headers). */
    turnToken?: string,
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
            // Remote: no browser is mounted (turnBrowsers); denied too, in case one loads anyway.
            interactive
              ? "mcp__zibby__create_task"
              : `${
                  agent
                    ? `${hiddenBuiltinTools(chatAgentReadTools(agent))},mcp__zibby__create_task`
                    : CHAT_HIDDEN_BUILTIN_TOOLS
                },${CHAT_BROWSER_SERVER}`,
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
    args.push(...(await this.toolArgs(conversationId, teamId, turnToken, text, profile)));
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
      : buildChatPrompt(this.systemConfig.current());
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
    const skillSection = tags?.skills?.length
      ? `Operátor pro tuto zprávu vybral skilly (/skill) v tomto pořadí: ` +
        `${tags.skills.map((s) => `"${s.name}"`).join(", ")}. Řiď se jejich instrukcemi — ` +
        `doplňují pravidla výše, nikdy je nenahrazují:\n\n` +
        tags.skills.map((s) => `## Skill /${s.name}\n${s.instructions}`).join("\n\n")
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
  protected async toolArgs(
    conversationId: string,
    teamId?: string,
    turnToken?: string,
    text = "",
    profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
  ): Promise<string[]> {
    const browsers = await this.turnBrowsers(profile, text);
    const config = {
      mcpServers: { ...this.mcpServers(conversationId, teamId, turnToken), ...browsers },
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
        ...Object.keys(browsers).map((id) => `mcp__${id}__*`),
      ].join(","),
    ];
  }

  /**
   * The browsers a turn mounts (both engines): the signed-in service browsers the message
   * mentions (`zibby-browser-<id>`) and the chat's own `zibby-browser`, which the side panel
   * mirrors live (todo 63). Interactive turns only: a remote (gated) turn works on untrusted
   * inbound content, so it gets no browser and no logged-in profile at all (security audit
   * run-1 §5). No browser server = no Chrome and no CDP port for that turn.
   */
  private async turnBrowsers(
    profile: ChatTurnProfile,
    text: string,
  ): Promise<Record<string, Record<string, unknown>>> {
    if (profile !== "interactive") return {};
    return {
      ...(await this.connectedServiceBrowsers(text)),
      "zibby-browser": chatBrowserMcpServer(this.chatDir),
    };
  }

  /**
   * ZibbyOS's own `zibby` / `zibby-kb` servers (both engines). Both bearer tokens ride in
   * here, so it only ever goes to a 0600 file.
   */
  private mcpServers(
    conversationId: string,
    teamId?: string,
    turnToken?: string,
  ): Record<string, Record<string, unknown>> {
    return {
      zibby: {
        type: "http",
        url: this.mcpBaseUrl(conversationId),
        headers: { Authorization: `Bearer ${turnToken ?? this.mcpAuth.bearerToken}` },
      },
      "zibby-kb": {
        type: "http",
        url: this.kbMcpUrl(teamId),
        headers: { Authorization: `Bearer ${turnToken ?? this.kbMcpAuth.chatBearerToken}` },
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
    turnToken?: string,
  ): Promise<{ args: string[]; env: NodeJS.ProcessEnv; configFile: string; serverIds: string[] }> {
    const agent = await this.turnAgent(conversationId);
    const prompt = await this.buildPrompt(conversationId, agent, tags);
    const cwd = tags?.project?.path ?? (profile === "interactive" ? os.homedir() : process.cwd());
    const servers = await this.opencodeTurnServers(
      conversationId,
      cwd,
      profile,
      teamId,
      turnToken,
      text,
    );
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
          token: turnToken ?? this.mcpAuth.bearerToken,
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
   * {@link OPENCODE_CHAT_EXCLUDED_SERVERS} and the operator's Playwright servers), the
   * turn's browsers ({@link turnBrowsers}: interactive only), then ZibbyOS's own `zibby` /
   * `zibby-kb`, which nothing may shadow. An operator server under a `zibby-browser*` name is
   * never mounted (so a remote turn cannot get one back that way). The chat gate plugin judges
   * the operator's calls (reads run, writes are refused with "delegate via create_task").
   */
  private async opencodeTurnServers(
    conversationId: string,
    cwd: string,
    profile: ChatTurnProfile,
    teamId?: string,
    turnToken?: string,
    text = "",
  ): Promise<Record<string, Record<string, unknown>>> {
    const operator = await this.operatorMcpServers(cwd).catch((): OperatorMcpServer[] => []);
    return {
      ...OPENCODE_CHAT_REMOTE_SERVERS,
      ...Object.fromEntries(
        operator
          .filter(
            (s) =>
              !OPENCODE_CHAT_EXCLUDED_SERVERS.has(s.id) &&
              !s.id.startsWith("zibby-browser") &&
              !isPlaywrightMcpServer(s.id, s.config),
          )
          .map((s) => [s.id, s.config]),
      ),
      ...(await this.turnBrowsers(profile, text)),
      ...this.mcpServers(conversationId, teamId, turnToken),
    };
  }

  /** Headless `zibby-browser-<id>` servers for the signed-in services `text` mentions; overridden in tests. */
  protected connectedServiceBrowsers(
    text: string,
  ): Promise<Record<string, Record<string, unknown>>> {
    return connectedServiceBrowsers(
      process.env.CONNECTED_SERVICES_DIR ?? recipesDir("connected-services"),
      browserProfilesDir(),
      this.chatDir,
      Date.now(),
      (e) => this.logger.warn(`Connected-service browser check failed: ${String(e)}`),
      text,
    ).catch(() => ({}));
  }

  /** The operator's own MCP servers for `cwd` (A23 reader); overridden in tests. */
  protected operatorMcpServers(cwd: string): Promise<OperatorMcpServer[]> {
    return readOperatorMcpServers(resolveClaudeLocations(), cwd);
  }

  /** The turn's own `opencode serve` for live text deltas (null = none); overridden in tests. */
  protected startEventServer(
    env: NodeJS.ProcessEnv,
    cwd: string | undefined,
    profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
  ): Promise<OpencodeEventServer | null> {
    return startOpencodeEventServer({
      env,
      cwd: cwd ?? process.cwd(),
      pidDir: this.chatDir,
      sandboxed: profile !== "interactive",
    });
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
    // A remote (gated) turn runs under the OS sandbox (leads 3/8/9); the operator's own
    // interactive session is their terminal and stays outside it. The sandbox denies the chat
    // dir, so the turn's own config file there (its `--mcp-config` / `OPENCODE_CONFIG`) is
    // carved back out, read-only.
    const command = opts?.command ?? process.env.CLAUDE_BIN ?? "claude";
    const cli =
      profile === "interactive"
        ? { command, args }
        : sandboxAgentCommand(command, args, process.env, turnConfigFiles(args, opts?.env));
    return spawn(cli.command, cli.args, {
      ...(cwd ? { cwd } : {}),
      detached: true,
      // opencode's stderr is never read; an unread pipe could stall it.
      stdio: ["ignore", "pipe", opts ? "ignore" : "pipe"],
      // ZIBBY_VAULT: where the zibby:todo script finds `projects/<id>/TODO.md` (same vault ZibbyOS uses).
      env: opts?.env ?? this.claudeTurnEnv(profile),
    }) as ChildProcess;
  }

  /**
   * The interactive spawn: detached (own process group, survives this API) with stdout
   * AND stderr appended straight to `outputFile` — no pipe back to this process. The
   * parent's fd is closed once the child has its copy. Overridden in tests.
   */
  protected createDetachedProcess(
    command: string,
    args: string[],
    cwd: string | undefined,
    env: NodeJS.ProcessEnv,
    outputFile: string,
  ): { pid: number } {
    const fd = openSync(outputFile, "a", 0o600);
    try {
      const child = spawn(command, args, {
        ...(cwd ? { cwd } : {}),
        detached: true,
        stdio: ["ignore", fd, fd],
        env,
      });
      child.on("error", () => undefined);
      child.unref();
      if (!child.pid) throw new Error(`failed to spawn ${command}`);
      return { pid: child.pid };
    } finally {
      closeSync(fd);
    }
  }

  /** The turn's engine (and picked tier): the `@agent`'s override ?? the global `aiEngine`. */
  private async resolveTurnEngine(
    conversationId: string,
    tags?: ChatTurnTags,
  ): Promise<{
    engine: Awaited<ReturnType<typeof resolveRunEngine>>;
    tier: ChatModel | undefined;
  }> {
    const agent = await this.turnAgent(conversationId);
    const defaultTier = ChatModelSchema.safeParse(this.model);
    const tier =
      tags?.model ?? agent?.model ?? (defaultTier.success ? defaultTier.data : undefined);
    const engine = await resolveRunEngine(
      { engine: agent?.engine, engineModel: agent?.engineModel, model: tier },
      this.systemConfig.current(),
    );
    return { engine, tier };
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
  ): Promise<TurnRunOutcome> {
    const interactive = profile === "interactive";
    const clearTurnState = (): void => this.clearConversationTurnState(conversationId);
    // A24: the turn's engine = the `@agent`'s override ?? the global `aiEngine`; on
    // opencode the picked tier maps through `opencodeTierModels` (the agent's exact
    // `engineModel` wins).
    const { engine, tier } = await this.resolveTurnEngine(conversationId, tags);
    const stored = await this.store.getSession(conversationId);
    // A session id only resumes on the engine that minted it; switching engines starts a
    // fresh session (the transcript on disk is unchanged).
    const sessionId = stored.engine === engine.engine ? stored.sessionId : null;
    if (stored.sessionId && !sessionId) {
      this.logger.log(
        `chat ${conversationId}: engine ${stored.engine} → ${engine.engine}, fresh session`,
      );
    }
    if (engine.engine === "opencode") {
      try {
        // A7: an unusable opencode fails the turn with the reason, never falls back to Claude.
        await assertOpencodeReady(engine.model);
      } catch (error) {
        clearTurnState();
        const message = error instanceof Error ? error.message : String(error);
        this.events.emit({ conversationId, turnId, type: "error", message });
        return "error";
      }
    }
    // Interactive turns are detached to a file and outlive this call (and this API).
    if (interactive) {
      await this.startDurableTurn({
        conversationId,
        turnId,
        text,
        teamId,
        tags,
        engine,
        sessionId,
        tier,
        clearTurnState,
      });
      return "started";
    }
    // A remote turn gets its own token too, bound to this conversation (never the boot token).
    const turnToken = this.mcpAuth.mintTurnToken(conversationId);
    this.kbMcpAuth.acceptChatTurnToken(turnToken);
    const revokeTurnToken = (): void => {
      this.mcpAuth.revokeTurnToken(turnToken);
      this.kbMcpAuth.revokeChatTurnToken(turnToken);
    };
    let opencodeTurn: Awaited<ReturnType<ChatSessionService["buildOpencodeTurn"]>> | undefined;
    let claudeArgs: string[] | undefined;
    try {
      if (engine.engine === "opencode") {
        opencodeTurn = await this.buildOpencodeTurn(
          text,
          sessionId,
          conversationId,
          engine.model ?? "",
          teamId,
          tags,
          profile,
          turnToken,
        );
      } else {
        claudeArgs = await this.buildArgs(
          text,
          sessionId,
          conversationId,
          teamId,
          tags,
          profile,
          turnToken,
        );
      }
    } catch (error) {
      revokeTurnToken();
      throw error;
    }
    const parseLine = opencodeTurn
      ? (line: string) => parseOpencodeChatLine(line, opencodeTurn.serverIds)
      : parseChatStreamLine;

    const pipeline = new ChatTurnPipeline({
      conversationId,
      turnId,
      emit: (event) => this.events.emit(event),
      parseLine,
      opencode: !!opencodeTurn,
    });

    // The turn's secret-bearing config (ZibbyOS's bearer tokens): deleted
    // once the turn ends, whatever way it ends.
    const secretFile =
      opencodeTurn?.configFile ?? claudeArgs?.[claudeArgs.indexOf("--mcp-config") + 1];
    // opencode: the turn's own `opencode serve` (same per-turn env) streams the reply's
    // text deltas live; the run attaches to it. Killed with the turn, however it ends.
    let eventServer: OpencodeEventServer | null = null;
    const cleanupTurn = (): Promise<void> => {
      revokeTurnToken();
      if (eventServer) {
        eventServer.close();
        this.liveEventServers.delete(eventServer);
      }
      return secretFile
        ? fs.rm(secretFile, { force: true }).catch(() => undefined)
        : Promise.resolve();
    };
    let proc: ClaudeProcess;
    try {
      eventServer = opencodeTurn
        ? await this.startEventServer(opencodeTurn.env, tags?.project?.path, profile)
        : null;
      if (eventServer) {
        this.liveEventServers.add(eventServer);
        // Subscribe before the run spawns, so no early frame is missed.
        eventServer.subscribe((delta) => {
          // The first live delta: the run's whole `text` parts then only accumulate.
          pipeline.markLiveStreamed();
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
    const unsubscribe = this.toolResults.onCreateTaskResult(conversationId, (result) =>
      pipeline.emitCreateTaskOk(result),
    );
    let rearm: (ms: number) => void = () => {};
    const unsubscribeWidgets = this.toolResults.onWidget(conversationId, (widget) => {
      pipeline.addWidget(widget);
      if (widget.kind === "approval") rearm(CHAT_APPROVAL_WAIT_MS + TURN_TIMEOUT_MS);
    });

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
        pipeline.setErrorIfNone("Odpověď trvala příliš dlouho.");
        killTurnProcess(proc);
        finish();
      };
      let timer = setTimeout(onTimeout, TURN_TIMEOUT_MS);
      timer.unref?.();
      // An approval card is waiting on the operator: give the turn the wait plus a fresh budget,
      // but never past TURN_MAX_MS from the turn's start (a card flood can't keep it alive).
      const hardDeadline = Date.now() + TURN_MAX_MS;
      rearm = (ms) => {
        if (settled) return;
        clearTimeout(timer);
        timer = setTimeout(onTimeout, Math.max(0, Math.min(ms, hardDeadline - Date.now())));
        timer.unref?.();
      };

      const consumeLine = (line: string): void => pipeline.feedLine(line);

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
        pipeline.setErrorIfNone(String(err));
        finish();
      });
      proc.on("close", (code) => {
        this.live.delete(proc);
        if (buffer.trim()) consumeLine(buffer);
        if (code && !pipeline.result().error && !pipeline.result().text) {
          pipeline.setErrorIfNone(
            `${opencodeTurn ? "opencode" : "claude"} skončil s kódem ${code}.`,
          );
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
    let leftover: ReturnType<ChatToolResultRegistry["drainCreateTaskResult"]>;
    while ((leftover = this.toolResults.drainCreateTaskResult(conversationId))) {
      pipeline.emitCreateTaskOk(leftover);
    }

    pipeline.closeSubagents(!pipeline.result().sawResult || !!pipeline.result().error);
    const {
      text: accumulated,
      toolEvents,
      sessionId: capturedSession,
      compacted,
      usage,
      subagentLogs,
    } = pipeline.result();
    let errored = pipeline.result().error;
    if (capturedSession) {
      await this.store.setSessionId(conversationId, capturedSession, now, engine.engine);
    }

    clearTurnState();

    // opencode can exit 0 with neither text nor an error event — never store an empty reply.
    if (opencodeTurn && !errored && !accumulated.trim() && toolEvents.length === 0) {
      errored = "opencode skončil bez odpovědi.";
    }
    // The context was compacted even if the reply then failed: the cut stays visible.
    if (compacted) {
      await this.store.appendMessage(conversationId, {
        id: collisionResistantId("div"),
        role: "assistant",
        text: "",
        at: now.toISOString(),
        divider: { kind: "compact" },
      });
    }
    if (errored && !accumulated) {
      this.events.emit({ conversationId, turnId, type: "error", message: errored });
      return "error";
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
      ...(subagentLogs.length > 0 ? { subagentLogs } : {}),
      ...(usage ? { usage } : {}),
    };
    await this.store.appendMessage(conversationId, assistant);
    this.events.emit({ conversationId, turnId, type: "done", text: accumulated, usage });
    return "done";
  }

  /**
   * Start an interactive turn: spawn it detached with its output going to a file, write
   * its durable record, then tail it. Returns once the turn is running — it settles on
   * its own (also across an API restart, see {@link onModuleInit}).
   */
  private async startDurableTurn(ctx: DurableTurnStart): Promise<void> {
    const { conversationId, turnId } = ctx;
    // One turn per conversation, checked before anything is spawned or written. A reservation
    // held by this very turn (taken in sendMessage) is not "busy".
    const holder = this.reserved.get(conversationId);
    if (this.durable.has(conversationId) || (holder !== undefined && holder !== turnId)) {
      throw new ConflictException(`Conversation ${conversationId} already has a running turn`);
    }
    // A direct runTurn caller has no reservation yet: hold one for the startup window.
    if (holder === undefined) this.reserved.set(conversationId, turnId);
    try {
      await this.launchDurableTurn(ctx);
    } finally {
      if (holder === undefined) this.releaseReservation(conversationId, turnId);
    }
  }

  private async launchDurableTurn(ctx: DurableTurnStart): Promise<void> {
    const { conversationId, turnId, text, teamId, tags, engine, sessionId } = ctx;
    const turns = this.turns;
    if (!turns) throw new Error("interactive chat turns need the ChatTurnStore");
    // Durable turns are the operator's interactive ones only (see the record's `profile` below).
    const token = this.mcpAuth.mintTurnToken(conversationId, "interactive");
    this.kbMcpAuth.acceptChatTurnToken(token);
    const secretFiles: string[] = [];
    let pid: number | undefined;
    try {
      let command: string;
      let args: string[];
      let env: NodeJS.ProcessEnv;
      let serverIds: string[] | undefined;
      if (engine.engine === "opencode") {
        const oc = await this.buildOpencodeTurn(
          text,
          sessionId,
          conversationId,
          engine.model ?? "",
          teamId,
          tags,
          "interactive",
          token,
        );
        secretFiles.push(oc.configFile);
        // Standalone run: no per-turn event server, text arrives per part.
        ({ args, env, serverIds } = oc);
        command = opencodeBin();
      } else {
        args = await this.buildArgs(
          text,
          sessionId,
          conversationId,
          teamId,
          tags,
          "interactive",
          token,
        );
        secretFiles.push(args[args.indexOf("--mcp-config") + 1] ?? "");
        env = this.claudeTurnEnv("interactive");
        command = process.env.CLAUDE_BIN ?? "claude";
      }
      const outputFile = turns.outputPath(turnId);
      await fs.mkdir(path.dirname(outputFile), { recursive: true });
      const cwd = tags?.project?.path ?? os.homedir();
      const modelTier = engine.engine === "opencode" ? ctx.tier : this.effectiveModel(tags);
      // Provisional record BEFORE the spawn (pid 0 = not spawned yet): a crash between the
      // spawn and the pid being filled in still leaves a record the next boot settles.
      const provisional: ChatTurnRecord = {
        turnId,
        conversationId,
        engine: engine.engine,
        profile: "interactive",
        pid: 0,
        pidFingerprint: "",
        startedAt: new Date().toISOString(),
        outputFile,
        mcpToken: token,
        secretFiles,
        cwd,
        ...(serverIds ? { serverIds } : {}),
        ...(modelTier ? { modelTier } : {}),
        ...(engine.model ? { engineModel: engine.model } : {}),
        status: "running",
      };
      await turns.create(provisional);
      ({ pid } = this.createDetachedProcess(command, args, cwd, env, outputFile));
      // The pid goes to disk BEFORE the slow `ps`, so a kill right after the spawn leaves it.
      await turns.update(turnId, { pid });
      const pidFingerprint = (await processFingerprint(pid)) ?? "";
      await turns.update(turnId, { pidFingerprint });
      const record: ChatTurnRecord = { ...provisional, pid, pidFingerprint };
      await this.attachDurable(record, true, true);
    } catch (error) {
      if (pid) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
      const half = this.durable.get(conversationId);
      if (half?.record.turnId === turnId) {
        if (half.poll) clearInterval(half.poll);
        void half.tailer?.stop();
        half.unsubscribe();
        this.durable.delete(conversationId);
        this.notifySettled();
      }
      await turns.remove(turnId).catch(() => undefined);
      this.mcpAuth.revokeTurnToken(token);
      this.kbMcpAuth.revokeChatTurnToken(token);
      await Promise.all(secretFiles.map((f) => fs.rm(f, { force: true }).catch(() => undefined)));
      ctx.clearTurnState();
      throw error;
    }
  }

  /**
   * Take over a durable turn: build its pipeline and, unless it just started (`fresh`),
   * replay its output file from byte 0 with emission off so the accumulated state matches
   * a normal turn. A live process is then tailed (emission on) and polled for its end;
   * a dead one is settled straight from the file.
   */
  private async attachDurable(
    record: ChatTurnRecord,
    alive: boolean,
    fresh = false,
    reason: "exit" | "superseded" = "exit",
  ): Promise<void> {
    const { conversationId, turnId } = record;
    const opencode = record.engine === "opencode";
    const pipeline = new ChatTurnPipeline({
      conversationId,
      turnId,
      emit: (event) => this.events.emit(event),
      parseLine: opencode
        ? (line) => parseOpencodeChatLine(line, record.serverIds ?? [])
        : parseChatStreamLine,
      opencode,
    });
    const unsubscribes = [
      this.toolResults.onCreateTaskResult(conversationId, (r) => pipeline.emitCreateTaskOk(r)),
      this.toolResults.onWidget(conversationId, (widget) => pipeline.addWidget(widget)),
    ];
    const d: DurableTurn = {
      record,
      pipeline,
      unsubscribe: () => unsubscribes.forEach((u) => u()),
    };
    this.durable.set(conversationId, d);
    if (alive) {
      // The record's own profile; anything but `interactive` (missing, unknown) stays remote.
      this.mcpAuth.acceptTurnToken(
        record.mcpToken,
        conversationId,
        record.profile === "interactive" ? "interactive" : "remote",
      );
      this.kbMcpAuth.acceptChatTurnToken(record.mcpToken);
    }
    let offset = 0;
    if (!fresh) {
      pipeline.setEmit(false);
      const replay = await this.readReplay(record.outputFile, !alive);
      for (const line of replay.lines) pipeline.feedLine(line);
      offset = replay.consumed;
      pipeline.setEmit(true);
    }
    if (!alive) {
      await this.settleDurable(d, reason);
      return;
    }
    d.tailer = tailFile(record.outputFile, (line) => pipeline.feedLine(line), {
      pollMs: this.durableTailMs,
      fromOffset: offset,
    });
    const turns = this.turns;
    let checking = false;
    let lastFingerprint = Date.now();
    d.poll = setInterval(() => {
      if (checking || d.settling || !turns) return;
      checking = true;
      const checkFingerprint = Date.now() - lastFingerprint >= this.durableFingerprintMs;
      if (checkFingerprint) lastFingerprint = Date.now();
      void turns
        .liveness(record, { fingerprint: checkFingerprint })
        // Only a proven death settles; "unknown" (ps failed) retries on the next poll.
        .then((state) => (state === "dead" ? this.settleDurable(d, "exit") : undefined))
        .catch((error) => this.logger.error(`turn ${turnId} poll failed: ${String(error)}`))
        .finally(() => {
          checking = false;
        });
    }, this.durablePollMs);
    d.poll.unref?.();
  }

  /** The output file as lines; `all` also takes an unterminated last line (process is dead). */
  private async readReplay(
    file: string,
    all: boolean,
  ): Promise<{ lines: string[]; consumed: number }> {
    const buf = await fs.readFile(file).catch(() => Buffer.alloc(0));
    const end = all ? buf.length : buf.lastIndexOf(0x0a) + 1;
    const lines = buf.subarray(0, end).toString("utf8").split("\n");
    if (lines.at(-1) === "") lines.pop();
    return { lines, consumed: end };
  }

  /** Settle once: drain, persist the reply, emit the terminal event, then clean up. */
  private settleDurable(d: DurableTurn, reason: "exit" | "stopped" | "superseded"): Promise<void> {
    d.settling ??= this.doSettleDurable(d, reason);
    return d.settling;
  }

  private async doSettleDurable(
    d: DurableTurn,
    reason: "exit" | "stopped" | "superseded",
  ): Promise<void> {
    const { record, pipeline } = d;
    const { conversationId, turnId } = record;
    if (d.poll) clearInterval(d.poll);
    await d.tailer?.drain();
    await d.tailer?.stop();
    d.unsubscribe();
    let leftover: ReturnType<ChatToolResultRegistry["drainCreateTaskResult"]>;
    while ((leftover = this.toolResults.drainCreateTaskResult(conversationId))) {
      pipeline.emitCreateTaskOk(leftover);
    }
    const result = pipeline.result();
    const now = new Date();
    if (result.sessionId) {
      await this.store.setSessionId(conversationId, result.sessionId, now, record.engine);
    }
    this.clearConversationTurnState(conversationId);

    const opencode = record.engine === "opencode";
    // opencode has no terminal `result` line; claude without one died mid-turn.
    const lost = reason === "exit" && !opencode && !result.sawResult;
    let error = result.error;
    if (
      opencode &&
      reason === "exit" &&
      !error &&
      !result.text.trim() &&
      result.toolEvents.length === 0
    ) {
      error = "opencode skončil bez odpovědi.";
    }
    let text = result.text;
    let outcome: "done" | "error" | "stopped" = error ? "error" : "done";
    let persist = true;
    let terminal: "done" | { error: string } = "done";
    if (reason === "superseded") {
      outcome = "error";
      persist = false;
      terminal = { error: "superseded" };
    } else if (reason === "stopped") {
      outcome = "stopped";
      persist = !!text.trim() || result.toolEvents.length > 0;
      terminal = { error: "Zastaveno." };
    } else if (lost) {
      outcome = "error";
      text = text ? `${text}\n\n${PROCESS_LOST}` : PROCESS_LOST;
      terminal = { error: PROCESS_LOST };
    } else if (error && !text) {
      persist = false;
      terminal = { error };
    }
    if (reason !== "superseded" && result.compacted) {
      await this.store.appendMessageOnce(conversationId, {
        id: `div_${turnId}_compact`,
        role: "assistant",
        text: "",
        at: now.toISOString(),
        divider: { kind: "compact" },
      });
    }
    const toolEvents = pipeline.closeSubagents(outcome !== "done");
    if (persist) {
      const model = ChatModelSchema.safeParse(record.modelTier);
      const assistant: ChatMessage = {
        id: `asst_${turnId}`,
        role: "assistant",
        text,
        at: now.toISOString(),
        ...(model.success ? { model: model.data } : {}),
        ...(record.engine === "opencode"
          ? { engine: "opencode" as AiEngine, engineModel: record.engineModel }
          : {}),
        ...(toolEvents.length > 0 ? { toolEvents } : {}),
        ...(result.subagentLogs.length > 0 ? { subagentLogs: result.subagentLogs } : {}),
        ...(result.usage ? { usage: result.usage } : {}),
      };
      await this.store.appendMessageOnce(conversationId, assistant);
    }
    if (this.durable.get(conversationId) === d) {
      this.durable.delete(conversationId);
      this.notifySettled();
    }
    if (terminal === "done") {
      this.events.emit({ conversationId, turnId, type: "done", text, usage: result.usage });
    } else {
      this.events.emit({ conversationId, turnId, type: "error", message: terminal.error });
    }

    try {
      await this.chatGate?.settleTurn(conversationId).catch(() => {});
      this.mcpAuth.revokeTurnToken(record.mcpToken);
      this.kbMcpAuth.revokeChatTurnToken(record.mcpToken);
      await this.turns?.update(turnId, {
        status: "settled",
        outcome,
        settledAt: new Date().toISOString(),
      });
      await this.removeTurnFiles(record);
    } catch (cleanupError) {
      this.logger.error(`turn ${turnId} cleanup failed: ${String(cleanupError)}`);
    }
    await this.onTurnEnded(conversationId, outcome, reason === "superseded" ? undefined : turnId);
  }

  /** Delete a turn's secret configs, its output file and its record. */
  private async removeTurnFiles(record: ChatTurnRecord): Promise<void> {
    await Promise.all(
      record.secretFiles.map((f) => fs.rm(f, { force: true }).catch(() => undefined)),
    );
    await this.turns?.remove(record.turnId);
  }

  /** What the running interactive turn of a conversation has produced so far (null = idle). */
  snapshotFor(conversationId: string): ChatTurnEvent | null {
    const d = this.durable.get(conversationId);
    if (!d || d.settling) return null;
    return {
      conversationId,
      turnId: d.record.turnId,
      type: "snapshot",
      ...d.pipeline.snapshot(),
      startedAt: d.record.startedAt,
    };
  }

  /**
   * Busy across instances: {@link isConversationBusy}, plus — on a secondary, whose memory
   * knows nothing of the primary's turns — a `running` turn record of the conversation
   * whose process is not proven dead (a provisional record counts while it is young).
   */
  async isBusy(conversationId: string): Promise<boolean> {
    if (this.isConversationBusy(conversationId)) return true;
    if (isPrimaryInstance() || !this.turns) return false;
    for (const record of await this.turns.list().catch(() => [] as ChatTurnRecord[])) {
      if (record.conversationId !== conversationId || record.status !== "running") continue;
      if (record.pid <= 0) {
        if (Date.now() - Date.parse(record.startedAt) < PROVISIONAL_BUSY_MS) return true;
        continue;
      }
      if ((await this.turns.liveness(record)) !== "dead") return true;
    }
    return false;
  }

  /** True while a turn (interactive or remote) is running or claimed for the conversation. */
  isConversationBusy(conversationId: string): boolean {
    return this.durable.has(conversationId) || this.reserved.has(conversationId);
  }

  /** Status of every session, from the meta sidecars and the in-memory busy set only. */
  async listSessionStates(): Promise<ChatSessionState[]> {
    return (await this.store.listSessionMetas()).map((meta) =>
      toSessionState(meta, this.isConversationBusy(meta.conversationId)),
    );
  }

  /** The operator viewed the session: mark its last turn seen and make it active. Null = unknown. */
  async markSeen(conversationId: string): Promise<ChatSessionState | null> {
    const running = this.isConversationBusy(conversationId);
    const meta = await this.store.markSeen(conversationId, running);
    return meta ? toSessionState(meta, running) : null;
  }

  private releaseReservation(conversationId: string, turnId: string): void {
    if (this.reserved.get(conversationId) !== turnId) return;
    this.reserved.delete(conversationId);
    this.notifySettled();
  }

  /** Turns in progress: conversations holding a durable turn or a startup reservation. */
  activeTurnCount(): number {
    return new Set([...this.durable.keys(), ...this.reserved.keys()]).size;
  }

  /** Fired after a turn's durable entry or reservation is dropped (also covers paths with no `done`/`error` event). */
  onTurnSettled(listener: () => void): () => void {
    this.settledListeners.add(listener);
    return () => this.settledListeners.delete(listener);
  }

  private notifySettled(): void {
    for (const l of this.settledListeners) l();
  }

  private signalGroup(pid: number, signal: NodeJS.Signals): void {
    try {
      process.kill(-pid, signal);
    } catch {
      try {
        process.kill(pid, signal);
      } catch {
        // already gone
      }
    }
  }

  /** SIGTERM the turn's group; SIGKILL after the grace only if it is still the same process. */
  private terminateGroup(record: ChatTurnRecord): void {
    this.signalGroup(record.pid, "SIGTERM");
    const turns = this.turns;
    setTimeout(() => {
      void turns?.liveness(record).then((s) => {
        if (s === "alive") this.signalGroup(record.pid, "SIGKILL");
      });
    }, KILL_GRACE_MS).unref?.();
  }

  /**
   * Stop the running interactive turn: SIGTERM its group, settle `stopped`. Idle = no-op.
   * Never settles without having signalled a proven-alive process: liveness unknown
   * (`ps` failing) is retried once, then reported as not stopped.
   */
  async stopTurn(conversationId: string): Promise<{ stopped: boolean }> {
    const d = this.durable.get(conversationId);
    if (!d || d.settling || !this.turns) return { stopped: false };
    const { record } = d;
    let state = await this.turns.liveness(record);
    if (state === "unknown") state = await this.turns.liveness(record);
    if (state === "unknown") {
      this.logger.warn(`stop of turn ${record.turnId}: process liveness unknown, not stopping`);
      return { stopped: false };
    }
    if (d.settling) return { stopped: false };
    if (state === "alive") this.terminateGroup(record);
    await this.settleDurable(d, "stopped");
    return { stopped: true };
  }

  private clearConversationTurnState(conversationId: string): void {
    // The @mention target(s) and any attachment set are one-shot per turn.
    this.toolResults.clearExplicitTarget(conversationId);
    this.toolResults.clearMentions(conversationId);
    this.toolResults.clearAttachmentSetId(conversationId);
  }

  private effectiveModel(tags?: ChatTurnTags, agentModel?: string): string {
    return tags?.model ?? agentModel ?? this.model;
  }
}
