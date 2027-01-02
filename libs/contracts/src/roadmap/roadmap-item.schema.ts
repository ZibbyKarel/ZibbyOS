import { z } from "zod";
import { IsoDateTimeSchema } from "../common.schema";
import { ProjectIdSchema } from "../projects/project.schema";
import {
  AttachmentSchema,
  TaskOutputSchema,
  TaskPrioritySchema,
  TaskTargetSchema,
} from "../tasks/task.schema";

/**
 * Allowed shape of a roadmap item `id`. The id doubles as the on-disk file
 * name (`<itemId>.json`), so it is deliberately restrictive — same shape as
 * `AGENT_ID_REGEX`: letters, numbers, `.`, `_` and `-`, never starting or
 * ending with a separator. This rules out path separators and traversal
 * sequences at the contract boundary; the store enforces the same rule
 * independently (defense in depth). Deliberately NOT re-exported from
 * `agent.schema.ts` — the two ids are shaped alike by convention, not by a
 * shared type, so either can evolve independently later.
 */
export const ROADMAP_ITEM_ID_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?$/;

export const RoadmapItemIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(ROADMAP_ITEM_ID_REGEX, "id may only contain letters, numbers, '.', '_' and '-'");

/**
 * Deterministically derive an imported item's id from its source: a slug of
 * `<integrationId>-<externalId>`, lowercased, diacritics stripped, anything
 * that isn't `[a-z0-9]` collapsed to a single `-`, leading/trailing `-`
 * trimmed. Reused across re-imports so `(integrationId, externalId)` always
 * resolves to the same file — that IS the upsert key (125b). Falls back to
 * `"item"` on a degenerate all-punctuation input so the result is never empty
 * (and so always satisfies {@link ROADMAP_ITEM_ID_REGEX}).
 *
 * Collision note: two DIFFERENT `(integrationId, externalId)` pairs can in
 * theory slug to the same string (e.g. `"jira-1"`/`"abc-2"` vs
 * `"jira"`/`"1-abc-2"`) — the join is a plain string concatenation, not a
 * length-prefixed encoding. Accepted per the master plan's literal spec
 * (`slug(\`<integrationId>-<externalId>\`)`); integration ids are a small,
 * operator-configured set and external ids are source-issued, so a real
 * collision would require a deliberately adversarial pairing. Flagged here so
 * a future sub-phase can tighten it (e.g. a length-prefixed join) without
 * re-deriving why the simple version was chosen first.
 */
export function roadmapItemIdForSource(integrationId: string, externalId: string): string {
  const slug = `${integrationId}-${externalId}`
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "item";
}

/** The two levels a roadmap item can sit at — epics group tasks. */
export const RoadmapItemLevelSchema = z.enum(["epic", "task"]);
export type RoadmapItemLevel = z.infer<typeof RoadmapItemLevelSchema>;

/** Where an item came from. `manual` items have no `integrationId`/`externalId`. */
export const RoadmapSourceKindSchema = z.enum(["jira", "github", "gitlab", "manual"]);
export type RoadmapSourceKind = z.infer<typeof RoadmapSourceKindSchema>;

/**
 * Provenance of a roadmap item. `integrationId`/`externalId` key the upsert
 * (125b); `externalKey` is the human-facing id shown on the card (`PROJ-14`,
 * `#42`) and linked via `url` — both absent for `manual` items.
 */
export const RoadmapSourceSchema = z.object({
  kind: RoadmapSourceKindSchema,
  integrationId: z.string().min(1).optional(),
  externalId: z.string().min(1).optional(),
  externalKey: z.string().min(1).optional(),
  url: z.string().url().optional(),
});
export type RoadmapSource = z.infer<typeof RoadmapSourceSchema>;

/**
 * Marks a machine-generated item (Phase 125g decomposition ingest) — drives
 * the "navrhla ZIBBY" badge. A `z.literal` rather than an enum: there is
 * exactly one non-operator origin today, and it widens to `z.enum` later
 * without breaking parsers (same reasoning as `NoteDomainSchema`).
 */
