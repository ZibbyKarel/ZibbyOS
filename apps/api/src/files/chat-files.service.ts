import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Injectable } from "@nestjs/common";
import type {
  FolderEntry,
  FolderListing,
  PasteBody,
  PasteResult,
  RenamedEntry,
} from "@zibby/contracts";
import { protectedDirs } from "../chat/chat-gate.service";
import { resolveClaudeLocations } from "../inventory/claude-locations";
import { dataDir } from "../shared/data-dir";
import { safeJson, writeFileAtomic } from "../shared/file-storage/file-utils";
import { resolveWorktreeRoot } from "../shared/worktree-root";

export const KEY_FILE_NAME = /\.(pem|key|p12|pfx)$|^id_/;
const SECRET_WORD = /credential|secret|token/;

const TEXT = "text/plain; charset=utf-8";
/**
 * What `GET /api/files/:fileId` serves with a real content type — exactly what the chat side
 * panel renders (image / markdown / html / text). Anything else is `openable: false` in a folder
 * listing and opens in the default app instead.
 */
export const PANEL_CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ...Object.fromEntries(
    "txt json yaml yml ts tsx js mjs css csv log py sh toml xml"
      .split(" ")
      .map((ext) => [`.${ext}`, TEXT]),
  ),
};

/** Most entries one folder listing returns (`truncated` flags the rest). */
export const MAX_FOLDER_ENTRIES = 2000;

export type FolderResult =
  | { ok: true; listing: FolderListing }
  | { ok: false; reason: string; status: 403 | 404 };

/** A file operation's outcome: its payload, or why it was refused (an HTTP-ish status). */
export type OpResult<T> =
  | ({ ok: true } & T)
  | { ok: false; reason: string; status: 400 | 403 | 404 | 409 };

/** Most "name copy N" candidates tried before giving up on a free name. */
const MAX_FREE_NAME_TRIES = 1000;

async function exists(p: string): Promise<boolean> {
  return (await lstat(p).catch(() => null)) !== null;
}

/**
 * The first name in `dir` that is not taken: `name`, else `base copy.ext`, `base copy 2.ext`, …
 * (a folder has no extension — `docs copy`). Null when {@link MAX_FREE_NAME_TRIES} are taken.
 */
export async function freeName(dir: string, name: string, isDir: boolean): Promise<string | null> {
  if (!(await exists(path.join(dir, name)))) return name;
  const ext = isDir ? "" : path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let n = 1; n <= MAX_FREE_NAME_TRIES; n++) {
    const candidate = `${base} copy${n === 1 ? "" : ` ${n}`}${ext}`;
    if (!(await exists(path.join(dir, candidate)))) return candidate;
  }
  return null;
}

/** Why `name` cannot be one entry's file name, or null. */
export function nameProblem(name: string): string | null {
  if (name.length === 0) return "name is empty";
  if (Buffer.byteLength(name) > 255) return "name is too long";
  if (/[/\\\0]/.test(name)) return "name must not contain a path separator";
  if (name === "." || name.includes("..")) return "name must not contain '..'";
  return null;
}

/** `rename`, falling back to copy + delete across devices (EXDEV). */
async function moveEntry(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await cp(from, to, { recursive: true, errorOnExist: true, force: false });
    await rm(from, { recursive: true, force: true });
  }
}

/** True when `p` is `root` itself or lies below it (trailing-separator compare). */
function within(p: string, root: string): boolean {
  const r = root.endsWith(path.sep) ? root : root + path.sep;
  return p === root || p.startsWith(r);
}

/**
 * Where the panel / `show_file` may reach. Every path is a realpath. The browse roots are the
 * home dir, each mounted volume `/Volumes/<name>`, and a few temp / worktree folders.
 * Mirrored in apps/desktop/src/openPath.ts — keep the two in step.
 */
