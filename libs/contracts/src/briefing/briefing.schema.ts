import { z } from "zod";
import { IsoDateTimeSchema } from "../common.schema";
import { ActivityKindSchema, ActivityRefsSchema } from "../activity/activity.schema";
import { DepartmentIdSchema, DepartmentStateSchema } from "../departments/department.schema";
import { InitiativeSeveritySchema } from "../initiative/initiative.schema";

/**
 * One thing that needs the operator (Law 5 "surface and wait"): a pending approval,
 * a retries-parked run, or a currently-red CI (N4b — a STATE line: it exists while
 * the build is red and disappears when it goes green, never re-alerting). `refs`
 * carries the trace links so the card can deep-link to /runs or the approval.
 */
export const BriefingNeedsYouItemSchema = z.object({
  /**
   * `goal`: a parked goal instance (refs.goalId). `todo`: a workflow run finished since the
   * last briefing and left manual items for the operator (its `operatorTodos`; refs.runRef).
   * `proposal`: an open system proposal (`/api/proposals`; refs.itemId = the proposal id), so
   * needs-you is the one read view of every pending decision. `question`: an agent asks the
   * operator (an `operator.question` approval; the summary is the question text, agent-written,
   * rendered as plain text). `pr-merge`: a roadmap item in `awaiting-merge` (refs.projectId,
   * refs.itemId = the roadmap item id).
   */
  kind: z.enum([
    "approval",
    "question",
    "parked",
    "ci-red",
    "goal",
    "todo",
    "proposal",
    "pr-merge",
  ]),
  id: z.string(),
  summary: z.string(),
  at: IsoDateTimeSchema,
  refs: ActivityRefsSchema,
  /** The engagement this item belongs to (Phase 8.2) — drives the card grouping. */
  projectId: z.string().optional(),
});
export type BriefingNeedsYouItem = z.infer<typeof BriefingNeedsYouItemSchema>;

/** One thing ZIBBY did for the operator (from the activity record since the cursor). */
export const BriefingDidItemSchema = z.object({
  kind: ActivityKindSchema,
  summary: z.string(),
  at: IsoDateTimeSchema,
  /** The engagement this item belongs to (Phase 8.2), when the activity carried one. */
  projectId: z.string().optional(),
});
export type BriefingDidItem = z.infer<typeof BriefingDidItemSchema>;

/**
 * One engagement's slice of the briefing (Phase 8.2): how many things need the
 * operator, how many ZIBBY handled, and how many tasks are waiting (queued) or held
 * over budget. The card groups its flat lists by `projectId`; this is the per-group
 * headline. Sorted needsYou-desc, then name.
 */
export const BriefingEngagementSchema = z.object({
  projectId: z.string(),
  name: z.string(),
  needsYou: z.number().int().nonnegative(),
  didForYou: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  held: z.number().int().nonnegative(),
});
export type BriefingEngagement = z.infer<typeof BriefingEngagementSchema>;

/**
 * Something ZIBBY is keeping an eye on. Two shapes share the array:
 * - a watched **channel** (`integrationId` + `newItems`), the Phase 6 shape; and
 * - a run **paused on the usage limit** (Phase 9): `runRef` + a human `summary` +
 *   the `resumeAt` epoch it will auto-resume at. No operator action is needed (it is
 *   Tier 1), so it sits in "watching", not "needs you".
 * The channel fields are optional so a run-pause entry can omit them; a channel entry
 * always carries `integrationId`.
 */
export const BriefingWatchItemSchema = z.object({
  integrationId: z.string().optional(),
  newItems: z.number().int().nonnegative().optional(),
  lastReceivedAt: IsoDateTimeSchema.optional(),
  /** Phase 9 run-pause watch: the paused run, a butler-voice line, and its resume epoch. */
  runRef: z.string().optional(),
  summary: z.string().optional(),
  resumeAt: z.number().int().nullable().optional(),
  /** A goal with acting/waiting instances. */
  goalId: z.string().optional(),
});
export type BriefingWatchItem = z.infer<typeof BriefingWatchItemSchema>;

/**
 * NS2 F3b — one department's line in the briefing ("Dev: 2 PRs čekají · Ops:
 * CI zelené · Ledger: 62 % týdenního okna"): its live state + outstanding Tier-2
 * (act-then-report) and Tier-3 (surface-and-wait) counts, plus an optional
 * free-text `note` for the departments whose mandate has a scalar headline
 * (Ledger: the weekly usage window %; Ops: CI health). Incident needs no special
 * shape — its mandate (Tier-3 escalation) is honored by its `tier3Count`.
 */
export const BriefingDepartmentLineSchema = z.object({
  department: DepartmentIdSchema,
  name: z.string().min(1),
  state: DepartmentStateSchema,
  tier2Count: z.number().int().nonnegative(),
  tier3Count: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  note: z.string().optional(),
});
export type BriefingDepartmentLine = z.infer<typeof BriefingDepartmentLineSchema>;

/** Max alert lines in one briefing; the rest is the `alertsMore` count. */
export const BRIEFING_ALERTS_MAX = 5;

