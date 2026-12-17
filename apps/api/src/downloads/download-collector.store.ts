import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { type CollectorEntry, CollectorEntrySchema } from "@zibby/contracts";
import { z } from "zod";
import { ensureDir, safeJson, withPathLock, writeFileAtomic } from "../shared/file-storage";

/** The directory is listed in `storedSecretDirs()` (shared/agent-sandbox): agents can neither read nor write it. */
export const DOWNLOAD_COLLECTOR_DIR = Symbol("DOWNLOAD_COLLECTOR_DIR");

const FILE = "collector.json";
const CollectorFileSchema = z.object({ entries: z.array(CollectorEntrySchema) });

/** The collected links, one file: `<dir>/collector.json`. */
@Injectable()
export class DownloadCollectorStore {
  private readonly logger = new Logger(DownloadCollectorStore.name);
  private readonly file: string;

  constructor(@Inject(DOWNLOAD_COLLECTOR_DIR) private readonly dir: string) {
    this.file = path.join(dir, FILE);
  }

  /** Valid entries in the order they were collected; an unreadable file reads as empty (and is logged). */
  async read(): Promise<CollectorEntry[]> {
    const raw = await fs.readFile(this.file, "utf8").catch(() => "");
    if (!raw) return [];
    const parsed = CollectorFileSchema.safeParse(safeJson(raw));
    if (parsed.success) return parsed.data.entries;
    this.logger.warn(`Ignoring an invalid ${FILE}`);
    return [];
  }

  async write(entries: readonly CollectorEntry[]): Promise<void> {
    await withPathLock(this.file, async () => {
      await ensureDir(this.dir);
      await writeFileAtomic(this.file, `${JSON.stringify({ entries }, null, 2)}\n`);
    });
  }
}
