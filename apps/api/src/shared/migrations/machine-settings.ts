import { promises as fs } from "node:fs";
import * as path from "node:path";
import { RoadmapDefaultsSchema, TriggerSchema } from "@zibby/contracts";
import {
  ensureDir,
  isConflictCopyId,
  isErrnoException,
  safeJson,
} from "../file-storage/file-utils";
import { type MachineState, mutateMachineState } from "../machine-state";

/**
 * One-shot, idempotent: "what is switched on" moved out of the recipe files into the
 * data root (see `shared/machine-state.ts`). On a machine that already ran ZibbyOS the
 * current recipe values are copied so nothing changes; a fresh data root copies nothing,
 * so everything starts off. Runs in `main.ts` before any store reads. The marker is
 * written last, and only once every recipe file could be read.
 */
export const MACHINE_SETTINGS_MARKER = ".machine-settings.done";

/** Files an earlier boot left in the data root: proof this is not a new machine. */
const EVIDENCE = ["automations-state.json", "scheduler-heartbeat.json", "automation-fires"];

export interface MachineSettingsPaths {
  dataRoot: string;
  automationsDir: string;
  mcpDir: string;
  companiesDir: string;
  automationsState: string;
  mcpState: string;
  companiesState: string;
}

const missingAsNull = (error: unknown): null => {
  if (isErrnoException(error) && error.code === "ENOENT") return null;
  throw error;
};

const exists = async (file: string): Promise<boolean> =>
  (await fs.stat(file).catch(missingAsNull)) !== null;

/** `<id>.json` recipes of a dir. A corrupt file was never active, so it is skipped. */
async function readRecipes(dir: string): Promise<Record<string, unknown>[]> {
  const entries = (await fs.readdir(dir).catch(missingAsNull)) ?? [];
  const out: Record<string, unknown>[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(".json") || isConflictCopyId(entry.slice(0, -5))) continue;
    const parsed = safeJson(await fs.readFile(path.join(dir, entry), "utf8"));
    if (parsed && typeof parsed === "object") out.push(parsed as Record<string, unknown>);
  }
  return out;
}

/** Fill in only the fields the state doesn't hold yet. */
async function copy(file: string, entries: MachineState): Promise<void> {
  await mutateMachineState(file, (state) => {
    let changed = false;
    for (const [id, values] of Object.entries(entries)) {
      for (const [key, value] of Object.entries(values)) {
        if (value === undefined || state[id]?.[key] !== undefined) continue;
        state[id] = { ...state[id], [key]: value };
        changed = true;
      }
    }
    return changed;
  });
}

export async function migrateMachineSettings(
  paths: MachineSettingsPaths,
  log: (message: string) => void,
): Promise<void> {
  const marker = path.join(paths.dataRoot, MACHINE_SETTINGS_MARKER);
  if (await exists(marker)) return;

  const seen = await Promise.all(EVIDENCE.map((f) => exists(path.join(paths.dataRoot, f))));
  if (seen.some(Boolean)) {
    const automations = await readRecipes(paths.automationsDir);
    // A machine that ran before always had automation files: none means the recipes
    // are not reachable right now, so try again on the next boot.
    if (automations.length === 0) {
      log(`no automations in ${paths.automationsDir}: machine settings not migrated yet`);
      return;
    }
    await copy(
      paths.automationsState,
      Object.fromEntries(
        automations.map((a) => [
          String(a.id),
          {
            enabled: typeof a.enabled === "boolean" ? a.enabled : undefined,
            trigger: TriggerSchema.safeParse(a.trigger).data,
            approval: a.approval === "ask" || a.approval === "auto" ? a.approval : undefined,
            lastFiredAt: typeof a.lastFiredAt === "string" ? a.lastFiredAt : undefined,
          },
        ]),
      ),
    );
    const servers = await readRecipes(paths.mcpDir);
    await copy(
      paths.mcpState,
      // An MCP file without `enabled` was on (the schema default).
      Object.fromEntries(servers.map((s) => [String(s.id), { enabled: s.enabled !== false }])),
    );
    const raw = await fs
      .readFile(path.join(paths.companiesDir, "_companies.json"), "utf8")
      .catch(missingAsNull);
    const companies = raw === null ? [] : safeJson(raw);
    await copy(
      paths.companiesState,
      Object.fromEntries(
        (Array.isArray(companies) ? (companies as Record<string, unknown>[]) : []).map((c) => [
          String(c?.id),
          { roadmapDefaults: RoadmapDefaultsSchema.safeParse(c?.roadmapDefaults).data },
        ]),
      ),
    );
    log(`machine settings migrated from ${automations.length} automation(s)`);
  }

  await ensureDir(paths.dataRoot);
  await fs.writeFile(marker, `${new Date().toISOString()}\n`, "utf8");
}
