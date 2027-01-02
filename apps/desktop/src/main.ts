import type { ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import {
  BrowserWindow,
  Menu,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  powerSaveBlocker,
  safeStorage,
  session,
} from "electron";
import {
  API_BASE_URL,
  API_HEALTH_URL,
  API_PORT,
  CANVAS_PORT,
  WEB_HEALTH_URL,
  WEB_PORT,
} from "./config";
import {
  createClipboardSecret,
  createClipboardWatcher,
  fetchWatchSettings,
  refreshWatchOnConfigChange,
  sendClipboardLinks,
  startClipboardWatch,
} from "./clipboardWatch";
import { guardCanvasFrames } from "./canvasFrames";
import { routeExternalLinks } from "./externalLinks";
import { attachFindBar } from "./findBar";
import { findForeignOwner, isPidAlive, readLockFile } from "./instanceLock";
import { INSTANCE_COOKIE, readInstanceToken } from "./instanceToken";
import { type FindCommand, buildMenuTemplate } from "./menu";
import { desktopFileScope, openLocalPath, showLocalPathInFolder } from "./openPath";
import { installPermissionHandlers } from "./permissions";
import { apiEntry, instanceLockFile, logDir, readBuildInfo, webServerEntry } from "./paths";
import {
  type RemoteStore,
  type TokenCodec,
  activeInstance,
  installInstanceAuth,
  installRemoteAuth,
  loadRemoteStore,
  normalizeApiUrl,
  saveRemoteStore,
  upsertInstance,
  verifyInstance,
} from "./remote";
import {
  isHealthy,
  isPortTaken,
  killChild,
  resolveLoginShellPath,
  spawnNodeChild,
  waitForHealthy,
} from "./processes";
import { startSupervised } from "./respawn";
import {
  type UpdateState,
  acknowledgeUpdate,
  checkForUpdates,
  handleUpdateIntent,
  startUpdateChecks,
} from "./updater";
import { describeLeavingLocal } from "./leaveLocal";
import { createSleepBlocker } from "./sleepBlocker";
import { countActiveDownloads, fetchBusyRunCount } from "./updater/activeRuns";
import { attachWebView } from "./webView";

// app.getPath('userData') otherwise derives from package.json's "name"
// (@zibby/desktop) — set before any getPath() call so data lands under
// ~/Library/Application Support/ZibbyOS.
app.setName("ZibbyOS");

let apiChild: ChildProcess | undefined;
let webChild: ChildProcess | undefined;
let mainWindow: BrowserWindow | undefined;
let splashWindow: BrowserWindow | undefined;
let findInWindow: ((command: FindCommand) => void) | undefined;
/**
 * The secret only this process knows: the link collector accepts clipboard links only with it. The API gets
 * just the hash, in its environment; the secret never leaves this process except in the header of the
 * clipboard calls to the local API.
 */
const clipboardSecret = createClipboardSecret();

let quitting = false;

const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;

/** What the web points at, read synchronously by the preload. Never carries a token. */
interface DesktopTarget {
  mode: "local" | "remote";
  apiUrl: string;
  instanceId: string | null;
  name: string | null;
  localName: string | null;
}

let target: DesktopTarget = {
  mode: "local",
  apiUrl: API_BASE_URL,
  instanceId: null,
  name: null,
  localName: null,
};
let remoteStore: RemoteStore = { active: null, local: null, instances: [] };
/** This machine's instance token (local mode only), for the busy-run check before a switch. */
let localToken: string | null = null;

const remoteStoreFile = (): string => path.join(app.getPath("userData"), "remote-instances.json");

/** safeStorage (Keychain) ciphertext as base64. Throws when encryption is unavailable. */
const tokenCodec: TokenCodec = {
  encrypt: (s) => safeStorage.encryptString(s).toString("base64"),
  decrypt: (s) => safeStorage.decryptString(Buffer.from(s, "base64")),
};

const fromWeb = (event: { senderFrame?: { url: string } | null }): boolean =>
  Boolean(event.senderFrame?.url.startsWith(`${WEB_ORIGIN}/`));

/** The API may wait on iCloud to re-download evicted recipes/vault files before it listens. */
const API_STARTUP_TIMEOUT_MS = 600_000;
const WEB_STARTUP_TIMEOUT_MS = 30_000;

const SPLASH_HTML = `<!doctype html><meta charset="utf-8"><style>
:root{color-scheme:light dark;--paper:#f5f5f0;--ink:#16161a}
@media (prefers-color-scheme:dark){:root{--paper:#16161a;--ink:#f5f5f0}}
html,body{margin:0;height:100%;background:var(--paper);color:var(--ink);font-family:"Geist",-apple-system,"Helvetica Neue",sans-serif;overflow:hidden}
body{display:grid;place-content:center;justify-items:center;gap:10px}
h1{margin:0;font-size:34px;font-weight:600;letter-spacing:-.02em}
h1 span{color:#b45309}
p{margin:0;font-size:12px;opacity:.6}
.bar{position:fixed;left:0;right:0;bottom:0;height:1px;background:color-mix(in srgb,var(--ink) 14%,transparent);overflow:hidden}
.bar::after{content:"";display:block;height:1px;width:30%;background:#b45309;animation:run 1.4s ease-in-out infinite}
@keyframes run{from{margin-left:-30%}to{margin-left:100%}}
@media (prefers-reduced-motion:reduce){.bar::after{animation:none;width:100%}}
</style><h1>zibby<span>.</span></h1><p id="s">Starting up…</p><div class="bar"></div>`;

function showSplash(): void {
  splashWindow = new BrowserWindow({
    width: 360,
    height: 160,
    frame: false,
    resizable: false,
    show: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#16161a" : "#f5f5f0",
  });
  void splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(SPLASH_HTML)}`);
}

function closeSplash(): void {
  splashWindow?.close();
  splashWindow = undefined;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) {
      // Window closed but the app (and its servers) still running in the Dock.
      if (serversUp()) createWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(bootstrap).catch(onFatalStartupError);
}

/** Local mode needs both children; remote mode runs only the web. */
function serversUp(): boolean {
  return Boolean(webChild && (apiChild || target.mode === "remote"));
}

async function bootstrap(): Promise<void> {
  remoteStore = loadRemoteStore(remoteStoreFile());
  const remote = activeInstance(remoteStore, tokenCodec);
  const localName = remoteStore.local?.name ?? null;
  // An active id that can't be used (unknown, token won't decrypt) boots local. Clear it, so a
  // later boot where the Keychain answers doesn't silently drop back into remote.
  if (!remote && remoteStore.active !== null) {
    remoteStore = { ...remoteStore, active: null };
    try {
      saveRemoteStore(remoteStoreFile(), remoteStore);
    } catch (err) {
      console.warn(`[desktop] remote store not saved: ${String(err)}`);
    }
  }

  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildMenuTemplate({
        onCheckForUpdates: () => void checkForUpdates({ manual: true }),
        onFind: (command) => findInWindow?.(command),
        onNavigate: navigate,
        // Needs neither the renderer nor the remote: the way back when the remote is asleep.
        onBackToLocal: remote ? () => relaunchInto(null) : undefined,
      }),
    ),
  );
  if (remote) {
    target = {
      mode: "remote",
      apiUrl: remote.apiUrl,
      instanceId: remote.instanceId,
      name: remote.name,
      localName,
    };
    await bootstrapRemote(remote);
    return;
  }

  const owner = findForeignOwner(readLockFile(instanceLockFile()), API_PORT, isPidAlive);
  if (owner) {
    fatal(
      "ZibbyOS can't start",
      `Another ZibbyOS instance (pid ${owner.pid}, port ${owner.port}) owns background work. If it is the dev server: stop it, start ZibbyOS, then start ZibbyOS, then start the dev server again and it will join as secondary.`,
    );
    return;
  }

  const [apiTaken, webTaken] = await Promise.all([isPortTaken(API_PORT), isPortTaken(WEB_PORT)]);
  if (apiTaken || webTaken) {
    const ports = [apiTaken ? API_PORT : undefined, webTaken ? WEB_PORT : undefined]
      .filter(Boolean)
      .join(" and ");
    fatal(
      "ZibbyOS can't start",
      `Port ${ports} is already in use. Probably a second copy of ZibbyOS is running or a stale process was left behind. Quit it and try again. The log is in ${logDir()}.`,
    );
    return;
  }

  // A busy canvas port must not stop the app — canvases just won't load.
  if (await isPortTaken(CANVAS_PORT)) {
    console.warn(`Canvas port ${CANVAS_PORT} is already in use; canvases will be unavailable.`);
  }

  showSplash();
  const loginShellPath = await resolveLoginShellPath();
  const { sourceRoot } = readBuildInfo();

  const apiEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: loginShellPath,
    PORT: String(API_PORT),
    CANVAS_PORT: String(CANVAS_PORT),
    CORS_ORIGIN: `http://localhost:${WEB_PORT}`,
    ZIBBY_ROLE: "primary",
    ZIBBY_CLIPBOARD_INGEST_HASH: clipboardSecret.hash,
    ZIBBY_SOURCE_ROOT: sourceRoot,
    // The top bar shows this and compares it with the newest desktop-v* release.
    ZIBBY_APP_VERSION: app.getVersion(),
  };
  const spawnApi = (): ChildProcess => {
    apiChild = spawnNodeChild(apiEntry(), apiEnv);
    pipeChildLogs(apiChild, "api");
    return apiChild;
  };
  const apiHealthy = startSupervised({
    spawn: spawnApi,
    isQuitting: () => quitting,
    onGiveUp: (retry) => void onApiGivenUp(retry),
    waitHealthy: () =>
      waitForHealthy(API_HEALTH_URL, { timeoutMs: API_STARTUP_TIMEOUT_MS, intervalMs: 500 }),
  });

  webChild = spawnNodeChild(webServerEntry(), {
    ...process.env,
    PATH: loginShellPath,
    PORT: String(WEB_PORT),
    HOSTNAME: "localhost",
  });
  pipeChildLogs(webChild, "web");

  const apiReady = await apiHealthy;
  if (!apiReady) {
    onStartupTimeout("API", API_PORT);
    return;
  }
  const webReady = await waitForHealthy(WEB_HEALTH_URL, {
    timeoutMs: WEB_STARTUP_TIMEOUT_MS,
    intervalMs: 500,
  });
  if (!webReady) {
    onStartupTimeout("web app", WEB_PORT);
    return;
  }

  // The API created the token file before it listened. The web gets it as a header for
  // exactly the API origin, never as a cookie (cookies ignore ports): installInstanceAuth.
  const token = readInstanceToken();
  localToken = token;
  if (!token) {
    console.warn("[desktop] no instance token found; the web app will show the Unlock screen");
  }
  await installInstanceAuth(session.defaultSession, API_BASE_URL, token, WEB_ORIGIN);

  // Remember who this machine is, so remote mode can name it and refuse adding itself.
  if (token) {
    const me = await verifyInstance(API_BASE_URL, token);
    if (me.ok) {
      remoteStore = { ...remoteStore, local: { instanceId: me.instanceId, name: me.name } };
      try {
        saveRemoteStore(remoteStoreFile(), remoteStore);
      } catch (err) {
        console.warn(`[desktop] remote store not saved: ${String(err)}`);
      }
    }
  }
  target = {
    mode: "local",
    apiUrl: API_BASE_URL,
    instanceId: remoteStore.local?.instanceId ?? null,
    name: remoteStore.local?.name ?? null,
    localName: remoteStore.local?.name ?? null,
  };

  closeSplash();
  createWindow();
  startUpdateChecks({
    apiBaseUrl: API_BASE_URL,
    instanceToken: token ?? undefined,
    publish: publishUpdateState,
  });
  if (token) startLocalClipboardWatch(token);
  // Local mode only: in remote mode the transfers run on the other machine.
  startSleepBlocker();
}

