/** Mirrors `DesktopTarget` in apps/desktop/src/preload.ts. Never holds a token. */
export interface DesktopTarget {
  mode: "local" | "remote";
  apiUrl: string;
  instanceId: string | null;
  name: string | null;
  localName: string | null;
}

const isStringOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";

type BridgeWindow = { zibbyDesktop?: { target?: unknown; instances?: unknown } };

/**
 * `window.zibbyDesktop`, else the top window's: Electron runs the preload only in the main frame,
 * and a same-origin app page framed inside it (the chat page panel) must still see the remote
 * target. Reading a cross-origin `top` throws, which counts as no bridge.
 */
function readBridge(): BridgeWindow["zibbyDesktop"] {
  if (typeof window === "undefined") return undefined;
  try {
    return (
      (window as unknown as BridgeWindow).zibbyDesktop ??
      (window.top as unknown as BridgeWindow | null)?.zibbyDesktop
    );
  } catch {
    return undefined;
  }
}

/**
 * What the desktop shell pointed this web at (`window.zibbyDesktop.target`, read synchronously by
 * the preload). `null` on the server, in a plain browser, or when the bridge value is malformed.
 */
export function getDesktopTarget(): DesktopTarget | null {
  const raw: unknown = readBridge()?.target;
  if (typeof raw !== "object" || raw === null) return null;
  const t = raw as Record<string, unknown>;
  if (
    (t.mode !== "local" && t.mode !== "remote") ||
    typeof t.apiUrl !== "string" ||
    !isStringOrNull(t.instanceId) ||
    !isStringOrNull(t.name) ||
    !isStringOrNull(t.localName)
  )
    return null;
  return {
    mode: t.mode,
    apiUrl: t.apiUrl,
    instanceId: t.instanceId,
    name: t.name,
    localName: t.localName,
  };
}

/** True when the desktop app is driving another instance's API (todo-40). */
export function isRemoteMode(): boolean {
  return getDesktopTarget()?.mode === "remote";
}

/** Mirrors `DesktopInstance` in apps/desktop/src/preload.ts. */
export interface DesktopInstance {
  instanceId: string;
  name: string;
  apiUrl: string;
  online: boolean;
  active: boolean;
}

export type DesktopAddInstanceError = "url" | "token" | "unreachable" | "storage" | "self";

export type DesktopAddInstanceResult =
  | { ok: true; instanceId: string; name: string }
  | { ok: false; error: DesktopAddInstanceError };

/** `window.zibbyDesktop.instances` — the known remote instances, kept by Electron main. The
 *  token passed to `add` goes straight to main (verified there, stored encrypted); the web never
 *  keeps it. */
export interface DesktopInstancesBridge {
  list(): Promise<DesktopInstance[]>;
  add(apiUrl: string, token: string): Promise<DesktopAddInstanceResult>;
  /** Relaunches the app into that instance; `null` is this computer. */
  switchTo(instanceId: string | null): Promise<"cancelled" | "switching">;
}

/** The instances bridge, or `null` on the server, in a plain browser or an older app. */
export function getDesktopInstances(): DesktopInstancesBridge | null {
  const raw = readBridge()?.instances as Partial<DesktopInstancesBridge> | undefined;
  return typeof raw?.list === "function" &&
    typeof raw.add === "function" &&
    typeof raw.switchTo === "function"
    ? (raw as DesktopInstancesBridge)
    : null;
}
