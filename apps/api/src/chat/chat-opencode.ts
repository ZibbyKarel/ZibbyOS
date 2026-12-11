import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { bluecodeConfigPart } from "../ai-providers/bluecode-provider";
import { agentBaseEnv } from "../shared/agent-env";
import type { ChatStreamEvent } from "./chat-stream-parser";
import { type ChatTurnProfile, DEFAULT_TURN_PROFILE } from "./chat-turn-profile";

/** The gate plugin an opencode chat turn loads (A25/A33): holds a gated call for the operator's inline approval. */
export const OPENCODE_CHAT_GATE_PLUGIN = path.resolve(__dirname, "opencode-chat-gate");

/** The opencode agent id the chat's system prompt is defined under. */
const OPENCODE_CHAT_AGENT = "zibby";

/** opencode names an MCP tool `<server>_<tool>`; ids outside this set can't be matched safely. */
const OPENCODE_MCP_ID = /^[A-Za-z0-9_-]+$/;

/** Built-in tools a chat turn may use — mirrors the gate plugin's `CHAT_BUILTIN_TOOLS`. */
export const OPENCODE_CHAT_BUILTIN_TOOLS = ["shell", "bash", "read", "grep", "glob", "list"];

/** Server ids that would shadow opencode's own `opencode_*` / `browser_*` tools. */
const RESERVED_IDS = new Set(["opencode", "browser"]);

/**
 * Appended to the system prompt on opencode (A33), so the model knows what it has and
 * where a risky step goes instead of pretending or retrying.
 */
export const OPENCODE_CHAT_NOTE =
  "Běžíš na enginu opencode. Máš shell, čtení souborů (read/grep/glob), MCP servery zibby, " +
  "zibby-kb a zibby-browser, operátorovy vlastní MCP servery a — když je operátor přihlášený — " +
  "Atlassian (Jira, Confluence) a Figmu. Slack tu nemáš. Web procházej jen nástroji " +
  "zibby-browser_browser_* (bezhlavý prohlížeč s trvalým profilem, operátor ho sleduje v " +
  "pravém panelu); jiné Playwright servery tu nejsou. V přihlášeném účtu připojené služby " +
  "pracuj přes zibby-browser-<služba>_browser_* (jen připojené služby; " +
  "přihlašovací údaje nikdy nezadáváš). Tah z kanálu (Slack, " +
  "schránka, předání) prohlížeč nemá: když zibby-browser chybí, web neprocházej. " +
  "Neškodné příkazy a čtení gate chatu pustí " +
  "rovnou. Rizikový krok (push, mazání, přepis souboru, zápis přes MCP, publikace) se " +
  "zastaví a operátor ho schválí nebo zamítne kartou přímo v chatu; schválení platí jen pro " +
  "ten jeden příkaz a čeká se na něj nejvýše pár minut, takže prostě zavolej nástroj a " +
  "počkej. Zamítnutí nebo vypršení je konečné: příkaz nezkoušej znovu ani obcházet jinou " +
  "cestou, zeptej se operátora, co dál. Zakázané akce (merge, deploy, platby) kartu nedostanou " +
  "a jsou odmítnuty. create_task používej jen pro asynchronní nebo dlouhou práci; odpovědi " +
  "do review vláken PR navrhuj přes propose_pr_replies. Server, který hlásí, že potřebuje " +
  "přihlášení, prostě vynech.";

/**
 * A33 — remote MCP servers every opencode chat turn mounts (OAuth, public endpoints with
 * dynamic client registration). opencode keys a server's stored OAuth credential by
 * `sha1(name + "\0" + url)`, so these exact names + URLs are what the operator logs in
 * to once (`opencode mcp auth <name>`, see docs/api/chat.md); until then opencode marks
 * the server `needs_auth` and the turn runs without it. No Slack: its official MCP has
 * no dynamic client registration.
 */
export const OPENCODE_CHAT_REMOTE_SERVERS: Record<string, Record<string, unknown>> = {
  atlassian: { type: "http", url: "https://mcp.atlassian.com/v1/mcp" },
  figma: { type: "http", url: "https://mcp.figma.com/mcp" },
};

/** Operator servers the chat never mounts, whatever their config says (operator: "serena nechci"). */
export const OPENCODE_CHAT_EXCLUDED_SERVERS = new Set(["serena"]);

/**
 * Playwright MCP servers (by id or by command): they open their own headed window, so the
 * opencode chat uses only ZibbyOS's `zibby-browser` instead.
 */
export function isPlaywrightMcpServer(id: string, config: Record<string, unknown>): boolean {
  if (/playwright/i.test(id)) return true;
  const parts = [config.command, ...(Array.isArray(config.args) ? config.args : [])].filter(
    (p): p is string => typeof p === "string",
  );
  return parts.some((p) => p.includes("@playwright/mcp") || p.includes("playwright-mcp"));
}

