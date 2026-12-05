import { execFile } from "node:child_process";

export type Liveness = "alive" | "dead" | "unknown";

/** `ps -o lstart= -p <pid>` (trimmed), or null when the process does not exist. */
export function processFingerprint(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("ps", ["-o", "lstart=", "-p", String(pid)], (err, stdout) => {
      const out = err ? "" : stdout.trim();
      resolve(out || null);
    });
  });
}

/**
 * `ps` start time of `pid`: the string, `null` when ps ran and the process is gone,
 * `undefined` when ps itself failed (EAGAIN/EMFILE/timeout) — liveness unknown.
 */
export function readProcessFingerprint(pid: number): Promise<string | null | undefined> {
  return new Promise((resolve) => {
    execFile("ps", ["-o", "lstart=", "-p", String(pid)], { timeout: 5_000 }, (err, stdout) => {
      if (!err) return resolve(stdout.trim() || null);
      // `ps -p <missing pid>` exits 1 with no output; anything else is a ps failure.
      resolve((err as { code?: unknown }).code === 1 ? null : undefined);
    });
  });
}

/**
 * dead = no such pid, or the pid now has a different start time (reuse);
 * unknown = `ps` failed — callers must NOT treat that as death.
 */
export async function processLiveness(
  pid: number,
  fingerprint: string | undefined,
  read: (pid: number) => Promise<string | null | undefined> = readProcessFingerprint,
): Promise<Liveness> {
  try {
    process.kill(pid, 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPERM") return "dead";
  }
  // No fingerprint was captured at spawn (ps failed then): the pid check is all we have.
  if (!fingerprint) return "alive";
  const fp = await read(pid);
  if (fp === undefined) return "unknown";
  return fp === fingerprint ? "alive" : "dead";
}