export const RoadmapOriginSchema = z.literal("zibby-decomposed");
export type RoadmapOrigin = z.infer<typeof RoadmapOriginSchema>;

/**
 * The item's position in the delivery loop. `blocked` is deliberately ABSENT
 * from this list — it is derived, never stored (see `roadmap-readiness.ts`).
 * `todo` → `enqueued` on play; `enqueued` → `running` when the gate creates the
 * task; `running` → `awaiting-merge` once a PR artifact lands, or straight to
 * `done` for a document artifact; `awaiting-merge` → `done` on merge;
 * anything that ends without an artifact → `failed`; an item the source stops
 * returning, or one that is closed (then with a `resolution`) → `archived`
 * (never deleted). A closed item no longer blocks, see `isCleared`.
 *
 * `external` — the source says someone is already working on it outside
 * ZIBBY (Jira status category not To Do, or an open PR names its key).
 * Sync-owned: only the sync moves an item into/out of it (⇄ `todo`, or from
 * `enqueued` if a colleague picks the item up while it is still queued).
 * ZIBBY never dispatches it: a TASK's every Play path requires `todo`; an
 * EPIC's childless-decompose path (`RoadmapGateService.playEpic`) and
 * `autoPickup`'s decomposition pass both refuse an `external` (or `done`)
 * epic instead.
 *
 * `triage` — an agent filed the item (`discoveredFrom`) and nobody has decided about it.
 * Nothing starts it; accept moves it to `todo`, close rejects it.
 */
export const RoadmapItemLifecycleSchema = z.enum([
  "triage",
  "todo",
  "external",
  "enqueued",
  "running",
  "awaiting-merge",
  "done",
  "failed",
  "archived",
]);
export type RoadmapItemLifecycle = z.infer<typeof RoadmapItemLifecycleSchema>;

/**
 * Why an `archived` item was closed without being done. Closed = lifecycle
 * `archived` + a resolution; a plain `archived` is an old synced copy.
 */
export const RoadmapResolutionSchema = z.enum(["wont-do", "duplicate"]);
export type RoadmapResolution = z.infer<typeof RoadmapResolutionSchema>;

/**
 * What a run asked for its own ticket. A request, never a decision: `wont-do` and `duplicate`
 * wait for the operator's close. `done` is accepted only from a review or testing gate phase,
 * and counts only when the run then ends without a change (`RoadmapGateService`).
 */
export const RoadmapRequestedChangeSchema = z.object({
  change: z.enum(["done", "wont-do", "duplicate"]),
  duplicateOf: RoadmapItemIdSchema.optional(),
  /** An agent's text: untrusted wherever it is shown or fed on. */
  reason: z.string().min(1).max(1000),
  runId: z.string().min(1),
  taskId: z.string().min(1),
  phaseId: z.string().optional(),
  at: IsoDateTimeSchema,
});
export type RoadmapRequestedChange = z.infer<typeof RoadmapRequestedChangeSchema>;

/**
 * One run's outcome as recorded on the item, distinct from `RunStatusSchema`
 * (which describes an agent/skill/workflow run in general). Kept intentionally
 * tight — only the four states a roadmap run can actually be in from the
 * item's point of view: `running` (the task the gate created hasn't finished
 * yet), `awaiting-merge` (it finished and produced a PR artifact, not yet
 * merged), `done` (this run is what closed the item — PR merged, or a
 * successful document run), `failed` (it finished with no artifact, or
 * errored). Deliberately excludes `todo`/`enqueued`/`archived`: those describe
 * the ITEM before/after a run exists, never a run record itself.
 */
export const RoadmapRunOutcomeSchema = z.enum(["running", "awaiting-merge", "done", "failed"]);
export type RoadmapRunOutcome = z.infer<typeof RoadmapRunOutcomeSchema>;

/**
 * One dispatch of a roadmap item to the task workflow (Phase 125e writes
 * these; the shape lands now per D-005). `runRef` is the run id once the task
 * starts running (a `ScheduledTask` may be created before its run exists);
 * `prNumber`/`prUrl` are set once the terminal PR artifact lands;
 * `artifactPath` records a document artifact's path instead.
 */
