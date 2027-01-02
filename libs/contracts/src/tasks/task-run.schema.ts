import { z } from "zod";
import { AiEngineSchema } from "../ai-providers/ai-providers.schema";
import {
  LoopIterationSchema,
  LoopParkedDetailSchema,
  LoopParkedReasonSchema,
} from "../loops/loop-run.schema";
import { DiffstatSchema, RunArtifactSchema, RunStatusSchema } from "../common.schema";
import { DepartmentIdSchema } from "../departments/department.schema";
import {
  OperatorMessageSchema,
  OperatorTodosSchema,
  ParkedDetailSchema,
  StageRunSchema,
  WorkflowCheckpointSchema,
  WorkflowStateSchema,
} from "../workflows/workflow-run.schema";
import {
  AgentTaskTargetSchema,
  AttachmentSchema,
  ClassificationTraceSchema,
  DepartmentTaskTargetSchema,
  PrAddressCommentsStateSchema,
  PrOutputSchema,
  StuckStateSchema,
  WorkflowTaskTargetSchema,
} from "./task.schema";
import { RunOutcomeSchema } from "../workflows/workflow-run.schema";

/**
 * The kind of processor running a task. `scheduled` is a task that has not been
 * dispatched yet (it has no run behind it — its `runId` is the task id), the other
 * three are the live/finished run kinds.
 */
export const RunKindSchema = z.enum(["agent", "workflow", "loop", "scheduled"]);
export type RunKind = z.infer<typeof RunKindSchema>;

/**
 * The feed's status set: the six shared {@link RunStatusSchema} run states plus the
 * pre-run task states the unified feed also carries — `scheduled` (not yet fired),
 * `parked` (a retries/budget/iterations park awaiting an operator note), and Phase 8's
 * `held` (over a budget cap, behind an approval) and `queued` (waiting for a slot).
 * Kept as one explicit enum (rather than composed from `RunStatusSchema`) so the wire
 * type is a flat literal union the web's `FeedStatus` aliases 1:1.
 */
export const TaskRunStatusSchema = z.enum([
  ...RunStatusSchema.options,
  "scheduled",
  "parked",
  "held",
  "queued",
  // A task accepted by the interactive create path whose dispatch (classify + spawn)
  // is still running in the background — it has no run behind it yet (its `runId` is
  // the task id), and flips to `running` in place once the spawn completes.
  "pending",
  // A workflow run parked at a stage boundary by the operator's pause request.
  "paused",
]);
export type TaskRunStatus = z.infer<typeof TaskRunStatusSchema>;

/**
 * The processor handling a task: which kind (agent / workflow / loop), the stored
 * definition `id`, and the human `name`. The operator model is "task is the entity,
 * the processor is metadata" — this is that metadata. Absent on a not-yet-dispatched
 * scheduled task whose target the classifier will pick later. `name` falls back to the
 * id when the definition was deleted (mirrors the web `runGlyph` catalog-miss handling).
 */
export const ProcessorSchema = z.object({
  kind: z.enum(["agent", "workflow", "loop"]),
  id: z.string().min(1),
  name: z.string().min(1),
});
export type Processor = z.infer<typeof ProcessorSchema>;

/** One PR review pass shown inside the run that opened the PR. */
export const TaskRunReviewPassSchema = z.object({
  runId: z.string().min(1),
  taskId: z.string().min(1),
  status: TaskRunStatusSchema,
  startedAt: z.string(),
  state: PrAddressCommentsStateSchema.optional(),
});
export type TaskRunReviewPass = z.infer<typeof TaskRunReviewPassSchema>;

/**
 * One row of the unified task feed — the server-side promotion of the web `RunView`.
 * A task is the entity that runs; the agent/workflow/loop that processes it is the
 * `processor`. The merge (per-kind run lists + still-waiting scheduled tasks, with a
 * loop's maker/verifier child runs folded out) lives in the API now, not the client.
 *
 * Carries every kind-specific optional the detail surfaces need: agent `pct`/`prompt`,
 * workflow `stageRuns`/`currentStage`/`parked`/`checkpoints`, loop `iterations`/
 * `loopParked`. Most are optional and present only for the relevant kind.
 */
export const TaskRunSourcePrSchema = z.object({
  kind: z.enum(["review", "rebase", "address-comments", "fix-ci", "ci-triage"]),
  repo: z.string().min(1),
  number: z.number().int().positive(),
  url: z.string().min(1),
});
export type TaskRunSourcePr = z.infer<typeof TaskRunSourcePrSchema>;

