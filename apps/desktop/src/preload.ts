import { contextBridge, ipcRenderer } from "electron";

/** Mirrors `WebNavState` / `WebNavCommand` in webView.ts (a preload can't import app code). */
export interface DesktopWebNavState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

/** Mirrors `DesktopTarget` in main.ts and apps/web/state/desktopTarget.ts. Never holds a token. */
export interface DesktopTarget {
  mode: "local" | "remote";
  apiUrl: string;
  instanceId: string | null;
  name: string | null;
  localName: string | null;
}

export interface DesktopInstance {
  instanceId: string;
  name: string;
  apiUrl: string;
  online: boolean;
  active: boolean;
}

export type DesktopAddInstanceResult =
  | { ok: true; instanceId: string; name: string }
  | { ok: false; error: "url" | "token" | "unreachable" | "storage" | "self" };

/** Mirrors `UpdateState` in updater/index.ts and apps/web/features/desktop-update/desktopUpdate.ts. */
export interface DesktopUpdateState {
  status: "idle" | "available" | "downloading" | "ready" | "error";
  version?: string;
  notes?: string;
  progress?: number;
  error?: string;
}

// Listening from preload load on, so an offer sent before React mounts is replayed to it.
let lastUpdateState: DesktopUpdateState | undefined;
const updateSubscribers = new Set<(state: DesktopUpdateState) => void>();
ipcRenderer.on("zibby:update-state", (_e, state: DesktopUpdateState) => {
  lastUpdateState = state;
  for (const cb of updateSubscribers) cb(state);
});

/**
 * The one bridge the web UI gets into the app: the top-bar Upgrade button runs the
 * same updater as the app menu's "Check for Updates…", and `web` drives the chat side-panel
 * browser. Read in apps/web as `window.zibbyDesktop` (absent in a plain browser).
 */
contextBridge.exposeInMainWorld("zibbyDesktop", {
  /** Read once, synchronously, so the web's API_URL can stay a module constant. */
  target: ipcRenderer.sendSync("zibby:target") as DesktopTarget | null,
  /** Remote mode (todo-40). The token passes to main once, on add, and never comes back. */
  instances: {
    list: (): Promise<DesktopInstance[]> => ipcRenderer.invoke("zibby:instances-list"),
    add: (apiUrl: string, token: string): Promise<DesktopAddInstanceResult> =>
      ipcRenderer.invoke("zibby:instances-add", apiUrl, token),
    /** Relaunches the app into that instance; null is this computer. */
    switchTo: (instanceId: string | null): Promise<"cancelled" | "switching"> =>
      ipcRenderer.invoke("zibby:instances-switch", instanceId),
  },
  checkForUpdates: (): Promise<void> => ipcRenderer.invoke("zibby:check-for-updates"),
  /** Settings → Updates: download and install straight away, no Update/Later question. */
  installUpdate: (): Promise<void> => ipcRenderer.invoke("zibby:install-update"),
  /**
   * The in-app update prompt: state in, one of three intents out. Main picks the version, URL
   * and path itself; nothing else can be sent.
   */
  update: {
    onState: (cb: (state: DesktopUpdateState) => void): (() => void) => {
      updateSubscribers.add(cb);
      if (lastUpdateState) cb(lastUpdateState);
      return () => updateSubscribers.delete(cb);
    },
    ack: (): void => ipcRenderer.send("zibby:update-ack"),
    intent: (intent: "install" | "later" | "skip"): void =>
      ipcRenderer.send("zibby:update-intent", intent),
  },
  /** Chat folder panel: open a file in its default app. Resolves to an error text, "" on success. */
  openPath: (path: string): Promise<string> => ipcRenderer.invoke("zibby:open-path", path),
  /** Downloads: show a local file selected in Finder. Resolves to an error text, "" on success. */
  showInFolder: (path: string): Promise<string> => ipcRenderer.invoke("zibby:show-in-folder", path),
  /** Native folder dialog (DirectoryPickerField). Resolves to the chosen path, null on cancel or when refused. */
  pickDirectory: (defaultPath?: string): Promise<string | null> =>
    ipcRenderer.invoke("zibby:pick-directory", defaultPath),
  web: {
    open: (url: string): void => ipcRenderer.send("zibby:web-open", url),
    setBounds: (b: { x: number; y: number; width: number; height: number }): void =>
      ipcRenderer.send("zibby:web-bounds", b),
    hide: (): void => ipcRenderer.send("zibby:web-hide"),
    back: (): void => ipcRenderer.send("zibby:web-nav", { type: "back" }),
    forward: (): void => ipcRenderer.send("zibby:web-nav", { type: "forward" }),
    reload: (): void => ipcRenderer.send("zibby:web-nav", { type: "reload" }),
    go: (url: string): void => ipcRenderer.send("zibby:web-nav", { type: "go", url }),
    openExternal: (): void => ipcRenderer.send("zibby:web-external"),
    onState: (cb: (state: DesktopWebNavState) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, state: DesktopWebNavState) => cb(state);
      ipcRenderer.on("zibby:web-state", listener);
      return () => ipcRenderer.off("zibby:web-state", listener);
    },
  },
});