export const RoadmapItemRunSchema = z.object({
  taskId: z.string().min(1),
  runRef: z.string().min(1).optional(),
  prNumber: z.number().int().positive().optional(),
  prUrl: z.string().url().optional(),
  artifactPath: z.string().min(1).optional(),
  /** The PR's head branch, set at `awaiting-merge`; a dependent item may stack on it. */
  branch: z.string().min(1).optional(),
  /** The parent item id this run's branch was cut from (a stacked run). */
  stackedOn: RoadmapItemIdSchema.optional(),
  startedAt: IsoDateTimeSchema,
  finishedAt: IsoDateTimeSchema.optional(),
  outcome: RoadmapRunOutcomeSchema,
});
export type RoadmapItemRun = z.infer<typeof RoadmapItemRunSchema>;

/**
 * An already-existing PR the sync found for an item being worked on outside
 * ZIBBY (its title, description or head branch names the item's source key or number). Sync-owned,
 * recomputed on every sync; absent when no PR matches.
 */
export const RoadmapLinkedPrSchema = z.object({
  number: z.number().int().positive(),
  url: z.string().url(),
  title: z.string(),
  /** The PR is already merged (an open PR always wins over a merged one). */
  merged: z.literal(true).optional(),
});
export type RoadmapLinkedPr = z.infer<typeof RoadmapLinkedPrSchema>;

export const RoadmapSourceStatusSchema = z.object({
  name: z.string().min(1),
  done: z.boolean(),
});
export type RoadmapSourceStatus = z.infer<typeof RoadmapSourceStatusSchema>;

/**
 * TODO 7 — what the operator edited on the new-task page before handing an issue to ZIBBY.
 * The gate's release uses it instead of the item's own name/description/routing, then
 * clears it — on dispatch and on a failed release alike, so a restart uses the issue's own
 * words again. Only a routing park keeps it, for the approval's release.
 */
export const RoadmapTaskOverrideSchema = z.object({
  // Same caps as `CreateTaskInputSchema`'s title/text.
  title: z.string().min(1).max(200).optional(),
  text: z.string().min(1).max(8000).optional(),
  target: TaskTargetSchema.optional(),
});
export type RoadmapTaskOverride = z.infer<typeof RoadmapTaskOverrideSchema>;

export const RoadmapScopeReasonSchema = z.enum(["assigned", "reported", "watched", "mentioned"]);
export type RoadmapScopeReason = z.infer<typeof RoadmapScopeReasonSchema>;

/**
 * Why the gate is not releasing an `enqueued` item: the project's WIP limit, a per-ticket
 * attempt or USD cap, or limits that could not be read (fail closed).
 */
export const RoadmapLimitHoldSchema = z.object({
  reason: z.enum(["wip", "attempts", "cost", "unreadable"]),
  at: IsoDateTimeSchema,
  used: z.number().nonnegative().optional(),
  cap: z.number().positive().optional(),
});
export type RoadmapLimitHold = z.infer<typeof RoadmapLimitHoldSchema>;

/**
 * A roadmap item: an epic or a task, imported from Jira/GitHub or created
 * manually. One file per item on disk (`<projectId>/<itemId>.json`) — see
 * `RoadmapStore`. `blocked` is intentionally NOT a field here — it is always
 * derived from `dependsOn` + `overrideBlocked` (see `roadmap-readiness.ts`),
 * so it can never go stale.
 *
 * Ownership split on re-sync (125b): the source owns `name`, `description`,
 * `externalLevel`, `attachments`, `source.url`, `parentId`, and
 * `dependsOnFromSource`. ZIBBY owns `lifecycle`, `runs`, `overrideBlocked`,
 * `origin`, and any edge in `dependsOn` that is not in `dependsOnFromSource`.
 * A re-sync never touches the second group.
 */
