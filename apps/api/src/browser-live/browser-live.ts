import { existsSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { BrowserLiveEvent } from "@zibby/contracts";
import { zibbyHome } from "../shared/data-dir";

/** The profile the chat's own browser (`zibby-browser` MCP server) persists its logins in. */
export const CHAT_BROWSER_PROFILE = "chat";

export function browserProfilesDir(): string {
  return process.env.TEST_BROWSER_PROFILES_DIR ?? `${zibbyHome()}/browser-profiles`;
}

/** `playwright-mcp` next to the running node (nvm layout, as in the hand-made recipes), else from PATH. */
export function playwrightMcpCommand(): string {
  const sibling = path.join(path.dirname(process.execPath), "playwright-mcp");
  return existsSync(sibling) ? sibling : "playwright-mcp";
}

/**
 * playwright-mcp config that makes Chromium ALSO listen for CDP on a random free port (0 = the OS
 * picks; Chromium binds 127.0.0.1 only and writes the port to `<profile>/DevToolsActivePort`).
 * Playwright keeps driving over its own pipe, so this is purely an extra door for the live view.
 */
const LIVE_CONFIG = { browser: { launchOptions: { args: ["--remote-debugging-port=0"] } } };

/** Writes (once) the shared config file under `dir` and returns its path. */
export function ensureLiveConfig(dir: string): string {
  const file = path.join(dir, ".live-cdp.json");
  const body = `${JSON.stringify(LIVE_CONFIG, null, 2)}\n`;
  if (!existsSync(file) || readFileSync(file, "utf8") !== body) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, body);
  }
  return file;
}

/**
 * The browser every agent-driven profile runs on. playwright-mcp's own default is the `chrome`
 * channel (the operator's installed Google Chrome, NOT Playwright's bundled Chromium); it is
 * pinned with `--browser` so Connect (which opens the same app) and the agents cannot drift apart.
 */
export const AGENT_BROWSER = "chrome";

/**
 * Flags the Connect (sign-in) window shares with the Chrome playwright-mcp launches: the mock
 * keychain + basic password store (cookie encryption key, so the agent can decrypt the login) and
 * `--disable-blink-features=AutomationControlled` (playwright-mcp adds it too; without it a site
 * that fingerprints automation could treat the two sessions differently).
 */
export const AGENT_CHROME_FLAGS = [
  "--use-mock-keychain",
  "--password-store=basic",
  "--disable-blink-features=AutomationControlled",
  "--no-first-run",
  "--no-default-browser-check",
];

/** Args that open `url` headed in the agent's browser binary on the agent's profile directory. */
export function agentChromeArgs(profilePath: string, url: string): string[] {
  return [...AGENT_CHROME_FLAGS, `--user-data-dir=${profilePath}`, url];
}

/**
 * True when a live Chrome process holds the profile (`SingletonLock` -> `<host>-<pid>` symlink
 * whose pid is alive). A stale lock from a crash does not count.
 */
export function profileInUse(profilePath: string): boolean {
  try {
    const pid = Number(readlinkSync(path.join(profilePath, "SingletonLock")).split("-").pop());
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM = alive but not ours; ENOENT/ESRCH/EINVAL = no lock / dead / not a symlink
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** playwright-mcp args for an agent-driven browser: headless (no separate window), live-viewable. */
export function liveBrowserArgs(
  profilesDir: string,
  profile: string,
  configDir = profilesDir,
): string[] {
  return [
    "--browser",
    AGENT_BROWSER,
    "--headless",
    "--user-data-dir",
    path.resolve(profilesDir, profile),
    "--config",
    ensureLiveConfig(configDir),
  ];
}

/** Name prefix of the per-service browsers (`zibby-browser-<serviceId>`) a chat mounts. */
export const SERVICE_BROWSER_PREFIX = "zibby-browser-";

/** A headless, live-viewable playwright-mcp server on one persistent profile. */
export function serviceBrowserMcpServer(
  profilesDir: string,
  profile: string,
  configDir: string,
): Record<string, unknown> {
  return {
    type: "stdio",
    command: playwrightMcpCommand(),
    args: liveBrowserArgs(profilesDir, profile, configDir),
  };
}

/** The `zibby-browser` MCP server every chat turn mounts: the browser the side panel shows. */
export function chatBrowserMcpServer(configDir: string): Record<string, unknown> {
  return serviceBrowserMcpServer(browserProfilesDir(), CHAT_BROWSER_PROFILE, configDir);
}

/** The CDP port Chromium wrote into a profile dir; null when absent or not a plausible port. */
export function readDevToolsPort(profilePath: string): number | null {
  try {
    const port = Number(
      readFileSync(path.join(profilePath, "DevToolsActivePort"), "utf8").split("\n")[0],
    );
    return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

export interface CdpTarget {
  id: string;
  type: string;
  url: string;
  title: string;
}

/** The tab to mirror: the first real page (Chromium lists the most recently active first). */
export function pickPageTarget(targets: readonly CdpTarget[]): CdpTarget | null {
  return targets.find((t) => t.type === "page" && /^[A-Za-z0-9]+$/.test(t.id)) ?? null;
}

/** The slice of a WebSocket the relay needs, so tests can fake it. */
export interface CdpSocket {
  send(data: string): void;
  addEventListener(type: "message", cb: (e: { data: unknown }) => void): void;
}

/**
 * Starts `Page.startScreencast` on a page-target socket and turns every frame into a `frame`
 * event, acking it (Chromium sends no further frame until the previous one is acked).
 */
export function relayScreencast(ws: CdpSocket, emit: (event: BrowserLiveEvent) => void): void {
  ws.addEventListener("message", (e) => {
    if (typeof e.data !== "string") return;
    let msg: { method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    if (msg.method !== "Page.screencastFrame" || !msg.params) return;
    const { data, sessionId, metadata } = msg.params as {
      data?: unknown;
      sessionId?: unknown;
      metadata?: { deviceWidth?: number; deviceHeight?: number };
    };
    if (typeof data !== "string" || typeof sessionId !== "number") return;
    emit({
      type: "frame",
      data,
      width: metadata?.deviceWidth ?? 0,
      height: metadata?.deviceHeight ?? 0,
    });
    ws.send(JSON.stringify({ id: 2, method: "Page.screencastFrameAck", params: { sessionId } }));
  });
  ws.send(
    JSON.stringify({
      id: 1,
      method: "Page.startScreencast",
      params: { format: "jpeg", quality: 60, maxWidth: 1280, maxHeight: 1280, everyNthFrame: 1 },
    }),
  );
}