/** A parked sub-run that a workflow run is waiting on, at any depth (leaves only). */
export const BlockedSubRunSchema = z.object({
  runId: z.string().min(1),
  workflowId: z.string().min(1),
  name: z.string().min(1),
  /** The phase the sub-run stopped in. */
  phaseId: z.string().min(1).optional(),
});
export type BlockedSubRun = z.infer<typeof BlockedSubRunSchema>;

export const TaskRunSchema = z.object({
  runId: z.string().min(1),
  kind: RunKindSchema,
  /** The routed agent/workflow/loop id — `""` for a not-yet-dispatched scheduled task. */
  owner: z.string(),
  status: TaskRunStatusSchema,
  /** 0–100 for agent runs; null for workflow/loop runs and scheduled tasks. */
  pct: z.number().nullable(),
  /** Short human task name from the New Task dialog; `""` when absent. */
  title: z.string(),
  prompt: z.string(),
  project: z.string(),
  /** Start time — for a scheduled task, the future fire time (sorts it to the top). */
  startedAt: z.string(),
  /** Log endpoint base — `"agents"` for agent runs, null for everything else (no single log). */
  logBase: z.literal("agents").nullable(),
  /** The processor handling the task; absent on an undispatched scheduled task. */
  processor: ProcessorSchema.optional(),
  /**
   * The engine the run executes on — an agent run's own, a workflow run's latest
   * agent stage. Absent = claude (or not yet dispatched).
   */
  engine: AiEngineSchema.optional(),
  /** The opencode `provider/model` (opencode runs only). */
  engineModel: z.string().optional(),
  /** The task record this run was dispatched from (when born from one). */
  taskId: z.string().optional(),
  /** Enriched from the task record: its display title (or text). */
  taskTitle: z.string().optional(),
  /** Enriched from the task record: its full free-text description. */
  taskText: z.string().optional(),
  /** Enriched from the task record: its uploaded attachment set (read-only in detail). */
  attachments: z.array(AttachmentSchema).optional(),
  /**
   * Enriched from the task record: the attachment set id (Phase 65), letting the detail
   * build the open-file serve URL (`GET /api/tasks/attachments/:setId/:name`). Optional —
   * absent for runs with no attachments (and every synthetic run literal predating this).
   */
  attachmentSetId: z.string().optional(),
  /**
   * F2c — enriched from the task record: the switchboard's stage-1 classification
   * trace (see {@link ClassificationTraceSchema}). Read-model-only, never
   * client-written; absent for an explicit target or a pre-F2c run.
   */
  classification: ClassificationTraceSchema.optional(),
  /** Enriched from the task record: the written-back run outcome. */
  taskOutcome: z.enum(["done", "error"]).optional(),
  /**
   * Enriched from the task record: the outcome summary — for a produced output it
   * carries the reference (a PR url, or a "file written" note), so the run detail can
   * surface an "open output" affordance and seed a follow-up task with it.
   */
  taskOutcomeSummary: z.string().optional(),
  /**
   * Enriched from the task record: when the outcome was written — the run's
   * completion time. Paired with `startedAt` the detail derives the total run
   * duration; absent for a run still in flight or with no written-back outcome.
   */
  taskOutcomeFinishedAt: z.string().optional(),
  /** Enriched from the workflow run: the engine-derived outcome (see `RunOutcomeSchema`). */
  runOutcome: RunOutcomeSchema.optional(),
  /** Enriched from the task record: the operator's chosen terminal output kind. */
  taskOutputKind: z.enum(["pr", "file", "void"]).optional(),
  /**
   * Enriched from the task outcome: the structured PR result when the task's `pr`
   * output opened a PR (now Tier-2, no gate). Its presence is what makes the run
   * detail render the compact "Výstup úkolu" surface — just the PR link and the
   * coloured `+/−` line totals — in place of any draft/diffstat/log.
   */
  prOutput: PrOutputSchema.optional(),
  /**
   * Enriched from workflow run: name of the artifact delivered as `file` output
   * (see `WorkflowOutput`), for frontend preview.
   */
  outputArtifactName: z.string().optional(),
  /** Retries-parked workflow runs: the parked surface (phase, attempts, note). */
  parked: ParkedDetailSchema.optional(),
  /** The engagement a task is attributed to (Phase 8) — drives the queued caption. */
  projectId: z.string().optional(),
  /**
   * Enriched from the task record: the roadmap item (issue) this run was
   * released for, and its snapshotted human label. Together with `projectId`
   * they form the full address the run detail needs to link back to the issue
   * (`/projects/:projectId?tab=roadmap&item=:roadmapItemId`) — no extra query,
   * and no run-read reaching into the roadmap store. Absent on every run that
   * didn't come from the roadmap. Read-model only, never client-written.
   */
  roadmapItemId: z.string().optional(),
  roadmapItemLabel: z.string().optional(),
  /**
   * Enriched from the task record: the PR a PR-action task (review, rebase,
   * address-comments, fix-ci) was born from — drives the run-detail header link
   * to ZIBBY's in-app PR page. Absent on every other run. Read-model only.
   */
  sourcePr: TaskRunSourcePrSchema.optional(),
  /** Read model: this run is a review pass of the run named here (see `reviewPasses`). */
  reworkOf: z.object({ taskId: z.string().min(1), runId: z.string().min(1).optional() }).optional(),
  /** Read model: the PR review passes folded into this run, oldest first. */
  reviewPasses: z.array(TaskRunReviewPassSchema).max(100).optional(),
  /**
   * Enriched from the task record: the automation that fired this run. Drives the
   * Bridge "Automation runs" widget. Read-model only.
   */
  automationId: z.string().optional(),
  /** Enriched from the task record: the goal whose engine started this run. Read-model only. */
  goalId: z.string().optional(),
  /** Held tasks: why the budget guard parked it. */
  heldReason: z.string().optional(),
  /** Set by the stuck-run watcher; see {@link StuckStateSchema}. */
  stuck: StuckStateSchema.optional(),
  /**
   * Held tasks: the spend-past-cap approval gating the override. Workflow runs parked on a
   * sub-run: the sub-run's pending gate approval (sub-runs are not in the feed).
   */
  approvalId: z.string().optional(),
  /** Phase 9: when `paused-limit`, the epoch ms the usage window resets (countdown). */
  resumeAt: z.number().int().nullable().optional(),
  /** Phase 9: how many auto-resume cycles a limit-paused run has used ("2/3"). */
  limitResumeCycles: z.number().int().nonnegative().optional(),
  /** Phase 9: a window-deferred scheduled task (`deferredReason === "limit"`). */
  deferredLimit: z.boolean().optional(),
  /** Phase 9.3: checkpoint commits the runner made on the run branch (workflow runs). */
  checkpoints: z.array(WorkflowCheckpointSchema).optional(),
  /**
   * Souhrnná cena běhu (odhad USD): pro agent běh přímo z `AgentRun.costUsd`,
   * pro workflow běh součet `stageRuns[].costUsd`. Absent = žádná data (starý
   * běh před touhle featurou), ne nula.
   */
  costUsd: z.number().optional(),
  /** Phase 28 (workflow runs): the per-phase stage runs, for the detail's stage timeline. */
  stageRuns: z.array(StageRunSchema).optional(),
  /** Workflow runs: the phase currently executing, for the timeline's live stage row. */
  currentStage: z.string().nullable().optional(),
  /** Phase 10 (loop runs): the loop definition id, for the detail's maxIterations lookup. */
  loopId: z.string().optional(),
  /** Phase 10 (loop runs): the per-iteration maker→verifier log for the timeline. */
  iterations: z.array(LoopIterationSchema).optional(),
  /** Phase 10 (loop runs): the parked surface (iteration, attempts, verdict file). */
  loopParked: LoopParkedDetailSchema.optional(),
  /** Phase 10 (loop runs): why the loop parked (iterations / budget / limit). */
  loopParkedReason: LoopParkedReasonSchema.optional(),
  /**
   * Phase 49 (agent runs): the captured `claude` session id, when the run emitted a
   * `system/init` line. Its presence tells the detail whether a re-run of an
   * errored/interrupted run can continue the same session (`--resume`, context
   * preserved) or must start fresh — driving the "Pokračovat" vs "Spustit znovu"
   * button label. Absent for non-agent runs and demo/test output.
   */
  sessionId: z.string().optional(),
  /**
   * ZB-04a / O-06 — enriched from the task record: the department this run's
   * dispatched unit belongs to, stamped at dispatch time
   * (`ScheduledTaskSchema.department`). Drives spend-by-department and
   * activity/archive department filters. Absent for a run with no owning task,
   * or one dispatched before this field existed.
   */
  department: DepartmentIdSchema.optional(),
  /** Workflow runs: a pause was requested and lands at the next stage boundary. */
  pauseRequested: z.boolean().optional(),
  /** Workflow runs: the sub-run a `workflow` phase is waiting on right now (not in `stageRuns` yet). */
  pendingChild: z.object({ phaseId: z.string().min(1), childRunId: z.string().min(1) }).optional(),
  /** Workflow runs: the branches a `parallel` phase is waiting on right now (not in `stageRuns` yet). */
  pendingBranches: z
    .object({
      phaseId: z.string().min(1),
      branches: z.array(
        z.object({
          id: z.string().min(1),
          workflow: z.string().min(1),
          childRunId: z.string().min(1).optional(),
          status: z.union([WorkflowStateSchema, z.enum(["skipped", "failed"])]).optional(),
          costUsd: z.number().optional(),
        }),
      ),
    })
    .optional(),
  /**
   * Workflow runs: the parked sub-runs this run waits on, so they can be acted on from here
   * (sub-runs are not in the feed). Derived on read, never persisted.
   */
  blockedBy: z.array(BlockedSubRunSchema).optional(),
  /**
   * Workflow runs, single-run read only: the folder `openTaskRunFolder` opens (the `book/`
   * deliverable when present, else the run root). Absent in feed lists.
   */
  folderPath: z.string().optional(),
  /** Workflow runs, single-run read only: absolute path of the delivered `outputArtifactName` file. */
  outputFilePath: z.string().optional(),
  /**
   * Workflow runs, single-run read only: what is left for the operator to do by hand
   * (also mid-run, e.g. at a later checkpoint). Absent when nothing is.
   */
  operatorTodos: OperatorTodosSchema.optional(),
  /** Workflow runs: start of the stage currently running. */
  currentStageStartedAt: z.string().optional(),
  /** Workflow runs: operator messages queued/delivered. */
  messages: z.array(OperatorMessageSchema).optional(),
  /** Would-publish (parked at a PR gate) or published (prOutput.files) per-file diff. */
  diffstat: DiffstatSchema.optional(),
});
export type TaskRun = z.infer<typeof TaskRunSchema>;