export const RoadmapItemSchema = z.object({
  id: RoadmapItemIdSchema,
  projectId: ProjectIdSchema,
  level: RoadmapItemLevelSchema,
  /** The epic id this task belongs to. Absent for an epic, or an unparented task. */
  parentId: RoadmapItemIdSchema.optional(),
  name: z.string().min(1).max(512),
  /** Markdown body. */
  description: z.string().default(""),
  source: RoadmapSourceSchema,
  /** Raw source level ("Story", "Sub-task", "Milestone") — set by the retired sync; kept for old files. */
  externalLevel: z.string().min(1).optional(),
  /** The uploaded/imported attachment set this item references, if any. */
  attachmentSetId: z.string().min(1).optional(),
  /** Durable, displayable metadata for the referenced set (empty when none). */
  attachments: z.array(AttachmentSchema).default([]),
  /** Every roadmap item id this item depends on — the union ZIBBY sees and gates on. */
  dependsOn: z.array(RoadmapItemIdSchema).default([]),
  /** The subset of `dependsOn` the source owns; a re-sync may rewrite ONLY these. */
  dependsOnFromSource: z.array(RoadmapItemIdSchema).default([]),
  /** Tier-3 "pustit i tak" — dispatch even while a dependency isn't done. */
  overrideBlocked: z.boolean().optional(),
  /** Set by the Phase 125g decomposition ingest; cleared on any operator edit. */
  origin: RoadmapOriginSchema.optional(),
  /**
   * 125e — the terminal output the gate asks the created task for. Absent =
   * the plan's default, `{ type: "pr" }`; an operator may set this to
   * `{ type: "file", ... }` for a research/document item that can never be
   * merged (see the lifecycle: a `file` output item goes straight to `done`
   * on a successful run, never `awaiting-merge`). Operator-owned, editable via
   * `UpdateRoadmapItemSchema`, same ownership class as `overrideBlocked`.
   */
  output: TaskOutputSchema.optional(),
  lifecycle: RoadmapItemLifecycleSchema,
  /** Set only by close, removed by reopen; see {@link RoadmapResolutionSchema}. */
  resolution: RoadmapResolutionSchema.optional(),
  /** The item (same project) this one duplicates. Set only with `resolution: "duplicate"`. */
  duplicateOf: RoadmapItemIdSchema.optional(),
  /**
   * The run and task that filed this ticket (and the ticket it was working on). Server-set at
   * creation and never changed; its presence means name and description are an agent's text.
   */
  discoveredFrom: z
    .object({
      runId: z.string().min(1),
      taskId: z.string().min(1),
      itemId: RoadmapItemIdSchema.optional(),
    })
    .optional(),
  /** Server-set by `request_ticket_change`; cleared by the next release, close and reopen. */
  requestedChange: RoadmapRequestedChangeSchema.optional(),
  /**
   * A goal's advice on a `triage` ticket where it may not decide it itself. Server-set; cleared by
   * accept, close and reopen. `reason` is model-written: plain text, data when shown to a model.
   */
  triageRecommendation: z
    .object({
      decision: z.enum(["accept", "reject"]),
      reason: z.string().min(1).max(500),
      /**
       * Why no goal may accept this ticket, whatever its autonomy (`budget`: not this cycle).
       * Absent when only the autonomy level left the decision to the operator.
       */
      heldBy: z.enum(["truncated", "chain", "budget"]).optional(),
      goalId: z.string().min(1),
      at: IsoDateTimeSchema,
    })
    .optional(),
  /** Who should do it. Operator-owned; stays on the item, so a restart goes to the same target. */
  assignee: TaskTargetSchema.optional(),
  /** Operator-owned drain order: the gate releases higher first; absent = `normal`. */
  priority: TaskPrioritySchema.optional(),
  /**
   * Stamped by `play`/`playBulk`/`restart` at the moment an item becomes
   * `enqueued` — the gate drains a project's enqueued items strictly FIFO by
   * this timestamp (never `updatedAt`, which also moves on unrelated edits
   * like a re-sync touching `description`). Cleared implicitly once the gate
   * releases the item (a `running`/later item's ordering no longer matters).
   */
  enqueuedAt: IsoDateTimeSchema.optional(),
  runs: z.array(RoadmapItemRunSchema).default([]),
  /** Gate-owned; see {@link RoadmapLimitHoldSchema}. Cleared by a release, close and reopen. */
  limitHold: RoadmapLimitHoldSchema.optional(),
  /**
   * Gate-owned (never operator-editable, same class as `lifecycle`): why the
   * most recent attempt landed on `failed` — either the underlying task's own
   * `TaskOutcome.summary` (an error's message, or a fixed explanation when a
   * run finished without an artifact), or the release/dispatch error itself
   * when the item never even got as far as a task (`createTask` throwing).
   * One item-level field rather than per-run, since a release failure has no
   * `runs[]` entry to attach a reason to. Stale once superseded by a later
   * failure or a successful run; only ever read while `lifecycle === "failed"`.
   */
  lastFailureReason: z.string().min(1).optional(),
  /** Gate-owned: the failed run was stopped as stuck. The UI words it itself. */
  failureKind: z.literal("stuck").optional(),
  /**
   * Sync-machinery-owned (125b), NOT part of the source/ZIBBY ownership split
   * above: short diagnostic notes about the most recent sync — today, only
   * "attachment X skipped (exceeds the size/count cap)". Recomputed WHOLESALE
   * on every sync (never merged with a prior value) and never operator-
   * editable; empty once nothing was skipped. Kept on the item (rather than
   * only in the sync endpoint's response) because a cap can silently keep
   * biting on every re-sync — the note needs to be visible on the card/detail
   * dialog later (125d), not just in a one-off API response nobody reads twice.
   */
  syncNotes: z.array(z.string()).default([]),
  /**
   * Server-set: this item mirrors a step (or the epic) of a goal. The goal engine owns it; the
   * roadmap gate never plays or reconciles it.
   */
  goalId: z.string().min(1).max(128).optional(),
  /** Sync-owned; see `RoadmapLinkedPrSchema`. */
  linkedPr: RoadmapLinkedPrSchema.optional(),
  /**
   * Sync-owned: the item's status as the source names it (`In Progress`,
   * `open`), and whether the source considers it finished (Jira status
   * category `done`, a closed GitHub issue). Feeds the Inbox's "source status"
   * and "differs from source" tags. Absent for manual items and items synced
   * before this field existed.
   */
  sourceStatus: RoadmapSourceStatusSchema.optional(),
  /**
   * Sync-owned: why the item is in the operator's scope, computed from the
   * integration identity. Empty/absent = not the operator's, so the Inbox
   * leaves it out.
   */
  scopeReasons: z.array(RoadmapScopeReasonSchema).optional(),
  /** Gate-owned one-shot; see {@link RoadmapTaskOverrideSchema}. */
  taskOverride: RoadmapTaskOverrideSchema.optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  /** Last time a sync tick (125b) wrote this item from its source. Absent for manual items. */
  syncedAt: IsoDateTimeSchema.optional(),
});
export type RoadmapItem = z.infer<typeof RoadmapItemSchema>;

