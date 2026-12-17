import { createHash } from "node:crypto";
import { CLIPBOARD_INGEST_HEADER } from "@zibby/contracts";
import { CLIPBOARD_INGEST_HASH_ENV } from "../shared/agent-env";
import { tokensMatch } from "../shared/token-file";

export { CLIPBOARD_INGEST_HASH_ENV };

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Whether `headers` carry the desktop's secret (timing-safe; no or malformed hash = never). The env holds
 * the SHA-256 (hex) of the secret the desktop app generated for this launch: the desktop passes only the
 * hash to the API it spawns and keeps the secret in its own memory, so reading the API's environment, its
 * files or its process list yields nothing that can be presented. Without a hash (an API the desktop did
 * not start: dev server, headless, remote) the clipboard route is closed.
 */
export function hasClipboardCredential(
  headers: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const expected = env[CLIPBOARD_INGEST_HASH_ENV]?.trim().toLowerCase();
  const got = headers[CLIPBOARD_INGEST_HEADER];
  if (!expected || !SHA256_HEX.test(expected) || typeof got !== "string" || !got) return false;
  return tokensMatch(expected, createHash("sha256").update(got).digest("hex"));
}

/**
 * Runs `log` at most once per `everyMs`: a caller that keeps knocking without the credential would otherwise
 * fill the log. `log` gets how many calls it stands for (its own and the ones held back since the last).
 */
export function rateLimitedLog(
  log: (count: number) => void,
  everyMs: number,
  now: () => number = Date.now,
): () => void {
  let last = Number.NEGATIVE_INFINITY;
  let held = 0;
  return () => {
    held++;
    if (now() - last < everyMs) return;
    last = now();
    const count = held;
    held = 0;
    log(count);
  };
}
