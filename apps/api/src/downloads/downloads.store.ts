import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type DownloadBatch,
  DownloadBatchSchema,
  type DownloadControl,
  DownloadControlSchema,
  DownloadIdSchema,
} from "@zibby/contracts";
import { ensureDir, safeJson, withPathLock, writeFileAtomic } from "../shared/file-storage";

export const DOWNLOADS_STATE_DIR = Symbol("DOWNLOADS_STATE_DIR");

/** One `<batchId>.json` per batch, plus `queue.control.json` (not a valid id, so `readAll` skips it). */
@Injectable()
export class DownloadsStore {
  private readonly logger = new Logger(DownloadsStore.name);

  constructor(@Inject(DOWNLOADS_STATE_DIR) private readonly dir: string) {}

  /** Every valid batch; an unreadable file is logged and left alone. */
  async readAll(): Promise<DownloadBatch[]> {
    const files = await fs.readdir(this.dir).catch(() => [] as string[]);
    const batches = await Promise.all(
      files
        .filter((f) => f.endsWith(".json") && DownloadIdSchema.safeParse(f.slice(0, -5)).success)
        .map(async (file) => {
          const raw = await fs.readFile(path.join(this.dir, file), "utf8").catch(() => "");
          const parsed = DownloadBatchSchema.safeParse(safeJson(raw));
          if (parsed.success && `${parsed.data.id}.json` === file) return parsed.data;
          this.logger.warn(`Skipping invalid download batch file ${file}`);
          return null;
        }),
    );
    return batches.filter((b) => b !== null);
  }

  /** Writes of one batch are serialised; each writes the state as it is when its turn comes. */
  async write(batch: DownloadBatch): Promise<void> {
    const file = path.join(this.dir, `${batch.id}.json`);
    await withPathLock(file, async () => {
      await ensureDir(this.dir);
      await writeFileAtomic(file, `${JSON.stringify(batch, null, 2)}\n`);
    });
  }

  /** The global stop of the queue; a missing or invalid file means not stopped. */
  async readControl(): Promise<DownloadControl> {
    const raw = await fs.readFile(this.controlFile(), "utf8").catch(() => "");
    const parsed = DownloadControlSchema.safeParse(safeJson(raw));
    return parsed.success ? parsed.data : { stopped: false };
  }

  async writeControl(control: DownloadControl): Promise<void> {
    const file = this.controlFile();
    await withPathLock(file, async () => {
      await ensureDir(this.dir);
      await writeFileAtomic(file, `${JSON.stringify(control, null, 2)}\n`);
    });
  }

  private controlFile(): string {
    return path.join(this.dir, "queue.control.json");
  }
}