export interface FileScope {
  /** realpath of the home dir. */
  home: string;
  /** "/Volumes" in production (tests inject a temp dir). Not a root itself. */
  volumesDir: string;
  /** Extra roots: the temp dir, `/private/tmp`, the worktree root. */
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

/**
 * The browse root the canonical path `p` lies in (the longest match wins), or null. A volume's
 * root is `<volumesDir>/<first segment>`; `volumesDir` itself is never a root. The boot-volume
 * alias (`/Volumes/Macintosh HD` → `/`) is a symlink: its realpath is `/`, which is in no root.
 */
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

/**
 * Why the chat may NOT show this file, or null when it may. `realPath` must already be a
 * realpath (symlinks resolved), so a link can't smuggle a secret past the checks.
 */
export function fileDenial(
  realPath: string,
  scope: FileScope,
  protectedRoots: string[],
  /** Skip only the hidden-segment rule (the trusted memory file lives under `~/.claude`). */
  allowHidden = false,
  /** Skip only the secret-word rule: for a NEW file ("The Secret.mkv"), where nothing can leak. */
  allowSecretWord = false,
): string | null {
  if (!path.isAbsolute(realPath)) return "path is not absolute";
  // Defense in depth: a `..`, `//` or trailing `/` must not be trusted by the prefix compare.
  if (path.resolve(realPath) !== realPath) return "path is not normalized";
  const root = browseRootOf(realPath, scope);
  // A root itself (home, a mount point, temp) is never an entry.
  if (!root || realPath === root) return OUTSIDE_ROOTS;
  const below = path.relative(root, realPath).split(path.sep);
  // Only below the root: the root is chosen by the server (a worktree override may be hidden).
  if (!allowHidden && below.some((s) => s.startsWith("."))) return "hidden path";
  // protectedDirs() lowercases its paths, and the macOS fs is case-insensitive: compare lowercased.
  const lower = realPath.toLowerCase();
  if (protectedRoots.some((r) => within(lower, r.toLowerCase()))) return "ZibbyOS data path";
  // ~/Library holds cookies, keychains and app data on macOS; on any other root (another Mac's
  // disk, a backup) a `Library` folder anywhere below it is the same.
  if (root === scope.home) {
    if (within(lower, path.join(scope.home, "Library").toLowerCase())) return "Library path";
  } else if (below.some((s) => s.toLowerCase() === "library")) {
    return "Library path";
  }
  const name = path.basename(lower);
  if (KEY_FILE_NAME.test(name) || (!allowSecretWord && SECRET_WORD.test(name)))
    return "secret-looking file name";
  return null;
}

function realOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Registry of files the chat explicitly showed (`fileId` → realpath). Only registered ids are
 * ever served, and every read re-checks the path (it may have been swapped for a symlink).
 */
@Injectable()
export class ChatFilesService {
  private cache: Record<string, string> | null = null;

  protected storePath(): string {
    return dataDir("chat-files.json");
  }

  protected homeDir(): string {
    return os.homedir();
  }

  protected volumesDir(): string {
    return "/Volumes";
  }

  /** Extra browse roots besides home and the volumes: temp, `/private/tmp`, the worktree root. */
  protected extraRoots(): string[] {
    return [os.tmpdir(), "/private/tmp", resolveWorktreeRoot()];
  }

  /** The current browse roots (realpaths). Not cached: volumes come and go. */
  private scope(): FileScope {
    return {
      home: realOrSelf(this.homeDir()),
      volumesDir: realOrSelf(this.volumesDir()),
      roots: [...new Set(this.extraRoots().map(realOrSelf))],
    };
  }

  /** The one server-chosen file exempt from the hidden-path rule: `<claudeDir>/CLAUDE.md`. */
  protected trustedMemoryPath(): string {
    return path.join(resolveClaudeLocations().claudeDir, "CLAUDE.md");
  }

