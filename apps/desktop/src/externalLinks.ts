import { BrowserWindow, shell } from "electron";

const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * Raw API responses (chat/run files). Always built here with fully explicit options,
 * never as an allowed `window.open` child, which could inherit the main window's
 * preload (`window.zibbyDesktop`). No preload, sandboxed, default session (the cookie).
 */
const API_WINDOW_OPTIONS = {
  width: 1100,
  height: 800,
  webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
};

/** Opens `url` in a guarded API window: no popups, navigation only within the API origin. */
function openApiWindow(url: string, apiOrigin: string): void {
  const child = new BrowserWindow(API_WINDOW_OPTIONS);
  child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  child.webContents.on("will-navigate", (event, target) => {
    if (classifyUrl(target, apiOrigin) !== "internal") event.preventDefault();
  });
  // will-navigate misses server redirects; a 30x off the API origin must not load here
  // (in remote mode the default session would otherwise be on a foreign page).
  child.webContents.on("will-redirect", (event, target) => {
    if (classifyUrl(target, apiOrigin) !== "internal") event.preventDefault();
  });
  void child.loadURL(url);
}

/**
 * Where a URL the web app tries to open or navigate to should go. `api` is this app's own
 * API origin: its file links need the instance cookie (todo-39), which only the app's
 * session holds, so they open in an app window, never the system browser.
 */
export function classifyUrl(
  url: string,
  appOrigin: string,
  apiOrigin?: string,
): "internal" | "api" | "external" | "blocked" {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "blocked";
  }
  if (parsed.origin === appOrigin) return "internal";
  if (parsed.origin === apiOrigin) return "api";
  return EXTERNAL_PROTOCOLS.has(parsed.protocol) ? "external" : "blocked";
}

/**
 * Keeps the app window on the app: links to any other origin (target=_blank,
 * window.open, or a plain navigation) open in the default browser instead of
 * inside ZibbyOS. API links open in a guarded app window that shares the app's cookie.
 * Non-web schemes (file:, javascript:, custom handlers) are dropped.
 */
export function routeExternalLinks(win: BrowserWindow, appOrigin: string, apiOrigin: string): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    const kind = classifyUrl(url, appOrigin, apiOrigin);
    if (kind === "external") void shell.openExternal(url);
    if (kind === "api") openApiWindow(url, apiOrigin);
    return kind === "internal" ? { action: "allow" } : { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    const kind = classifyUrl(url, appOrigin, apiOrigin);
    if (kind === "internal") return;
    event.preventDefault();
    if (kind === "external") void shell.openExternal(url);
    if (kind === "api") openApiWindow(url, apiOrigin);
  });
}
