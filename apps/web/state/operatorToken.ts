import { getDesktopTarget } from "./desktopTarget";
import { isInstanceTokenError } from "./instanceAuth";

export const OPERATOR_TOKEN_STORAGE_KEY = "zibby.operatorToken";

/** Local keeps the plain key; a remote instance gets its own so tokens never cross machines.
 *  A remote without an instanceId gets no key at all (fail closed), never the local one. */
export function operatorTokenStorageKey(): string | null {
  const t = getDesktopTarget();
  if (t?.mode !== "remote") return OPERATOR_TOKEN_STORAGE_KEY;
  return t.instanceId ? `${OPERATOR_TOKEN_STORAGE_KEY}.${t.instanceId}` : null;
}

/** The operator-only credential that lets this browser decide approvals; empty when unset. */
export function readOperatorToken(): string {
  try {
    const key = operatorTokenStorageKey();
    return typeof window === "undefined" || !key ? "" : (localStorage.getItem(key) ?? "");
  } catch {
    return "";
  }
}

export function writeOperatorToken(value: string): void {
  try {
    const key = operatorTokenStorageKey();
    if (!key) return;
    const v = value.trim();
    if (v) localStorage.setItem(key, v);
    else localStorage.removeItem(key);
  } catch {
    /* storage blocked — the next decision gets a 401 and the UI says so */
  }
}

/** True for the API's 401 on a guarded write (ts-rest throws `{ status, body }`); never the
 *  instance-token 401, which the Unlock screen owns. */
export function isOperatorTokenError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 401 &&
    !isInstanceTokenError(error)
  );
}