let stopClipboardWatch: (() => void) | undefined;

/**
 * The link collector's clipboard watch, local mode only (it needs this machine's API, which this app started,
 * and the secret above). It reads the clipboard only while Settings → Runtime has the watch on, and sends
 * the API nothing but links of supported services.
 */
function startLocalClipboardWatch(instanceToken: string): void {
  if (stopClipboardWatch) return;
  const watcher = createClipboardWatcher({
    // `async` so this type-checks both before and after Electron 44 made readText a Promise.
    readText: async () => clipboard.readText(),
    settings: () => fetchWatchSettings(API_BASE_URL, instanceToken),
    send: (urls) => sendClipboardLinks(API_BASE_URL, instanceToken, clipboardSecret.secret, urls),
  });
  // A change of the setting shows at once: saved by the web here, or seen when a window gets focus.
  refreshWatchOnConfigChange(session.defaultSession, API_BASE_URL, watcher);
  app.on("browser-window-focus", () => watcher.refreshSettings());
  stopClipboardWatch = startClipboardWatch(watcher);
}

/**
 * Remote mode: no lock, no API, no canvas server. Only the local web runs, pointed at the
 * remote API, and main injects the remote token as a header (installRemoteAuth).
 */
async function bootstrapRemote(remote: { apiUrl: string; token: string }): Promise<void> {
  if (await isPortTaken(WEB_PORT)) {
    fatal(
      "ZibbyOS can't start",
      `Port ${WEB_PORT} is already in use. Probably a second copy of ZibbyOS is running or a stale process was left behind. Quit it and try again. The log is in ${logDir()}.`,
    );
    return;
  }

  showSplash();
  const loginShellPath = await resolveLoginShellPath();
  webChild = spawnNodeChild(webServerEntry(), {
    ...process.env,
    PATH: loginShellPath,
    PORT: String(WEB_PORT),
    HOSTNAME: "localhost",
    // The web's Content-Security-Policy (apps/web/middleware.ts) must allow the remote API.
    ZIBBY_DESKTOP_REMOTE_API_URL: remote.apiUrl,
  });
  pipeChildLogs(webChild, "web");

  const webReady = await waitForHealthy(WEB_HEALTH_URL, {
    timeoutMs: WEB_STARTUP_TIMEOUT_MS,
    intervalMs: 500,
  });
  if (!webReady) {
    onStartupTimeout("web app", WEB_PORT);
    return;
  }

  installRemoteAuth(session.defaultSession, remote.apiUrl, remote.token, WEB_ORIGIN);
  // Older versions left the local API's cookie behind; it must not ride requests in remote mode.
  await session.defaultSession.cookies
    .remove(`${API_BASE_URL}/api`, INSTANCE_COOKIE)
    .catch(() => undefined);
  closeSplash();
  createWindow();
  // Unchanged on purpose: nothing listens on the local API, so an update installs at once.
  // It must never get the remote URL or token.
  startUpdateChecks({ apiBaseUrl: API_BASE_URL, publish: publishUpdateState });
}

