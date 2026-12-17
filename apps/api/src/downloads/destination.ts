import { lstat, mkdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { realpathSync } from "node:fs";
import { protectedDirs } from "../chat/chat-gate.service";
import { resolveVaultDir } from "../shared/data-dir";
import { fileDenial } from "../files/chat-files.service";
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
 * What a download may never be written into, on top of the file panel's protected roots: the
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

/** Throws when the file panel's path policy refuses the folder, which must be a real path. */
async function assertWritableFolder(
  folder: string,
  home: string,
  extra: readonly string[],
): Promise<void> {
  const denial = fileDenial(folder, await realpath(home), deniedRoots(extra));
  if (denial) throw denied(denial);
}

/**
 * The same policy for a new file in an allowed folder, minus the secret-word rule: the file comes
 * from outside and never replaces one, so a film called "The Secret" is fine.
 */
export async function assertWritableFile(
  file: string,
  home: string,
  extra: readonly string[] = [],
): Promise<void> {
  const denial = fileDenial(file, await realpath(home), deniedRoots(extra), false, true);
  if (denial) throw denied(denial);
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
  await assertWritableFolder(target, home, extra);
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
