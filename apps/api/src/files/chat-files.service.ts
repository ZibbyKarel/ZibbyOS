import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readFile, readdir, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Injectable } from "@nestjs/common";
import type { FolderEntry, FolderListing } from "@zibby/contracts";
import { protectedDirs } from "../chat/chat-gate.service";
import { resolveClaudeLocations } from "../inventory/claude-locations";
import { dataDir } from "../shared/data-dir";
import { safeJson, writeFileAtomic } from "../shared/file-storage/file-utils";

const SECRET_NAME = /\.(pem|key|p12|pfx)$|^id_|credential|secret|token/;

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

/** True when `p` is `root` itself or lies below it (trailing-separator compare). */
function within(p: string, root: string): boolean {
  const r = root.endsWith(path.sep) ? root : root + path.sep;
  return p === root || p.startsWith(r);
}

/**
 * Why the chat may NOT show this file, or null when it may. `realPath` must already be a
 * realpath (symlinks resolved), so a link can't smuggle a secret past the checks.
 */
export function fileDenial(
  realPath: string,
  home: string,
  protectedRoots: string[],
  /** Skip only the hidden-segment rule (the trusted memory file lives under `~/.claude`). */
  allowHidden = false,
): string | null {
  if (!path.isAbsolute(realPath)) return "path is not absolute";
  if (realPath === home || !within(realPath, home)) return "path is outside the home directory";
  if (!allowHidden && realPath.split(path.sep).some((s) => s.startsWith("."))) {
    return "hidden path";
  }
  // protectedDirs() lowercases its paths, and the macOS fs is case-insensitive: compare lowercased.
  const lower = realPath.toLowerCase();
  if (protectedRoots.some((r) => within(lower, r.toLowerCase()))) return "ZibbyOS data path";
  // ~/Library holds cookies, keychains and app data on macOS.
  if (within(lower, path.join(home, "Library").toLowerCase())) return "Library path";
  if (SECRET_NAME.test(path.basename(realPath).toLowerCase())) return "secret-looking file name";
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
    const denial = fileDenial(real, realOrSelf(this.homeDir()), this.protectedRoots(), allowHidden);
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
   * A folder the panel may browse: its realpath must be the home dir itself (the browse root)
   * or pass {@link fileDenial} — the same policy as a shown file (so a `tokens/` or `.git` dir is
   * refused too). `p` omitted = the home dir.
   */
  async checkFolder(
    p?: string,
  ): Promise<
    { ok: true; path: string; home: string } | { ok: false; reason: string; status: 403 | 404 }
  > {
    const home = realOrSelf(this.homeDir());
    const target = p ?? home;
    if (!path.isAbsolute(target)) return { ok: false, reason: "path is not absolute", status: 403 };
    const real = await realpath(target).catch(() => null);
    if (!real) return { ok: false, reason: "folder not found", status: 404 };
    if (real !== home) {
      const denial = fileDenial(real, home, this.protectedRoots());
      if (denial) return { ok: false, reason: denial, status: 403 };
    }
    const st = await stat(real).catch(() => null);
    if (!st?.isDirectory()) return { ok: false, reason: "not a folder", status: 404 };
    return { ok: true, path: real, home };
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
      if (!real || fileDenial(real, dir.home, roots)) continue;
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
    const crumbs = [{ name: path.basename(dir.home), path: dir.home }];
    if (dir.path !== dir.home) {
      let at = dir.home;
      for (const seg of path.relative(dir.home, dir.path).split(path.sep)) {
        at = path.join(at, seg);
        crumbs.push({ name: seg, path: at });
      }
    }
    return {
      ok: true,
      listing: {
        path: dir.path,
        parent: dir.path === dir.home ? null : path.dirname(dir.path),
        crumbs,
        entries,
        truncated,
      },
    };
  }

  private protectedRoots(): string[] {
    return protectedDirs().flatMap((d) => [d, realOrSelf(d)]);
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