const SLEEP_CHECK_INTERVAL_MS = 15_000;
const SLEEP_MAX_UNKNOWN_CHECKS = 8; // 2 min at SLEEP_CHECK_INTERVAL_MS
let sleepBlocker: ReturnType<typeof createSleepBlocker> | undefined;
let sleepTimer: NodeJS.Timeout | undefined;

/** Keep the Mac awake while this machine's API transfers a download (long files, lid open). */
function startSleepBlocker(): void {
  if (sleepBlocker) return;
  const blocker = createSleepBlocker({
    count: () => countActiveDownloads(API_BASE_URL, localToken ?? undefined),
    power: powerSaveBlocker,
    maxUnknown: SLEEP_MAX_UNKNOWN_CHECKS,
  });
  sleepBlocker = blocker;
  void blocker.check();
  sleepTimer = setInterval(() => void blocker.check(), SLEEP_CHECK_INTERVAL_MS);
  sleepTimer.unref();
}

function pipeChildLogs(child: ChildProcess, label: "api" | "web"): void {
  mkdirSync(logDir(), { recursive: true });
  const log = createWriteStream(path.join(logDir(), `${label}.log`), { flags: "a" });
  log.write(`\n--- ${new Date().toISOString()} ${label} start ---\n`);
  child.stdout?.on("data", (chunk: Buffer) => {
    log.write(chunk);
    process.stdout.write(`[${label}] ${chunk}`);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    log.write(chunk);
    process.stderr.write(`[${label}] ${chunk}`);
  });
  child.once("exit", (code, signal) => {
    log.write(`--- ${new Date().toISOString()} ${label} exit code=${code} signal=${signal} ---\n`);
    log.end();
  });
}