/**
 * A browser tool (`zibby-browser[-<service>]_*`, any `<server>_browser_*`) — mirrors the gate
 * plugin's `isBrowserTool`. The chat gate only judges remote turns, which get no browser.
 */
export function isChatBrowserTool(tool: string): boolean {
  return /^zibby-browser|(^|_)browser_/.test(tool);
}

/** `npm prefix -g` for the node running us (`<prefix>/bin/node`); tests may override it. */
export const globalNpmRoot = path.resolve(process.execPath, "../../lib/node_modules");

/**
 * `npx [-y] <pkg>[@latest] …` → the globally installed bin of `<pkg>` (opencode waits only ~2 s
 * for an MCP server and `npx` startup eats that); anything else is returned unchanged.
 */
export function preferGlobalBin(
  command: unknown,
  args: unknown[],
  root = globalNpmRoot,
): unknown[] {
  if (command !== "npx") return [command, ...args];
  const rest = args.filter((a) => a !== "-y" && a !== "--yes");
  const spec = rest[0];
  const m = typeof spec === "string" ? /^(@?[^@]+)(?:@latest)?$/.exec(spec) : null;
  if (!m?.[1]) return [command, ...args];
  try {
    const dir = path.join(root, m[1]);
    const bin = (
      JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { bin?: unknown }
    ).bin;
    const rel = typeof bin === "string" ? bin : Object.values(bin ?? {})[0];
    const file = typeof rel === "string" ? path.join(dir, rel) : "";
    if (file && existsSync(file)) return [file, ...rest.slice(1)];
  } catch {
    // not installed globally — keep npx
  }
  return [command, ...args];
}

/**
 * A Claude `mcpServers` entry → opencode's `mcp.servers` shape (stdio → local, http/sse →
 * remote). A remote server that brings its own headers (ZibbyOS's bearer-token servers)
 * has OAuth off; any other remote keeps opencode's OAuth auto-detection (A33).
 */
export function toOpencodeMcpServer(config: Record<string, unknown>): Record<string, unknown> {
  if (typeof config.url === "string" && config.type !== "stdio") {
    return {
      type: "remote",
      url: config.url,
      ...(config.headers ? { headers: config.headers, oauth: false } : {}),
      codemode: false,
    };
  }
  return {
    type: "local",
    command: preferGlobalBin(config.command, Array.isArray(config.args) ? config.args : []),
    ...(config.env ? { environment: config.env } : {}),
    codemode: false,
  };
}

/** The mounted server ids an opencode turn can use (reserved / unmatchable ids dropped). */
export function opencodeChatServerIds(servers: Record<string, unknown>): string[] {
  return Object.keys(servers).filter((id) => OPENCODE_MCP_ID.test(id) && !RESERVED_IDS.has(id));
}

/**
 * The per-turn opencode config (written 0600 by the caller, passed as `OPENCODE_CONFIG`):
 * the chat prompt as the `zibby` agent, the turn's MCP servers, and fail-closed
 * permissions — deny everything, allow the shell + file-read built-ins (A33) and
 * `<server>_*` of the mounted servers (verified on 2.2.7: the denied built-ins — write,
 * edit, patch, `execute`, web — disappear from the toolset; `skill` stays listed and the
 * plugin refuses it). The gate plugin judges every allowed call. No `--auto`.
 */
export function buildOpencodeChatConfig(
  system: string,
  mcpServers: Record<string, Record<string, unknown>>,
  /** Mounted MCP tools (`<server>_<tool>`) still denied — rules match last-wins (verified). */
  denyTools: readonly string[] = [],
  /** `interactive`: allow everything, no gate plugin (terminal parity). */
  profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
): { config: Record<string, unknown>; serverIds: string[] } {
  const interactive = profile === "interactive";
  const serverIds = opencodeChatServerIds(mcpServers);
  const servers = Object.fromEntries(
    serverIds.map((id) => [id, toOpencodeMcpServer(mcpServers[id] ?? {})]),
  );
  return {
    serverIds,
    config: {
      agents: { [OPENCODE_CHAT_AGENT]: { mode: "primary", system } },
      permissions: [
        ...(interactive
          ? [{ action: "*", resource: "*", effect: "allow" }]
          : [
              { action: "*", resource: "*", effect: "deny" },
              ...OPENCODE_CHAT_BUILTIN_TOOLS.map((action) => ({
                action,
                resource: "*",
                effect: "allow",
              })),
              ...serverIds.map((id) => ({ action: `${id}_*`, resource: "*", effect: "allow" })),
            ]),
        ...denyTools.map((action) => ({ action, resource: "*", effect: "deny" })),
      ],
      plugins: interactive ? [] : [OPENCODE_CHAT_GATE_PLUGIN],
      ...(serverIds.length ? { mcp: { servers } } : {}),
      ...bluecodeConfigPart(),
    },
  };
}

