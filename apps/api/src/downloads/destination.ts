import { lstat, mkdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { realpathSync } from "node:fs";
import { protectedDirs } from "../chat/chat-gate.service";
import { resolveVaultDir } from "../shared/data-dir";
import { KEY_FILE_NAME } from "../files/chat-files.service";
import { DownloadError } from "./download-error";
import { capRemoteName, cutBytes } from "./remote-name";

/** Room left for a ` (123)` suffix and `.part` under the usual 255-byte name limit. */
const MAX_NAME_BYTES = 200;
const MAX_EXT_BYTES = 20;

const denied = (why: string) => new DownloadError("destination-denied", why, false);

/** Strip leading and trailing dots and whitespace in one pass each (a regex here is quadratic). */
function trimDotsAndSpaces(text: string): string {
  const isJunk = (char: string | undefined) =>
    char === "." || (char !== undefined && /\s/.test(char));
  let start = 0;
  let end = text.length;
  while (start < end && isJunk(text[start])) start++;
  while (end > start && isJunk(text[end - 1])) end--;
  return text.slice(start, end);
}

/** Turn a remote file name into one safe, visible path segment. Never empty. */
export function sanitizeFileName(remote: string): string {
  const collapsed = capRemoteName(remote)
    .normalize("NFC")
    // Control, zero-width and bidi-override characters (they can fake an extension).
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "")
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ");
  const clean = trimDotsAndSpaces(collapsed);
  const ext = path.extname(clean);
  if (Buffer.byteLength(ext) > MAX_EXT_BYTES) return cutBytes(clean, MAX_NAME_BYTES);
  const base = cutBytes(clean.slice(0, clean.length - ext.length), MAX_NAME_BYTES - MAX_EXT_BYTES);
  return `${base.trimEnd()}${ext}` || "download";
}

/** `name`, then `base (1).ext`, `base (2).ext`, … */
export function numberedName(name: string, n: number): string {
  if (n === 0) return name;
  const ext = path.extname(name);
  return `${name.slice(0, name.length - ext.length)} (${n})${ext}`;
}

/**
 * What a download may never be written into: the ZibbyOS data dirs (`protectedDirs()`), the
 * Obsidian vault (the mozek, a note dropped there becomes agent memory) and `extra` (the roots of
 * the connected knowledge bases, which only the caller can look up).
 */
function deniedRoots(extra: readonly string[]): string[] {
  const roots = new Set<string>(protectedDirs());
  for (const root of [resolveVaultDir(), ...extra]) {
    roots.add(root);
    try {
      roots.add(realpathSync(root));
    } catch {
      // not on disk: the literal path is all there is to match
    }
  }
  return [...roots];
}

/** True when `p` is `root` itself or lies below it (both already lowercased). */
function within(p: string, root: string): boolean {
  const r = root.endsWith(path.sep) ? root : root + path.sep;
  return p === root || p.startsWith(r);
}

/**
 * The whole destination policy: any absolute path is fine unless it lies in a ZibbyOS data dir, the
 * vault or a knowledge-base root. `target` must be a real path. The operator approves every batch
 * and sees the folder; what the OS refuses to write surfaces as its own error later.
 */
function denial(target: string, extra: readonly string[]): string | null {
  if (!path.isAbsolute(target)) return "path is not absolute";
  // protectedDirs() lowercases its paths, and the macOS fs is case-insensitive: compare lowercased.
  const lower = target.toLowerCase();
  if (deniedRoots(extra).some((root) => within(lower, root.toLowerCase())))
    return "ZibbyOS data path";
  return null;
}

/** Throws when the policy refuses the folder, which must be a real path. */
async function assertWritableFolder(folder: string, extra: readonly string[]): Promise<void> {
  const why = denial(folder, extra);
  if (why) throw denied(why);
}

/** The same policy for a new file in an allowed folder, plus the key-file name rule. */
export async function assertWritableFile(
  file: string,
  _home: string,
  extra: readonly string[] = [],
): Promise<void> {
  const why = denial(file, extra);
  if (why) throw denied(why);
  if (KEY_FILE_NAME.test(path.basename(file).toLowerCase()))
    throw denied("secret-looking file name");
}

/**
 * The real path of a destination folder, which may not exist yet: the nearest existing ancestor
 * is resolved through symlinks first, then the policy is applied to the result.
 */
export async function resolveFolder(
  folder: string,
  home: string,
  extra: readonly string[] = [],
): Promise<string> {
  const expanded = folder === "~" || folder.startsWith("~/") ? home + folder.slice(1) : folder;
  if (!path.isAbsolute(expanded)) throw denied("path is not absolute");
  let existing = path.resolve(expanded);
  const missing: string[] = [];
  while ((await lstat(existing).catch(() => null)) === null) {
    if (path.dirname(existing) === existing) break;
    missing.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  const real = await realpath(existing).catch(() => null);
  if (real === null) throw denied("the folder is a broken link or not readable");
  const target = path.join(real, ...missing);
  await assertWritableFolder(target, extra);
  return target;
}

/** Create the folder if needed and make sure it is still the real, allowed one. */
export async function prepareFolder(
  folder: string,
  home: string,
  extra: readonly string[] = [],
): Promise<void> {
  if ((await resolveFolder(folder, home, extra)) !== folder)
    throw denied("the folder is now a link");
  try {
    await mkdir(folder, { recursive: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "error";
    throw denied(`the folder cannot be created (${code})`);
  }
  if ((await realpath(folder).catch(() => null)) !== folder) throw denied("the folder is a link");
  if (!(await stat(folder)).isDirectory()) throw denied("not a folder");
}