/** History navigation for the swipe gesture and Cmd+[ / Cmd+]; a no-op at either end. */
function navigate(direction: "back" | "forward"): void {
  const history = mainWindow?.webContents.navigationHistory;
  if (!history) return;
  if (direction === "back" && history.canGoBack()) history.goBack();
  else if (direction === "forward" && history.canGoForward()) history.goForward();
}

function createWindow(): void {
  installPermissionHandlers(session.defaultSession, WEB_ORIGIN);
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    title: windowTitle(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      // Compiled next to main.js (dist/preload.js) — exposes window.zibbyDesktop.
      preload: path.join(__dirname, "preload.js"),
    },
  });
  // The page <title> is a static "ZibbyOS"; main names the machine instead.
  mainWindow.on("page-title-updated", (event) => {
    event.preventDefault();
    mainWindow?.setTitle(windowTitle());
  });
  mainWindow.on("closed", () => {
    mainWindow = undefined;
    findInWindow = undefined;
  });
  // macOS three-finger swipe (the two-finger one is handled in the web app).
  mainWindow.on("swipe", (_event, direction) => {
    if (direction === "left") navigate("back");
    else if (direction === "right") navigate("forward");
  });
  findInWindow = attachFindBar(mainWindow);
  routeExternalLinks(mainWindow, WEB_ORIGIN, new URL(target.apiUrl).origin);
  guardCanvasFrames(mainWindow, CANVAS_PORT);
  attachWebView(mainWindow);
  mainWindow.webContents.on("did-finish-load", () => void publishUpdateState(lastUpdateState));
  void mainWindow.loadURL(`${WEB_ORIGIN}/`);
}

