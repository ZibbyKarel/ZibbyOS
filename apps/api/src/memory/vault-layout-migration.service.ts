import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import matter from "gray-matter";
import { isPrimaryInstance } from "../shared/instance-role";
import { writeFileAtomic } from "../shared/file-storage/file-utils";
import { DAILY_DIR, INBOX_DIR, LEGACY_DIRS, placementFor, tierOfPath } from "./vault-layout";
import { VAULT_DIR, VaultService, localDate } from "./vault.service";

const execFileAsync = promisify(execFile);

/** Marker file (dot-file, ignored by scan): `2` = the raw/ + wiki/ layout. */
export const LAYOUT_MARKER = ".zibby-layout";

export interface LayoutMigrationSummary {
  moved: number;
  merged: number;
  /** True when the pre-migration backup failed and nothing was touched. */
  aborted?: boolean;
}

export interface LayoutMigrationOptions {
  /** Backup writer (default: `tar -czf`); injectable for tests. */
  backup?: (vaultDir: string, target: string) => Promise<void>;
  /** Backup folder (default `~/Documents/AI/backups`). */
  backupDir?: string;
}

async function tarBackup(vaultDir: string, target: string): Promise<void> {
  await execFileAsync("tar", [
    "-czf",
    target,
    "-C",
    path.dirname(vaultDir),
    path.basename(vaultDir),
  ]);
}

const exists = (p: string): Promise<boolean> =>
  fs.access(p).then(
    () => true,
    () => false,
  );

/** Every file under `dir` (relative to the vault), skipping dot-files and dot-dirs. */
async function walkFiles(vaultDir: string, dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await fs
    .readdir(path.join(vaultDir, dir), { withFileTypes: true })
    .catch(() => []);
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walkFiles(vaultDir, rel)));
    else out.push(rel);
  }
  return out;
}

/**
 * One-time (idempotent) move of the legacy `daily/`, `knowledge/`, `_raw/` folders into the
 * raw/ + wiki/ layout (docs/plans/mozek-raw-wiki.md). Runs on boot only on the primary
 * instance and never under the test runner; tests call {@link migrate} explicitly.
 */
@Injectable()
export class VaultLayoutMigrationService implements OnApplicationBootstrap {
  private readonly logger = new Logger(VaultLayoutMigrationService.name);
  private readonly dir: string;

  constructor(
    private readonly vault: VaultService,
    @Inject(VAULT_DIR) dir: string,
  ) {
    this.dir = path.resolve(dir);
  }

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.VITEST || !isPrimaryInstance()) return;
    try {
      const summary = await this.migrate();
      if (summary.moved + summary.merged > 0 || summary.aborted) {
        this.logger.log(`vault layout migration: ${JSON.stringify(summary)}`);
      }
    } catch (error) {
      this.logger.warn(`vault layout migration failed, boot continues: ${String(error)}`);
    }
  }

  async migrate(opts: LayoutMigrationOptions = {}): Promise<LayoutMigrationSummary> {
    const files: string[] = [];
    for (const legacy of LEGACY_DIRS) files.push(...(await walkFiles(this.dir, legacy)));
    const markerPath = path.join(this.dir, LAYOUT_MARKER);
    const hasMarker = await exists(markerPath);

    // Backup before the first move; a swept stray file after the marker needs none.
    if (files.length > 0 && !hasMarker) {
      const backupDir = opts.backupDir ?? path.join(os.homedir(), "Documents", "AI", "backups");
      const target = path.join(backupDir, `vault-pre-raw-wiki-${localDate()}.tgz`);
      try {
        await fs.mkdir(backupDir, { recursive: true });
        await (opts.backup ?? tarBackup)(this.dir, target);
      } catch (error) {
        this.logger.error(`vault backup failed, layout migration aborted: ${String(error)}`);
        return { moved: 0, merged: 0, aborted: true };
      }
    }

    const summary: LayoutMigrationSummary = { moved: 0, merged: 0 };
    for (const rel of files) {
      const merged = await this.moveOne(rel);
      if (merged === null) continue;
      if (merged) summary.merged += 1;
      else summary.moved += 1;
    }
    for (const legacy of LEGACY_DIRS) await this.pruneEmpty(path.join(this.dir, legacy));
    await writeFileAtomic(markerPath, "2\n");
    this.vault.invalidate();
    return summary;
  }

  /** Move one legacy file. Returns true when merged into an existing target, null when skipped. */
  private async moveOne(rel: string): Promise<boolean | null> {
    const src = path.join(this.dir, rel);
    const [top, ...rest] = rel.split(path.sep);
    const sub = rest.slice(0, -1); // folders between the legacy root and the file
    const name = path.basename(rel);
    let fm: Record<string, unknown> = {};
    let content = "";
    const isMd = name.endsWith(".md");
    if (isMd) {
      const parsed = matter(await fs.readFile(src, "utf8").catch(() => ""));
      fm = parsed.data as Record<string, unknown>;
      content = parsed.content;
    }
    const id = path.basename(name, ".md");
    const tier = tierOfPath(rel, fm);
    let targetDir: string;
    if (top === "knowledge" && sub[0] === "review-packs") {
      // Review packs keep their folder (the review-pack workflow reads wiki/review-packs).
      targetDir = path.join("wiki", "review-packs", ...sub.slice(1));
    } else if (isMd) {
      targetDir = placementFor(tier, id, fm);
    } else {
      // Non-note files ride along into the folder their tier's notes go to.
      targetDir =
        tier === "daily" ? DAILY_DIR : top === "_raw" ? INBOX_DIR : path.join("wiki", "topics");
    }
    const dest = path.join(this.dir, targetDir, name);
    if (!dest.startsWith(this.dir + path.sep)) return null;
    await fs.mkdir(path.dirname(dest), { recursive: true });
    if (!(await exists(dest))) {
      await fs.rename(src, dest);
      return false;
    }
    if (!isMd) return null; // never clobber a non-note file
    const target = matter(await fs.readFile(dest, "utf8"));
    const body = `${target.content.replace(/\s+$/, "")}\n\n${content.trim()}\n`;
    await writeFileAtomic(dest, matter.stringify(body, target.data));
    await fs.rm(src);
    return true;
  }

  /** Remove `dir` and its subfolders if (recursively) empty; ignores non-empty ones. */
  private async pruneEmpty(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
    if (entries === null) return;
    for (const e of entries) {
      if (e.isDirectory()) await this.pruneEmpty(path.join(dir, e.name));
      else if (e.name === ".DS_Store") await fs.rm(path.join(dir, e.name), { force: true });
    }
    await fs.rmdir(dir).catch(() => undefined);
  }
}
