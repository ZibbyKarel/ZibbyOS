import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Read a secret token file, creating it first (0600, 32 random bytes as hex, parent dir
 * 0700) when it doesn't exist. An empty or whitespace-only file (a crash between create and
 * write, a truncation) is replaced atomically: a fresh 0600 temp file, then a rename over it.
 * Returns null on any failure so callers fail closed.
 */
export function readOrCreateTokenFile(file: string): string | null {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(file, randomBytes(32).toString("hex") + "\n", { flag: "wx", mode: 0o600 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    chmodSync(file, 0o600);
    const existing = readFileSync(file, "utf8").trim();
    if (existing) return existing;
    // ponytail: two processes hitting an empty file at once each rename their own token; the
    // last rename wins and the re-read below narrows (not closes) the window. Self-heals on restart.
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, randomBytes(32).toString("hex") + "\n", { flag: "wx", mode: 0o600 });
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
    return readFileSync(file, "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** Timing-safe token comparison; no expected token or no presented token is never a match. */
export function tokensMatch(expected: string | null, got: string | undefined): boolean {
  if (!expected || typeof got !== "string") return false;
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
