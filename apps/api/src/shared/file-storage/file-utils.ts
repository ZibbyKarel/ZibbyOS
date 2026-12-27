import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";

/** Narrow an unknown caught value to a Node fs error (so `.code` is readable). */
export function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

/** Parse JSON, returning null instead of throwing on malformed input. */
export function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Create a directory (and parents) if it does not already exist. With `mode` (e.g. `0o700`
 * for a secrets dir) the directory itself is also chmod-ed, so an existing wider one tightens.
 */
export async function ensureDir(dir: string, mode?: number): Promise<void> {
  await fs.mkdir(dir, { recursive: true, ...(mode === undefined ? {} : { mode }) });
  if (mode !== undefined) await fs.chmod(dir, mode);
}

/** True if the path is accessible (exists), false otherwise. */
export async function fileExists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Write via a temp file + atomic rename so a crash can't leave a torn file.
 * The caller is responsible for ensuring the target directory exists. Accepts
 * a `Buffer` too (e.g. binary avatar asset bytes), not just text content.
 */
export async function writeFileAtomic(
  file: string,
  content: string | Buffer,
  /** File mode of the temp file (e.g. `0o600` for a secret), so it is never wider, even briefly. */
  mode?: number,
): Promise<void> {
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmp, content, { encoding: "utf8", ...(mode === undefined ? {} : { mode }) });
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true });
    throw error;
  }
}

/**
 * {@link writeFileAtomic} for a file another program may edit: `next` replaces it only while
 * it still holds `expected`. False when it changed; the caller reads it again. The check sits
 * right before the rename, so the open window is the rename itself.
 */
export async function replaceIfUnchanged(
  file: string,
  expected: string,
  next: string,
): Promise<boolean> {
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmp, next, "utf8");
    if ((await fs.readFile(file, "utf8")) !== expected) return false;
    await fs.rename(tmp, file);
    return true;
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

/**
 * Map an id to an absolute file path *inside* `dir`, or return null if the id
 * could escape it. Two independent guards: a caller-supplied regex (no
 * separators / traversal) and a resolved-path containment check. `dir` must
 * already be absolute (e.g. via `path.resolve`).
 */
export function resolveSafeFile(
  dir: string,
  id: string,
  ext: string,
  idRegex: RegExp,
): string | null {
  if (typeof id !== "string" || !idRegex.test(id)) return null;
  const file = path.resolve(dir, `${id}${ext}`);
  if (path.dirname(file) !== dir) return null;
  return file;
}

/** A fresh, filename-safe, collision-resistant id: `<prefix>_<ms>_<hex>`. */
export function collisionResistantId(prefix: string): string {
  const safe = prefix.replace(/[^a-zA-Z0-9._-]/g, "-");
  return `${safe}_${Date.now()}_${randomBytes(3).toString("hex")}`;
}

/** iCloud names conflict copies `<name> 2.md`, `<name> 3.json` — an id ending in ` <n>`. */
export function isConflictCopyId(id: string): boolean {
  return / \d+$/.test(id);
}