/** Whether the goal engine owns the item (see `RoadmapItem.goalId`). */
export function isGoalOwned(item: Pick<RoadmapItem, "goalId">): boolean {
  return item.goalId !== undefined;
}

/**
 * Manual creation input ("Nový epik" / "Nový task", 125f). Only what an
 * operator supplies — `id` is minted server-side, `source.kind` is forced to
 * `"manual"`, and every ZIBBY/source-owned field (`lifecycle`, `runs`,
 * `attachments`, `origin`, `dependsOnFromSource`, timestamps) is server-set.
 */
export const CreateRoadmapItemSchema = z.object({
  level: RoadmapItemLevelSchema,
  name: z.string().min(1).max(512),
  description: z.string().optional().default(""),
  parentId: RoadmapItemIdSchema.optional(),
  dependsOn: z.array(RoadmapItemIdSchema).optional().default([]),
  overrideBlocked: z.boolean().optional(),
  assignee: TaskTargetSchema.optional(),
  priority: TaskPrioritySchema.optional(),
});
export type CreateRoadmapItemInput = z.infer<typeof CreateRoadmapItemSchema>;

/**
 * Edit input (125f dependency editing + the detail dialog). Deliberately NOT
 * `RoadmapItemSchema.partial()`: `lifecycle` is never operator-editable (the
 * gate/run machinery owns it exclusively — see the lifecycle diagram), and
 * `source`/`externalLevel`/`attachments`/`runs`/`syncedAt`/timestamps are
 * either source- or ZIBBY-owned and would otherwise be settable to an
 * arbitrary value by a client. `parentId: null` is the explicit "clear"
 * signal (`undefined` can't survive JSON transport, so a real removal needs a
 * value that serializes — same convention as `UpdateAgentSchema.avatar`).
 */
