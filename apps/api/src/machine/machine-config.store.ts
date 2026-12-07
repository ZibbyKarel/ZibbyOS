import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable } from "@nestjs/common";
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
    // A write racing the first id generation must not read the file before the id lands.
    await this.instanceId?.catch(() => undefined);
    const current = await this.read();
    const merged = { ...current, ...patch };
    if (merged.vaultPath === null) delete merged.vaultPath; // null = unset → default vault
    const next = MachineConfigSchema.parse(merged);
    await ensureDir(this.dir);
    await writeFileAtomic(this.file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }

  /**
   * todo-38 — this instance's persistent id. Reads the RAW file (never the computed
   * defaults), adds a fresh uuid when missing and writes back only the keys already
   * there plus `instanceId`. Memoised; a failed write clears the memo so the next call retries.
   */
  ensureInstanceId(): Promise<string> {
    this.instanceId ??= this.loadOrCreateInstanceId().catch((err: unknown) => {
      this.instanceId = undefined;
      throw err;
    });
    return this.instanceId;
  }

  private async loadOrCreateInstanceId(): Promise<string> {
    const raw = await fs.readFile(this.file, "utf8").catch(() => null);
    const json = raw === null ? null : safeJson(raw);
    const keys =
      json && typeof json === "object" && !Array.isArray(json)
        ? (json as Record<string, unknown>)
        : {};
    const existing = MachineConfigSchema.shape.instanceId.safeParse(keys.instanceId);
    if (existing.success && existing.data) return existing.data;
    const instanceId = randomUUID();
    await ensureDir(this.dir);
    await writeFileAtomic(this.file, `${JSON.stringify({ ...keys, instanceId }, null, 2)}\n`);
    return instanceId;
  }
}
