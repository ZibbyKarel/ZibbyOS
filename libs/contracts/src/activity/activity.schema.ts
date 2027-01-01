import { z } from "zod";
import { IsoDateTimeSchema } from "../common.schema";
import { DepartmentIdSchema } from "../departments/department.schema";

/**
 * Stored wire values of the two autonomy activity kinds. They predate the rename of "autopilot" to
 * ZIBBY's autonomy and stay: they sit in activity logs already on disk and drive older desktop
 * builds, the briefing and the operator channel.
 */
export const AUTONOMY_ACTION_KIND = "autopilot-action" as const;
export const AUTONOMY_CHANGED_KIND = "autopilot-changed" as const;

/**
 * The closed vocabulary of recordable activity (Phase 6.1). One kind per real,
 * operator-relevant event in the autonomy machinery — the roadmap's list
 * (dispatch, gate decision, channel action, run transitions, briefing) and nothing
 * more. A noisy feed destroys 6.3's meaning, so this enum is the WHOLE alphabet:
 * a new kind is added here explicitly, never smuggled through a free-form field.
 */
export const ActivityKindSchema = z.enum([
  "task-created",
  "task-dispatched",
  "task-outcome",
  "task-held",
  "task-queued",
  "run-started",
  "run-finished",
  "workflow-started",
  "workflow-finished",
  "workflow-parked",
  // Phase 45 (qualify gate, Tier 1 — silent + recorded). A `qualify` agent phase's
  // parsed verdict (pass/gap/drift): pass advances, gap/drift loop the work back. The
  // briefing reads the eventual run finish; the verdict surfaces on the stage timeline.
  "stage-verdict",
  // A phase whose `when` was false: no stage ran, a `skipped` StageRun records it.
  "stage-skipped",
  // Phase 9 (limit resilience, Tier 1 — silent + recorded). A run halted on the
  // subscription usage limit, auto-resumed when the window reset, or a task was
  // re-deferred because the window was exhausted at dispatch. None notify; the
  // briefing reads the pause/resume off the live run state + the eventual finish.
  "run-paused-limit",
  "run-resumed-limit",
  "task-deferred-limit",
  // Phase 10 (loop engine, Tier 1 — silent + recorded). A loop dispatched a maker
  // iteration, a verifier returned a verdict, or a loop parked (bounded effort
  // exhausted). None notify on their own; a parked loop rides the parked
  // notification, the briefing reads in-flight/paused loops off the live state.
  "loop-dispatched",
  "loop-verdict",
  "loop-parked",
  // goals-mandates (goal engine). A cycle/instance started, the planner was woken by
  // changed facts, an action was applied (`refs.action` = the action type; `report`
  // notifies), an instance parked (`refs.status` = the reason) or finished, a PR was
  // merged under a merge grant. All ride `goalId` (+ `projectId` for a project instance).
  "goal-started",
  "goal-woke",
  "goal-acted",
  "goal-parked",
  "goal-done",
  "goal-merged",
  "approval-requested",
  "approval-approved",
  "approval-rejected",
  "approval-revised",
  "gate-decision",
  "channel-item",
  "channel-triage",
  "channel-reply",
  "channel-approval",
  "channel-ignored",
  // Read-only integrations (calendar) produce inbound items but have no reply surface;
  // the item is noted as handled silently rather than parked in the approval queue.
  "channel-noted",
  // Notify-only channels (email): an inbound item was surfaced for the operator's
  // attention — ZIBBY flagged it (reply/decision needed) but took no action itself.
  "channel-needs-attention",
  "briefing-generated",
  // M8 (hardening). An integration poll exhausted its retry/backoff budget — surfaced
  // (not just stamped as lastError) so a persistently failing channel never fails silently.
  "integration-retry-exhausted",
  // Self-API (chat MCP, Tier 2 — act, then report). The operator asked the chat to
  // change ZIBBY's own config (project, integration, workflow, system config, …) and
  // the allowlisted non-destructive write succeeded. `refs.action` = `<router>.<route>`.
  "self-api-write",
  // An approved self-API change that was not applied (the entity moved, or the call failed).
  "self-api-write-failed",
  // N3 (CI/CD monitoring, Tier 1/2). A monitor ingested a status alert (a red CI run)
  // and dispatched the investigation task riding its `taskId` ref — act-then-report:
  // the fix run surfaces on the runs feed and, when parked at the PR gate, in needs-you.
  "monitor-alert",
  // TODO 11 (project health, Tier-1 — silent + recorded). A project's health check
  // TRANSITIONED: up→down (or a first check that came back down) / down→up. Health
  // is state — a project that stays down records nothing more. Rides `projectId`;
  // never dispatches a task (the operator's "Analyzovat" click does).
  "project-health-down",
  "project-health-recovered",
  // TODO 13 (machine inventory, Tier-2 — act, then report). The operator installed a ZIBBY
  // library skill into their Claude Code skills dir. Rides `itemId` = the skill id.
  "skill-installed",
  // External skills (Tier-2 — act, then report). The sync replaced an external skill's
  // folder with a newer upstream version. Rides `itemId` = the skill id.
  "skill-updated",
  // The weekly check found a newer upstream version of an external skill and left the
  // installed copy in place (Tier-3: the operator syncs it). Rides `itemId` = the skill id.
  "skill-update-available",
  // TODO 14 (system proposals, Tier-1 — the operator's own decision, recorded). The
  // operator dismissed or edited an automation proposal. Rides `itemId` = the proposal
  // id and `action` = dismiss | edit; producers respect it on their next run.
  "proposal-decided",
  // N5a: an approved machine action was executed (or failed) — the gate's
  // act-then-report line; the proposal itself rides approval-requested.
  "machine-action",
  // A download batch was started (after the operator's approval, or the operator's own add) or could
  // not be, ended, or one of its files failed / needs the operator. Rides `runRef` = batch id; a
  // per-file entry also rides `itemId` = the item id.
  "download-batch",
  // M8 (hardening). A task's dispatch exhausted its retry budget and was dead-lettered —
  // surfaced in the briefing's needs-you so a repeatedly-failing task never fails silently.
  "task-dead-lettered",
  // Phase 4a (Agent Factory telemetry, Tier 1 — silent + recorded). The task
  // classifier's terminal rule routed a task to the orchestrator because nothing
  // in the catalog matched confidently (never an explicit target override). The
  // Agent Factory's detector groups these by `refs.normalizedSummary` — repeated
  // escapes are the signal a missing specialist agent would resolve.
  "orchestrator-fallback",
  // NS2 F5a/F5c — a department watcher completed a scheduled scan (Tier-1, silent +
  // recorded): new findings rode a proposal note; a critical one dispatched a gated task.
  "department-scan",
  // NS2 F7b-2. An operator-merged PR (through ZIBBY's gated endpoint).
  "merge-completed",
  // todo-15. An operator-closed PR / an operator draft toggle (through ZIBBY's gated endpoints).
  "pr-closed",
  "pr-draft-changed",
  // legacy: historic entries only — the post-merge watch that wrote it was removed;
  // kept so old activity history still parses.
  "post-merge-outcome",
  // LEGACY (read-only): written by the retired handoff engine. Kept so old activity
  // history still parses; nothing emits it any more (signal-triggered automations
  // report through `automation-dispatched`).
  "handoff",
  // A signal-triggered automation dispatched its target (Tier-2, act-then-report) —
  // rides `runRef` and `automationId`.
  "automation-dispatched",
  // Phase 125e (roadmap gate, Tier-1 — silent + recorded). The gate released an
  // enqueued item — its dependencies were satisfied (or overridden) — and created
  // its task, riding `taskId`.
  "roadmap-item-dispatched",
  // Phase 125e. A roadmap item reached a terminal outcome the gate itself decided
  // (not a lifecycle a later sub-phase's UI sets): `done` (merge, or a document
  // artifact's successful run) or `failed` (no artifact / an errored run), riding
  // `status`.
  "roadmap-item-outcome",
  // Tier-3 (surface and wait): the gate holds an enqueued ticket over its attempt or cost
  // cap, or because its limits cannot be read. `status` = the reason. Recorded on change only.
  "ticket-held",
  // Tier-1: a run with no log activity was stopped and continued.
  "run-restarted-stuck",
  // Tier-2: a stuck run was stopped for good and needs the operator.
  "run-stuck",
  // ZB-10 / O-08 (Ledger, Tier-1 — silent + recorded). The account's rolling-5h or
  // weekly utilization crossed the operator's `warnAtRollingPct`/`warnAtWeeklyPct`
  // (below the hard `pauseAt*` — dispatches keep flowing). Non-blocking, so it never
  // rides `approval-requested`; the Ledger spend meter is the durable read.
  "budget-warn",
  // The operator released ONE budget-held task from the Budgets page (operator token):
  // its spend-past-cap approval was approved so it starts once past the cap; no cap
  // changed. Rides `taskId`, `approvalId`, `projectId` and `status` = the bypassed hold.
  "task-released",
  // todo-16 (PR automation heartbeat, Tier-1 — silent + recorded). The heartbeat started a
  // PR-inbox code review (`autoReview`) or "Address review comments" (`autoAddressComments`)
  // on its own. Rides `projectId`, `taskId` and `itemId` = `<repo>#<n>`. Posting the review
  // and pushing the fixes both stay behind their approvals.
  "pr-automation-started",
  // CI auto-fix gave up on a PR (caps reached, same failure after a fix, rerun failed): parked,
  // the operator is told. Rides `projectId`, `taskId` and `itemId` = `<repo>#<n>`.
  "pr-ci-autofix-parked",
  // review-scope (Tier-1 — silent + recorded). The PR heartbeat did NOT review a PR because none
  // of its changed files is owned (CODEOWNERS of the base branch) by the operator or their teams.
  // No task, no approval. Rides `projectId` and `itemId` = `<repo>#<n>`.
  "pr-review-skipped",
  // Phase 4 (Autonomy, Tier-2 — act, then report). ZIBBY approved a freshly parked
  // approval itself (capability `auto`, the autonomy table allows the action), no operator click;
  // rides `action` and `approvalId`. Old entries may carry a gate rule id in `status`.
  AUTONOMY_ACTION_KIND,
  // Phase 4. The operator turned autonomy on or off (`status` = the new level,
  // `decision` = who: operator | chat).
  AUTONOMY_CHANGED_KIND,
  // Initiative engine I1 (Tier 1 — recorded, not announced). A new OSV vulnerability matched a
  // watched package@version: one raw finding note was written (`noteId`). `status` = the
  // severity, `decision` = `alert` (at/above the item's minSeverity: a briefing alert line) or
  // `vault-only`, `itemId` = the watchlist item id, `projectId` only when it concerns one project.
  // The summary is composed from validated fields only (id, package, version, severity).
  "initiative-finding",
  // The daily curiosity budget (`maxObservationsPerDay`) ran out: observation stops for the day.
  "initiative-budget-exhausted",
  // A 5xx / unexpected exception escaped an API handler. `refs.request` = `<METHOD> <path>`,
  // `refs.status` = the HTTP status, `refs.stack` = the stack trace (never in `summary`);
  // the entry's `traceId` equals the failed response body's `traceId`.
  "api-error",
]);
export type ActivityKind = z.infer<typeof ActivityKindSchema>;

