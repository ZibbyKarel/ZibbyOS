/**
 * Test only. Creates and removes temp data roots. Imports no `data-dir`: `vitest.setup.ts` loads
 * this file, and a module it loaded would escape a test file's `vi.mock("node:fs")`.
 */
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TEST_SYSTEM_CONFIG } from "../system/system-config.fixture";

/** Removal retries: a background driver may still write while the root is removed (ENOTEMPTY). */
export const RM_TEMP = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 } as const;

/** Seeds of the test root; never the repo's real `apps/api/data`. */
export const DATA_TEST_DIR = path.resolve(__dirname, "../../data-test");

/** Runtime/volatile path segments never copied into a seeded test root. */
export const VOLATILE_SEGMENTS: ReadonlySet<string> = new Set([
  "runs",
  "loops",
  "goals",
  "tasks",
  "activity",
  "approvals",
  "channels",
  "proposals",
  "credentials",
  "budget-ledger",
]);

export type DataRootSeed = "none" | "config" | "all";

function seedRoot(root: string, seed: DataRootSeed): void {
  if (seed === "config")
    for (const entry of readdirSync(DATA_TEST_DIR, { withFileTypes: true }))
      if (entry.isFile()) cpSync(path.join(DATA_TEST_DIR, entry.name), path.join(root, entry.name));
  if (seed === "all")
    cpSync(DATA_TEST_DIR, root, {
      recursive: true,
      filter: (src) =>
        !path
          .relative(DATA_TEST_DIR, src)
          .split(path.sep)
          .some((segment) => VOLATILE_SEGMENTS.has(segment)),
    });
  // Without it a booted app starts with every heartbeat on.
  writeFileSync(
    path.join(root, "system-config.json"),
    `${JSON.stringify(TEST_SYSTEM_CONFIG, null, 2)}\n`,
  );
}

export interface TempDataRoot {
  /** Absolute temp dir, also `process.env.ZIBBY_DATA_DIR` until {@link cleanup}. */
  root: string;
  /** Removes the root and restores the previous `ZIBBY_DATA_DIR`. */
  cleanup(): void;
}

/** Points `ZIBBY_DATA_DIR` at a new temp root. Throws, leaving the env alone, if seeding fails. */
export function tempDataRoot(seed: DataRootSeed): TempDataRoot {
  const root = mkdtempSync(path.join(tmpdir(), "zibby-data-"));
  try {
    seedRoot(root, seed);
  } catch (error) {
    rmSync(root, RM_TEMP);
    throw error;
  }
  const previous = process.env.ZIBBY_DATA_DIR;
  process.env.ZIBBY_DATA_DIR = root;
  return {
    root,
    cleanup: () => {
      rmSync(root, RM_TEMP);
      if (previous === undefined) delete process.env.ZIBBY_DATA_DIR;
      else process.env.ZIBBY_DATA_DIR = previous;
    },
  };
}