/**
 * One whitelisted task-run artifact: its name and text content. The unified
 * counterpart of the per-kind `WorkflowRunArtifact` / `LoopRunArtifact` — the owning
 * runner still enforces its own allowlist server-side, so `name` is a plain string here.
 */
export const TaskRunArtifactSchema = RunArtifactSchema;
export type TaskRunArtifact = z.infer<typeof TaskRunArtifactSchema>;

/** What one run changed: a unified diff (capped; `truncated` says it was cut). */
export const TaskRunChangesSchema = z.object({ diff: z.string(), truncated: z.boolean() });
export type TaskRunChanges = z.infer<typeof TaskRunChangesSchema>;

/** Body accepted by `resumeTaskRun` — the operator's note for the resumed run. */
export const ResumeTaskRunSchema = z.object({
  note: z.string().optional(),
  /** continue (default): --resume session / continue in place. fresh: new task from the original inputs. */
  mode: z.enum(["continue", "fresh"]).optional(),
});
export type ResumeTaskRunInput = z.infer<typeof ResumeTaskRunSchema>;

/**
 * Body accepted by `handoverTaskRun` — hand a run's task to another unit (the operator's
 * explicit pick, so the classifier is skipped). The new task carries the original goal,
 * the original run's folder and its artifacts (PR, branch, output file) plus `note`.
 */
