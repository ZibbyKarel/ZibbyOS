import { isRemoteMode } from "../../state/desktopTarget";

/** Navigation state of the desktop side-panel browser (mirrors `WebNavState` in apps/desktop). */
export interface DesktopWebState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

/** `window.zibbyDesktop.web` — the preload bridge to the Electron WebContentsView. */
export interface DesktopWebBridge {
  open: (url: string) => void;
  setBounds: (b: { x: number; y: number; width: number; height: number }) => void;
  hide: () => void;
  back: () => void;
  forward: () => void;
  reload: () => void;
  go: (url: string) => void;
  openExternal: () => void;
  onState: (cb: (state: DesktopWebState) => void) => () => void;
}

/** The bridge inside ZibbyOS.app; null in a plain browser or on the phone. */
export function getDesktopWeb(): DesktopWebBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { zibbyDesktop?: { web?: DesktopWebBridge } }).zibbyDesktop;
  return bridge?.web ?? null;
}

/** `window.zibbyDesktop.openPath` — opens a local file in its default app; resolves to an error text, "" on success. */
export type DesktopOpenPath = (path: string) => Promise<string>;

/** The default-app opener inside ZibbyOS.app; null in a plain browser, on the phone or in remote mode (the path is on the other computer). */
export function getDesktopOpenPath(): DesktopOpenPath | null {
  if (typeof window === "undefined" || isRemoteMode()) return null;
  const bridge = (window as unknown as { zibbyDesktop?: { openPath?: DesktopOpenPath } })
    .zibbyDesktop;
  return bridge?.openPath ?? null;
}

/** `window.zibbyDesktop.pickDirectory` — native folder dialog; resolves to the chosen path, null on cancel. */
export type DesktopPickDirectory = (defaultPath?: string) => Promise<string | null>;

/** The folder dialog inside ZibbyOS.app; null in a plain browser, on the phone or in remote mode (the path would be on the other computer). */
export function getDesktopPickDirectory(): DesktopPickDirectory | null {
  if (typeof window === "undefined" || isRemoteMode()) return null;
  const bridge = (window as unknown as { zibbyDesktop?: { pickDirectory?: DesktopPickDirectory } })
    .zibbyDesktop;
  return bridge?.pickDirectory ?? null;
}

/** `window.zibbyDesktop.showInFolder` — shows a local file selected in Finder; resolves to an error text, "" on success. */
export type DesktopShowInFolder = (path: string) => Promise<string>;

/** The Finder reveal inside ZibbyOS.app; null in a plain browser, on the phone or in remote mode (the path is on the other computer). */
export function getDesktopShowInFolder(): DesktopShowInFolder | null {
  if (typeof window === "undefined" || isRemoteMode()) return null;
  const bridge = (window as unknown as { zibbyDesktop?: { showInFolder?: DesktopShowInFolder } })
    .zibbyDesktop;
  return bridge?.showInFolder ?? null;
}
