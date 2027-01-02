import { existsSync, promises as fs } from "node:fs";
import * as path from "node:path";
import { Logger } from "@nestjs/common";
import { dataDir, resolveRecipesRoot } from "./data-dir";
import { withPathLock } from "./file-storage/file-lock";
import { ensureDir, isErrnoException, safeJson, writeFileAtomic } from "./file-storage/file-utils";

/**
 * Per-machine settings of recipe entities (what is switched on here), kept in the data
 * root so the recipes git checkout is never written for them and a synced recipe can't
 * start anything by itself. One JSON object per file: `{ <entity id>: { …fields } }`.
 */
export const automationsStateFile = (): string => dataDir("automations-state.json");
export const mcpStateFile = (): string => dataDir("mcp-enabled.json");
export const companiesStateFile = (): string => dataDir("companies-state.json");

/** True when the recipes are a git checkout: boot-time sweeps must then leave them alone. */
export function recipesAreCheckout(): boolean {
  return existsSync(path.join(resolveRecipesRoot(), ".git"));
}

export type MachineState = Record<string, Record<string, unknown>>;

const logger = new Logger("MachineState");

function parseState(raw: string): MachineState | null {
  const parsed = safeJson(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return Object.fromEntries(
    Object.entries(parsed).filter(([, entry]) => entry && typeof entry === "object"),
  ) as MachineState;
}

const readRaw = (file: string): Promise<string | null> =>
  fs.readFile(file, "utf8").catch((error: unknown) => {
    if (isErrnoException(error) && error.code === "ENOENT") return null;
    throw error;
  });

/** Missing, corrupt or unreadable reads as empty, i.e. nothing is switched on. */
export async function readMachineState(file: string): Promise<MachineState> {
  try {
    const raw = await readRaw(file);
    if (raw === null) return {};
    const state = parseState(raw);
    if (!state) logger.error(`${file} is corrupt: treating every setting in it as off`);
    return state ?? {};
  } catch (error) {
    logger.error(`${file} is unreadable: ${String(error)}`);
    return {};
  }
}

/**
 * Locked read-modify-write; `fn` returns false to skip the write. An unreadable file
 * throws (never overwritten blind); a corrupt one is kept aside as `<file>.corrupt`.
 */
export async function mutateMachineState(
  file: string,
  fn: (state: MachineState) => boolean,
): Promise<void> {
  await withPathLock(file, async () => {
    const raw = await readRaw(file);
    const parsed = raw === null ? {} : parseState(raw);
    const state = parsed ?? {};
    if (!fn(state)) return;
    await ensureDir(path.dirname(file));
    if (!parsed) await fs.copyFile(file, `${file}.corrupt`);
    await writeFileAtomic(file, JSON.stringify(state));
  });
}