function windowTitle(): string {
  if (target.mode === "remote") {
    return `ZibbyOS — Remote: ${target.name || new URL(target.apiUrl).host}`;
  }
  return target.name ? `ZibbyOS — ${target.name}` : "ZibbyOS";
}

function fatal(title: string, message: string): void {
  dialog.showErrorBox(title, message);
  quitting = true;
  app.exit(1);
}

function onStartupTimeout(what: string, port: number): void {
  closeSplash();
  dialog.showErrorBox(
    "ZibbyOS can't start",
    `The ${what} didn't come up on port ${port} in time. Quit and try again. If it keeps happening, the log is in ${logDir()}.`,
  );
  app.quit();
}

/** The API crashed too many times in a row: the operator decides. */
async function onApiGivenUp(retry: () => void): Promise<void> {
  const { response } = await dialog.showMessageBox({
    type: "error",
    message: "The ZibbyOS API keeps stopping",
    detail: `The log is in ${logDir()}.`,
    buttons: ["Try Again", "Quit"],
    defaultId: 0,
    cancelId: 1,
  });
  // The app may have started quitting while the dialog was open; a second quit would cut it short.
  if (quitting) return;
  if (response === 0) retry();
  else app.quit();
}

function onFatalStartupError(err: unknown): void {
  closeSplash();
  dialog.showErrorBox(
    "ZibbyOS can't start",
    `${err instanceof Error ? err.message : String(err)}\n\nQuit and try again. If it keeps happening, the log is in ${logDir()}.`,
  );
  app.quit();
}

// The web UI's Upgrade button (via preload.ts) — only our own web origin may ask.
ipcMain.handle("zibby:check-for-updates", (event) => {
  if (!event.senderFrame?.url.startsWith(`${WEB_ORIGIN}/`)) return;
  return checkForUpdates({ manual: true });
});

ipcMain.handle("zibby:install-update", (event) => {
  if (!event.senderFrame?.url.startsWith(`${WEB_ORIGIN}/`)) return;
  return checkForUpdates({ manual: true, install: true });
});

/** Kept so a reloaded page gets the open offer again (createWindow, did-finish-load). */
let lastUpdateState: UpdateState = { status: "idle" };

