import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type CollectorEntry,
  CollectorEntrySchema,
  type CollectorPackage,
  CollectorPackageSchema,
} from "@zibby/contracts";
import { z } from "zod";
import {
  ensureDir,
  isErrnoException,
  safeJson,
  withPathLock,
  writeFileAtomic,
} from "../shared/file-storage";

/** The directory is listed in `storedSecretDirs()` (shared/agent-sandbox): agents can neither read nor write it. */
export const DOWNLOAD_COLLECTOR_DIR = Symbol("DOWNLOAD_COLLECTOR_DIR");

const FILE = "collector.json";
const CollectorFileSchema = z.object({
  entries: z.array(z.unknown()),
  /** Absent in files written before packages existed. */
  packages: z.array(z.unknown()).optional(),
});

/** One file's content: the valid entries, and whether anything in it was not valid. */
interface Loaded {
  entries: CollectorEntry[];
  packages: CollectorPackage[];
  /** `unparsable` = not the expected shape at all; `partial` = some entries were dropped. */
  damage: "none" | "unparsable" | "partial";
}

/** The collected links, one file: `<dir>/collector.json`. */
@Injectable()
export class DownloadCollectorStore {
  private readonly logger = new Logger(DownloadCollectorStore.name);
  private readonly file: string;

  constructor(@Inject(DOWNLOAD_COLLECTOR_DIR) private readonly dir: string) {
    this.file = path.join(dir, FILE);
  }

  /**
   * The valid entries in the order they were collected: an invalid entry is skipped, an unparsable file reads
   * as empty (both logged; the original is kept aside by the next {@link write}). A missing file is empty;
   * any other read error throws, so a caller never mistakes a failed read for an empty collector.
   */
  async read(): Promise<CollectorEntry[]> {
    return (await this.load()).entries;
  }

  /** Entries and packages together (same damage rules as {@link read}). */
  async readState(): Promise<{ entries: CollectorEntry[]; packages: CollectorPackage[] }> {
    const { entries, packages } = await this.load();
    return { entries, packages };
  }

  async write(
    entries: readonly CollectorEntry[],
    packages: readonly CollectorPackage[] = [],
  ): Promise<void> {
    await withPathLock(this.file, async () => {
      await ensureDir(this.dir);
      // Re-read under the lock: a file we cannot read is never overwritten, and a damaged one is kept aside.
      const { damage } = await this.load();
      if (damage !== "none") {
        const aside = `${this.file}.bad-${new Date().toISOString().replace(/[:.]/g, "-")}`;
        if (damage === "unparsable") await fs.rename(this.file, aside);
        else await fs.copyFile(this.file, aside);
        this.logger.warn(`Kept the damaged ${FILE} as ${path.basename(aside)}`);
      }
      await writeFileAtomic(this.file, `${JSON.stringify({ entries, packages }, null, 2)}\n`);
    });
  }

  private async load(): Promise<Loaded> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file, "utf8");
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT")
        return { entries: [], packages: [], damage: "none" };
      throw error;
    }
    if (!raw.trim()) return { entries: [], packages: [], damage: "none" };
    const parsed = CollectorFileSchema.safeParse(safeJson(raw));
    if (!parsed.success) {
      this.logger.warn(`Ignoring an unparsable ${FILE}`);
      return { entries: [], packages: [], damage: "unparsable" };
    }
    const entries = parsed.data.entries.flatMap((e) => {
      const valid = CollectorEntrySchema.safeParse(e);
      return valid.success ? [valid.data] : [];
    });
    const packages = (parsed.data.packages ?? []).flatMap((p) => {
      const valid = CollectorPackageSchema.safeParse(p);
      return valid.success ? [valid.data] : [];
    });
    if (entries.length < parsed.data.entries.length) {
      this.logger.warn(
        `Skipped ${parsed.data.entries.length - entries.length} invalid entries in ${FILE}`,
      );
      return { entries, packages, damage: "partial" };
    }
    return { entries, packages, damage: "none" };
  }
}