/**
 * `opencode run` argv for one chat turn: attached to the turn's own `opencode serve`
 * (`server`, started with the same per-turn env) for live deltas, else `--standalone`.
 */
export function opencodeChatArgs(
  model: string,
  sessionId: string | null,
  text: string,
  server?: string,
): string[] {
  return [
    "run",
    ...(server ? ["--server", server] : ["--standalone"]),
    "--format",
    "json",
    "-m",
    model,
    "--agent",
    OPENCODE_CHAT_AGENT,
    ...(sessionId ? ["--session", sessionId] : []),
    "--",
    text,
  ];
}

/**
 * Actions the chat never runs SILENTLY whatever the rules say: file effects (an `overwrite`
 * would let it rewrite its own gate rules) and MCP calls (their rules can be scoped per
 * server, which this action-level list can't see). The chat gate asks for an inline approval
 * for these instead of refusing.
 */
export const CHAT_NEVER_ACTIONS = new Set([
  "overwrite",
  "move",
  "delete",
  "mcp.read",
  "mcp.write",
  // A shell form the classifier can't see into (chat gate plugin): always a card.
  "shell.opaque",
]);

/**
 * The env of an opencode chat turn: no inherited `OPENCODE_*` (only ours), project config
 * off, `PWD` pinned to the spawn dir (opencode takes its project dir from `$PWD`), and the
 * mounted server ids + the per-turn denied tools for the gate plugin (which denies them
 * again on top of the config's rules).
 */
export function opencodeChatEnv(
  configFile: string,
  cwd: string,
  serverIds: readonly string[],
  denyTools: readonly string[] = [],
  gate?: { url: string; token: string; deadlineS: number },
  profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
): NodeJS.ProcessEnv {
  const env = agentBaseEnv();
  for (const key of Object.keys(env)) if (key.startsWith("OPENCODE_")) delete env[key];
  const claudePath = process.env.OPENCODE_CLAUDE_PATH ?? process.env.CLAUDE_BIN;
  return {
    ...env,
    OPENCODE_CONFIG: configFile,
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    PWD: cwd,
    ZIBBY_CHAT_MCP_SERVERS: serverIds.join(","),
    ZIBBY_CHAT_DENY_TOOLS: denyTools.join(","),
    ...(gate && profile !== "interactive"
      ? {
          ZIBBY_CHAT_GATE_URL: gate.url,
          ZIBBY_CHAT_GATE_TOKEN: gate.token,
          ZIBBY_CHAT_GATE_DEADLINE_S: String(gate.deadlineS),
        }
      : {}),
    ...(claudePath ? { OPENCODE_CLAUDE_PATH: claudePath } : {}),
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/**
 * One `opencode run --format json` line → chat stream events. Text arrives as whole parts
 * (`block: true`), not token deltas. A `tool_use` arrives finished; its `<server>_<tool>`
 * name is mapped to Claude's `mcp__<server>__<tool>` for a mounted server, and a blocked
 * or failed call carries `failed: true`. There is no `result` line: the turn ends on exit.
 */
export function parseOpencodeChatLine(
  line: string,
  serverIds: readonly string[] = [],
): ChatStreamEvent[] {
  let event: unknown;
  try {
    event = JSON.parse(line.trim());
  } catch {
    return [];
  }
  if (!isRecord(event)) return [];
  const out: ChatStreamEvent[] = [];
  if (typeof event.sessionID === "string")
    out.push({ type: "session", sessionId: event.sessionID });
  const part = isRecord(event.part) ? event.part : {};
  if (event.type === "text" && typeof part.text === "string" && part.text.trim()) {
    out.push({ type: "delta", text: part.text, block: true });
  } else if (event.type === "tool_use" && typeof part.tool === "string") {
    const state = isRecord(part.state) ? part.state : {};
    const server = [...serverIds]
      .sort((a, b) => b.length - a.length)
      .find((id) => (part.tool as string).startsWith(`${id}_`));
    out.push({
      type: "tool",
      name: server ? `mcp__${server}__${part.tool.slice(server.length + 1)}` : part.tool,
      input: state.input ?? null,
      id: typeof part.id === "string" ? part.id : "",
      ...(state.status === "error" ? { failed: true } : {}),
    });
  } else if (event.type === "error") {
    const err = isRecord(event.error) ? event.error : {};
    out.push({ type: "error", message: `opencode: ${String(err.message ?? err.type ?? "error")}` });
  }
  return out;
}