/** The in-app update prompt's state goes to the main window only, and only while it shows our web. */
function publishUpdateState(state: UpdateState): boolean {
  lastUpdateState = state;
  const contents = mainWindow?.webContents;
  if (!contents || contents.isDestroyed() || !contents.getURL().startsWith(`${WEB_ORIGIN}/`)) {
    return false;
  }
  contents.send("zibby:update-state", state);
  return true;
}

// The in-app update prompt: an ack (else the native dialog asks) and one of three intents. The
// updater validates the intent and decides version, URL and path from its own state.
ipcMain.on("zibby:update-ack", (event) => {
  if (fromWeb(event)) acknowledgeUpdate();
});
ipcMain.on("zibby:update-intent", (event, intent: unknown) => {
  if (fromWeb(event)) handleUpdateIntent(intent);
});

// The chat folder panel: open a file in its default app — only our web origin may ask, and the
// path passes the same browse-root policy as the API's file registry (openPath.ts).
ipcMain.handle("zibby:open-path", async (event, p: unknown) => {
  if (!event.senderFrame?.url.startsWith(`${WEB_ORIGIN}/`)) return "not allowed";
  // Remote paths are on the other machine; opening them here would hit the wrong file.
  if (target.mode === "remote") return "not allowed";
  return openLocalPath(p, await desktopFileScope(app.getPath("home")));
});

// Downloads "Open folder": show a finished file selected in Finder. Same guards as open-path; the
// file must exist and pass the location policy (revealing runs nothing, so any file type is fine).
ipcMain.handle("zibby:show-in-folder", async (event, p: unknown) => {
  if (!event.senderFrame?.url.startsWith(`${WEB_ORIGIN}/`)) return "not allowed";
  if (target.mode === "remote") return "not allowed";
  return showLocalPathInFolder(p, await desktopFileScope(app.getPath("home")));
});

// DirectoryPickerField: the native folder dialog. Same guards as open-path: our web origin only,
// and never in remote mode (a path chosen here would be meaningless on the other machine).
// Since Electron 43 a dialog with no `defaultPath` opens in Downloads instead of where the
// operator last was, so the last pick is remembered for this run.
let lastPickedDirectory: string | undefined;

ipcMain.handle(
  "zibby:pick-directory",
  async (event, defaultPath: unknown): Promise<string | null> => {
    if (!event.senderFrame?.url.startsWith(`${WEB_ORIGIN}/`)) return null;
    if (target.mode === "remote") return null;
    const options: Electron.OpenDialogOptions = {
      properties: ["openDirectory", "createDirectory"],
      defaultPath:
        typeof defaultPath === "string" && defaultPath ? defaultPath : lastPickedDirectory,
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    const picked = result.canceled ? null : (result.filePaths[0] ?? null);
    if (picked) lastPickedDirectory = path.dirname(picked);
    return picked;
  },
);

// Remote mode (todo-40). The preload reads the target synchronously at load, so every path
// must set returnValue or the renderer freezes.
ipcMain.on("zibby:target", (event) => {
  event.returnValue = fromWeb(event) ? { ...target } : null;
});

ipcMain.handle("zibby:instances-list", async (event) => {
  if (!fromWeb(event)) return [];
  return Promise.all(
    remoteStore.instances.map(async (i) => ({
      instanceId: i.instanceId,
      name: i.name,
      apiUrl: i.apiUrl,
      online: await isHealthy(`${i.apiUrl}/api/health`, 1500),
      active: target.mode === "remote" && target.instanceId === i.instanceId,
    })),
  );
});

type AddResult =
  | { ok: true; instanceId: string; name: string }
  | { ok: false; error: "url" | "token" | "unreachable" | "storage" | "self" };

ipcMain.handle(
  "zibby:instances-add",
  async (event, rawUrl: unknown, rawToken: unknown): Promise<AddResult> => {
    if (!fromWeb(event)) return { ok: false, error: "url" };
    const apiUrl = typeof rawUrl === "string" ? normalizeApiUrl(rawUrl) : null;
    if (!apiUrl) return { ok: false, error: "url" };
    const token = typeof rawToken === "string" ? rawToken.trim() : "";
    if (!token) return { ok: false, error: "token" };
    // Never store plaintext, and never send the token anywhere we can't keep it.
    if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: "storage" };
    const verified = await verifyInstance(apiUrl, token);
    if (!verified.ok) return verified;
    if (verified.instanceId === remoteStore.local?.instanceId) return { ok: false, error: "self" };
    try {
      const next = upsertInstance(
        remoteStore,
        { instanceId: verified.instanceId, name: verified.name, apiUrl, token },
        tokenCodec,
      );
      saveRemoteStore(remoteStoreFile(), next);
      remoteStore = next;
    } catch (err) {
      console.warn(`[desktop] remote instance not stored: ${String(err)}`);
      return { ok: false, error: "storage" };
    }
    if (target.mode === "remote" && target.instanceId === verified.instanceId) {
      installRemoteAuth(session.defaultSession, apiUrl, token, WEB_ORIGIN);
    }
    return { ok: true, instanceId: verified.instanceId, name: verified.name };
  },
);

