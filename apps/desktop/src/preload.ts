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
  /** Chat folder panel: open a file in its default app. Resolves to an error text, "" on success. */
  openPath: (path: string): Promise<string> => ipcRenderer.invoke("zibby:open-path", path),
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
