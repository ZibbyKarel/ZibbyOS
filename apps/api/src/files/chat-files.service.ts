import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Injectable } from "@nestjs/common";
import { protectedDirs } from "../chat/chat-gate.service";
import { resolveClaudeLocations } from "../inventory/claude-locations";
import { dataDir } from "../shared/data-dir";
import { safeJson, writeFileAtomic } from "../shared/file-storage/file-utils";

const SECRET_NAME = /\.(pem|key|p12|pfx)$|^id_|credential|secret|token/;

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
    const roots = protectedDirs().flatMap((d) => [d, realOrSelf(d)]);
    const denial = fileDenial(real, realOrSelf(this.homeDir()), roots, allowHidden);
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

  async resolve(fileId: string): Promise<string | null> {
    const registered = (await this.load())[fileId];
    if (!registered) return null;
    const trusted = (await realpath(this.trustedMemoryPath()).catch(() => null)) === registered;
    const res = await this.check(registered, trusted);
    // The realpath must still be the registered one: a swap to a symlink elsewhere is refused.
    return res.ok && res.path === registered ? res.path : null;
  }
}
