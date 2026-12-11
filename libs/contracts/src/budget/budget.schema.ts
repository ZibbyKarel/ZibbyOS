import { z } from "zod";
import { LimitWindowSchema } from "../limits/limits.schema";

/**
 * The operator-owned global spend ceiling (Phase 8.1) — `data/budget.json`. When
 * account utilization (the rolling 5h or weekly window from `LimitsService`) crosses
 * one of these percentages, EVERY new dispatch is treated as over-cap and held
 * behind a `spend-past-cap` approval. Both optional (absent = no global pause on
 * that window); `.strict()` so an unknown key can't smuggle a third knob in. This is
 * the one config file the operator edits by hand / in Settings — same posture as
 * `mandate.json`.
 *
 * ZB-10 / O-08: `warnAtRollingPct`/`warnAtWeeklyPct` are the additive, lower,
 * non-blocking counterpart — crossing one writes an activity notice only (the
 * `BudgetService` guard), no hold. Both optional (absent = no warn on that window),
 * independent of the matching `pauseAt*` (an operator can set a warn above its own
 * pause, or not set a warn at all).
 */
export const GlobalBudgetSchema = z
  .object({
    pauseAtRollingPct: z.number().min(0).max(100).optional(),
    pauseAtWeeklyPct: z.number().min(0).max(100).optional(),
    warnAtRollingPct: z.number().min(0).max(100).optional(),
    warnAtWeeklyPct: z.number().min(0).max(100).optional(),
  })
  .strict();
export type GlobalBudget = z.infer<typeof GlobalBudgetSchema>;

/** A used/cap pair for one window. `cap` absent → unlimited on that axis. */
export const BudgetWindowUsageSchema = z.object({
  used: z.number().int().nonnegative(),
  cap: z.number().int().positive().optional(),
});
export type BudgetWindowUsage = z.infer<typeof BudgetWindowUsageSchema>;

/**
 * A spent/cap pair for one dollar window (Phase 12) — the cost-line counterpart of
 * {@link BudgetWindowUsageSchema}. `capUsd` absent → unlimited on that axis (the
 * window still reports `spentUsd` for visibility even with no cap set).
 */
export const CostWindowUsageSchema = z.object({
  spentUsd: z.number().nonnegative(),
  capUsd: z.number().positive().optional(),
});
export type CostWindowUsage = z.infer<typeof CostWindowUsageSchema>;

/** Per-engagement budget status: counts from the ledger + live runner registries. */
export const ProjectBudgetStatusSchema = z.object({
  projectId: z.string(),
  name: z.string(),
  daily: BudgetWindowUsageSchema,
  weekly: BudgetWindowUsageSchema,
  /** M7: month-to-date run count (Europe/Prague calendar month). Optional for back-compat. */
  monthly: BudgetWindowUsageSchema.optional(),
  /**
   * Phase 12: dollar-window counterparts of `daily`/`weekly`/`monthly`, read from
   * the ledger's `"cost"` lines. Optional for back-compat with older clients/fixtures
   * that predate the dollar cap.
   */
  dailyCost: CostWindowUsageSchema.optional(),
  weeklyCost: CostWindowUsageSchema.optional(),
  monthlyCost: CostWindowUsageSchema.optional(),
  /** Top-level runs currently in flight for this project. */
  running: z.number().int().nonnegative(),
  /** Tasks waiting for a concurrency slot. */
  queued: z.number().int().nonnegative(),
  /** Tasks held over a budget cap, awaiting a spend-past-cap approval. */
  held: z.number().int().nonnegative(),
});
export type ProjectBudgetStatus = z.infer<typeof ProjectBudgetStatusSchema>;

/**
 * The whole budget readout backing the dashboard (Phase 8.1): the global account
 * ceiling (utilization + the operator's pause thresholds + whether we're currently
 * paused) plus one row per project. A pure read assembled from the dispatch ledger,
 * the runner registries and the task store.
 */
export const BudgetStatusSchema = z.object({
  global: z.object({
    rolling: LimitWindowSchema,
    weekly: LimitWindowSchema,
    stale: z.boolean(),
    pauseAtRollingPct: z.number().min(0).max(100).optional(),
    pauseAtWeeklyPct: z.number().min(0).max(100).optional(),
    /** ZB-10 / O-08: the non-blocking warn ticks the Ledger spend meters draw. */
    warnAtRollingPct: z.number().min(0).max(100).optional(),
    warnAtWeeklyPct: z.number().min(0).max(100).optional(),
    /** True when a non-stale window is at/over its pause threshold → all dispatches hold. */
    paused: z.boolean(),
  }),
  projects: z.array(ProjectBudgetStatusSchema),
  /**
   * When the per-project run/cost windows (`daily`/`weekly`/`monthly`) next reset,
   * as epoch ms: the next Europe/Prague midnight, the next Monday 00:00 and the 1st
   * of next month 00:00 — the same calendar cut the ledger counts on. Optional for
   * back-compat. (The account windows carry their own `global.*.resetsAt`.)
   */
  windowResets: z
    .object({
      daily: z.number().int().nonnegative(),
      weekly: z.number().int().nonnegative(),
      monthly: z.number().int().nonnegative(),
    })
    .optional(),
});
export type BudgetStatus = z.infer<typeof BudgetStatusSchema>;
