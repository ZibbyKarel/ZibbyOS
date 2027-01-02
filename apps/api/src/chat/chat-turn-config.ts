import { type ChatAbout, type ChatModel } from "@zibby/contracts";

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

/** Hard ceiling on one turn; a stuck `claude` is killed and the turn ends in error. */
export const TURN_TIMEOUT_MS = 120_000;
/** Hard ceiling of one turn however many approval cards re-arm its timer (review #8). */
export const TURN_MAX_MS = 20 * 60_000;

/** Grace after SIGTERM before a killed turn's process group gets SIGKILL. */
export const KILL_GRACE_MS = 3_000;

/** A turn's own config files the CLI must read: its `--mcp-config` and its `OPENCODE_CONFIG`. */
export function turnConfigFiles(
  args: readonly string[],
  env?: Record<string, string | undefined>,
): string[] {
  const i = args.indexOf("--mcp-config");
  return [i >= 0 ? (args[i + 1] ?? "") : "", env?.OPENCODE_CONFIG ?? ""].filter(Boolean);
}

/** The per-turn secret configs `writeSecretFile` spills (`<prefix>_<ms>_<hex>.json`). */
export const TURN_SECRET_FILE = /^(mcp-config|opencode-chat)_\d+_[0-9a-f]+\.json$/;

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
export function hiddenBuiltinTools(keep: readonly string[]): string {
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
 * the Claude chat turn loads the operator's user-level setup (`--setting-sources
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
 * read + draft only — pre-approved. Under `--permission-mode auto` the tools off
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