  private async check(
    p: string,
    allowHidden = false,
  ): Promise<{ ok: true; path: string } | { ok: false; reason: string }> {
    const real = await realpath(p).catch(() => null);
    if (!real) return { ok: false, reason: "file not found" };
    const denial = fileDenial(real, this.scope(), this.protectedRoots(), allowHidden);
    if (denial) return { ok: false, reason: denial };
    const st = await stat(real).catch(() => null);
    if (!st?.isFile()) return { ok: false, reason: "not a regular file" };
    return { ok: true, path: real };
  }

  private async load(): Promise<Record<string, string>> {
    if (this.cache) return this.cache;
    const raw = await readFile(this.storePath(), "utf8").catch(() => "");
    const parsed = safeJson(raw);
    const entries =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string")
        : [];
    this.cache = Object.fromEntries(entries);
    return this.cache;
  }

  async register(
    p: string,
  ): Promise<{ ok: true; fileId: string; path: string } | { ok: false; reason: string }> {
    return this.persist(await this.check(p));
  }

  /**
   * Register the operator's memory file. Only the exact `<claudeDir>/CLAUDE.md` is accepted
   * (matched before realpath, so a symlink into a dotfiles repo works); home containment and
   * the secret-name check still apply, only the hidden-segment rule is waived.
   */
  async registerTrusted(
    p: string,
  ): Promise<{ ok: true; fileId: string; path: string } | { ok: false; reason: string }> {
    if (p !== this.trustedMemoryPath()) return { ok: false, reason: "not a trusted file" };
    return this.persist(await this.check(p, true));
  }

  private async persist(
    res: { ok: true; path: string } | { ok: false; reason: string },
  ): Promise<{ ok: true; fileId: string; path: string } | { ok: false; reason: string }> {
    if (!res.ok) return res;
    const fileId = createHash("sha256").update(res.path).digest("hex").slice(0, 16);
    const map = await this.load();
    if (map[fileId] !== res.path) {
      map[fileId] = res.path;
      await mkdir(path.dirname(this.storePath()), { recursive: true });
      await writeFileAtomic(this.storePath(), JSON.stringify(map, null, 2));
    }
    return { ok: true, fileId, path: res.path };
  }

  /**
   * A folder the panel may browse: its realpath must be a browse root itself (home, a mounted
   * volume, temp) or pass {@link fileDenial} — the same policy as a shown file (so a `tokens/` or
   * `.git` dir is refused too). `p` omitted = the home dir.
   */
  async checkFolder(p?: string): Promise<
    | { ok: true; path: string; root: string; scope: FileScope }
    | {
        ok: false;
        reason: string;
        status: 403 | 404;
      }
  > {
    const scope = this.scope();
    const target = p ?? scope.home;
    if (!path.isAbsolute(target)) return { ok: false, reason: "path is not absolute", status: 403 };
    const real = await realpath(target).catch(() => null);
    if (!real) return { ok: false, reason: "folder not found", status: 404 };
    let root = browseRootOf(real, scope);
    if (real !== root) {
      const denial = fileDenial(real, scope, this.protectedRoots());
      if (denial) return { ok: false, reason: denial, status: 403 };
    } else if (this.protectedRoots().some((r) => within(real.toLowerCase(), r.toLowerCase()))) {
      return { ok: false, reason: "ZibbyOS data path", status: 403 };
    }
    const st = await stat(real).catch(() => null);
    if (!st?.isDirectory()) return { ok: false, reason: "not a folder", status: 404 };
    root ??= scope.home; // unreachable: a null root was denied above
    return { ok: true, path: real, root, scope };
  }

