import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import { type GlobalBudget, GlobalBudgetSchema } from "@zibby/contracts";
import { ensureDir, safeJson, writeFileAtomic } from "../shared/file-storage";

/** DI token carrying the absolute path of the global budget config file. */
export const BUDGET_CONFIG_FILE = "BUDGET_CONFIG_FILE";

/**
 * The operator-owned global ceiling, persisted as a single `data/budget.json`
 * (committed in the repo, hand-/Settings-edited) — same posture as `mandate.json`.
 * A missing file reads as `{}` (no global pause, a fresh install): the budget guard then
 * only enforces per-project caps. An unreadable or invalid file throws, so the guard holds
 * (fail closed) until it is fixed or rewritten. Writes are atomic (temp + rename).
 */
@Injectable()
export class BudgetConfigStore {
  private readonly dir: string;

  constructor(@Inject(BUDGET_CONFIG_FILE) private readonly file: string) {
    this.dir = path.dirname(file);
  }

  /** Read the config; a missing file → empty config (no global pause); anything else that fails throws. */
  async read(): Promise<GlobalBudget> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new Error(
        `budget.json is unreadable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const parsed = GlobalBudgetSchema.safeParse(safeJson(raw));
    if (!parsed.success) throw new Error("budget.json is corrupt or invalid");
    return parsed.data;
  }

  /** Replace the config (validated by the contract schema upstream). */
  async write(config: GlobalBudget): Promise<GlobalBudget> {
    const next = GlobalBudgetSchema.parse(config);
    await ensureDir(this.dir);
    await writeFileAtomic(this.file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }
}