/**
 * The structured links an activity entry may carry — every field an OPTIONAL
 * string, the object `.strict()` (Law 4 hygiene applied to the record itself): an
 * entry can never smuggle a gate/approval/tier side channel through a free-form
 * payload. If a new kind needs a new ref, this schema grows on purpose.
 */
export const ActivityRefsSchema = z
  .object({
    taskId: z.string().optional(),
    runRef: z.string().optional(),
    workflowId: z.string().optional(),
    agentId: z.string().optional(),
    /** Phase 10: the loop run and loop definition a loop entry is attributed to. */
    loopRunId: z.string().optional(),
    loopId: z.string().optional(),
    /** goals-mandates: the goal a `goal-*` entry belongs to. */
    goalId: z.string().optional(),
    /** The engagement an entry is attributed to (Phase 8) — grouping, not authz. */
    projectId: z.string().optional(),
    approvalId: z.string().optional(),
    integrationId: z.string().optional(),
    itemId: z.string().optional(),
    action: z.string().optional(),
    decision: z.string().optional(),
    status: z.string().optional(),
    /** `api-error`: `<METHOD> <path>` of the failed request (no query string). */
    request: z.string().optional(),
    /** `api-error`: the server stack trace; shown in the log's detail dialog only. */
    stack: z.string().optional(),
    noteId: z.string().optional(),
    /** The automation that produced the entry (`automation-dispatched`). */
    automationId: z.string().optional(),
    /**
     * Phase 4a (Agent Factory telemetry): the normalized task summary an
     * `orchestrator-fallback` entry carries — the same lowercase/punctuation-
     * stripped grouping key `GapDetectorService` uses for `task-created`, so the
     * detector can tally recurring escapes without re-deriving it.
     */
    normalizedSummary: z.string().optional(),
    /** Comma-joined classifier-matched terms carried alongside `normalizedSummary`. */
    terms: z.string().optional(),
    /**
     * F2c: the department that owns the dispatched unit (its `Workflow`/`Agent`
     * `department`), stamped on a dispatch entry when known — best-effort
     * attribution, not authorization (Law 4). Absent when the target is
     * unattributed (e.g. the orchestrator fallback) or the store read failed.
     */
    department: DepartmentIdSchema.optional(),
    /**
     * `task-created`: the operator created the task by hand (the New Task dialog /
     * composer / a quick action) — not an automation, channel, autonomy or inbox
     * flow. `GapDetectorService` only counts these as recurring manual work.
     */
    manual: z.boolean().optional(),
  })
  .strict();
