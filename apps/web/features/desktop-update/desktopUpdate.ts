/**
 * `window.zibbyDesktop.update` — the in-app update prompt's bridge. Mirrors `DesktopUpdateState`
 * in apps/desktop/src/preload.ts (a web file can't import Electron code). The web only receives
 * state and sends one of three intents; it never names a version, URL or path to install.
 */
export interface DesktopUpdateState {
  status: "idle" | "available" | "downloading" | "ready" | "error";
  version?: string;
  notes?: string;
  /** Download progress, 0–1. */
  progress?: number;
  error?: string;
}

export type DesktopUpdateIntent = "install" | "later" | "skip";

export interface DesktopUpdateBridge {
  /** Replays the last state at once; returns the unsubscribe. */
  onState(cb: (state: DesktopUpdateState) => void): () => void;
  /** Tells main the offer is on screen — otherwise it falls back to its native dialog. */
  ack(): void;
  intent(intent: DesktopUpdateIntent): void;
}

/** The bridge, or `null` on the server, in a plain browser or an app without the in-app prompt. */
export function getDesktopUpdate(): DesktopUpdateBridge | null {
  if (typeof window === "undefined") return null;
  const raw = (window as unknown as { zibbyDesktop?: { update?: Partial<DesktopUpdateBridge> } })
    .zibbyDesktop?.update;
  return typeof raw?.onState === "function" &&
    typeof raw.ack === "function" &&
    typeof raw.intent === "function"
    ? (raw as DesktopUpdateBridge)
    : null;
}
