import { open, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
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

/** Where a path may reach (every path a realpath): home, `/Volumes/<name>`, temp / worktree roots. */
export interface FileScope {
  home: string;
  /** "/Volumes" in production; not a root itself. */
  volumesDir: string;
  roots: readonly string[];
}

export const OUTSIDE_ROOTS =
  "path is outside the home directory, mounted volumes and temp/worktree folders";

/**
 * Volumes never offered as a browse root: a hidden name (`.timemachine` holds whole-disk snapshots,
 * the hidden-segment rule only looks below the root) and the macOS system volumes.
 */
const SYSTEM_VOLUMES = new Set([
  "recovery",
  "preboot",
  "vm",
  "update",
  "xarts",
  "iscpreboot",
  "hardware",
]);
function refusedVolume(name: string): boolean {
  return name.startsWith(".") || SYSTEM_VOLUMES.has(name.toLowerCase());
}

/** The browse root the canonical path `p` lies in (longest match wins), or null. */
export function browseRootOf(p: string, scope: FileScope): string | null {
  const candidates = [scope.home, ...scope.roots].filter((r) => within(p, r));
  const volPrefix = scope.volumesDir.endsWith(path.sep)
    ? scope.volumesDir
    : scope.volumesDir + path.sep;
  if (p.startsWith(volPrefix)) {
    const first = p.slice(volPrefix.length).split(path.sep)[0];
    if (first && !refusedVolume(first)) candidates.push(path.join(scope.volumesDir, first));
  }
  return candidates.reduce<string | null>(
    (best, c) => (best === null || c.length > best.length ? c : best),
    null,
  );
}

async function realOrSelf(p: string): Promise<string> {
  return realpath(p).catch(() => p);
}

/** The production scope: realpaths of home, `/Volumes`, the temp dir, `/private/tmp`, the worktree root. */
export async function desktopFileScope(home: string): Promise<FileScope> {
  const worktrees = process.env.ZIBBY_WORKTREE_ROOT || path.join(tmpdir(), "zibby-worktrees");
  const roots = await Promise.all(
    [tmpdir(), "/private/tmp", path.resolve(worktrees)].map(realOrSelf),
  );
  return {
    home: await realOrSelf(home),
    volumesDir: await realOrSelf("/Volumes"),
    roots: [...new Set(roots)],
  };
}

/**
 * Why a realpath may NOT even be shown in Finder, or null: the location half of
 * {@link openPathDenial} (inside a browse root, no hidden segment below it, not `~/Library` nor
 * a `Library` folder on another root, no secret-looking name). Revealing never runs anything, so
 * file type and mode do not matter here.
 */
export function revealDenial(real: string, scope: FileScope): string | null {
  if (!path.isAbsolute(real)) return "path is not absolute";
  if (path.resolve(real) !== real) return "path is not normalized";
  const root = browseRootOf(real, scope);
  if (!root || real === root) return OUTSIDE_ROOTS;
  const below = path.relative(root, real).split(path.sep);
  if (below.some((s) => s.startsWith("."))) return "hidden path";
  if (root === scope.home) {
    if (within(real.toLowerCase(), path.join(scope.home, "Library").toLowerCase())) {
      return "Library path";
    }
  } else if (below.some((s) => s.toLowerCase() === "library")) {
    return "Library path";
  }
  if (SECRET_NAME.test(path.basename(real).toLowerCase())) return "secret-looking file name";
  return null;
}

/**
 * Why the chat folder panel may NOT open `real` (a realpath) in its default app, or null. Same
 * policy as the API's file registry (browse roots, no hidden segment, not `~/Library`, no
 * secret-looking name), plus: a regular file only (so no `.app` bundle), never executable and
 * never a launcher type or Finder alias — a model-written script must stay one approval away
 * from running.
 */
export function openPathDenial(
  real: string,
  scope: FileScope,
  st: { isFile: boolean; mode: number; alias?: boolean },
): string | null {
  const where = revealDenial(real, scope);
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
export async function openLocalPath(p: unknown, scope: FileScope): Promise<string> {
  if (typeof p !== "string") return "invalid path";
  const real = await realpath(p).catch(() => null);
  if (!real) return "file not found";
  const st = await stat(real).catch(() => null);
  if (!st) return "file not found";
  const denial = openPathDenial(real, scope, {
    isFile: st.isFile(),
    mode: st.mode,
    alias: st.isFile() && (await isFinderAlias(real, st.size)),
  });
  if (denial) return denial;
  // `shell.openPath` resolves to an error message, "" on success.
  return shell.openPath(real);
}

/** Show an existing file selected in its Finder folder after {@link revealDenial}; resolves to an error text or "". */
export async function showLocalPathInFolder(p: unknown, scope: FileScope): Promise<string> {
  if (typeof p !== "string") return "invalid path";
  const real = await realpath(p).catch(() => null);
  if (!real) return "file not found";
  const denial = revealDenial(real, scope);
  if (denial) return denial;
  shell.showItemInFolder(real);
  return "";
}