export type ActivityRefs = z.infer<typeof ActivityRefsSchema>;

/**
 * One append-only line of the accountability record. `summary` is the single
 * human-readable sentence the feed renders verbatim; `traceId`/`runId` are stamped
 * from the active trace scope so every entry is correlated for free (the same
 * AsyncLocalStorage the logger reads). Born only inside the API process — there is
 * no client write path, so the record can never be forged.
 */
/** A stable, dotted message code (`downloads.started`); the web looks it up in its `activitySummary` catalog. */
export const ActivitySummaryKeySchema = z
  .string()
  .max(100)
  .regex(/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)*$/);
/** Values a translated summary may interpolate. */
export const ActivitySummaryParamsSchema = z.record(z.string(), z.union([z.string(), z.number()]));

export const ActivityEntrySchema = z.object({
  id: z.string().min(1),
  at: IsoDateTimeSchema,
  kind: ActivityKindSchema,
  /** English fallback sentence: shown whenever `summaryKey` is absent or unknown to the viewer's catalog. */
  summary: z.string(),
  /** Optional: lets the web show `summary` in the operator's language (`summaryParams` fill its placeholders). */
  summaryKey: ActivitySummaryKeySchema.optional(),
  summaryParams: ActivitySummaryParamsSchema.optional(),
  traceId: z.string().optional(),
  runId: z.string().optional(),
  refs: ActivityRefsSchema,
});
export type ActivityEntry = z.infer<typeof ActivityEntrySchema>;