export const UpdateRoadmapItemSchema = z.object({
  name: z.string().min(1).max(512).optional(),
  description: z.string().optional(),
  level: RoadmapItemLevelSchema.optional(),
  parentId: RoadmapItemIdSchema.nullable().optional(),
  dependsOn: z.array(RoadmapItemIdSchema).optional(),
  overrideBlocked: z.boolean().optional(),
  /** The gate's terminal output choice for this item's task (125e) — see the field's own docblock. */
  output: TaskOutputSchema.optional(),
  /** `null` clears it — same convention as `parentId`. */
  assignee: TaskTargetSchema.nullable().optional(),
  /** `null` clears it (back to `normal`). */
  priority: TaskPrioritySchema.nullable().optional(),
});
export type UpdateRoadmapItemInput = z.infer<typeof UpdateRoadmapItemSchema>;

/**
 * @deprecated Automation toggles now live in the autonomy tree
 * (`AutonomyAutomationSchema`); stored values stay parseable but are no longer read.
 *
 * Per-project roadmap config (`<projectId>/_config.json`): the automation
 * toggles surfaced on the project's Integrations tab ("Automatizace
 * roadmapy"). Independent of each other. A legacy `autoSync` key in an old
 * `_config.json` is simply stripped on parse (the Jira/GitHub disk sync is gone).
 *
 * All default to `false`: a fresh project's roadmap does not dispatch work on
 * its own until the operator opts in per project. That opt-in is what licenses the tick to dispatch at all — see
 * `RoadmapGateService`'s docblock for the full provenance rule.
 */
export const RoadmapConfigSchema = z.object({
  /**
   * Tri-state (Phase 128): `true`/`false` = explicit project choice; `null`/absent = inherit.
   * Auto-pickup (`RoadmapTickService`): every tick, enqueue every unblocked
   * `todo` TASK and dispatch a decomposition for every childless epic that has
   * never been decomposed. How many of those actually start at once is decided
   * by the run slots (`maxConcurrentRuns` + the project's `budget.maxConcurrent`),
   * applied by `TaskSchedulerService` to the tasks those releases create — the roadmap has no cap of its own.
   */
  autoPlay: z.boolean().nullable().default(null),
  /**
   * Auto PR review (`PrAutomationService`): review incoming PRs (the "to-review"
   * bucket) on the tick. Posting the review stays behind the approval gate.
   */
  autoReview: z.boolean().nullable().default(null),
  /**
   * Auto address-comments (`PrAutomationService`): address unresolved review
   * comments on the operator's own PRs on the tick. The push always parks as an
   * approval (Tier 3).
   */
  autoAddressComments: z.boolean().nullable().default(null),
});
export type RoadmapConfig = z.infer<typeof RoadmapConfigSchema>;

/** Company-level defaults (`Company.roadmapDefaults`) a project inherits when its own toggle is `null`. */
export const RoadmapDefaultsSchema = z.object({
  autoPlay: z.boolean().optional(),
  autoReview: z.boolean().optional(),
  autoAddressComments: z.boolean().optional(),
});
export type RoadmapDefaults = z.infer<typeof RoadmapDefaultsSchema>;

