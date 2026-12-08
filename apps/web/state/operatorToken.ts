import { getDesktopTarget } from "./desktopTarget";
import { isInstanceTokenError } from "./instanceAuth";

export const OPERATOR_TOKEN_STORAGE_KEY = "zibby.operatorToken";

/** Local keeps the plain key; a remote instance gets its own so tokens never cross machines. */
export function operatorTokenStorageKey(): string {
  const t = getDesktopTarget();
  return t?.mode === "remote" && t.instanceId
    ? `${OPERATOR_TOKEN_STORAGE_KEY}.${t.instanceId}`
    : OPERATOR_TOKEN_STORAGE_KEY;
}

/** The operator-only credential that lets this browser decide approvals; empty when unset. */
export function readOperatorToken(): string {
  try {
    return typeof window === "undefined"
      ? ""
      : (localStorage.getItem(operatorTokenStorageKey()) ?? "");
  } catch {
    return "";
  }
}

export function writeOperatorToken(value: string): void {
  try {
    const v = value.trim();
    if (v) localStorage.setItem(operatorTokenStorageKey(), v);
    else localStorage.removeItem(operatorTokenStorageKey());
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
