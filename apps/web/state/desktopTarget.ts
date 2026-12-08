/** Mirrors `DesktopTarget` in apps/desktop/src/preload.ts. Never holds a token. */
export interface DesktopTarget {
  mode: "local" | "remote";
  apiUrl: string;
  instanceId: string | null;
  name: string | null;
  localName: string | null;
}

const isStringOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";

/**
 * What the desktop shell pointed this web at (`window.zibbyDesktop.target`, read synchronously by
 * the preload). `null` on the server, in a plain browser, or when the bridge value is malformed.
 */
export function getDesktopTarget(): DesktopTarget | null {
  if (typeof window === "undefined") return null;
  const raw: unknown = (window as unknown as { zibbyDesktop?: { target?: unknown } }).zibbyDesktop
    ?.target;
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