/** The accepted `date` shape — validated in the handler so a bad value is a 422. */
export const ACTIVITY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Query for `GET /api/activity`. `date` defaults to today (server-side); `kinds`
 * is a comma-separated allow-list of {@link ActivityKind}; `limit` is clamped to
 * [1, 500]. `date` is a plain string here (not regex-gated) so a malformed value
 * reaches the handler and maps to a 422 rather than ts-rest's generic 400.
 *
 * `projectId`/`integrationId` filter by the entry's `refs` (used by the per-project
 * integration-activity log). When either is given the server reads a multi-day
 * window (`days`, default 14, clamped to [1, 90]) instead of just today, so a sparse
 * processing history is still visible; `date` then takes precedence if also given.
 */
export const ActivityQuerySchema = z.object({
  date: z.string().optional(),
  kinds: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  projectId: z.string().optional(),
  integrationId: z.string().optional(),
  /**
   * Keep only entries whose `refs.department` matches (the department detail's
   * activity panel). Windowed like `projectId`. Only dispatch entries carry that ref.
   */
  department: z.string().optional(),
  days: z.coerce.number().int().min(1).max(90).optional(),
});
export type ActivityQuery = z.infer<typeof ActivityQuerySchema>;

/**
 * Query for `GET /api/activity/page` — keyset (cursor) pagination over the WHOLE
 * on-disk history, newest-first, spanning day-file boundaries. The RightRail live
 * log reads through this and an infinite query: the first page is the newest
 * entries, each `nextCursor` walks strictly further back. `before` is an opaque
 * cursor (`<at>|<id>` of the previous page's oldest entry); `limit` is clamped to
 * [1, 200]. `kinds` is accepted for symmetry but the rail filters client-side.
 */
export const ActivityPageQuerySchema = z.object({
  before: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  kinds: z.string().optional(),
});
export type ActivityPageQuery = z.infer<typeof ActivityPageQuerySchema>;

/**
 * One page of the activity log. `entries` are newest-first; `nextCursor` is the
 * opaque cursor to pass back as `before` for the following (older) page, or `null`
 * when the history is exhausted.
 */
export const ActivityPageSchema = z.object({
  entries: z.array(ActivityEntrySchema),
  nextCursor: z.string().nullable(),
});
export type ActivityPage = z.infer<typeof ActivityPageSchema>;