export const HandoverTaskRunSchema = z.object({
  target: z.discriminatedUnion("kind", [
    AgentTaskTargetSchema,
    WorkflowTaskTargetSchema,
    DepartmentTaskTargetSchema,
  ]),
  note: z.string().trim().max(4000).optional(),
});
export type HandoverTaskRunInput = z.infer<typeof HandoverTaskRunSchema>;

/** Body accepted by `sendTaskRunMessage` — an operator message for the crew. */
export const SendRunMessageSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  to: z.string().min(1).default("all"),
});
export type SendRunMessageInput = z.infer<typeof SendRunMessageSchema>;

/** Body accepted by `openTaskRunFolder` — `artifact` opens that run artifact (same allowlist as
 * `getTaskRunArtifact`) instead of the folder. */
export const OpenTaskRunFolderSchema = z.object({
  artifact: z.string().min(1).max(200).optional(),
});
export type OpenTaskRunFolderInput = z.infer<typeof OpenTaskRunFolderSchema>;

/** One entry of a workflow run folder listing. */
export const RunFileEntrySchema = z.object({
  /** POSIX path relative to the run root, e.g. "output/report.md". */
  path: z.string().min(1),
  kind: z.enum(["file", "dir"]),
  size: z.number().int().nonnegative(),
  modifiedAt: z.string(),
});
export const RunFilesSchema = z.object({
  entries: z.array(RunFileEntrySchema),
  truncated: z.boolean(),
});
export type RunFiles = z.infer<typeof RunFilesSchema>;