ipcMain.handle(
  "zibby:instances-switch",
  async (event, rawId: unknown): Promise<"cancelled" | "switching"> => {
    if (!fromWeb(event)) return "cancelled";
    const id = typeof rawId === "string" ? rawId : null;
    if (rawId !== null && id === null) return "cancelled";
    const current = target.mode === "remote" ? target.instanceId : null;
    if (id === current) return "cancelled";
    // Only switch to an instance whose token still decrypts; otherwise boot would fall back.
    if (id !== null && !activeInstance({ ...remoteStore, active: id }, tokenCodec)) {
      return "cancelled";
    }
    if (target.mode === "local" && !(await confirmLeavingLocal())) return "cancelled";
    return relaunchInto(id) ? "switching" : "cancelled";
  },
);

/** Persists the active instance (null is this computer) and relaunches into it. */
function relaunchInto(id: string | null): boolean {
  try {
    remoteStore = { ...remoteStore, active: id };
    saveRemoteStore(remoteStoreFile(), remoteStore);
  } catch (err) {
    console.warn(`[desktop] remote switch not saved: ${String(err)}`);
    return false;
  }
  app.relaunch();
  app.quit(); // before-quit stops the children
  return true;
}

/** The relaunch stops this machine's API, so busy (or unknown) runs need a yes. */
async function confirmLeavingLocal(): Promise<boolean> {
  let busy: number | null;
  try {
    busy = await fetchBusyRunCount(API_BASE_URL, localToken ?? undefined);
  } catch {
    busy = null;
  }
  if (busy === 0) return true;
  const opts = {
    type: "warning" as const,
    buttons: ["Switch Anyway", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    ...describeLeavingLocal(busy),
  };
  const { response } = mainWindow
    ? await dialog.showMessageBox(mainWindow, opts)
    : await dialog.showMessageBox(opts);
  return response === 0;
}

// Standard macOS behaviour: closing the window keeps the app (and its
// servers) running in the Dock. Cmd+Q quits.
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (!mainWindow && serversUp()) createWindow();
});

/**
 * The web holds a delete back while its Undo toast is up and sends it on `pagehide`. Quitting kills
 * the API before the page ever unloads, so fire that event first and give the request a moment.
 */
const QUIT_FLUSH_MS = 700;
async function flushWebBeforeQuit(): Promise<void> {
  const contents = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : undefined;
  if (!contents || contents.isDestroyed()) return;
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  try {
    await Promise.race([
      contents.executeJavaScript('window.dispatchEvent(new Event("pagehide"))'),
      wait(QUIT_FLUSH_MS),
    ]);
    await wait(QUIT_FLUSH_MS);
  } catch {
    // A page that can't run the script has nothing pending.
  }
}

app.on("before-quit", (event) => {
  if (quitting) return;
  quitting = true;
  event.preventDefault();
  clearInterval(sleepTimer);
  stopClipboardWatch?.();
  sleepBlocker?.dispose();
  void flushWebBeforeQuit()
    .then(() =>
      Promise.all([
        apiChild ? killChild(apiChild) : Promise.resolve(),
        webChild ? killChild(webChild) : Promise.resolve(),
      ]),
    )
    .then(() => app.exit(0));
});
