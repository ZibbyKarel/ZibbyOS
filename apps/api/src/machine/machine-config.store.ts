import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type MachineConfig,
  MachineConfigSchema,
  type UpdateMachineConfigInput,
} from "@zibby/contracts";
import { defaultCloneRoot, resolveGeneratedDir } from "../shared/data-dir";
import { ensureDir, safeJson, writeFileAtomic } from "../shared/file-storage";

/** DI token carrying the absolute path of the machine config file. */
export const MACHINE_CONFIG_FILE = "MACHINE_CONFIG_FILE";

/**
 * Phase 76 — THIS machine's per-machine config, persisted as a single
 * `data/machine/config.json`. Unlike `SystemConfigStore` (operator-owned, synced
 * knobs), this file is deliberately per-machine and
 * gitignored (see `.gitignore`: `.zibby/data/machine/config.json`) — it must
 * NEVER be committed/synced, since a clone root is a local filesystem detail
 * that differs machine to machine. A missing/garbage file reads as the
 * default: `{ cloneRoot: defaultCloneRoot(), generatedRoot: resolveGeneratedDir() }`. Writes are atomic.
 */
@Injectable()
export class MachineConfigStore {
  private readonly dir: string;
  private readonly log = new Logger(MachineConfigStore.name);
  /** The in-flight/settled id, so concurrent first calls share one uuid. */
  private instanceId?: Promise<string>;

  constructor(@Inject(MACHINE_CONFIG_FILE) private readonly file: string) {
    this.dir = path.dirname(file);
  }

  /** The default config when no file exists yet, or it fails to parse. */
  private defaultConfig(): MachineConfig {
    return { cloneRoot: defaultCloneRoot(), generatedRoot: resolveGeneratedDir() };
  }

  /**
   * Read the config; a missing/garbage file → the computed default. A file written
   * before a key existed (e.g. only `cloneRoot`) keeps its keys and takes the default
   * for the missing ones, so adding a knob never resets the others.
   */
  async read(): Promise<MachineConfig> {
    const raw = await fs.readFile(this.file, "utf8").catch(() => null);
    if (raw === null) return this.defaultConfig();
    const parsed = MachineConfigSchema.partial().safeParse(safeJson(raw));
    return parsed.success ? { ...this.defaultConfig(), ...parsed.data } : this.defaultConfig();
  }

  /** Merge `patch` over the current config, re-validate, persist atomically. */
  async write(patch: UpdateMachineConfigInput): Promise<MachineConfig> {
    // Pin the id: every write runs after it exists and always carries it, so neither a
    // write racing the first generation nor read()'s fallback to defaults can drop it.
    const instanceId = await this.ensureInstanceId().catch(() => undefined);
    const current = await this.read();
    const merged = { ...current, ...patch, ...(instanceId ? { instanceId } : {}) };
    // null = unset → default location
    for (const key of ["vaultPath", "recipesPath", "recipesRemote"] as const)
      if (merged[key] === null) delete merged[key];
    const next = MachineConfigSchema.parse(merged);
    await ensureDir(this.dir);
    await writeFileAtomic(this.file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }

  /**
   * todo-38 — this instance's persistent id. Reads the RAW file (never the computed
   * defaults), adds a fresh uuid when missing and writes back only the keys already
   * there plus `instanceId`. A file that exists but is not a JSON object is never
   * overwritten (operator data, mid-edit): it throws instead. Memoised; a failure clears
   * the memo so the next call retries.
   */
  ensureInstanceId(): Promise<string> {
    this.instanceId ??= this.loadOrCreateInstanceId().catch((err: unknown) => {
      this.instanceId = undefined;
      this.log.error(
        `instance id unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    });
    return this.instanceId;
  }

  private async loadOrCreateInstanceId(): Promise<string> {
    const raw = await fs.readFile(this.file, "utf8").catch(() => null);
    const json = raw === null ? {} : safeJson(raw);
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      throw new Error(`machine config is not valid JSON, left untouched: ${this.file}`);
    }
    const keys = json as Record<string, unknown>;
    const existing = MachineConfigSchema.shape.instanceId.safeParse(keys.instanceId);
    if (existing.success && existing.data) return existing.data;
    const instanceId = randomUUID();
    await ensureDir(this.dir);
    await writeFileAtomic(this.file, `${JSON.stringify({ ...keys, instanceId }, null, 2)}\n`);
    return instanceId;
  }
}
