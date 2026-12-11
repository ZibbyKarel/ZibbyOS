import type { TaskRun } from "@zibby/contracts";

const DAY_MS = 86_400_000;

/** One UTC day of spend (`YYYY-MM-DD`, same day cut as `departmentSpend.ts`). */
export interface DaySpend {
  day: string;
  spendUsd: number;
}

/**
 * Spend per UTC day over the last `days` days (oldest first, today last), rolled up
 * client-side from the run feed. Days without a run are present with zero so the
 * bars keep their spacing.
 */
export function spendByDay(
  runs: readonly TaskRun[],
  days: number,
  now: Date = new Date(),
): DaySpend[] {
  const series = Array.from({ length: days }, (_, i) => ({
    day: new Date(now.getTime() - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10),
    spendUsd: 0,
  }));
  const byDay = new Map(series.map((d) => [d.day, d]));
  for (const run of runs) {
    const row = byDay.get(run.startedAt.slice(0, 10));
    if (row) row.spendUsd += run.costUsd ?? 0;
  }
  return series;
}

/** A dimension the run feed carries for today's breakdown. */
export type SpendDimension = "engine" | "project";

export interface SpendShare {
  name: string;
  spendUsd: number;
}

/** The key a run counts under: its engine (absent = claude, the contract's default) or project. */
function keyOf(run: TaskRun, by: SpendDimension): string {
  return by === "engine" ? (run.engine ?? "claude") : run.projectId || run.project || "";
}

/** Today's spend grouped by engine or project, largest first; zero-cost groups and (by
 *  project) runs without a project are dropped. */
export function spendBreakdownToday(
  runs: readonly TaskRun[],
  by: SpendDimension,
  now: Date = new Date(),
): SpendShare[] {
  const today = now.toISOString().slice(0, 10);
  const totals = new Map<string, number>();
  for (const run of runs) {
    if (run.startedAt.slice(0, 10) !== today || !run.costUsd) continue;
    const key = keyOf(run, by);
    if (!key) continue; // a run without a project has no project row
    totals.set(key, (totals.get(key) ?? 0) + run.costUsd);
  }
  return [...totals]
    .map(([name, spendUsd]) => ({ name, spendUsd }))
    .sort((a, b) => b.spendUsd - a.spendUsd || a.name.localeCompare(b.name));
}

/**
 * The ledger: the most recent runs that cost something, newest first.
 * ponytail: capped at `limit` rows of the full-history feed; page it if the operator needs older lines.
 */
export function ledgerRows(runs: readonly TaskRun[], limit = 20): TaskRun[] {
  return runs
    .filter((r) => (r.costUsd ?? 0) > 0)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, limit);
}
