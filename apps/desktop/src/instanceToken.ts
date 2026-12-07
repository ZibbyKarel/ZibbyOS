import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

// Duplicates of INSTANCE_TOKEN_COOKIE / INSTANCE_TOKEN_HEADER in
// libs/contracts/src/instance-auth/instance-auth.contract.ts (Electron main imports no workspace libs).
export const INSTANCE_COOKIE = "zibby_instance";
export const INSTANCE_HEADER = "x-zibby-instance-token";

/**
 * This machine's instance token, resolved like the API's InstanceTokenService: env
 * `ZIBBY_INSTANCE_TOKEN`, else `ZIBBY_INSTANCE_TOKEN_FILE ?? ~/.config/zibby/instance-token`.
 * Read-only: the API creates the file before it listens, so read it once the API is healthy.
 */
export function readInstanceToken(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string | null {
  const fromEnv = env.ZIBBY_INSTANCE_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const file =
    env.ZIBBY_INSTANCE_TOKEN_FILE ?? path.join(home, ".config", "zibby", "instance-token");
  try {
    return readFileSync(file, "utf8").trim() || null;
  } catch {
    return null;
  }
}
