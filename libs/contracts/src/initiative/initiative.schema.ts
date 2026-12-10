import { z } from "zod";
import { IsoDateTimeSchema } from "../common.schema";
import { AutomationLevelSchema } from "../autopilot/automation-level";

/** Severity vocabulary of the Initiative engine (OSV `database_specific.severity`, lowercased). */
export const InitiativeSeveritySchema = z.enum(["low", "moderate", "high", "critical"]);
export type InitiativeSeverity = z.infer<typeof InitiativeSeveritySchema>;

/** low < moderate < high < critical. */
export const INITIATIVE_SEVERITY_RANK: Readonly<Record<InitiativeSeverity, number>> = {
  low: 0,
  moderate: 1,
  high: 2,
  critical: 3,
};

/** Vault note id of the watchlist (`wiki/meta/watchlist.md`), operator-owned, read-only for ZIBBY. */
export const WATCHLIST_NOTE_ID = "watchlist";

/** Default daily curiosity budget: observation runs (item runs) per Europe/Prague day. */
export const DEFAULT_MAX_OBSERVATIONS_PER_DAY = 20;

/** An npm `name@version` pin (scoped names allowed), e.g. `lodash@4.17.20`, `@nestjs/core@10.0.0`. */
const PackagePinSchema = z
  .string()
  .regex(/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*@\d+\.\d+\.\d+[0-9A-Za-z.+-]*$/);

/**
 * Where an item looks. I1 knows one source: OSV for npm. `packages` (pinned `name@version`) is a
 * standalone list; absent = the direct dependencies of every registered project's `package.json`.
 */
export const WatchSourceSchema = z
  .object({
    kind: z.literal("osv"),
    ecosystem: z.literal("npm"),
    packages: z.array(PackagePinSchema).min(1).max(500).optional(),
  })
  .strict();
export type WatchSource = z.infer<typeof WatchSourceSchema>;

/** One watchlist entry: what to watch, how often, and when a finding is worth a briefing line. */
export const WatchItemSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    topic: z.string().min(1).max(200),
    source: WatchSourceSchema,
    cadence: z.enum(["daily", "weekly"]),
    /** Free text shown with every finding of this item. */
    relevance: z.string().max(500).default(""),
    /** Findings at or above this reach the briefing; below it they stay in the vault only. */
    minSeverity: InitiativeSeveritySchema.default("high"),
    enabled: z.boolean().default(true),
  })
  .strict();
export type WatchItem = z.infer<typeof WatchItemSchema>;

/**
 * The watchlist note's frontmatter. Unknown keys (`title`, `updated`, `tags`, …) are tolerated —
 * it is a hand-edited Obsidian note — but `items` must parse in full or nothing is observed.
 * `maxObservationsPerDay` is the operator's curiosity budget; ZIBBY never writes this note.
 */
export const WatchlistSchema = z
  .object({
    maxObservationsPerDay: z
      .number()
      .int()
      .min(0)
      .max(500)
      .default(DEFAULT_MAX_OBSERVATIONS_PER_DAY),
    items: z
      .array(WatchItemSchema)
      .max(100)
      .default([])
      .refine((items) => new Set(items.map((i) => i.id)).size === items.length, {
        message: "watchlist item ids must be unique",
      }),
  })
  .passthrough();
export type Watchlist = z.infer<typeof WatchlistSchema>;

/** One recorded finding, as listed by `GET /api/initiative`. Validated fields only, no OSV text. */
export const InitiativeFindingSchema = z.object({
  at: IsoDateTimeSchema,
  osvId: z.string(),
  package: z.string(),
  version: z.string(),
  severity: InitiativeSeveritySchema.nullable(),
  alert: z.boolean(),
  watchItem: z.string(),
  noteId: z.string(),
  projects: z.array(z.string()),
});
export type InitiativeFinding = z.infer<typeof InitiativeFindingSchema>;

/** `GET /api/initiative` — what the read-only engine does: level, watchlist, budget, findings. */
export const InitiativeStatusSchema = z.object({
  level: AutomationLevelSchema,
  paused: z.boolean(),
  watchlist: z.object({
    items: z.array(WatchItemSchema),
    /** Set when the note exists but does not parse: nothing is observed until it is fixed. */
    error: z.string().optional(),
  }),
  budget: z.object({
    /** `null` when today's ledger cannot be read (fail closed: nothing is observed). */
    usedToday: z.number().int().nonnegative().nullable(),
    maxPerDay: z.number().int().nonnegative(),
  }),
  lastRunAt: IsoDateTimeSchema.optional(),
  recentFindings: z.array(InitiativeFindingSchema),
});
export type InitiativeStatus = z.infer<typeof InitiativeStatusSchema>;