/** Where an effective toggle value came from. */
export const RoadmapConfigSourceSchema = z.enum(["project", "company", "global"]);
export type RoadmapConfigSource = z.infer<typeof RoadmapConfigSourceSchema>;

/** The resolved (inheritance applied) toggles plus their provenance — what the UI shows. */
export const EffectiveRoadmapConfigSchema = z.object({
  autoPlay: z.boolean(),
  autoReview: z.boolean(),
  autoAddressComments: z.boolean(),
  source: z.object({
    autoPlay: RoadmapConfigSourceSchema,
    autoReview: RoadmapConfigSourceSchema,
    autoAddressComments: RoadmapConfigSourceSchema,
  }),
});
export type EffectiveRoadmapConfig = z.infer<typeof EffectiveRoadmapConfigSchema>;

/** `GET/PUT roadmap/config` response: the stored tri-state config plus the resolved `effective` view. */
export const RoadmapConfigResponseSchema = RoadmapConfigSchema.extend({
  effective: EffectiveRoadmapConfigSchema,
});
export type RoadmapConfigResponse = z.infer<typeof RoadmapConfigResponseSchema>;

/** The tri-state automation toggles a project config / company default can carry. */
export type RoadmapToggleKey = "autoPlay" | "autoReview" | "autoAddressComments";

/** Global fallback when neither project nor company decides. */
export const GLOBAL_ROADMAP_DEFAULTS = {
  autoPlay: false,
  autoReview: false,
  autoAddressComments: false,
} as const;

/**
 * @deprecated Use `resolveAutonomyAutomation`; kept for stored legacy config.
 *
 * Pure inheritance resolver: project explicit value (non-null) wins, then the
 * company default, then the global default (`false`).
 */
export function resolveRoadmapConfig(
  projectConfig: Partial<RoadmapConfig>,
  companyDefaults?: RoadmapDefaults,
): EffectiveRoadmapConfig {
  const pick = (key: RoadmapToggleKey): [boolean, RoadmapConfigSource] => {
    const own = projectConfig[key];
    if (typeof own === "boolean") return [own, "project"];
    const inherited = companyDefaults?.[key];
    if (typeof inherited === "boolean") return [inherited, "company"];
    return [GLOBAL_ROADMAP_DEFAULTS[key], "global"];
  };
  const [autoPlay, playSource] = pick("autoPlay");
  const [autoReview, reviewSource] = pick("autoReview");
  const [autoAddressComments, addressSource] = pick("autoAddressComments");
  return {
    autoPlay,
    autoReview,
    autoAddressComments,
    source: {
      autoPlay: playSource,
      autoReview: reviewSource,
      autoAddressComments: addressSource,
    },
  };
}
/** Pre-defaults shape — what a full-replace writer may hand in (see `RoadmapStore.writeConfig`). */
export type RoadmapConfigInput = z.input<typeof RoadmapConfigSchema>;

/**
 * The PATCH shape `PUT /roadmap/config` accepts: an omitted toggle means
 * "leave it alone", so a control that only knows about one toggle can never
 * reset the other (see the route's comment in `roadmap.contract.ts`).
 *
 * Spelled out rather than derived as `RoadmapConfigSchema.partial()` — under
 * Zod 4 an optional field whose inner type carries a `.default()` STILL
 * materialises that default for a missing key, so `.partial()` would hand the
 * handler `{ autoPlay: true, autoReview: false }` for a body of
 * `{ autoPlay: true }` and clobber the very toggle it was meant to preserve.
 * `null` is an explicit "reset to inherit" (Phase 128).
 * The defaults belong to {@link RoadmapConfigSchema} (the stored shape); a
 * patch has no defaults at all, by construction.
 */
export const RoadmapConfigPatchSchema = z
  .object({
    autoPlay: z.boolean().nullable(),
    autoReview: z.boolean().nullable(),
    autoAddressComments: z.boolean().nullable(),
  })
  .partial();
export type RoadmapConfigPatch = z.infer<typeof RoadmapConfigPatchSchema>;
