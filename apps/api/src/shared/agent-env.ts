import {
  INSTANCE_TOKEN_ENV,
  INSTANCE_TOKEN_FILE_ENV,
} from "../instance-auth/instance-token.service";

/**
 * Env var carrying the SHA-256 of the desktop app's clipboard secret (see `downloads/clipboard-ingest.ts`).
 * Declared here with the other credentials agents never inherit.
 */
export const CLIPBOARD_INGEST_HASH_ENV = "ZIBBY_CLIPBOARD_INGEST_HASH";

/** Env var carrying the operator token value (operator-only; never reaches an agent). */
export const OPERATOR_TOKEN_ENV = "ZIBBY_OPERATOR_TOKEN";
/** Env var overriding the operator token file path (absolute; dotenv does not expand `~`). */
export const OPERATOR_TOKEN_FILE_ENV = "ZIBBY_OPERATOR_TOKEN_FILE";

/**
 * process.env minus the operator-only credential (Laws 1 & 4): no agent process may
 * decide approvals. The instance token goes too: an agent never needs it (todo-39).
 * Pass `extra` to layer per-run env on top; the keys are deleted LAST so `extra` can never reintroduce them. Every `claude` spawn and every
 * git child (a hook in an agent worktree runs with git's env) uses this.
 */
export function agentBaseEnv(extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  delete env[OPERATOR_TOKEN_ENV];
  delete env[OPERATOR_TOKEN_FILE_ENV];
  delete env[INSTANCE_TOKEN_ENV];
  delete env[INSTANCE_TOKEN_FILE_ENV];
  // Only a hash, but still the desktop's: nothing about the clipboard route reaches an agent.
  delete env[CLIPBOARD_INGEST_HASH_ENV];
  return env;
}