  /**
   * One folder's visible entries. Hidden names are skipped, and every entry (a symlink resolved
   * to its target) must pass {@link fileDenial} — a denied or dangling entry is simply omitted, so
   * a link out of home never shows up. Dirs first, then files, by name.
   */
  async listFolder(p?: string): Promise<FolderResult> {
    const dir = await this.checkFolder(p);
    if (!dir.ok) return dir;
    const roots = this.protectedRoots();
    const dirents = await readdir(dir.path, { withFileTypes: true }).catch(() => null);
    if (!dirents) return { ok: false, reason: "folder not readable", status: 403 };
    const visible = dirents
      .filter((d) => !d.name.startsWith("."))
      .sort((a, b) => a.name.localeCompare(b.name));
    const entries: FolderEntry[] = [];
    let truncated = false;
    for (const d of visible) {
      if (entries.length >= MAX_FOLDER_ENTRIES) {
        truncated = true;
        break;
      }
      const real = await realpath(path.join(dir.path, d.name)).catch(() => null);
      if (!real || fileDenial(real, dir.scope, roots)) continue;
      const st = await stat(real).catch(() => null);
      if (!st || !(st.isFile() || st.isDirectory())) continue;
      const isDir = st.isDirectory();
      entries.push({
        name: d.name,
        path: real,
        kind: isDir ? "dir" : "file",
        ...(isDir ? {} : { size: st.size }),
        modified: st.mtime.toISOString(),
        openable: !isDir && Object.hasOwn(PANEL_CONTENT_TYPES, path.extname(d.name).toLowerCase()),
      });
    }
    entries.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "dir" ? -1 : 1));
    const crumbs = [{ name: path.basename(dir.root), path: dir.root }];
    if (dir.path !== dir.root) {
      let at = dir.root;
      for (const seg of path.relative(dir.root, dir.path).split(path.sep)) {
        at = path.join(at, seg);
        crumbs.push({ name: seg, path: at });
      }
    }
    return {
      ok: true,
      listing: {
        path: dir.path,
        parent: dir.path === dir.root ? null : path.dirname(dir.path),
        crumbs,
        entries,
        truncated,
      },
    };
  }

  /**
   * An existing file or folder the operator may touch: its realpath must pass {@link fileDenial}
   * (so a browse root itself, anything outside the roots, hidden / protected / secret paths are
   * refused 403) — the same confinement as {@link listFolder}.
   */
  private async checkEntry(
    p: string,
  ): Promise<OpResult<{ path: string; scope: FileScope; isDir: boolean }>> {
    const scope = this.scope();
    if (!path.isAbsolute(p)) return { ok: false, reason: "path is not absolute", status: 403 };
    const real = await realpath(p).catch(() => null);
    if (!real) return { ok: false, reason: "not found", status: 404 };
    // The entry itself (a symlink stays the link: renaming/moving it must not touch its
    // target elsewhere) — its parent resolved, its own name kept. Both it and what it points
    // at must pass the confinement.
    const parent = await realpath(path.dirname(p)).catch(() => null);
    if (!parent) return { ok: false, reason: "not found", status: 404 };
    const entry = path.join(parent, path.basename(p));
    const roots = this.protectedRoots();
    const denial = fileDenial(entry, scope, roots) ?? fileDenial(real, scope, roots);
    if (denial) return { ok: false, reason: denial, status: 403 };
    const st = await stat(real).catch(() => null);
    if (!st || !(st.isFile() || st.isDirectory())) {
      return { ok: false, reason: "not a file or folder", status: 404 };
    }
    const isLink = (await lstat(entry).catch(() => null))?.isSymbolicLink() ?? false;
    return { ok: true, path: entry, scope, isDir: st.isDirectory() && !isLink };
  }

  /**
   * Rename one entry inside its own folder. `name` must be a bare file name; the new path must
   * pass {@link fileDenial} too (no hidden / secret-looking names), and a taken name is a 409 —
   * a rename never overwrites.
   */
  async renameEntry(p: string, rawName: string): Promise<OpResult<{ entry: RenamedEntry }>> {
    const name = rawName.trim();
    const problem = nameProblem(name);
    if (problem) return { ok: false, reason: problem, status: 400 };
    const src = await this.checkEntry(p);
    if (!src.ok) return src;
    const target = path.join(path.dirname(src.path), name);
    if (target !== src.path) {
      const denial = fileDenial(target, src.scope, this.protectedRoots());
      if (denial) return { ok: false, reason: `new name not allowed: ${denial}`, status: 403 };
      // A case-only rename "taken" by the entry itself (case-insensitive fs) is fine.
      // Only when the "taken" name really is this same entry (same inode) — on a
      // case-sensitive fs `A` → `a` with a distinct `a` present must stay a 409.
      const [srcSt, targetSt] = await Promise.all([
        lstat(src.path).catch(() => null),
        lstat(target).catch(() => null),
      ]);
      const sameEntry =
        !!srcSt && !!targetSt && srcSt.ino === targetSt.ino && srcSt.dev === targetSt.dev;
      if (targetSt && !sameEntry) {
        return { ok: false, reason: "an entry with this name already exists", status: 409 };
      }
      try {
        await rename(src.path, target);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? "error";
        return { ok: false, reason: `rename failed (${code})`, status: 409 };
      }
    }
    return { ok: true, entry: { path: target, name } };
  }

  /**
   * Copy or move (cut + paste) `sources` into the folder `destination`, folders recursively.
   * Everything is validated first (each source and the destination pass the same confinement as
   * {@link listFolder}; a folder may not go into itself or a descendant), then applied in order.
   * A taken name never overwrites: both modes take the next {@link freeName}. Moving an entry
   * into the folder it already sits in changes nothing. A source nested inside another listed
   * source travels with it and is not handled twice.
   */
  async paste(body: PasteBody): Promise<OpResult<{ result: PasteResult }>> {
    const dest = await this.checkFolder(body.destination);
    if (!dest.ok) return dest;
    const found = new Map<string, { path: string; isDir: boolean }>();
    for (const source of body.sources) {
      const src = await this.checkEntry(source);
      if (!src.ok) return src;
      found.set(src.path, { path: src.path, isDir: src.isDir });
    }
    const all = [...found.values()];
    const sources = all.filter(
      (s) => !all.some((o) => o !== s && o.isDir && within(s.path, o.path)),
    );
    for (const s of sources) {
      if (s.isDir && within(dest.path, s.path)) {
        return { ok: false, reason: "cannot put a folder into itself", status: 400 };
      }
    }
    const roots = this.protectedRoots();
    const items: PasteResult["items"] = [];
    for (const s of sources) {
      if (body.mode === "move" && path.dirname(s.path) === dest.path) {
        items.push({ from: s.path, to: s.path });
        continue;
      }
      const name = await freeName(dest.path, path.basename(s.path), s.isDir);
      if (!name) return { ok: false, reason: "no free name found", status: 409 };
      const target = path.join(dest.path, name);
      const denial = fileDenial(target, dest.scope, roots);
      if (denial) return { ok: false, reason: `target not allowed: ${denial}`, status: 403 };
      try {
        if (body.mode === "copy") {
          await cp(s.path, target, { recursive: true, errorOnExist: true, force: false });
        } else {
          await moveEntry(s.path, target);
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? "error";
        return { ok: false, reason: `${body.mode} failed (${code})`, status: 409 };
      }
      items.push({ from: s.path, to: target });
    }
    return { ok: true, result: { items } };
  }

  private protectedRoots(): string[] {
    // The operator's file panel keeps showing recipe files; only the chat gate shields them.
    return protectedDirs({ recipes: false }).flatMap((d) => [d, realOrSelf(d)]);
  }

  async resolve(fileId: string): Promise<string | null> {
    const registered = (await this.load())[fileId];
    if (!registered) return null;
    const trusted = (await realpath(this.trustedMemoryPath()).catch(() => null)) === registered;
    const res = await this.check(registered, trusted);
    // The realpath must still be the registered one: a swap to a symlink elsewhere is refused.
    return res.ok && res.path === registered ? res.path : null;
  }
}
