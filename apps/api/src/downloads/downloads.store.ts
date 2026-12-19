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

/** A batch file as read: the parsed batch, its raw text, and whether it differs from the known content. */
export interface StoredBatch {
  batch: DownloadBatch;
  raw: string;
  changed: boolean;
}

const isBatchFile = (f: string) =>
  f.endsWith(".json") && DownloadIdSchema.safeParse(f.slice(0, -5)).success;

/**
 * One `<batchId>.json` per batch, plus `queue.control.json` (not a valid id, so `readAll` skips it).
 * The files are the source of truth and the operator may edit them by hand: the store remembers
 * the content it last wrote or adopted per batch ({@link known}), and never overwrites a file whose
 * content changed since (or that was deleted) — the service reloads it instead.
 */
@Injectable()
export class DownloadsStore {
  private readonly logger = new Logger(DownloadsStore.name);
  /** Batch id -> the raw content last written or adopted. */
  private readonly contents = new Map<string, string>();
  /** Batch id -> the broken content already warned about (one warning per broken edit). */
  private readonly broken = new Map<string, string>();

  constructor(@Inject(DOWNLOADS_STATE_DIR) private readonly dir: string) {}

  /** The directory the batch files live in (for the service's watcher). */
  get path(): string {
    return this.dir;
  }

  /** Every valid batch; an unreadable file is logged and left alone. */
  async readAll(): Promise<DownloadBatch[]> {
    const files = await this.readFiles();
    return [...files.values()].flatMap((f) => (f === "invalid" ? [] : [f.batch]));
  }

  /**
   * Every batch file, by id: the batch with its raw content and whether that differs from the
   * known content, or `"invalid"` (broken JSON or schema; logged). Changes nothing: the caller
   * makes a content the known one with {@link adopt}.
   */
  async readFiles(): Promise<Map<string, StoredBatch | "invalid">> {
    const files = (await fs.readdir(this.dir).catch(() => [] as string[])).filter(isBatchFile);
    const out = new Map<string, StoredBatch | "invalid">();
    await Promise.all(
      files.map(async (file) => {
        const id = file.slice(0, -5);
        const full = path.join(this.dir, file);
        // In the file's lock: a write cannot land between the read and the comparison.
        const read = await withPathLock(full, async () => {
          const raw = await fs.readFile(full, "utf8").catch(() => null);
          return raw === null ? null : { raw, changed: raw !== this.contents.get(id) };
        });
        if (read === null) return; // deleted between readdir and read
        const parsed = DownloadBatchSchema.safeParse(safeJson(read.raw));
        const ids = parsed.success ? parsed.data.items.map((i) => i.id) : [];
        if (parsed.success && parsed.data.id === id && new Set(ids).size === ids.length) {
          this.broken.delete(id);
          out.set(id, { batch: parsed.data, ...read });
          return;
        }
        if (this.broken.get(id) !== read.raw)
          this.logger.warn(`Skipping invalid download batch file ${file}`);
        this.broken.set(id, read.raw);
        out.set(id, "invalid");
      }),
    );
    return out;
  }

  /**
   * Make `raw` the known content of a batch, if the file still holds it (else the next reload
   * takes the newer content in). Runs in the file's lock, so a write queued before it still
   * compares against the previous content (and skips over a hand edit).
   */
  async adopt(id: string, raw: string): Promise<void> {
    const file = path.join(this.dir, `${id}.json`);
    await withPathLock(file, async () => {
      if ((await fs.readFile(file, "utf8").catch(() => null)) === raw) this.contents.set(id, raw);
    });
  }

  /** The batch as last written or adopted; `undefined` = none known. */
  known(id: string): DownloadBatch | undefined {
    const raw = this.contents.get(id);
    if (raw === undefined) return undefined;
    const parsed = DownloadBatchSchema.safeParse(safeJson(raw));
    return parsed.success ? parsed.data : undefined;
  }

  /**
   * Writes of one batch are serialised; each writes the state as it is when its turn comes. Skipped
   * (returns `false`) when `isCurrent` says the batch is no longer the live one, or when the file
   * on disk is not the content last written or adopted (a hand edit or a delete wins; the caller
   * reloads it).
   */
  // ponytail: a hand edit saved in the few ms between the comparison and the rename is still
  // overwritten (no OS-level lock against an editor); an fcntl/flock scheme if that ever bites.
  async write(batch: DownloadBatch, isCurrent: () => boolean = () => true): Promise<boolean> {
    const file = path.join(this.dir, `${batch.id}.json`);
    return withPathLock(file, async () => {
      if (!isCurrent()) return false;
      const known = this.contents.get(batch.id);
      if (known !== undefined) {
        const onDisk = await fs.readFile(file, "utf8").catch(() => null);
        if (onDisk !== known) return false;
      }
      const raw = `${JSON.stringify(batch, null, 2)}\n`;
      await ensureDir(this.dir);
      await writeFileAtomic(file, raw);
      this.contents.set(batch.id, raw);
      return true;
    });
  }

  /** Delete a batch file (and forget its content). */
  async remove(id: string): Promise<void> {
    const file = path.join(this.dir, `${id}.json`);
    await withPathLock(file, async () => {
      await fs.rm(file, { force: true });
      this.contents.delete(id);
    });
  }

  /** Forget a batch whose file is gone. */
  forget(id: string): void {
    this.contents.delete(id);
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