/**
 * One Initiative engine alert (Tier 2: reported, never pushed in I1): a finding at or above its
 * watchlist item's `minSeverity`, recorded since the last briefing. `summary` is composed from
 * validated fields only (OSV id, package@version, severity), never OSV free text; the details
 * live in the raw finding note `noteId`.
 */
export const BriefingAlertSchema = z.object({
  kind: z.literal("initiative-finding"),
  severity: InitiativeSeveritySchema,
  summary: z.string(),
  noteId: z.string(),
  projectId: z.string().optional(),
});
export type BriefingAlert = z.infer<typeof BriefingAlertSchema>;

/** The headline tallies — the deterministic spine the butler-voice headline summarises. */
export const BriefingCountsSchema = z.object({
  runsFinished: z.number().int().nonnegative(),
  runsFailed: z.number().int().nonnegative(),
  parked: z.number().int().nonnegative(),
  approvalsPending: z.number().int().nonnegative(),
  channelItemsNew: z.number().int().nonnegative(),
});
export type BriefingCounts = z.infer<typeof BriefingCountsSchema>;

/**
 * The butler's briefing (Phase 6.2) — "what's happening / what happened", assembled
 * deterministically from the record. `nothingNeedsYou` (empty `needsYou`) is a
 * valid, first-class output: quiet competence is the goal. The whole object is a
 * pure function of pending approvals + parked runs + new channel items + the
 * activity entries since the last briefing, so assembly is snapshot-testable.
 */
export const BriefingSchema = z.object({
  generatedAt: IsoDateTimeSchema,
  since: IsoDateTimeSchema,
  headline: z.string(),
  nothingNeedsYou: z.boolean(),
  needsYou: z.array(BriefingNeedsYouItemSchema),
  didForYou: z.array(BriefingDidItemSchema),
  watching: z.array(BriefingWatchItemSchema),
  /** Per-engagement rollup (Phase 8.2) — empty when nothing is project-attributed. */
  engagements: z.array(BriefingEngagementSchema),
  counts: BriefingCountsSchema,
  /** One-line summaries from the past 7 daily vault notes (M3 7-day context). */
  trend7d: z.array(z.string()).max(50).optional(),
  /** Proposed autonomous rules extracted from 30-day approval patterns (M4). */
  learnedPatterns: z.array(z.string()).max(50).optional(),
  /** Recurring-manual-work "automate it?" suggestions (M5 GapDetector). */
  automationGaps: z.array(z.string()).max(50).optional(),
  /** Weekly "3 app ideas" — interests × trends prototype pitches (M6). */
  appIdeas: z.array(z.string()).max(50).optional(),
  /** NS2 F3b — per-department grouping lines. Optional and strictly additive: old
   * briefings (and a briefing whose department read failed) omit it entirely. */
  departments: z.array(BriefingDepartmentLineSchema).optional(),
  /** NS2 F4c — true when the self-knowledge vault note has drifted from a fresh
   * compose (the nightly refresh may have failed). Optional and strictly
   * additive: absent on every briefing predating this check. */
  selfKnowledgeDrift: z.boolean().optional(),
  /** NS2 F5a — Security's open security findings (CVE/secret) for the briefing. */
  securityFindings: z.array(z.string()).max(50).optional(),
  /** NS2 F5b — Release's merge-queue summary lines for the briefing. */
  mergeQueue: z.array(z.string()).max(50).optional(),
  /** NS2 F5c — Arch's new code-quality findings (god-nodes, cycles) for the briefing. */
  qualityFindings: z.array(z.string()).max(50).optional(),
  /** NS2 F6c — heartbeat watchers currently probing `stale` (fail-open: a stale
   * watcher is a briefing line, never a red /health). Absent when none are stale. */
  staleWatchers: z.array(z.string()).max(20).optional(),
  /** NS2 F8c — today's personal calendar events (from the Ops-owned calendar reads). */
  personalAgenda: z.array(z.string()).max(50).optional(),
  /** NS2 F8c — open personal reminders parsed from the `personal-reminders` vault note. */
  reminders: z.array(z.string()).max(50).optional(),
  /** Initiative engine alerts since the cursor, most severe first. Absent when none. */
  alerts: z.array(BriefingAlertSchema).max(BRIEFING_ALERTS_MAX).optional(),
  /** How many further alerts did not fit {@link BRIEFING_ALERTS_MAX} ("+N more"). */
  alertsMore: z.number().int().positive().optional(),
});
export type Briefing = z.infer<typeof BriefingSchema>;

/** Result of `POST /api/briefing/generate`: the briefing + the persisted vault note id. */
export const GenerateBriefingResultSchema = z.object({
  briefing: BriefingSchema,
  noteId: z.string(),
});
export type GenerateBriefingResult = z.infer<typeof GenerateBriefingResultSchema>;

/** The operator's "what awaits me today" read: a short Czech markdown text, cached per local day. */
export const DayOverviewSchema = z.object({
  /** Local `YYYY-MM-DD` the text was written for. */
  date: z.string(),
  generatedAt: z.string(),
  /** Model-written markdown (links point at the sources); render with HTML escaped. */
  markdown: z.string(),
});
export type DayOverview = z.infer<typeof DayOverviewSchema>;
