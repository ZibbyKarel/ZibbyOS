import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Logger, type Provider } from "@nestjs/common";
import { type RegistryUsage, RegistryUsageSchema } from "@zibby/contracts";
import { z } from "zod";
import { dataDir } from "./data-dir";
import { ensureDir, isErrnoException, safeJson, writeFileAtomic } from "./file-storage";

/** DI tokens: one usage file per registry. */
export const HOOK_USAGE = "HOOK_USAGE";
export const COMMAND_USAGE = "COMMAND_USAGE";

const UsageFileSchema = z.object({
  /** When counting began for this registry — stamped once, never moved. */
  since: z.string(),
  entries: z.record(z.string(), RegistryUsageSchema),
});
type UsageFile = z.infer<typeof UsageFileSchema>;

/**
 * Per-file write queue, module-scoped so every store instance on the same file shares it.
 * ponytail: per process — the packaged app and a dev server sharing one data dir can still
 * lose a concurrent increment; take a file lock if both ever count at once.
 */
const queues = new Map<string, Promise<unknown>>();

/**
 * Usage counters of a registry (hooks or commands), one JSON file in the RUNTIME data dir
 * (`<data>/registry-usage/<name>.json`) — never the recipe files, which are the operator's
 * iCloud-synced source. Holds no in-memory state (the runner and the registry modules each
 * get their own instance). Read-modify-writes are serialized per file and written atomically;
 * `record`/`remove` swallow and log every error, so counting can never fail a run.
 */
export class RegistryUsageStore {
  private readonly logger = new Logger(RegistryUsageStore.name);

  constructor(private readonly file: string) {}

  /** Every counter, plus the registry-wide `since` (stamped on first access). */
  async all(): Promise<UsageFile> {
    try {
      return await this.serialize(async () => (await this.read()) ?? (await this.stamp()));
    } catch (error) {
      // An unreadable file must not break the registry listing.
      this.logger.warn(`usage read failed (${this.file}): ${(error as Error).message}`);
      return { since: new Date().toISOString(), entries: {} };
    }
  }

  /** The usage line of one id: its counter, or `{ count: 0, since }` when it has none. */
  static of(file: UsageFile, id: string): RegistryUsage {
    return file.entries[id] ?? { count: 0, since: file.since };
  }

  /** Count one use of each id (deduped). Never throws. */
  async record(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.mutate((file) => {
      const at = new Date().toISOString();
      for (const id of new Set(ids)) {
        const prev = file.entries[id];
        file.entries[id] = {
          count: (prev?.count ?? 0) + 1,
          lastUsedAt: at,
          since: prev?.since ?? file.since,
        };
      }
    }, "record");
  }

  /** Drop an id's counter (the entry was deleted). Never throws. */
  async remove(id: string): Promise<void> {
    await this.mutate((file) => {
      delete file.entries[id];
    }, "remove");
  }

  private async mutate(change: (file: UsageFile) => void, op: string): Promise<void> {
    try {
      await this.serialize(async () => {
        const file = (await this.read()) ?? { since: new Date().toISOString(), entries: {} };
        change(file);
        await this.write(file);
      });
    } catch (error) {
      this.logger.warn(`usage ${op} failed (${this.file}): ${(error as Error).message}`);
    }
  }

  private async stamp(): Promise<UsageFile> {
    const file: UsageFile = { since: new Date().toISOString(), entries: {} };
    await this.write(file).catch((error: Error) =>
      this.logger.warn(`usage stamp failed (${this.file}): ${error.message}`),
    );
    return file;
  }

  private async read(): Promise<UsageFile | null> {
    try {
      const parsed = UsageFileSchema.safeParse(safeJson(await fs.readFile(this.file, "utf8")));
      return parsed.success ? parsed.data : null;
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return null;
      throw error;
    }
  }

  private async write(file: UsageFile): Promise<void> {
    await ensureDir(path.dirname(this.file));
    await writeFileAtomic(this.file, JSON.stringify(file));
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const prev = queues.get(this.file) ?? Promise.resolve();
    const next = prev.then(task, task);
    queues.set(
      this.file,
      next.catch(() => undefined),
    );
    return next;
  }
}

const usageFile = (name: string) =>
  path.join(process.env.REGISTRY_USAGE_DIR ?? dataDir("registry-usage"), `${name}.json`);

export const hookUsageProvider: Provider = {
  provide: HOOK_USAGE,
  useFactory: () => new RegistryUsageStore(usageFile("hooks")),
};

export const commandUsageProvider: Provider = {
  provide: COMMAND_USAGE,
  useFactory: () => new RegistryUsageStore(usageFile("commands")),
};