/**
 * Body accepted by `assignTaskRunProject` (Phase 24 Part D) — the operator
 * reassigning a run into a project (or clearing it back to "bez projektu" with
 * `null`). Always an explicit choice, never derived — unlike the path-based
 * `matchProject` attribution a task gets at creation time.
 */
export const AssignTaskRunProjectSchema = z.object({
  projectId: z.string().nullable(),
});
export type AssignTaskRunProjectInput = z.infer<typeof AssignTaskRunProjectSchema>;

/**
 * Pseudo department id for a run with no department attribution — an agent/loop run
 * (no department concept applies at all) or a workflow run whose owner isn't tagged.
 * Shared between the API (which filters/counts archived runs by department) and the
 * web (which renders the "bez oddělení" bucket) so both sides match the exact
 * same security instead of each declaring their own literal.
 */
export const NO_DEPARTMENT = "none" as const;

/**
 * Query for `GET /api/tasks/runs/archive` — keyset (cursor) pagination over the
 * WHOLE archived task history, newest-first, with server-side search and department
 * filtering (mirrors `ActivityPageQuerySchema`'s shape). `before` is the opaque
 * `<startedAt>|<runId>` cursor of the previous page's oldest run; `departments` is a
 * comma-separated list of department ids (or {@link NO_DEPARTMENT}) — omitted/empty
 * means "all departments"; `limit` is clamped to [1, 100].
 *
 * todo-14 (the merged Activity → Runs table): `statuses` is a comma-separated
 * {@link TaskRunStatusSchema} list replacing the default archived set; `project` narrows
 * to one `projectId`; `company` to the runs whose project belongs to that company id; `kind`
 * to one {@link RunKindSchema}. `sort` + `dir` order the whole
 * matched set server-side — with `sort` given, `before`/`nextCursor` become an offset
 * cursor (`@<n>`) instead of the keyset one.
 */
export const ArchiveSortSchema = z.enum(["started", "title", "state", "duration", "cost"]);
export type ArchiveSort = z.infer<typeof ArchiveSortSchema>;

export const ArchivePageQuerySchema = z.object({
  search: z.string().optional(),
  departments: z.string().optional(),
  statuses: z.string().optional(),
  project: z.string().optional(),
  company: z.string().optional(),
  kind: RunKindSchema.optional(),
  /** todo-12: `exclude` drops automation-fired runs (`automationId` set) — the dashboard Runs widget. */
  automations: z.enum(["exclude"]).optional(),
  sort: ArchiveSortSchema.optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  before: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type ArchivePageQuery = z.infer<typeof ArchivePageQuerySchema>;

/**
 * One page of the archive. `items` are newest-first; `nextCursor` is the opaque
 * cursor to pass back as `before` for the following (older) page, or `null` when
 * the archive is exhausted.
 */
export const ArchivePageSchema = z.object({
  items: z.array(TaskRunSchema),
  nextCursor: z.string().nullable(),
});
export type ArchivePage = z.infer<typeof ArchivePageSchema>;

/** Query for `GET /api/tasks/runs/archive/counts` — search-scoped, department-independent. */
export const ArchiveCountsQuerySchema = z.object({
  search: z.string().optional(),
  /** todo-14: same meaning as on the page query — the set `total` and the counts cover. */
  statuses: z.string().optional(),
});
export type ArchiveCountsQuery = z.infer<typeof ArchiveCountsQuerySchema>;

/**
 * Per-department-id counts (keyed by a real department id or {@link NO_DEPARTMENT}) among
 * archived + search-matched runs, computed BEFORE any department selection — so picking
 * one department in the UI doesn't zero out every other option's count. `total` is every
 * archived run regardless of search, for the page's "archive is genuinely empty" check.
 */
export const ArchiveCountsSchema = z.object({
  counts: z.record(z.string(), z.number()),
  total: z.number(),
});
export type ArchiveCounts = z.infer<typeof ArchiveCountsSchema>;
