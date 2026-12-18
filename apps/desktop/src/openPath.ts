import { open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { shell } from "electron";

// Mirrors `fileDenial` in apps/api/src/files/chat-files.service.ts (the desktop app has no
// dependency on the API code) — keep the two in step.
const SECRET_NAME = /\.(pem|key|p12|pfx)$|^id_|credential|secret|token/;
/** Types macOS opens by RUNNING them (Terminal scripts, installers, automations). */
const LAUNCHER_EXT = new Set([
  ".command",
  ".tool",
  ".terminal",
  ".scpt",
  ".applescript",
  ".workflow",
  ".action",
  ".pkg",
  ".mpkg",
  ".jar",
  ".webloc",
  ".inetloc",
  ".fileloc",
]);

function within(p: string, root: string): boolean {
  return p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/**
 * Why a realpath may NOT even be shown in Finder, or null: the location half of
 * {@link openPathDenial} (home only, no hidden segment, not `~/Library`, no secret-looking name).
 * Revealing never runs anything, so file type and mode do not matter here.
 */
export function revealDenial(real: string, home: string): string | null {
  if (!path.isAbsolute(real)) return "path is not absolute";
  if (real === home || !within(real, home)) return "path is outside the home directory";
  if (real.split(path.sep).some((s) => s.startsWith("."))) return "hidden path";
  if (within(real.toLowerCase(), path.join(home, "Library").toLowerCase())) return "Library path";
  if (SECRET_NAME.test(path.basename(real).toLowerCase())) return "secret-looking file name";
  return null;
}

/**
 * Why the chat folder panel may NOT open `real` (a realpath) in its default app, or null. Same
 * policy as the API's file registry (home only, no hidden segment, not `~/Library`, no
 * secret-looking name), plus: a regular file only (so no `.app` bundle), never executable and
 * never a launcher type or Finder alias — a model-written script must stay one approval away
 * from running.
 */
export function openPathDenial(
  real: string,
  home: string,
  st: { isFile: boolean; mode: number; alias?: boolean },
): string | null {
  const where = revealDenial(real, home);
  if (where) return where;
  const name = path.basename(real).toLowerCase();
  if (!st.isFile) return "not a regular file";
  if (st.mode & 0o111) return "executable file";
  if (LAUNCHER_EXT.has(path.extname(name))) return "launcher file";
  // LaunchServices resolves a Finder alias and opens (or launches) its target, which no
  // check above ever saw.
  if (st.alias) return "alias file";
  return null;
}

/**
 * A Finder alias: bookmark data (`book\0\0\0\0mark` at offset 0, current macOS) or a classic
 * alias (empty data fork, the `alis` record in the resource fork). Unreadable counts as one.
 */
async function isFinderAlias(real: string, size: number): Promise<boolean> {
  if (size === 0) {
    const rsrc = await stat(path.join(real, "..namedfork", "rsrc")).catch(() => null);
    return Boolean(rsrc && rsrc.size > 0);
  }
  const head = Buffer.alloc(12);
  try {
    const fh = await open(real, "r");
    try {
      await fh.read(head, 0, 12, 0);
    } finally {
      await fh.close();
    }
  } catch {
    return true;
  }
  return head.toString("latin1") === "book\0\0\0\0mark";
}

/** Open a file in its default macOS app after {@link openPathDenial}; resolves to an error text or "". */
export async function openLocalPath(p: unknown, home: string): Promise<string> {
  if (typeof p !== "string") return "invalid path";
  const real = await realpath(p).catch(() => null);
  if (!real) return "file not found";
  const st = await stat(real).catch(() => null);
  if (!st) return "file not found";
  const denial = openPathDenial(real, await realpath(home).catch(() => home), {
    isFile: st.isFile(),
    mode: st.mode,
    alias: st.isFile() && (await isFinderAlias(real, st.size)),
  });
  if (denial) return denial;
  // `shell.openPath` resolves to an error message, "" on success.
  return shell.openPath(real);
}

/** Show an existing file selected in its Finder folder after {@link revealDenial}; resolves to an error text or "". */
export async function showLocalPathInFolder(p: unknown, home: string): Promise<string> {
  if (typeof p !== "string") return "invalid path";
  const real = await realpath(p).catch(() => null);
  if (!real) return "file not found";
  const denial = revealDenial(real, await realpath(home).catch(() => home));
  if (denial) return denial;
  shell.showItemInFolder(real);
  return "";
}
