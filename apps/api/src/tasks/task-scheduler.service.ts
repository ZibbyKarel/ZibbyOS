import { randomUUID } from "node:crypto";
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from "@nestjs/common";
import type {
  Agent,
  AgentRun,
  Attachment,
  ClassificationTrace,
  CreateTaskInput,
  CreateTaskResult,
  DepartmentId,
  LoopRun,
  Project,
  ScheduledTask,
  TaskOutcome,
  TaskOutput,
  TaskSource,
  TaskTarget,
  Workflow,
  WorkflowRun,
} from "@zibby/contracts";
import {
  type StuckState,
  WORKFLOW_COMPLEXITY_ORDER,
  isCompanyArmed,
  priorityRank,
} from "@zibby/contracts";
import { ORCHESTRATOR_TARGET } from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import { AutonomyService, actionPlace } from "../autonomy/autonomy.service";
import type { AttachmentSetRefProvider } from "./attachment-set-ref-provider";
import { ATTACHMENT_SET_REF_PROVIDER } from "./attachment-set-ref-provider";
import { summaryBody, summaryLine } from "../agents/agent-run-summary";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { resolveLegacyAgent } from "../agents/legacy-agent";
import { AgentRunnerService, type RunAttachments } from "../agents/agent-runner.service";
import { ApprovalsService, type ResumableRunner } from "../approvals/approvals.service";
import { type BudgetOverMetrics, BudgetService } from "../budget/budget.service";
import { GateEvaluatorService } from "../gates/gate-evaluator.service";
import { WatcherHealthRegistry } from "../health/watcher-health.registry";
import { LimitsService } from "../limits/limits.service";
import { McpExclusiveLocksService } from "../mcp/mcp-exclusive-locks.service";
import { type RunSlot, RunSlots } from "../run-slots/run-slots.service";
import { LoopRunnerService } from "../loops/loop-runner.service";
import { WorkflowRunnerService } from "../workflows/workflow-runner.service";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { matchProject } from "../projects/project-matcher";
import { outsideLocks, withPathLock } from "../shared/file-storage";
import { ProjectTodoService } from "../todo/project-todo.service";
import { TodoStore } from "../todo/todo.store";
import { MachineConfigStore } from "../machine/machine-config.store";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { normalizeSummary } from "../shared/text/normalize-summary";
import { TraceContextService } from "../shared/logging/trace-context.service";
import { TickingWatcherBase } from "../shared/ticking-watcher-base";
import { SystemConfigStore } from "../system/system-config.store";
import {
  type EngineOverride,
  engineOverrideOf,
  resolveAiEngine,
  spendsClaudeSubscription,
  stageSpendsClaude,
} from "../runner/ai-engine";
import { AttachmentStorageService } from "./attachment-storage.service";
import { ClaudeCliTaskNamer, deriveTitleFallback } from "./claude-cli-task-namer";
import { ScheduledTasksStorageService } from "./scheduled-tasks.storage.service";
import { TaskClassifierService } from "./task-classifier.service";
import {
  PR_ADDRESS_COMMENTS_ARTIFACT,
  PR_CI_TRIAGE_ARTIFACT,
  PR_DESCRIPTION_ARTIFACT,
  PR_FIX_CI_ARTIFACT,
  PR_REBASE_ARTIFACT,
  PR_REPLIES_ARTIFACT,
  PR_REVIEW_ARTIFACT,
  TaskOutputService,
} from "./task-output.service";
import { sumStageCosts } from "./task-runs.service";
import { taskTargetId } from "./task-target";
import { isPrimaryInstance } from "../shared/instance-role";

/** Cap on a prior run's output pasted into an agent prompt. */
const FROM_RUN_MAX_CHARS = 20_000;

/** A create input with its attachment set resolved once (Task 6 — resolve, then thread). */
/**
 * A create input as server-side callers may pass it: the public contract plus
 * `baseBranch` (todo-8 handover — the zod contract strips it from any client body), with
 * `source` REQUIRED and widened to every live leg: each creator stamps its own (O-18).
 */
export type ServerCreateTaskInput = Omit<CreateTaskInput, "source"> & {
  baseBranch?: string;
  /** Server-set stacked PR base (todo-1); never client input. */
  prBaseBranch?: string;
  /** Server-stamped by `createTask` from `projectTodo`. */
  projectTodoStamp?: ScheduledTask["projectTodo"];
  source: Exclude<TaskSource, "chain" | "handoff">;
};

/** Whether a continue of `runRef` waits for a run slot (its old terminal is stale). */
function queuedContinueOf(task: ScheduledTask | null, runRef: string): boolean {
  return (
    task?.status === "queued" &&
    task.continueRun?.runRef === runRef &&
    task.continueRun.parked !== true
  );
}

/** The outcome of a run the stuck-run watcher gave up on. */
function stuckSummary(stuck: StuckState): string {
  return `stopped: no activity for ${stuck.idleMinutes} min after ${stuck.restarts} restarts`;
}

/** The operator's own task: `department` for an explicit `@department` target, else `operator`. */
export function operatorTaskSource(target: TaskTarget | undefined): "operator" | "department" {
  return target?.kind === "department" ? "department" : "operator";
}
type CreateTaskInputResolved = ServerCreateTaskInput & { attachments: Attachment[] };

/** A dispatch that started a run. */
type Dispatched = { runRef: string; target: TaskTarget; classification?: ClassificationTrace };
/**
 * A dispatch that resolved its target but could not start it yet (no free run
 * slot — global or project cap). The caller persists it `queued` with the target, so the next attempt
 * dispatches straight to it without re-classifying.
 */
type QueuedDispatch = {
  queued: true;
  target: TaskTarget;
  classification?: ClassificationTrace;
};

function isQueued(x: Dispatched | QueuedDispatch): x is QueuedDispatch {
  return "queued" in x;
}

/** The task text, plus the operator's note when a queued continue fell back to a fresh run. */
function continuedText(task: ScheduledTask): string {
  const note = task.continueRun?.note?.trim();
  return note ? `${task.text}\n\nOperator note: ${note}` : task.text;
}

/** See {@link TaskSchedulerService.resolveDepartmentTargetOrNull}. */
interface DepartmentResolution {
  target: TaskTarget;
  stage2?: NonNullable<ClassificationTrace["stage2"]>;
}

/** Thrown when there is nothing to route to (empty catalog) → the controller maps it to 422. */
export class EmptyCatalogError extends Error {
  constructor() {
    super("No agents or workflows available to route to");
    this.name = "EmptyCatalogError";
  }
}

/**
 * Phase 91 — thrown when a task explicitly targets a department with ZERO owned
 * workflows. A described task must never silently no-op (Law 5), and a mandate
 * without capability shouldn't pretend to execute (deliberate v1 floor: this does
 * NOT fall back to the orchestrator) — so it surfaces as a clear, immediate,
 * Czech-language validation rejection instead. The controller maps it to 422,
 * mirroring {@link EmptyCatalogError}.
 */
export class DepartmentEmptyRosterError extends Error {
  constructor(departmentName: string) {
    super(`Oddělení ${departmentName} zatím nemá žádnou workflow.`);
    this.name = "DepartmentEmptyRosterError";
  }
}

/** Outcome summaries keep to one short, readable line. */
const SUMMARY_MAX_CHARS = 200;

/** The action name the spend-past-cap floor rule keys on (decision 5). */
const SPEND_PAST_CAP = "spend-past-cap";

/** M8: total dispatch attempts for a transient failure before the task dead-letters. */
const MAX_DISPATCH_ATTEMPTS = 3;
/** M8: base backoff (ms) for a retried dispatch; the nth retry waits `base * 2^(n-1)`. */
const DISPATCH_BACKOFF_MS = 30_000;

/** Release no-op handed to an `immediate` run: it never touched `RunSlots`. */
const UNCOUNTED_SLOT: RunSlot = () => {};

/** Task 9: an attachment set with no referencing task is orphaned once past this age. */
const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;

/** Agent run statuses that free a concurrency slot. */
export const TERMINAL_AGENT = new Set<AgentRun["status"]>(["done", "error", "interrupted"]);
/**
 * Workflow / loop run statuses that free a run slot for good. A `parked` run (any
 * reason, an approval included) and an agent run `awaiting-approval` give its slot
 * back WITHOUT ending ({@link TaskSchedulerService.releaseOnPark}); continuing it
 * re-takes one through the queue ({@link queueContinue} / the approval slot gate).
 * `paused-limit` still holds it — the usage-limit auto-resume bypasses the queue.
 */
export const TERMINAL_WORKFLOW = new Set<WorkflowRun["status"]>(["done", "failed", "interrupted"]);
export const TERMINAL_LOOP = new Set<LoopRun["status"]>(["done", "failed", "interrupted"]);

/**
 * The deferred-task daemon. {@link createTask} is the single action behind the New
 * Task dialog: a task with no (or a past) `scheduledAt` is classified and dispatched
 * immediately; a future `scheduledAt` is parked in storage for the once-a-minute
 * {@link tick} to fire when due. Dispatch routes through the normal runners — so a
 * scheduled task still hits the approval gate exactly like an immediate one.
 *
 * Phase 8: before any immediate or fired dispatch, the task is attributed to an
 * engagement ({@link matchProject}, deterministic + token-free) and run through the
 * budget guard ({@link attemptDispatch}). Over a budget cap → the task is HELD behind
 * a Tier-3 `spend-past-cap` approval (Law 3: no autonomous spend past budget).
 *
 * A task is QUEUED (no approval) only when it cannot start NOW — no
 * {@link RunSlots} slot (the global `maxConcurrentRuns` or the project's
 * `budget.maxConcurrent` is full). The queue drains when a slot frees up:
 * round-robin across projects, FIFO inside one.
 *
 * The heartbeat mirrors the automations {@link SchedulerService}: a tick of 0 (the
 * test default) disables the loop so tests drive {@link tick} directly.
 */
@Injectable()
export class TaskSchedulerService
  extends TickingWatcherBase
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy
{
  private readonly unsubscribes: Array<() => void> = [];
  protected readonly log: ScopedLogger;
  protected readonly watcherId = "task-scheduler" as const;
  /**
   * Task ids the operator has approved to spend past budget (release-once). A
   * released task that has to wait for a concurrency slot re-enters the queue, and
   * the drain must NOT re-hold it for the same overage — it skips the budget check
   * for ids in this set, then clears the id once it actually dispatches. In-memory
   * by design: the approval record is the durable source of truth across restart.
   */
  private readonly budgetApproved = new Set<string>();
  /**
   * The run slot each in-flight dispatched run holds, keyed by its run ref (agent
   * `runId`, `workflowRunId` or `loopRunId`) — taken in {@link dispatch}, released on
   * the run's terminal status. Runs a run starts itself (a workflow's sub-run, a
   * loop's maker/verifier iterations) are not dispatched here and ride on the
   * parent's slot.
   */
  private readonly runSlots = new Map<string, RunSlot>();
  /**
   * Runs that gave their slot back when they parked / awaited an approval, keyed by run
   * ref → the backing task id. Only these need a slot re-taken to continue; a run that
   * never held a counted slot (immediate, a sub-run) is not listed and resumes freely.
   */
  private readonly parkedReleased = new Map<string, string>();
  /** Resume closures of approvals decided while the run held no slot, run once one is taken. */
  private readonly deferredResumes = new Map<string, () => Promise<void>>();
  /** Runs mid-continue under a freshly taken slot (their `running` event must not re-take one). */
  private readonly resuming = new Set<string>();
  /** The exclusive-MCP-server locks a dispatched single-agent run holds, by run id. */
  private readonly agentMcpLocks = new Map<string, () => void>();
  /** A drain is queued behind `scheduler:drain` but not started — see {@link requestDrain}. */
  private drainRequested = false;

  constructor(
    private readonly storage: ScheduledTasksStorageService,
    private readonly classifier: TaskClassifierService,
    private readonly agentRunner: AgentRunnerService,
    private readonly workflowRunner: WorkflowRunnerService,
    private readonly workflowsStore: WorkflowsStorageService,
    /** F2b — for {@link resolveDepartmentTargetOrNull}'s owned-roster count (workflows + agents). */
    private readonly agentsStore: AgentsStorageService,
    /** The run-slot limiter every dispatched run takes a slot from. */
    private readonly slots: RunSlots,
    private readonly loopRunner: LoopRunnerService,
    private readonly logger: LoggerService,
    private readonly trace: TraceContextService,
    private readonly activity: ActivityLogService,
    private readonly projects: ProjectsStorageService,
    private readonly budget: BudgetService,
    private readonly approvals: ApprovalsService,
    private readonly gates: GateEvaluatorService,
    private readonly limits: LimitsService,
    private readonly taskOutput: TaskOutputService,
    private readonly systemConfig: SystemConfigStore,
    private readonly namer: ClaudeCliTaskNamer,
    private readonly attachmentStorage: AttachmentStorageService,
    /** F6c — the heartbeat probe registry this watcher self-registers into. */
    private readonly watcherHealthRegistry: WatcherHealthRegistry,
    /**
     * Phase 116b: extra contributors to the sweep's "keep" set — e.g. a `task`-target
     * automation, which references an attachment set without ever becoming a
     * `ScheduledTask` until it fires (see `AttachmentSetRefProvider`). Optional and
     * defaulted so every pre-existing caller/test (constructing this service
     * directly, with no DI container) is unaffected.
     */
    @Optional()
    @Inject(ATTACHMENT_SET_REF_PROVIDER)
    private readonly attachmentRefProviders: AttachmentSetRefProvider[] = [],
    /** The TODO notes — a task created with `todoId` marks its note handled. Optional like the above. */
    @Optional() private readonly todoStore?: TodoStore,
    /** Multi-company arming filter for boot recovery; absent = every company armed. */
    @Optional() private readonly machineConfig?: MachineConfigStore,
    /** Exclusive MCP servers (a persistent browser profile): one run at a time. */
    @Optional() private readonly mcpLocks?: McpExclusiveLocksService,
    /** The budget guard's place (`actionAt`: the company may come through the team). */
    @Optional() private readonly autonomy?: AutonomyService,
    /** Vault TODO lines a task was played from. Optional like the above. */
    @Optional() private readonly projectTodo?: ProjectTodoService,
  ) {
    super();
    this.log = logger.child(TaskSchedulerService.name);
  }

  /** The workflow runner, for `InboxAddressCommentsService` (it cannot inject it without a module cycle). */
  get runner(): WorkflowRunnerService {
    return this.workflowRunner;
  }

  private markRecovered: () => void = () => {};
  private readonly recovered = new Promise<void>((resolve) => {
    this.markRecovered = resolve;
  });

  onModuleInit(): void {
    this.workflowRunner.setGatePresenter((ctx) => this.presentAddressCommentsGate(ctx));
    // Fast path of the outcome write-back + the concurrency-queue drain: a terminal
    // run carrying a taskId writes its verdict onto the task record, and ANY terminal
    // run frees a slot that a queued task for the same engagement can take.
    this.unsubscribes.push(
      this.agentRunner.onRunStatus((run) => {
        if (run.taskId) void this.writeAgentOutcome(run.taskId, run);
        if (TERMINAL_AGENT.has(run.status)) {
          // Release this run's slot; the release notifies `onFreed` → drain.
          this.releaseRunSlot(run.runId);
          this.agentMcpLocks.get(run.runId)?.();
          this.agentMcpLocks.delete(run.runId);
          this.requestDrain();
        } else if (run.status === "awaiting-approval") {
          this.releaseOnPark(run.runId, run.taskId);
        } else if (run.status === "running") {
          this.reclaimOnRunning(run.runId);
        }
      }),
      this.workflowRunner.onRunStatus((run) => {
        if (run.taskId) void this.writeWorkflowOutcome(run.taskId, run);
        if (TERMINAL_WORKFLOW.has(run.status)) {
          this.releaseRunSlot(run.workflowRunId);
          this.requestDrain();
        } else if (run.status === "parked") {
          this.releaseOnPark(run.workflowRunId, run.taskId);
        } else if (run.status === "running") {
          this.reclaimOnRunning(run.workflowRunId);
        }
      }),
      this.loopRunner.onRunStatus((run) => {
        if (run.taskId) void this.writeLoopOutcome(run.taskId, run);
        if (TERMINAL_LOOP.has(run.status)) {
          this.releaseRunSlot(run.loopRunId);
          this.requestDrain();
        } else if (run.status === "parked") {
          this.releaseOnPark(run.loopRunId, run.taskId);
        } else if (run.status === "running") {
          this.reclaimOnRunning(run.loopRunId);
        }
      }),
      this.slots.onFreed(() => this.requestDrain()),
    );
    // A freed exclusive-MCP lock may unblock a queued single-agent task.
    if (this.mcpLocks) this.unsubscribes.push(this.mcpLocks.onFreed(() => this.requestDrain()));
    // Approvals decided on a run that gave its slot back wait for one (see slotGate).
    const gate = (kind: "agent" | "workflow", ref: string, resume: () => Promise<void>) =>
      this.slotGate(kind, ref, resume);
    this.workflowRunner.setSlotGate?.(gate);
    this.agentRunner.setSlotGate?.(gate);
    // The active-work overview drops tasks whose agent or loop run is dead.
    this.workflowRunner.setRunStatusProbe?.((kind, ref) => {
      try {
        return (kind === "loop" ? this.loopRunner : this.agentRunner).get(ref).status;
      } catch {
        return null;
      }
    });

    // The kind-"task" runner: a held task's `spend-past-cap` approval resumes it
    // (dispatch once, past the cap) or cancels it. Registered here so approving a
    // held task is never a silent no-op (the Phase-5 channel-runner lesson).
    const runner: ResumableRunner = {
      resume: (taskId) => this.releaseHeld(taskId),
      cancel: async (taskId) => {
        await this.storage.cancel(taskId);
      },
    };
    this.approvals.register("task", runner);

    // Heartbeat from the operator-owned system config (default 30s; `0` disables it,
    // the test default). Re-arm live when the config changes (no restart needed).
    this.arm();
    this.unsubscribes.push(this.systemConfig.onChange(() => this.arm()));
    // F6c: self-register the heartbeat probe.
    this.watcherHealthRegistry.register(() => this.watcherHealth());
  }

  protected tickMs(): number {
    return this.systemConfig.current().taskTickMs;
  }

  /** The timer-driven path — goes through the base's skip-if-in-flight guard. */
  protected async runTick(now?: Date): Promise<void> {
    await this.tick(now);
  }

  /** (Re-)arm the heartbeat from `systemConfig.taskTickMs`; `0` leaves it disabled. */
  protected override arm(): void {
    super.arm();
    const tickMs = this.tickMs();
    if (tickMs > 0) {
      this.log.info("task scheduler started", { tickMs });
    } else {
      this.log.debug("task scheduler tick disabled (taskTickMs <= 0)");
    }
  }

  /**
   * Catch-up sweep AFTER every module finished init (the runners' registries are
   * rebuilt from disk by then): write any missed outcomes, then re-arm the queues —
   * a slot may have freed while the API was down, so drain every project's queue once.
   */
  onApplicationBootstrap(): void {
    // Recovery rewrites and re-dispatches shared task state — the primary's job only.
    if (!isPrimaryInstance()) return;
    void this.sweepOutcomes()
      .then(() => this.holdSurvivorSlots())
      .then(() => this.markRecovered())
      .then(() => this.drainQueues())
      .then(() => this.recoverPending());
  }

  /** Resolves once boot recovery has re-taken the surviving runs' slots (primary only). */
  whenRecovered(): Promise<void> {
    return this.recovered;
  }

  /**
   * Re-drive any task left `pending` by a restart. A `pending` task's dispatch runs in
   * the background ({@link dispatchPending}); if the API died inside that seconds-long
   * window the task is stranded on disk — never dispatched, never failed. Like the
   * queued-drain and the scheduled-tick recover their own waiting states, this re-runs
   * the classify+spawn so the work still executes (Law 5: a described task is never
   * silently dropped). The title is already persisted, so it dispatches as-is (no
   * re-titling); a pre-chosen `target` (a loop) rides along exactly as on create.
   */
  private async recoverPending(): Promise<void> {
    const tasks = await this.storage.list().catch((): ScheduledTask[] => []);
    const machine = await this.machineConfig?.read();
    for (const task of tasks) {
      if (task.status !== "pending") continue;
      const project = task.projectId
        ? await this.projects.get(task.projectId).catch((): Project | null => null)
        : null;
      // Another machine's company: leave it pending for the machine that owns it.
      if (!isCompanyArmed(project?.companyId, machine)) continue;
      this.log.info("recovering pending task stranded by restart", { id: task.id });
      void this.dispatchPending(task, project, task.target, false);
    }
  }

  onModuleDestroy(): void {
    this.stopTimer();
    for (const unsubscribe of this.unsubscribes) unsubscribe();
  }

  /**
   * Create a task. A future `scheduledAt` parks it (→ `scheduled`); otherwise it is
   * attributed, budget/concurrency-guarded and dispatched now. Over a cap the task is
   * persisted `held` (behind an approval); at capacity it is persisted `queued`; both
   * surface to the client as a parked task (`outcome: "scheduled"`). Throws
   * {@link EmptyCatalogError} when an immediate dispatch has nothing to route to.
   */
  /**
   * @param trustedProjectId set ONLY by server-side callers (the channel triage flow,
   * which already matched the engagement over sanitized text). It bypasses the
   * matcher; the public contract never accepts it from a client (Law 4 — attribution
   * is server-derived, never client-asserted). `null` = explicitly NO project: the text
   * matcher is skipped too (a project-less goal instance, whose planner text may quote
   * untrusted facts, must not pick a project by naming one).
   */
  async createTask(
    input: ServerCreateTaskInput,
    now: number = Date.now(),
    trustedProjectId?: string | null,
    /**
     * Phase 10: a pre-chosen target that bypasses classification (e.g. a loop/agent/workflow
     * target; legacy approved proposed-tasks carried one too). The immediate
     * dispatch path routes straight to it; absent → classify as before.
     */
    explicitTarget?: TaskTarget,
    /**
     * When set (the interactive New Task dialog path), the heavy dispatch — Haiku
     * titling, classification and the run spawn — is deferred to the BACKGROUND: the
     * task is persisted `pending` and returned immediately so the dialog can redirect
     * to its run without waiting on the spawn. Synchronous server callers (chat,
     * channel triage) leave it `false`, keeping their existing
     * fail-fast (`EmptyCatalogError`/`runRef`) semantics intact.
     */
    background = false,
  ): Promise<CreateTaskResult> {
    if (!input.source) throw new Error("createTask: the creator must stamp a task source (O-18)");
    const projectTodoStamp = await this.stampProjectTodo(input.projectTodo);
    const result = await this.createTaskInner(
      // Always overwritten: the stamp is the server's word, never the caller's.
      { ...input, projectTodoStamp },
      now,
      trustedProjectId,
      explicitTarget,
      background,
    );
    // The task exists — whatever state it started in (queued, running, scheduled, held
    // for approval) — so the TODO note it came from is handled. Never fails the create.
    if (input.todoId) await this.markTodoNoteHandled(input.todoId, result.task.id);
    return result;
  }

  /** The TODO line as it reads now, or nothing when it is not open. Never fails the create. */
  private async stampProjectTodo(
    ref: CreateTaskInput["projectTodo"],
  ): Promise<ScheduledTask["projectTodo"]> {
    if (!ref) return undefined;
    const line = await this.projectTodo?.findOpen(ref.projectId, ref.number).catch(() => null);
    if (!line) {
      this.log.warn(
        `TODO line ${ref.projectId}#${ref.number} is not open; the task carries no link`,
      );
      return undefined;
    }
    return { ...ref, text: line.text };
  }

  /** Leave the task's trace on the TODO note it came from; a missing note is fine. */
  private async markTodoNoteHandled(todoId: string, taskId: string): Promise<void> {
    try {
      await this.todoStore?.markHandled(todoId, taskId);
    } catch (error) {
      this.log.warn(
        `Could not mark TODO note ${todoId} handled after creating its task: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async createTaskInner(
    input: ServerCreateTaskInput,
    now: number,
    trustedProjectId: string | null | undefined,
    explicitTarget: TaskTarget | undefined,
    background: boolean,
  ): Promise<CreateTaskResult> {
    // A task with no operator-given name gets one derived from its description (Haiku,
    // with a deterministic fallback) so the feed never shows an untitled task. The
    // background path can't block the submit on a 15s namer — it takes the instant
    // fallback now and refines via Haiku off the response path (see `refineTitle`).
    const titleAuto = !input.title?.trim();
    input = background ? this.withFallbackTitle(input) : await this.ensureTitle(input);
    // Task 6: resolve the referenced attachment set ONCE, up front — both the
    // scheduled path (`storage.create`) and the immediate path (`attemptCreate`)
    // persist the resolved metadata (not just the id), so a restart or a UI read
    // never has to re-list the set.
    const attachments: Attachment[] = input.attachmentSetId
      ? await this.attachmentStorage.list(input.attachmentSetId)
      : [];
    const resolvedInput: CreateTaskInputResolved = { ...input, attachments };
    // Phase 11: the unified composer carries a pre-chosen target on the wire (a
    // scheduled loop's loop). A server-side `explicitTarget` arg (legacy proposed-task
    // resume, read-compat only) still wins when both are present.
    const rawTarget = explicitTarget ?? input.target;
    // Phase 91: an explicit department target is resolved to a concrete workflow
    // target HERE — before either persistence path below (scheduled or immediate)
    // — so a 0-owned rejection is a clean validation error, never a task record
    // that later fails on dispatch. See `resolveDepartmentTarget`.
    // `routingText` when the caller supplied one: stage 2 runs HERE, so it must read the
    // same footer-free text stage 1 was given, or the framing the roadmap gate appends
    // for the actor lands right back in the ranker's haystack (see
    // `CreateTaskInput.routingText`).
    const target =
      rawTarget?.kind === "department"
        ? await this.resolveDepartmentTarget(
            rawTarget,
            input.routingText ?? input.text,
            input.paths ?? [],
            input.output,
          )
        : rawTarget;
    // O-18 — every creator stamps its own source; a task that says nothing about where it
    // came from is a bug in its creator, refused before anything is stored or started.
    // todo-11 — automation-fired runs never count toward the run-slot cap (global or
    // per-project): they run as `immediate`. Budget, limits and gates still apply. Goal-started
    // tasks are NOT immediate: they take a slot like operator tasks and queue when the cap is full.
    if (resolvedInput.source === "automation") {
      resolvedInput.immediate = true;
    }
    // Only the interactive dialog/composer path (`background`) is the operator's own
    // hand-made task; server flows (inbox, autonomy, roadmap, retries) pass `false`.
    const manual =
      background && (resolvedInput.source === "operator" || resolvedInput.source === "department");
    const project = trustedProjectId
      ? await this.projects.get(trustedProjectId).catch((): Project | null => null)
      : trustedProjectId === null
        ? null
        : matchProject(await this.projects.list().catch((): Project[] => []), {
            text: input.text,
            paths: input.paths,
          });

    if (input.scheduledAt != null && input.scheduledAt > now) {
      const task = await this.storage.create(
        { ...resolvedInput, scheduledAt: input.scheduledAt },
        new Date(now).toISOString(),
        project?.id,
      );
      this.log.info("task scheduled", {
        id: task.id,
        scheduledAt: task.scheduledAt,
        projectId: project?.id,
      });
      void this.activity.record({
        kind: "task-created",
        summary: `task scheduled${task.title ? `: ${task.title}` : ""}`,
        refs: {
          taskId: task.id,
          status: "scheduled",
          ...(project ? { projectId: project.id } : {}),
          ...(manual ? { manual } : {}),
        },
      });
      if (background && titleAuto) this.refineTitle(task.id, input.text);
      return { outcome: "scheduled", task };
    }

    // Generate the id BEFORE dispatch so the run is born linked to its task.
    const taskId = this.storage.newId();
    void this.activity.record({
      kind: "task-created",
      summary: `task created${input.title ? `: ${input.title}` : ""}`,
      refs: {
        taskId,
        ...(project ? { projectId: project.id } : {}),
        ...(manual ? { manual } : {}),
      },
    });
    return this.attemptCreate(taskId, resolvedInput, project, now, target, background, titleAuto);
  }

  /**
   * Phase 91 / F2a / F2b — resolve a department target to a concrete workflow or
   * agent target (the design doc's 0/1/N-owned-unit rule, widened in F2b from
   * workflows-only to workflows + owned active agents):
   *  - **0 owned** → `null` — no capability to delegate to.
   *  - **1 owned** → dispatches straight to it; the classifier is never called.
   *  - **2+ owned** → `TaskClassifierService.classifyWithinDepartment`, restricted
   *    to just the department's own roster (never the full catalog, never a
   *    fallback to the orchestrator here — the operator, or the switchboard's
   *    stage-1 verdict, already named the department; `classifyWithinDepartment`'s
   *    own `department.fallback` policy decides what "not confident" resolves to).
   *
   * The resolved target IS the run's "via <department>" attribution: any
   * consumer can already read `Workflow.department`/`Agent.department`
   * (Phase 81 / F1a) off the dispatched id, so this adds no new run-level field.
   *
   * Two callers choose differently on `null` — see {@link resolveDepartmentTarget}
   * (the explicit `@mention` path, throws) and {@link dispatch} (the undirected
   * switchboard path, falls back to {@link ORCHESTRATOR_TARGET}).
   */
  /**
   * The outcome of resolving a department verdict to the unit that actually runs:
   * the `target`, plus the stage-2 rationale for the persisted trace.
   *
   * `stage2` is absent only when the classifier returned nothing usable and the
   * fallback unit was taken — there is no verdict to describe in that case. The
   * pairing exists because the previous shape returned the target alone, so the
   * decision that picks the running unit left no record at all.
   */
  private async resolveDepartmentTargetOrNull(
    target: Extract<TaskTarget, { kind: "department" }>,
    text: string,
    paths: string[],
    /**
     * The task's required sink, when it has one. A `pr` sink makes this resolution a
     * SIZING choice over the department's PR-capable workflows instead of a free pick
     * over its whole roster — mirroring `TaskClassifierService.constrainByOutput`, so
     * a direct dispatch and the scoped classifier agree on what is even eligible.
     * Without it a roadmap item that must open a PR could resolve to an agent that
     * cannot open one.
     */
    output?: TaskOutput,
  ): Promise<DepartmentResolution | null> {
    const [allWorkflows, allAgents] = await Promise.all([
      this.workflowsStore.list().catch((): Workflow[] => []),
      this.agentsStore.listActive().catch((): Agent[] => []),
    ]);
    const ownedWorkflows = allWorkflows.filter((p) => p.department === target.id);
    const ownedAgents = allAgents.filter((a) => a.departments?.includes(target.id));
    const totalOwned = ownedWorkflows.length + ownedAgents.length;
    if (totalOwned === 0) return null;
    // Same rule, same reason as the classifier's own filter: a task that must end in a
    // PR is eligible only for workflows that DECLARE a `pr` sink — never a lone agent.
    // Falls back to the full roster (and warns) when the department owns no such
    // workflow, because "route it somewhere and let the run fail" is strictly worse
    // than routing it the old way and saying so.
    const prCapable = ownedWorkflows.filter((p) => p.outputs.some((o) => o.type === "pr"));
    const prConstrained = output?.type === "pr" && prCapable.length > 0;
    if (output?.type === "pr" && prCapable.length === 0) {
      this.log.warn("task requires a PR but the department owns no PR-capable workflow", {
        department: target.id,
        ownedUnits: totalOwned,
      });
    }
    const eligibleWorkflows = prConstrained ? prCapable : ownedWorkflows;
    const eligibleCount = prConstrained ? prCapable.length : totalOwned;
    // Cheapest WORKFLOW first, else the sole agent — deliberately the same rule as
    // `TaskClassifierService.cheapestWorkflow`, so a direct dispatch agrees with
    // what the scoped classifier would have chosen as its `"primary"` fallback.
    //
    // NS2 F9 note: this used to be plain `ownedWorkflows[0]` and a comment claiming
    // it mirrored `departmentCandidates`' workflows-first ordering. F9 reversed that
    // ordering (agents first, then workflows by rung) AND moved the fallback off
    // list order onto the ladder, which left this reading FILE order — so a
    // department whose directory happens to list a `deep` workflow before its
    // `light` one would dispatch the expensive rung here while the classifier
    // picked the cheap one. Sorting by the ladder restores the agreement the
    // comment only claimed.
    const cheapestWorkflow = [...eligibleWorkflows].sort(
      (a, b) =>
        WORKFLOW_COMPLEXITY_ORDER.indexOf(a.complexity) -
        WORKFLOW_COMPLEXITY_ORDER.indexOf(b.complexity),
    )[0];
    const primary = cheapestWorkflow
      ? workflowTaskTarget(cheapestWorkflow)
      : agentTaskTarget(ownedAgents[0]!);
    // One eligible unit → it IS the answer; classifying a single-entry catalog would
    // spend a round-trip to be told what the constraint already decided.
    if (eligibleCount === 1) {
      this.log.info("stage-2 resolved without classifying — one eligible unit", {
        department: target.id,
        target: `${primary.kind}:${taskTargetId(primary)}`,
        ...(prConstrained ? { constrainedBy: "pr-output" } : {}),
      });
      return {
        target: primary,
        stage2: {
          target: primary,
          // Not a judgment: the constraint (or the roster) left one option, so calling
          // this a high-confidence "decision" would overstate what happened.
          confidence: 1,
          reason: prConstrained
            ? "Only one owned unit can deliver a PR — no ranking was needed."
            : "The department owns a single dispatchable unit — no ranking was needed.",
          rankedCandidates: 1,
          ...(prConstrained ? { constrainedBy: "pr-output" as const } : {}),
        },
      };
    }
    const routing = await this.classifier.classifyWithinDepartment(
      { text, paths, ...(output ? { output } : {}) },
      target.id,
    );
    // Stage 2 is the decision that picks the thing that actually RUNS, and its
    // rationale used to be dropped here (`routing?.target ?? primary`) — which is why
    // diagnosing a misroute meant reverse-engineering the confidence curve by hand
    // instead of reading a record. Logged with the leg that produced it, so a silent
    // degradation to the keyword scorer is visible rather than indistinguishable from
    // a real decision.
    if (routing) {
      this.log.info("stage-2 verdict", {
        department: target.id,
        target: `${routing.target.kind}:${"id" in routing.target ? routing.target.id : "-"}`,
        confidence: routing.confidence,
        reason: routing.reason,
        leg: routing.leg ?? "unknown",
        rankedCandidates: routing.candidates.length,
        ...(prConstrained ? { constrainedBy: "pr-output" } : {}),
      });
    }
    // Defensive only: `classifyWithinDepartment` returns null solely for an empty
    // candidate set, which `eligibleCount > 1` already rules out.
    if (!routing) return { target: primary };
    return {
      target: routing.target,
      stage2: {
        target: routing.target,
        confidence: routing.confidence,
        reason: routing.reason,
        rankedCandidates: routing.candidates.length,
        ...(routing.leg ? { leg: routing.leg } : {}),
        ...(prConstrained ? { constrainedBy: "pr-output" as const } : {}),
      },
    };
  }

  /**
   * The EXPLICIT-target wrapper around {@link resolveDepartmentTargetOrNull}:
   * called once, up front, by {@link createTask} before any persistence, for an
   * `@`-mentioned department target. A mandate without capability shouldn't
   * pretend to execute (deliberate v1 floor) — 0 owned workflows rejects
   * immediately with {@link DepartmentEmptyRosterError}, a clear Czech validation
   * message, rather than silently falling back to the orchestrator.
   */
  private async resolveDepartmentTarget(
    target: Extract<TaskTarget, { kind: "department" }>,
    text: string,
    paths: string[],
    output?: TaskOutput,
  ): Promise<TaskTarget> {
    const resolved = await this.resolveDepartmentTargetOrNull(target, text, paths, output);
    if (!resolved) throw new DepartmentEmptyRosterError(target.name || target.id);
    return resolved.target;
  }

  /**
   * Resolve a task's title: keep an operator-given one; otherwise derive it from the
   * description via the Haiku namer, falling back to a deterministic slice when the
   * namer is unavailable or rejects (it never blocks task creation).
   */
  private async ensureTitle(input: ServerCreateTaskInput): Promise<ServerCreateTaskInput> {
    if (input.title?.trim()) return input;
    const derived =
      (await this.namer.name(input.text).catch(() => null)) ?? deriveTitleFallback(input.text);
    return { ...input, title: derived };
  }

  /**
   * Give a title-less input an INSTANT deterministic title — the background path's
   * stand-in until {@link refineTitle} swaps in the Haiku name. A provided title is
   * kept untouched.
   */
  private withFallbackTitle(input: ServerCreateTaskInput): ServerCreateTaskInput {
    if (input.title?.trim()) return input;
    return { ...input, title: deriveTitleFallback(input.text) };
  }

  /**
   * Refine a background task's fallback title via the Haiku namer, off the response
   * path, patching the record when the namer returns one. Never throws — a namer miss
   * (or the `VITEST` guard) leaves the deterministic fallback title in place.
   */
  private refineTitle(taskId: string, text: string): void {
    void (async () => {
      const derived = await this.namer.name(text).catch(() => null);
      if (derived) await this.storage.setTitle(taskId, derived).catch(() => {});
    })();
  }

  /** Cancel a still-waiting task. A held task's approval is rejected (single source of truth). */
  async cancel(id: string): Promise<ScheduledTask> {
    const task = await this.storage.get(id);
    if (task.status === "held" && task.approvalId) {
      // Route through approvals.reject → the kind-"task" runner cancels the task.
      await this.approvals.reject(task.approvalId).catch(() => {});
      return this.storage.get(id);
    }
    // Under the project-capacity lock so it serializes with a dispatch in flight.
    return this.withCapacityLock(task.projectId, () => this.storage.cancel(id));
  }

  /**
   * Whether a persisted task fired by this automation was created at/after `sinceIso` —
   * i.e. a dispatch already happened (used to avoid re-running a fire cut off after
   * `createTask` returned).
   */
  async hasTaskForAutomation(automationId: string, sinceIso: string): Promise<boolean> {
    const since = Date.parse(sinceIso);
    const tasks = await this.storage.list();
    return tasks.some((t) => t.automationId === automationId && Date.parse(t.createdAt) >= since);
  }

  /** Fire every scheduled task whose time has come; returns the fired ids. */
  async tick(now: Date = new Date()): Promise<string[]> {
    const fired: string[] = [];
    for (const task of await this.storage.list()) {
      if (task.status !== "scheduled") continue;
      if (task.scheduledAt > now.getTime()) continue;
      // Each fired task gets its own trace scope (no request to inherit one), so the
      // run it dispatches links back to this tick.
      await this.trace.run({ traceId: randomUUID() }, async () => {
        try {
          const project = task.projectId
            ? await this.projects.get(task.projectId).catch((): Project | null => null)
            : null;
          // Finding #1 (Task 3c fix): this call was bare — a scheduled task firing on
          // the heartbeat concurrently with a create/drain/release for the same
          // project raced the same check→record window findings #8/#9 are about. Same
          // lock, same fix — matches the `drainQueues` wrap shape.
          const result = await this.withCapacityLock(task.projectId, async () => {
            // A cancel may land between the list() snapshot and this lock.
            const current = await this.storage.get(task.id).catch(() => null);
            if (current?.status !== "scheduled") return null;
            return this.attemptDispatch(current, project, now, { skipBudget: false });
          });
          if (result === "dispatched") fired.push(task.id);
        } catch (err) {
          // M8: a THROWN dispatch error is transient (infra) — retry it with backoff
          // up to the cap, then dead-letter + notify. (A deterministic "no agents"
          // failure returns "failed" from attemptDispatch and never reaches here, so
          // it stays terminal — the right transient/permanent split, for free.)
          const message = err instanceof Error ? err.message : String(err);
          const attempt = (task.attempts ?? 0) + 1;
          if (attempt >= MAX_DISPATCH_ATTEMPTS) {
            await this.storage.markDeadLettered(task.id, message);
            void this.activity.record({
              kind: "task-dead-lettered",
              summary: `task "${(task.title ?? task.text).slice(0, 80)}" dead-lettered after ${attempt} attempts: ${message}`,
              refs: { taskId: task.id, status: "dead-letter" },
            });
            this.log.error("scheduled task dead-lettered", {
              id: task.id,
              attempts: attempt,
              error: message,
            });
          } else {
            const nextAt = now.getTime() + DISPATCH_BACKOFF_MS * 2 ** (attempt - 1);
            await this.storage.markRetry(task.id, nextAt, message);
            this.log.warn("scheduled task dispatch failed — retrying", {
              id: task.id,
              attempt,
              nextAt,
              error: message,
            });
          }
        }
      });
    }
    void this.sweepOrphanAttachmentSets(now.getTime());
    // Safety net: a missed release event
    // never strands a queued task for longer than one heartbeat.
    this.requestDrain();
    return fired;
  }

  /**
   * Task 9: best-effort cleanup of attachment-set dirs no persisted task references,
   * once they're past the TTL. Never throws — every I/O step is guarded — so it's safe
   * to fire-and-forget from {@link tick}. Returns the count removed (tests only).
   *
   * Phase 116b: also asks every registered {@link AttachmentSetRefProvider} — a
   * `task`-target automation references a set without ever persisting a
   * `ScheduledTask` until it fires, so its set would otherwise age out between cron
   * runs. A provider that throws is skipped (best-effort, never blocks the sweep).
   */
  async sweepOrphanAttachmentSets(now: number): Promise<number> {
    const tasks = await this.storage.list().catch(() => []);
    const referenced = new Set(
      tasks.map((t) => t.attachmentSetId).filter((id): id is string => Boolean(id)),
    );
    for (const provider of this.attachmentRefProviders) {
      const ids = await provider.referencedSetIds().catch(() => []);
      for (const id of ids) referenced.add(id);
    }
    const sets = await this.attachmentStorage.listSetIds().catch(() => []);
    let removed = 0;
    for (const s of sets) {
      if (referenced.has(s.id)) continue;
      if (now - s.mtimeMs < ATTACHMENT_TTL_MS) continue;
      await this.attachmentStorage
        .remove(s.id)
        .then(() => {
          removed += 1;
        })
        .catch(() => {});
    }
    return removed;
  }

  /**
   * Run `fn` exclusively for `projectId` (finding #9 — the budget check→record race:
   * `budget.check` → the real `dispatch` → `recordLedger`, unserialized, let two
   * concurrent creates for the same project both pass the gate and both dispatch,
   * over-recording the ledger past its cap — a Law-3 violation).
   * `project-capacity:${projectId}` is disjoint from the `task:${id}` outcome-writer
   * lock and the global `scheduler:drain` sweep lock. An unattributed dispatch has no
   * project budget, so it runs unlocked. Run slots need
   * no lock here: they are granted synchronously in-process, never check-then-act.
   *
   * Every real spend path for a project is guarded by this SAME key (Task 3c fix —
   * the set is now complete):
   *  - `attemptCreate`'s synchronous branch ({@link attemptCreateSync}) — one
   *    acquisition covers guard+dispatch+record.
   *  - `attemptCreate`'s background branch — the create-time gate
   *    ({@link guardCapacity}) is its own (fast) acquisition; the real dispatch is
   *    {@link dispatchPending}'s self-wrap (below), a second, fresh acquisition.
   *  - `tick` — each fired scheduled task's {@link attemptDispatch} call.
   *  - `drainQueues` — each queued task's {@link attemptDispatch} call, nested inside
   *    the global `scheduler:drain` sweep lock (different key, ordinary nesting).
   *  - `releaseHeld` — the operator-triggered release's {@link attemptDispatch} call.
   *  - `recoverPending` (the boot-recovery sweep) — covered "for free" via
   *    {@link dispatchPending}'s self-wrap; every `void this.dispatchPending(...)`
   *    call site (there are exactly two: `attemptCreate`'s background branch and
   *    `recoverPending`) is a fresh acquisition per the file-lock.ts CONTRACT — never
   *    called from inside an already-held section for the same key.
   */
  private withCapacityLock<T>(projectId: string | undefined, fn: () => Promise<T>): Promise<T> {
    return projectId ? withPathLock(`project-capacity:${projectId}`, fn) : fn();
  }

  /**
   * The shared budget guard: over budget → hold behind approval (persisted, surfaced
   * as `outcome: "scheduled"`). Returns
   * `{ ok: true }` to let the caller proceed to an actual dispatch. Callers run this
   * INSIDE {@link withCapacityLock} — see {@link attemptCreate}.
   */
  private async guardCapacity(
    taskId: string,
    input: CreateTaskInputResolved,
    project: Project | null,
    projectId: string | undefined,
    now: number,
    target?: TaskTarget,
  ): Promise<{ ok: true } | { ok: false; result: CreateTaskResult }> {
    const check = await this.budget.check(projectId, new Date(now), {
      offClaude: await this.offClaude(target, engineOverrideOf(input)),
    });
    if (!check.ok) {
      const task = await this.storage.createHeld(taskId, input, projectId, check.detail, now);
      const held = await this.holdForApproval(task, project, check.detail, check.metrics);
      return { ok: false, result: { outcome: "scheduled", task: held } };
    }
    return { ok: true };
  }

  /**
   * The immediate-create guard: attribute, budget-check, then either hold, queue, or
   * dispatch — returning the client-facing {@link CreateTaskResult}. A held/queued
   * task surfaces as `outcome: "scheduled"` (a parked task the feed renders by status).
   *
   * Finding #9 (Critical, budget check→record race): the synchronous branch runs its ENTIRE guard+dispatch as one normal
   * `await`ed call under `project-capacity:${projectId}` ({@link attemptCreateSync}) —
   * simple, since this branch already blocks the HTTP response on the dispatch, so
   * serializing it fully against siblings adds no NEW latency cost.
   *
   * The background branch (the interactive New Task dialog path — "the gap that
   * matters", per the audit) can't do the same: the create-time gate must stay FAST
   * (a sibling create's own gate check must not block behind THIS task's real
   * dispatch — the classify+Haiku+spawn chain the whole `background` path exists to
   * get off the response path). So the gate and the real dispatch run as TWO
   * separate `project-capacity` acquisitions:
   *  1. The gate ({@link guardCapacity}) — held still returns fast, exactly as
   *     before. A pass persists the task `pending` and returns immediately.
   *  2. `dispatchPending`, kicked off as a bare `void this.dispatchPending(...)` from
   *     THIS (unlocked) continuation. {@link dispatchPending} SELF-WRAPS its own
   *     critical section in `project-capacity` — a genuinely fresh acquisition, per
   *     the file-lock.ts CONTRACT (a call made from INSIDE an already-held section
   *     would capture the ambient held-set and, once it tried to acquire the SAME key
   *     after that holder released, would see it as still held and run inline,
   *     unprotected — silently breaking mutual exclusion). This shape (rather than
   *     wrapping the call HERE) also lets `dispatchPending` title the task — a
   *     documented ≤15s Haiku call — BEFORE taking the lock (Task 3c fix, finding #3):
   *     titling is capacity-independent, so holding the concurrency slot across that
   *     network call would serialize concurrent same-project titling for nothing.
   *     `recoverPending`'s own `void this.dispatchPending(...)` (the boot-recovery
   *     path) rides the exact same self-wrap "for free" (Task 3c fix, finding #2).
   *
   * Between (1) and (2) a sibling create can race in and ALSO pass its own gate
   * check (neither has dispatched yet, so `budget.check` still reads "under cap").
   * `dispatchPending` closes this gap itself: it re-verifies the budget
   * ({@link guardExisting}) immediately before the real dispatch, now properly
   * serialized (same lock, FIFO) against every other real dispatch for the project —
   * a task that loses this recheck flips `pending → held` instead of also
   * dispatching. A dispatch that finds no free run slot flips it
   * `pending → queued`.
   */
  private async attemptCreate(
    taskId: string,
    input: CreateTaskInputResolved,
    project: Project | null,
    now: number,
    explicitTarget?: TaskTarget,
    /** Defer the classify+spawn to {@link dispatchPending} (the interactive path). */
    background = false,
    /** The title was auto-derived (refine it via Haiku off the response path). */
    titleAuto = false,
  ): Promise<CreateTaskResult> {
    const projectId = project?.id;
    // Phase 9: the limit guard runs FIRST (decision 4) — an exhausted usage window
    // means nothing can run, so deferring to the window reset is the right shape
    // (not holding for approval or queueing). Fail-open: a stale/headroom reading
    // falls through to the budget + concurrency guards exactly as before. Not part
    // of the capacity/budget race (a limit deferral never dispatches), so it stays
    // outside `project-capacity`.
    const deferral = await this.limitDeferral(now, explicitTarget, engineOverrideOf(input));
    if (deferral) {
      const task = await this.storage.createDeferredLimit(
        taskId,
        input,
        projectId,
        deferral.resumeAt,
        now,
      );
      this.recordDeferredLimit(task);
      if (background && titleAuto) this.refineTitle(task.id, input.text);
      return { outcome: "scheduled", task };
    }

    if (!background) {
      return this.withCapacityLock(projectId, () =>
        this.attemptCreateSync(taskId, input, project, projectId, now, explicitTarget),
      );
    }

    const gate = await this.withCapacityLock(projectId, () =>
      this.guardCapacity(taskId, input, project, projectId, now, explicitTarget),
    );
    if (!gate.ok) {
      if (titleAuto) this.refineTitle(gate.result.task.id, input.text);
      return gate.result;
    }
    // The interactive path returns here without blocking on the spawn: persist the
    // task `pending` and run classify+spawn in the background (→ `dispatched`/`failed`/
    // `held`/`queued` — see the CONTRACT note above for why this is a FRESH lock call).
    const task = await this.storage.createPending(taskId, input, projectId, now, explicitTarget);
    // NOT wrapped here — `dispatchPending` self-wraps its own critical section (see
    // this method's doc comment, and `dispatchPending`'s own). This is still a FRESH
    // acquisition per the file-lock.ts CONTRACT: the gate's lock (above) has already
    // resolved and released by the time this line runs.
    void this.dispatchPending(task, project, explicitTarget, titleAuto);
    return { outcome: "pending", task };
  }

  /** The synchronous-branch body of {@link attemptCreate}, run inside `project-capacity`. */
  private async attemptCreateSync(
    taskId: string,
    input: CreateTaskInputResolved,
    project: Project | null,
    projectId: string | undefined,
    now: number,
    explicitTarget: TaskTarget | undefined,
  ): Promise<CreateTaskResult> {
    const gate = await this.guardCapacity(taskId, input, project, projectId, now, explicitTarget);
    if (!gate.ok) return gate.result;
    const dispatched = await this.dispatch(
      input.text,
      input.paths ?? [],
      input.title ?? "",
      taskId,
      projectId,
      explicitTarget,
      input.output,
      input.attachmentSetId,
      input.attachments,
      input.toolGrants,
      undefined,
      input.immediate,
      input.baseBranch,
      engineOverrideOf(input),
      input.fromRunRef,
    );
    if (!dispatched) throw new EmptyCatalogError();
    if (isQueued(dispatched)) {
      const task = await this.storage.createQueued(taskId, input, projectId, now, dispatched);
      this.recordQueued(task, project);
      return { outcome: "scheduled", task };
    }
    const task = await this.persistDispatched(taskId, input, dispatched, projectId, now);
    void this.reconcileOutcome(task);
    return { outcome: "dispatched", runRef: dispatched.runRef, target: dispatched.target, task };
  }

  /**
   * The background dispatch behind a `pending` task — the interactive create path
   * (a fresh lock acquisition, per {@link attemptCreate}'s doc comment) AND the boot
   * recovery path ({@link recoverPending}, also a fresh, unlocked call site). In its
   * own trace scope: refine the fallback title (Haiku, off the response path) so the
   * run and task record share it, then classify + spawn exactly like the synchronous
   * path. Success flips the task `pending → dispatched`; an empty catalog or any
   * thrown error flips it `pending → failed` with a visible reason and a
   * `task-outcome` activity — a described task never silently no-ops (Law 5).
   *
   * Task 3c fix (findings #2/#3): SELF-WRAPS the critical section
   * (`guardExisting → dispatch → recordLedger/markDispatched`) in
   * `project-capacity:${projectId}` rather than relying on the caller to wrap the
   * whole call — this covers `recoverPending`'s unguarded loop "for free" (finding
   * #2) AND lets titling (`namer.name`, a documented ≤15s LLM call) run BEFORE the
   * lock is taken (finding #3): titling is capacity-independent, so holding the
   * concurrency slot across that network call would only serialize concurrent
   * same-project titling for no reason — exactly the latency regression the
   * `background` design exists to avoid.
   */
  private dispatchPending(
    task: ScheduledTask,
    project: Project | null,
    explicitTarget: TaskTarget | undefined,
    titleAuto: boolean,
  ): Promise<void> {
    return this.trace.run({ traceId: randomUUID() }, async () => {
      const projectId = project?.id;
      try {
        // Titling is capacity-independent — do it BEFORE taking the lock (finding #3).
        let title = task.title;
        if (titleAuto) {
          const derived = await this.namer.name(task.text).catch(() => null);
          if (derived) {
            title = derived;
            await this.storage.setTitle(task.id, derived).catch(() => {});
          }
        }
        await this.withCapacityLock(task.projectId, async () => {
          // Findings #8/#9: re-verify budget + capacity HERE, immediately before the
          // real dispatch — see attemptCreate's doc comment for why this recheck
          // (rather than just serializing) is what actually closes the gap. A
          // sibling create that raced past the create-time gate but loses this
          // recheck flips `pending → held/queued` instead of also dispatching.
          const guard = await this.guardExisting(task, project, new Date(), false);
          if (guard !== "ok") return;
          const dispatched = await this.dispatch(
            task.text,
            task.paths,
            title,
            task.id,
            projectId,
            explicitTarget,
            task.output,
            task.attachmentSetId,
            task.attachments,
            task.toolGrants,
            undefined,
            task.immediate,
            task.baseBranch,
            engineOverrideOf(task),
            task.fromRunRef,
          );
          if (!dispatched) {
            await this.failPending(
              task.id,
              projectId,
              "No agents or workflows available to route to",
            );
            return;
          }
          if (isQueued(dispatched)) {
            this.recordQueued(await this.storage.markQueued(task.id, dispatched), project);
            return;
          }
          await this.recordLedger(task.id, projectId, dispatched);
          const department = await this.ownerDepartmentOf(dispatched);
          const updated = await this.storage.markDispatched(
            task.id,
            dispatched.runRef,
            dispatched.target,
            dispatched.classification,
            department,
          );
          await this.recordDispatchedActivity(task.id, projectId, dispatched);
          this.log.info("task dispatched (background)", {
            id: task.id,
            runRef: dispatched.runRef,
            projectId,
          });
          void this.reconcileOutcome(updated);
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await this.failPending(task.id, projectId, message);
        this.log.error("background task dispatch failed", { id: task.id, error: message });
      }
    });
  }

  /** Flip a pending task to `failed` with a visible reason + activity (never silent). */
  private async failPending(
    taskId: string,
    projectId: string | undefined,
    reason: string,
  ): Promise<void> {
    await this.storage.markFailed(taskId, reason).catch(() => {});
    void this.activity.record({
      kind: "task-outcome",
      summary: `task dispatch failed: ${reason}`,
      refs: { taskId, status: "error", ...(projectId ? { projectId } : {}) },
    });
  }

  /**
   * Budget guard for an ALREADY-PERSISTED task — marks it held IN PLACE
   * (`storage.markHeld`) rather than creating a new held record ({@link guardCapacity} does that, for a task not yet persisted). Shared by
   * {@link attemptDispatch} (the tick/drain/release paths) and `dispatchPending`'s
   * pre-dispatch recheck (findings #8/#9 — see {@link attemptCreate}'s doc comment).
   */
  private async guardExisting(
    task: ScheduledTask,
    project: Project | null,
    at: Date,
    skipBudget: boolean,
  ): Promise<"ok" | "held"> {
    if (!skipBudget) {
      const check = await this.budget.check(task.projectId, at, {
        offClaude: await this.offClaude(task.target, engineOverrideOf(task)),
      });
      if (!check.ok) {
        await this.storage.markHeld(task.id, check.detail);
        await this.holdForApproval(task, project, check.detail, check.metrics);
        return "held";
      }
    }
    return "ok";
  }

  /**
   * The guard for an EXISTING task record (the tick fire path, the queue drain, and
   * the release path). Returns the resulting state. `skipBudget` is the release-once
   * bypass — an operator-approved overage skips the budget check but still waits
   * for a run slot. Records the budget ledger line on every actual dispatch.
   */
  private async attemptDispatch(
    task: ScheduledTask,
    project: Project | null,
    now: number | Date,
    opts: { skipBudget: boolean },
  ): Promise<"dispatched" | "queued" | "held" | "failed" | "deferred"> {
    const at = typeof now === "number" ? new Date(now) : now;
    // Phase 9: limit guard first — even an operator-approved overage (`skipBudget`)
    // can't run with the window exhausted, so re-defer to the reset. The existing
    // tick re-fires the now-`scheduled` task; still exhausted → re-defer again.
    const deferral = await this.limitDeferral(at.getTime(), task.target, engineOverrideOf(task));
    if (deferral) {
      const deferred = await this.storage.markDeferredLimit(task.id, deferral.resumeAt);
      this.recordDeferredLimit(deferred);
      return "deferred";
    }
    const guard = await this.guardExisting(task, project, at, opts.skipBudget);
    if (guard !== "ok") return guard;
    // Phase 10: a task that already carries a target (e.g. a loop, never classifiable,
    // or a task queued for a run slot after its classification) re-dispatches to it;
    // otherwise classify as before.
    const dispatched =
      (task.continueRun && (await this.dispatchContinue(task, task.continueRun))) ||
      (await this.dispatch(
        continuedText(task),
        task.paths,
        task.title,
        task.id,
        task.projectId,
        task.target,
        task.output,
        task.attachmentSetId,
        task.attachments,
        task.toolGrants,
        task.classification,
        task.immediate,
        task.baseBranch,
        engineOverrideOf(task),
        task.fromRunRef,
      ));
    if (!dispatched) {
      await this.storage.markFailed(task.id, "No agents or workflows available to route to");
      this.log.warn("task failed: empty catalog", { id: task.id });
      return "failed";
    }
    if (isQueued(dispatched)) {
      this.recordQueued(await this.storage.markQueued(task.id, dispatched), project);
      return "queued";
    }
    await this.recordLedger(task.id, task.projectId, dispatched);
    const department = await this.ownerDepartmentOf(dispatched);
    const updated = await this.storage.markDispatched(
      task.id,
      dispatched.runRef,
      dispatched.target,
      dispatched.classification,
      department,
    );
    this.budgetApproved.delete(task.id);
    void this.reconcileOutcome(updated);
    await this.recordDispatchedActivity(task.id, task.projectId, dispatched);
    this.log.info("task dispatched", {
      id: task.id,
      runRef: dispatched.runRef,
      projectId: task.projectId,
    });
    return "dispatched";
  }

  /** Park a held task behind a `spend-past-cap` approval; returns the stamped task. */
  private async holdForApproval(
    task: ScheduledTask,
    project: Project | null,
    detail: string,
    /** Phase 12: the dollar facts on a cost-cap hold ({ costUsd, capUsd }); absent on a run-count hold. */
    metrics?: BudgetOverMetrics,
  ): Promise<ScheduledTask> {
    // Evaluate the floor so a `gate-decision` is recorded (the approval IS the gate).
    // Phase 12: a dollar-cap hold rides its costUsd/capUsd as metrics so a `threshold`
    // floor rule can read them (IntendedActionSchema.metrics already supported this).
    // Record-only (the approval below is raised whatever the decision). The place is the one every
    // gate caller uses (`actionAt`); bare unit tests without autonomy use the project's own.
    const at = this.autonomy
      ? await this.autonomy.actionAt(task.projectId, project)
      : actionPlace(project);
    this.gates.evaluate(await this.gates.floor(at), {
      action: SPEND_PAST_CAP,
      ...(metrics ? { metrics } : {}),
    });
    const approval = await this.approvals.requestApproval({
      runId: task.id,
      kind: "task",
      skill: project?.name ?? "global",
      action: SPEND_PAST_CAP,
      detail,
      risk: "medium",
    });
    const stamped = await this.storage.setApproval(task.id, approval.id);
    void this.activity.record({
      kind: "task-held",
      summary: `task held — ${detail}`,
      refs: {
        taskId: task.id,
        approvalId: approval.id,
        ...(task.projectId ? { projectId: task.projectId } : {}),
      },
    });
    this.log.info("task held over budget", { id: task.id, approvalId: approval.id, detail });
    return stamped;
  }

  /** The kind-"task" approval resume: dispatch a held task once, past the cap. */
  private async releaseHeld(taskId: string): Promise<void> {
    let task: ScheduledTask;
    try {
      task = await this.storage.get(taskId);
    } catch {
      this.log.warn("release skipped: task gone", { taskId });
      return;
    }
    if (task.status !== "held") {
      this.log.info("release skipped: task no longer held", { taskId, status: task.status });
      return;
    }
    // Mark the overage approved so a wait-for-slot re-queue won't re-hold it.
    this.budgetApproved.add(taskId);
    const project = task.projectId
      ? await this.projects.get(task.projectId).catch((): Project | null => null)
      : null;
    // Finding #8 (A.2): this call was bare — an operator release racing a concurrent
    // `drainQueues`/`attemptCreate` for the same project is the same TOCTOU shape as
    // the cited line, just operator-triggered instead of automatic. Same lock, same
    // fix.
    await this.withCapacityLock(task.projectId, () =>
      this.attemptDispatch(task, project, Date.now(), { skipBudget: true }),
    );
  }

  /**
   * Fire-and-forget {@link drainQueues} from a listener that may run INSIDE a held
   * lock (a run slot released mid-drain notifies `onFreed` synchronously) — started
   * outside every lock so it queues behind `scheduler:drain` instead of re-entering
   * it inline (file-lock.ts CONTRACT).
   */
  private requestDrain(): void {
    // Coalesce: one drain already queued (not yet started) will see whatever this
    // request would have — a run end fires slot-release and terminal.
    if (this.drainRequested) return;
    this.drainRequested = true;
    outsideLocks(() => void this.drainQueues());
  }

  /**
   * Drain the queue: dispatch queued tasks while run slots have room, by priority, then
   * round-robin across projects (each project's 1st task, then each project's 2nd, …),
   * FIFO inside one. A normal queued task re-runs the full guard (budget first — it can become held if
   * the budget filled meanwhile); a released (budget-approved) task skips only the
   * budget check.
   */
  private drainQueues(): Promise<void> {
    // Serialize all drains: many release events fire near-simultaneously, and two
    // overlapping drains would both read the same task as `queued` and dispatch it
    // twice (a TOCTOU double-dispatch). The lock makes each drain see the prior
    // drain's markDispatched, so a queued task is dispatched exactly once.
    return withPathLock("scheduler:drain", async () => {
      this.drainRequested = false; // started: a request from here on queues another pass
      const queued = (await this.storage.list().catch((): ScheduledTask[] => []))
        .filter((t) => t.status === "queued")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      // The round-robin turn is counted inside each priority tier.
      const seen = new Map<string, number>();
      const ordered = queued
        .map((task) => {
          const rank = priorityRank(task.priority);
          const key = `${rank}:${task.projectId ?? ""}`;
          const turn = seen.get(key) ?? 0;
          seen.set(key, turn + 1);
          return { task, rank, turn };
        })
        .sort(
          (a, b) =>
            a.rank - b.rank || a.turn - b.turn || a.task.createdAt.localeCompare(b.task.createdAt),
        );
      for (const { task } of ordered) {
        // A capped non-immediate task is skipped, not `return`ed past: an immediate
        // continue sorted after it must still be reached (it ignores both caps).
        if (!task.immediate && !this.slots.hasRoom()) continue;
        // Re-read: a concurrent cancel may have moved it on already.
        const fresh = await this.storage.get(task.id).catch((): ScheduledTask | null => null);
        if (!fresh || fresh.status !== "queued") continue;
        if (!fresh.immediate) {
          if (!this.slots.hasRoom()) continue; // the global cap is full — nothing can start
          // This project's cap is full — skip it, other projects may still start.
          if (!this.slots.hasRoom(fresh.projectId, await this.projectRunCap(fresh.projectId))) {
            continue;
          }
        }
        const project = fresh.projectId
          ? await this.projects.get(fresh.projectId).catch((): Project | null => null)
          : null;
        // Finding #8 (A.2): nest the per-project `project-capacity` lock inside the
        // global `scheduler:drain` sweep lock — different keys, ordinary nesting — so
        // a drain's dispatch is serialized against a concurrent `attemptCreate` or
        // `releaseHeld` for the same project, not just against other drains.
        await this.trace.run({ traceId: randomUUID() }, () =>
          this.withCapacityLock(fresh.projectId, async () => {
            // cancel() flips under this same lock — re-check so a cancel that landed
            // during the awaits above never dispatches.
            const current = await this.storage.get(fresh.id).catch(() => null);
            if (current?.status !== "queued") return null;
            return this.attemptDispatch(current, project, Date.now(), {
              skipBudget: this.budgetApproved.has(current.id),
            });
          }),
        );
      }
    });
  }

  /**
   * Classify the text and start the routed run, threading the resolved `projectId`
   * into the runner so the run carries its engagement. Returns the started run's ref
   * and the chosen target, or null when the catalog is empty (nothing to route to).
   */
  private async dispatch(
    text: string,
    paths: string[],
    title: string,
    taskId: string,
    projectId: string | undefined,
    /**
     * Phase 10: a pre-chosen target that BYPASSES classification — a loop is never
     * auto-classified, so a loop-targeted task (the loops contract / a legacy
     * proposed-task, read-compat only) carries its target explicitly. Absent → classify as before.
     */
    explicitTarget?: TaskTarget,
    /**
     * The task's chosen terminal output. Threaded into a workflow route here (it
     * overrides the workflow's declared `outputs:` for this run). For an
     * agent/orchestrator route the gate fires post-run from the task record, so it is
     * not needed at dispatch.
     */
    output?: TaskOutput,
    /**
     * Task 8: the task's persisted attachment set id + resolved metadata (Task 6).
     * When present, an absolute reference dir + the filenames are threaded into the
     * agent/orchestrator/loop runner (Task 7's `--add-dir` grant). Absent → no
     * attachments (every pre-attachments caller is unaffected).
     */
    attachmentSetId?: string,
    attachments?: Attachment[],
    /**
     * Phase 108: the operator's CONFIRMED tool-grant set (`CreateTaskInput.toolGrants`
     * / the persisted `ScheduledTask.toolGrants`, threaded the same way `paths`/`output`
     * already travel). Scoped to the agent runner only — the target's `optionalTools`
     * ceiling is the agent-definition field, so only an agent target has anything to
     * intersect against. Re-intersected against `target.optionalTools` INSIDE the
     * runner (never trusted blindly — see `AgentRunnerService.launch`).
     */
    toolGrants?: string[],
    /**
     * The trace a previous attempt classified this task with (a task queued for
     * a run slot persists its target + trace). Used with `explicitTarget` so the
     * re-dispatch keeps its department and memory terms without re-classifying.
     */
    priorClassification?: ClassificationTrace,
    /** Quick-action "run immediately": skip the run-slot cap (see {@link takeRunSlot}). */
    immediate?: boolean,
    /** todo-8 handover: cut the run's worktree from this existing local branch. */
    baseBranch?: string,
    /** The firing automation's engine override — applied to an agent target's run only. */
    engineOverride?: EngineOverride,
    /** "Use the output of run X": handed to the new run as data. */
    fromRunRef?: string,
  ): Promise<Dispatched | QueuedDispatch | null> {
    // Build the run-attachments reference ONCE: an absolute dir (from storage) plus
    // the filenames, or undefined when the task carries no attachment set.
    const runAttachments: RunAttachments | undefined = attachmentSetId
      ? {
          dir: this.attachmentStorage.dir(attachmentSetId),
          names: (attachments ?? []).map((a) => a.name),
        }
      : undefined;
    let target: TaskTarget;
    let matchedTerms: string[];
    // F2c: the persisted classification trace — only set on the undirected classify
    // path (an explicit target was never classified, so there is nothing to trace).
    let classification: ClassificationTrace | undefined;
    if (explicitTarget) {
      target = explicitTarget;
      classification = priorClassification;
      matchedTerms = priorClassification?.matchedTerms ?? [];
    } else {
      // `output` rides into the classify so the required sink constrains stage 2 the
      // same way it does on the explicit/roadmap path (`createTask`) — one rule, both
      // entry points.
      const routing = await this.classifier.classify({
        text,
        paths,
        ...(output ? { output } : {}),
      });
      if (!routing) return null;
      target = routing.target;
      // The classifier's matched terms ride into the run so memory grounding selects
      // the same MOCs the routing keyed on (Phase 4).
      matchedTerms = routing.matchedTerms;
      // F2a — the switchboard may now emit a whole-department verdict (never the
      // explicit `@mention` path above, which is already resolved by `createTask`
      // before `dispatch` is ever called). Soft stage-2: resolve to a concrete
      // workflow, or — an empty roster — fall through to the orchestrator exactly
      // like any other "nothing matched confidently" verdict (the terminal block
      // below, unchanged, already records `orchestrator-fallback` for a
      // non-explicit target and starts the orchestrator).
      let department: DepartmentId | undefined;
      let stage2: ClassificationTrace["stage2"];
      if (target.kind === "department") {
        department = target.id;
        const resolved = await this.resolveDepartmentTargetOrNull(target, text, paths, output);
        target = resolved?.target ?? ORCHESTRATOR_TARGET;
        stage2 = resolved?.stage2;
      }
      classification = {
        stage1: routing.target,
        confidence: routing.confidence,
        reason: routing.reason,
        matchedTerms: routing.matchedTerms,
        ...(department ? { department } : {}),
        ...(routing.leg ? { leg: routing.leg } : {}),
        ...(stage2 ? { stage2 } : {}),
      };
    }
    // One run slot per dispatched run, taken BEFORE any spawn and held until the
    // run's terminal status (including while it awaits an approval).
    // A single-agent run whose tools name an exclusive MCP server (a persistent browser
    // profile) waits in the queue, slot-less, while another run holds that server.
    const mcpIds = target.kind === "agent" ? await this.exclusiveMcpFor(target.id, toolGrants) : [];
    if (mcpIds.length && !this.mcpLocks?.isFree(mcpIds)) {
      return { queued: true, target, classification };
    }
    const slot = await this.takeRunSlot(projectId, immediate);
    if (!slot) return { queued: true, target, classification };
    let releaseMcp: (() => void) | null = null;
    if (mcpIds.length) {
      releaseMcp = this.mcpLocks?.tryAcquire(mcpIds) ?? null;
      if (!releaseMcp) {
        slot(); // lost the lock to a concurrent dispatch while taking the slot
        return { queued: true, target, classification };
      }
    }
    // A workflow copies the prior output into its context/; every other runner gets it inline.
    const prompt =
      fromRunRef && target.kind !== "workflow"
        ? await this.withPriorOutput(text, fromRunRef)
        : text;
    if (target.kind === "agent") {
      // An old agent id from persisted data runs as its generic agent + the old id's skill.
      const legacy = await resolveLegacyAgent(this.agentsStore, target.id, target.skills);
      const agentId = legacy.id;
      const agentTail: [string?, EngineOverride?, string[]?] = legacy.skills?.length
        ? [baseBranch, engineOverride, legacy.skills]
        : engineOverride
          ? [baseBranch, engineOverride]
          : baseBranch
            ? [baseBranch]
            : [];
      const run = await this.startHolding(
        slot,
        async () => {
          try {
            return await this.agentRunner.start(
              agentId,
              prompt,
              projectId ?? "",
              paths,
              title,
              taskId,
              matchedTerms,
              undefined,
              runAttachments,
              toolGrants,
              // Only when set, so every plain call keeps its exact arity.
              ...agentTail,
            );
          } catch (error) {
            releaseMcp?.(); // a spawn that throws never leaks the browser lock
            throw error;
          }
        },
        (r) => r.runId,
        (r) => {
          const ended = TERMINAL_AGENT.has(this.liveStatus(() => this.agentRunner.get(r.runId), r));
          if (releaseMcp) {
            if (ended) releaseMcp();
            else this.agentMcpLocks.set(r.runId, releaseMcp);
          }
          return ended;
        },
      );
      return { runRef: run.runId, target, classification };
    }
    if (target.kind === "workflow") {
      const workflowId = target.id;
      // Spending audit: the task's attachments ride along — the runner copies them into
      // the run's context/attachments/ and lists them in the first phase's input.
      // The task's text is the workflow's first-phase input (its `consumes`, e.g. a
      // brief) — without it every stage runs blind to what the operator asked for.
      const run = await this.startHolding(
        slot,
        () =>
          this.workflowRunner.start(
            workflowId,
            taskId,
            projectId,
            matchedTerms,
            undefined,
            output,
            text,
            undefined,
            runAttachments,
            // Only when set, so every non-handover call keeps its exact arity.
            ...(fromRunRef
              ? ([baseBranch, fromRunRef] as const)
              : baseBranch
                ? ([baseBranch] as const)
                : ([] as const)),
          ),
        (r) => r.workflowRunId,
        (r) =>
          TERMINAL_WORKFLOW.has(this.liveStatus(() => this.workflowRunner.get(r.workflowRunId), r)),
      );
      return { runRef: run.workflowRunId, target, classification };
    }
    if (target.kind === "loop") {
      const loopId = target.id;
      // Phase 10: route a loop-targeted task through the outer-loop runner. It flows
      // the projectId/taskId through so the loop writes its outcome back exactly like
      // any other dispatched run. Its maker/verifier iterations ride on this slot.
      const run = await this.startHolding(
        slot,
        () =>
          this.loopRunner.start(
            loopId,
            prompt,
            projectId ?? "",
            paths,
            title,
            taskId,
            matchedTerms,
            runAttachments,
          ),
        (r) => r.loopRunId,
        (r) => TERMINAL_LOOP.has(this.liveStatus(() => this.loopRunner.get(r.loopRunId), r)),
      );
      return { runRef: run.loopRunId, target, classification };
    }
    // Phase 4a (Agent Factory telemetry): record a fallback ONLY when the
    // classifier itself picked the orchestrator (its terminal "nothing matched
    // confidently" rule) — an explicit `orchestrator` target (a directed override,
    // e.g. a legacy approved proposed-task) is a deliberate choice, not an escape, and
    // must not count toward the Agent Factory's recurrence tally.
    if (!explicitTarget) {
      const normalizedSummary = normalizeSummary(text);
      void this.activity.record({
        kind: "orchestrator-fallback",
        summary: `orchestrator fallback: ${text.length > SUMMARY_MAX_CHARS ? `${text.slice(0, SUMMARY_MAX_CHARS)}…` : text}`,
        refs: { normalizedSummary, terms: matchedTerms.join(",") },
      });
    }
    // Terminal fallback: the orchestrator session self-delegates to the right
    // subagent(s) or does the task directly — a task never no-ops.
    const run = await this.startHolding(
      slot,
      () =>
        this.agentRunner.startOrchestrator(
          prompt,
          paths,
          title,
          taskId,
          matchedTerms,
          projectId ?? "",
          runAttachments,
          ...(baseBranch ? ([baseBranch] as const) : ([] as const)),
        ),
      (r) => r.runId,
      (r) => TERMINAL_AGENT.has(this.liveStatus(() => this.agentRunner.get(r.runId), r)),
    );
    return { runRef: run.runId, target, classification };
  }

  /** The task text plus the prior run's latest artifact, capped; unchanged when there is none. */
  private async withPriorOutput(text: string, fromRunRef: string): Promise<string> {
    const artifact = await this.workflowRunner.readLatestArtifact(fromRunRef).catch(() => null);
    if (!artifact) return text;
    return `${text}\n\n---\n## Výstup běhu ${fromRunRef}\n${artifact.content.slice(0, FROM_RUN_MAX_CHARS)}`;
  }

  /** Whether a dispatched run still holds its run slot (in memory: lost on restart). */
  holdsRunSlot(runRef: string): boolean {
    return this.runSlots.has(runRef);
  }

  /**
   * Queue an operator "continue" of a task's failed/interrupted run. It waits for a
   * run slot like any dispatch; the drain then continues it via {@link dispatchContinue}.
   */
  async queueContinue(
    taskId: string,
    continueRun: NonNullable<ScheduledTask["continueRun"]>,
  ): Promise<void> {
    const task = await this.storage.get(taskId);
    await this.withCapacityLock(task.projectId, () =>
      this.storage.markQueuedContinue(taskId, continueRun),
    );
    this.requestDrain();
  }

  /**
   * Continue a queued run under a fresh run slot: a workflow/loop continues in place,
   * an agent re-runs (`--resume` when it captured a session). Null when there is no
   * phase/iteration left to continue at — the caller then dispatches the task fresh
   * (the note appended to its text; `markDispatched` drops the marker).
   */
  private async dispatchContinue(
    task: ScheduledTask,
    { kind, runRef, note, parked, skip }: NonNullable<ScheduledTask["continueRun"]>,
  ): Promise<Dispatched | QueuedDispatch | null> {
    const target = task.target ?? ORCHESTRATOR_TARGET;
    const classification = task.classification;
    // An operator continue always counts toward the caps (never `task.immediate`).
    const slot = await this.takeRunSlot(task.projectId, false);
    if (!slot) return { queued: true, target, classification };
    this.resuming.add(runRef);
    try {
      return await this.continueUnderSlot(task, slot, { kind, runRef, note, parked, skip });
    } finally {
      this.resuming.delete(runRef);
    }
  }

  /** The body of {@link dispatchContinue}, once a slot is in hand. */
  private async continueUnderSlot(
    task: ScheduledTask,
    slot: RunSlot,
    { kind, runRef, note, parked, skip }: NonNullable<ScheduledTask["continueRun"]>,
  ): Promise<Dispatched | QueuedDispatch | null> {
    const target = task.target ?? ORCHESTRATOR_TARGET;
    const classification = task.classification;
    this.parkedReleased.delete(runRef);
    const hold = <R>(
      start: () => Promise<R | null>,
      refOf: (r: R) => string,
      ended: (r: R) => boolean,
    ) =>
      this.startHolding(
        slot,
        start,
        (r) => (r ? refOf(r) : ""),
        (r) => !r || ended(r),
      );
    let ref: string | undefined;
    const deferred = this.deferredResumes.get(runRef);
    this.deferredResumes.delete(runRef);
    if (deferred && (kind === "workflow" || kind === "agent")) {
      // An approval decided while the run held no slot: perform it now, under the new one.
      const ended = (): boolean =>
        kind === "workflow"
          ? TERMINAL_WORKFLOW.has(
              this.liveStatus(() => this.workflowRunner.get(runRef), { status: "running" }),
            )
          : TERMINAL_AGENT.has(
              this.liveStatus(() => this.agentRunner.get(runRef), { status: "running" }),
            );
      try {
        await hold(
          async () => {
            await deferred();
            return runRef;
          },
          (r) => r,
          ended,
        );
      } catch (error) {
        // The slot went back (startHolding). The approval is decided but the resume
        // failed: leave the run parked and remembered, and say so.
        this.log.warn("deferred approval resume failed", {
          runRef,
          err: error instanceof Error ? error.message : String(error),
        });
        this.parkedReleased.set(runRef, task.id);
      }
      ref = runRef;
    } else if (parked && kind === "workflow") {
      const run = await hold(
        () =>
          skip
            ? this.workflowRunner.skipParked(runRef)
            : this.workflowRunner.resumeParked(runRef, note),
        (r) => r.workflowRunId,
        (r) =>
          TERMINAL_WORKFLOW.has(this.liveStatus(() => this.workflowRunner.get(r.workflowRunId), r)),
      );
      ref = run?.workflowRunId;
    } else if (parked && kind === "loop") {
      const run = await hold(
        () => this.loopRunner.resumeParked(runRef, note),
        (r) => r.loopRunId,
        (r) => TERMINAL_LOOP.has(this.liveStatus(() => this.loopRunner.get(r.loopRunId), r)),
      );
      ref = run?.loopRunId;
    } else if (kind === "workflow") {
      const run = await hold(
        () => this.workflowRunner.continueFailed(runRef, note),
        (r) => r.workflowRunId,
        (r) =>
          TERMINAL_WORKFLOW.has(this.liveStatus(() => this.workflowRunner.get(r.workflowRunId), r)),
      );
      ref = run?.workflowRunId;
    } else if (kind === "loop") {
      const run = await hold(
        () => this.loopRunner.continueFailed(runRef),
        (r) => r.loopRunId,
        (r) => TERMINAL_LOOP.has(this.liveStatus(() => this.loopRunner.get(r.loopRunId), r)),
      );
      ref = run?.loopRunId;
    } else {
      const run = await hold(
        () => this.agentRunner.rerun(runRef, { note }),
        (r) => r.runId,
        (r) => TERMINAL_AGENT.has(this.liveStatus(() => this.agentRunner.get(r.runId), r)),
      );
      ref = run?.runId;
    }
    return ref ? { runRef: ref, target, classification } : null;
  }

  /** The effective per-project run cap (company defaults merged), absent = global only. */
  private async projectRunCap(projectId: string | undefined): Promise<number | undefined> {
    return projectId ? this.budget.maxConcurrent(projectId) : undefined;
  }

  /** Exclusive MCP servers an agent's tools (plus confirmed grants) reference; none when unknown. */
  private async exclusiveMcpFor(
    agentId: string,
    toolGrants: readonly string[] | undefined,
  ): Promise<string[]> {
    if (!this.mcpLocks) return [];
    const agent = await this.agentsStore.get(agentId).catch(() => null);
    if (!agent) return [];
    return this.mcpLocks.exclusiveServersFor([...(agent.tools ?? []), ...(toolGrants ?? [])]);
  }

  /** A run slot under the global + project cap, or null when either is full. */
  private async takeRunSlot(
    projectId: string | undefined,
    immediate?: boolean,
  ): Promise<RunSlot | null> {
    // ponytail: an immediate run is invisible to RunSlots, so any "N running" figure
    // derived from inUse() will not include it.
    if (immediate) return UNCOUNTED_SLOT;
    return this.slots.tryTake(projectId, await this.projectRunCap(projectId));
  }

  private releaseRunSlot(runRef: string): void {
    this.parkedReleased.delete(runRef);
    this.deferredResumes.delete(runRef);
    this.runSlots.get(runRef)?.();
    this.runSlots.delete(runRef);
  }

  /**
   * A run that parks (any reason) or waits on an approval is not working: give its
   * counted slot back so a queued task can start (a parked run once pinned a project's
   * only slot for hours). Uncounted slots (immediate runs) stay. The run is remembered
   * so continuing it re-takes a slot first. Sub-runs never held one — they ride on the
   * parent's slot — so this is a no-op for them.
   */
  private releaseOnPark(runRef: string, taskId: string | undefined): void {
    const slot = this.runSlots.get(runRef);
    if (!slot || slot === UNCOUNTED_SLOT) return;
    this.runSlots.delete(runRef);
    if (taskId) this.parkedReleased.set(runRef, taskId);
    slot(); // notifies `onFreed` → drain
  }

  /**
   * A released run went back to `running` by a path that bypasses the queue (the
   * usage-limit auto-resume, a sub-run's mirror): best-effort re-take a slot so it is
   * counted again — over-admitting past the cap rather than leaving it uncounted.
   */
  private reclaimOnRunning(runRef: string): void {
    if (!this.parkedReleased.has(runRef) || this.runSlots.has(runRef)) return;
    if (this.resuming.has(runRef) || this.deferredResumes.has(runRef)) return;
    this.parkedReleased.delete(runRef);
    this.runSlots.set(runRef, this.slots.tryTake() ?? UNCOUNTED_SLOT);
  }

  /**
   * The approval path of "continue re-takes a slot": the runner calls this instead of
   * resuming a decided approval directly. A run that still holds its slot (or never had
   * a counted one) resumes now; one that gave its slot back queues a continue through
   * the scheduler queue — same fairness as any dispatch — and `resume` runs once a slot
   * is taken. The approval call returns as soon as the continue is queued.
   */
  private async slotGate(
    kind: "agent" | "workflow",
    runRef: string,
    resume: () => Promise<void>,
  ): Promise<void> {
    const taskId = this.parkedReleased.get(runRef);
    if (!taskId || this.runSlots.has(runRef)) {
      await resume();
      return;
    }
    this.deferredResumes.set(runRef, resume);
    try {
      await this.queueContinue(taskId, { kind, runRef, parked: true });
    } catch (error) {
      this.deferredResumes.delete(runRef);
      throw error;
    }
  }

  /**
   * Start a run under an already-taken `slot` and record the slot for release on the
   * run's terminal status. A spawn that throws never enters a registry, so the slot
   * is released here. A run that ALREADY ended — a fast-failing child can emit its
   * terminal status while `start()` is still awaiting (RunnerCore's sidecar write),
   * so the `onRunStatus` release found nothing — releases it now instead of leaking.
   */
  private async startHolding<R>(
    slot: RunSlot,
    start: () => Promise<R>,
    refOf: (run: R) => string,
    endedAlready: (run: R) => boolean,
  ): Promise<R> {
    let run: R;
    try {
      run = await start();
    } catch (error) {
      slot();
      throw error;
    }
    if (endedAlready(run)) slot();
    else this.runSlots.set(refOf(run), slot);
    return run;
  }

  /** The live registry status, or the returned snapshot's when already evicted. */
  private liveStatus<S>(get: () => { status: S }, snapshot: { status: S }): S {
    try {
      return get().status;
    } catch {
      return snapshot.status;
    }
  }

  /** Persist an immediately-dispatched task + its activity (the create path). */
  private async persistDispatched(
    taskId: string,
    input: CreateTaskInputResolved,
    dispatched: Dispatched,
    projectId: string | undefined,
    now: number,
  ): Promise<ScheduledTask> {
    await this.recordLedger(taskId, projectId, dispatched, now);
    // ZB-04a / O-06 — the department this run's dispatched unit belongs to,
    // stamped onto the task record at dispatch time (never earlier — see
    // `ScheduledTaskSchema.department`).
    const department = await this.ownerDepartmentOf(dispatched);
    const task = await this.storage.createDispatched(
      taskId,
      input,
      dispatched.runRef,
      dispatched.target,
      now,
      projectId,
      dispatched.classification,
      department,
    );
    await this.recordDispatchedActivity(taskId, projectId, dispatched);
    return task;
  }

  /** Append the enforcement ledger line for a started run (awaited). */
  private recordLedger(
    taskId: string,
    projectId: string | undefined,
    dispatched: { runRef: string; target: TaskTarget },
    now: number = Date.now(),
  ): Promise<void> {
    return this.budget.recordDispatch(
      {
        at: new Date(now).toISOString(),
        ...(projectId ? { projectId } : {}),
        taskId,
        runRef: dispatched.runRef,
        kind: dispatched.target.kind,
      },
      new Date(now),
    );
  }

  /**
   * F2c: async now — awaits the best-effort {@link ownerDepartmentOf} store read
   * BEFORE calling `activity.record`, so the record call itself still lands
   * deterministically within the caller's own await chain (matching the old
   * synchronous-call guarantee) rather than racing off on an unawaited `.then()`.
   * The write itself stays fire-and-forget (`void this.activity.record(...)`).
   */
  private async recordDispatchedActivity(
    taskId: string,
    projectId: string | undefined,
    dispatched: { runRef: string; target: TaskTarget; classification?: ClassificationTrace },
  ): Promise<void> {
    const department = await this.ownerDepartmentOf(dispatched);
    void this.activity.record({
      kind: "task-dispatched",
      summary: `dispatched to ${dispatched.target.kind} ${targetIdOf(dispatched.target)}`,
      refs: {
        taskId,
        runRef: dispatched.runRef,
        status: dispatched.target.kind,
        ...(projectId ? { projectId } : {}),
        ...refForTarget(dispatched.target),
        ...(department ? { department } : {}),
      },
    });
  }

  /**
   * F2c — best-effort owning department for a dispatched activity entry: the
   * classification trace's own `department` when stage-1 delegated (cheapest,
   * already in hand); otherwise a guarded store read of the dispatched unit's
   * own `department` (a workflow/agent target only — nothing else carries
   * one). Never throws — attribution only (Law 4), so a store failure just
   * omits the ref rather than blocking the activity record.
   */
  private async ownerDepartmentOf(dispatched: {
    target: TaskTarget;
    classification?: ClassificationTrace;
  }): Promise<DepartmentId | undefined> {
    if (dispatched.classification?.department) return dispatched.classification.department;
    const { target } = dispatched;
    if (target.kind === "workflow") {
      const workflows = await this.workflowsStore.list().catch((): Workflow[] => []);
      return workflows.find((p) => p.id === target.id)?.department;
    }
    if (target.kind === "agent") {
      const agents = await this.agentsStore.listActive().catch((): Agent[] => []);
      return agents.find((a) => a.id === target.id)?.departments?.[0];
    }
    return undefined;
  }

  private recordQueued(task: ScheduledTask, project: Project | null): void {
    void this.activity.record({
      kind: "task-queued",
      summary: `task queued — waiting for a run slot${project ? ` (${project.name})` : ""}`,
      refs: { taskId: task.id, ...(task.projectId ? { projectId: task.projectId } : {}) },
    });
    this.log.info("task queued", { id: task.id, projectId: task.projectId });
  }

  /**
   * Phase 9 limit guard: when is the usage window exhausted enough to defer a
   * dispatch? Returns the resume epoch (the reset, or a conservative fallback) when
   * over-limit, else null. Fail-open — {@link LimitsService.windowExhausted} returns
   * `false` on a stale/unreadable snapshot, so deferring never blocks all work on a
   * lagging capture file (decision 5).
   */
  private async limitDeferral(
    now: number,
    target: TaskTarget | undefined,
    override?: EngineOverride,
  ): Promise<{ resumeAt: number } | null> {
    // The window is Claude's: a task whose known target runs wholly off the Claude
    // subscription is not deferred. An unrouted task still is: its target (and,
    // the router one-shot on a `claude-agent/*` mapping) may spend the window.
    if (await this.offClaude(target, override)) return null;
    const { exhausted, resumeAt } = await this.limits.windowExhausted().catch(() => ({
      exhausted: false,
      resumeAt: null,
    }));
    if (!exhausted) return null;
    return { resumeAt: resumeAt ?? (await this.limits.resolveResumeAt(null, now)) };
  }

  /** {@link targetOffClaude} for an optional target; unknown / unreadable → false (fail-closed). */
  private async offClaude(
    target: TaskTarget | undefined,
    override?: EngineOverride,
  ): Promise<boolean> {
    return target ? this.targetOffClaude(target, override).catch(() => false) : false;
  }

  /**
   * An agent target on an opencode model that isn't `claude-agent/*`, or a workflow
   * whose every agent phase is, per-step engine and escalation rungs included
   *.
   */
  private async targetOffClaude(target: TaskTarget, override?: EngineOverride): Promise<boolean> {
    if (target.kind !== "agent" && target.kind !== "workflow") return false;
    const config = this.systemConfig.current();
    const resolve = (t: Parameters<typeof resolveAiEngine>[0]) => resolveAiEngine(t, config);
    const agents = await this.agentsStore.listActive().catch((): Agent[] => []);
    const agentOf = (id: string) => agents.find((a) => a.id === id);
    if (target.kind === "agent") {
      const agent = agentOf(target.id);
      if (!agent) return false;
      // The task's engine override wins over the agent's (as in AgentRunnerService.start);
      // it applies to an agent target only — workflow phases keep their own engines.
      const engine = resolve(override ? { ...agent, ...override } : agent);
      return !spendsClaudeSubscription(engine.engine, engine.model);
    }
    const workflows = await this.workflowsStore.list().catch((): Workflow[] => []);
    const phases = workflows.find((w) => w.id === target.id)?.phases ?? [];
    // A sub-workflow's engines aren't known here — it may spend the Claude window.
    if (phases.some((p) => p.type === "workflow" || p.type === "parallel")) return false;
    const agentPhases = phases.filter((p) => p.agent);
    return (
      agentPhases.length > 0 &&
      agentPhases.every((p) => {
        const agent = agentOf(p.agent ?? "");
        return !!agent && !stageSpendsClaude(p, agent, resolve);
      })
    );
  }

  /** Record a window-deferred task (Tier 1 — silent, recorded; the briefing reads it). */
  private recordDeferredLimit(task: ScheduledTask): void {
    void this.activity.record({
      kind: "task-deferred-limit",
      summary: "task deferred — waiting for the usage window to reset",
      refs: {
        taskId: task.id,
        status: "scheduled",
        ...(task.projectId ? { projectId: task.projectId } : {}),
      },
    });
    this.log.info("task deferred on usage limit", {
      id: task.id,
      scheduledAt: task.scheduledAt,
      deferrals: task.limitDeferrals,
    });
  }

  /** Sweep every dispatched-without-outcome task against its runner once. */
  private async sweepOutcomes(): Promise<void> {
    const tasks = await this.storage.list().catch((): ScheduledTask[] => []);
    for (const task of tasks) {
      if (task.status !== "dispatched" || task.outcome || !task.runRef) continue;
      await this.reconcileOutcome(task);
    }
  }

  /**
   * Slots are in-memory: after a restart they start empty while runs that survived it keep
   * working. Re-take one for every dispatched, still-working run (`running` / `paused-limit`
   * — a parked or approval-waiting run holds none) BEFORE the boot drain, so the drain does
   * not admit `maxConcurrentRuns` new runs on top of the survivors. The slot is released by
   * the run's terminal status like any other. Immediate runs were never counted.
   */
  private async holdSurvivorSlots(): Promise<void> {
    const tasks = await this.storage.list().catch((): ScheduledTask[] => []);
    for (const task of tasks) {
      const ref = task.runRef;
      if (task.status !== "dispatched" || task.outcome || !ref || task.immediate) continue;
      const cap = await this.projectRunCap(task.projectId).catch(() => undefined);
      // Read the status AFTER the await and take the slot in the same tick: a settle
      // event cannot slip between the two.
      if (this.runSlots.has(ref)) continue;
      let status: string;
      try {
        status =
          task.target?.kind === "workflow"
            ? this.workflowRunner.get(ref).status
            : task.target?.kind === "loop"
              ? this.loopRunner.get(ref).status
              : this.agentRunner.get(ref).status;
      } catch {
        continue; // run unknown (deleted / another machine)
      }
      if (status !== "running" && status !== "paused-limit") continue;
      this.runSlots.set(ref, this.slots.tryTake(task.projectId, cap) ?? UNCOUNTED_SLOT);
    }
  }

  /** Resolve one task's run; if it already ended, write the outcome now. */
  private async reconcileOutcome(task: ScheduledTask): Promise<void> {
    if (!task.runRef || task.outcome) return;
    try {
      if (task.target?.kind === "workflow") {
        await this.writeWorkflowOutcome(task.id, this.workflowRunner.get(task.runRef));
      } else if (task.target?.kind === "loop") {
        await this.writeLoopOutcome(task.id, this.loopRunner.get(task.runRef));
      } else {
        await this.writeAgentOutcome(task.id, this.agentRunner.get(task.runRef));
      }
    } catch {
      // Run unknown (deleted / different machine) — leave the task without outcome.
    }
  }

  private async writeAgentOutcome(taskId: string, run: AgentRun): Promise<void> {
    if (run.status !== "done" && run.status !== "error" && run.status !== "interrupted") return;
    // Finding #7 (Critical): the `onRunStatus` fast path and `reconcileOutcome`/
    // `sweepOutcomes` can both reach this method for the same task before either has
    // written an outcome. Without serialization, both pass the guard read below and
    // both call `handleTerminal`, which opens a PR unconditionally — a double-PR side
    // effect. One lock per call, keyed on the task — NOT hoisted around the sweep
    // loop in `sweepOutcomes` (that would serialize unrelated tasks against each
    // other for no reason).
    await withPathLock(`task:${taskId}`, async () => {
      try {
        const existing = await this.storage.get(taskId);
        // Already resolved, or parked at the PR output gate (the gate writes the outcome
        // on the operator's decision) — don't re-process / re-park.
        if (existing.outcome || existing.status === "awaiting-output") return;
        // A continue of this very run is already queued: a late terminal must not settle it.
        if (queuedContinueOf(existing, run.runId)) return;
        // The stuck-run watcher stopped it to continue it: no outcome, but keep the cost.
        if (run.status === "interrupted" && existing.stuck?.pendingRestart) {
          await this.recordRunCost(existing.projectId, taskId, run.runId, "agent", run.costUsd);
          return;
        }
        // An interrupted run's last log line is just whatever it was doing when killed —
        // say why it stopped instead.
        const agentSummary = await this.agentRunSummary(run.runId, existing.text);
        const summary =
          run.status !== "interrupted"
            ? agentSummary.line
            : existing.stuck?.gaveUpAt
              ? stuckSummary(existing.stuck)
              : await this.interruptedRunSummary(run.runId);
        // A successful run with a chosen `pr`/`file` output runs its terminal sink first.
        // A `pr` sink opens the PR immediately (Tier-2, no gate) and hands back the PR
        // note + structured result to fold into the outcome we write here.
        let outcomeSummary = summary;
        let pr: TaskOutcome["pr"];
        if (run.status === "done") {
          const delivery = await this.taskOutput.handleTerminal(
            existing,
            run,
            summary,
            agentSummary.full || undefined,
          );
          if (delivery?.summary) outcomeSummary = delivery.summary;
          if (delivery?.pr) pr = delivery.pr;
        }
        const status = run.status === "done" ? "done" : "error";
        const task = await this.storage.writeOutcome(taskId, {
          status,
          summary: outcomeSummary,
          finishedAt: new Date().toISOString(),
          ...(pr ? { pr } : {}),
        });
        if (status === "done") await this.projectTodo?.closeForTask(task, pr?.url);
        this.log.info("task outcome written", { taskId, runRef: run.runId, status: run.status });
        void this.activity.record({
          kind: "task-outcome",
          summary: `task ${status}${outcomeSummary ? `: ${outcomeSummary}` : ""}`,
          refs: {
            taskId,
            runRef: run.runId,
            status,
            ...(task.projectId ? { projectId: task.projectId } : {}),
          },
        });
        await this.recordRunCost(task.projectId, taskId, run.runId, "agent", run.costUsd);
      } catch (error) {
        // Task record gone or not yet persisted — the reconcile/sweep paths cover it.
        this.log.debug("task outcome write skipped", {
          taskId,
          err: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  private async writeWorkflowOutcome(taskId: string, run: WorkflowRun): Promise<void> {
    if (run.status !== "done" && run.status !== "failed") {
      // a stopped PR-review, PR-rebase or address-comments run must not leave its state stuck `running`
      // (the agent path writes an error outcome for `interrupted`; do the same here,
      // but only for review tasks so ordinary interrupted workflows stay untouched).
      if (run.status !== "interrupted") return;
      const stopped = await this.storage.get(taskId).catch(() => null);
      // The stuck-run watcher: a restart writes no outcome; a give-up always writes one.
      if (stopped?.stuck?.pendingRestart || queuedContinueOf(stopped, run.workflowRunId)) return;
      if (
        !stopped?.stuck?.gaveUpAt &&
        stopped?.prReview?.state !== "running" &&
        stopped?.prRebase?.state !== "running" &&
        stopped?.prAddressComments?.state !== "running" &&
        stopped?.prFixCi?.state !== "running" &&
        stopped?.prCiTriage?.state !== "running" &&
        stopped?.prAddressComments?.state !== "approved"
      ) {
        return;
      }
      if (stopped?.prCiTriage?.state === "running") {
        await this.storage
          .setPrCiTriage(taskId, (c) =>
            c?.state === "running" ? { ...c, state: "failed", note: "interrupted" } : c,
          )
          .catch(() => undefined);
      }
    }
    const outcome: TaskOutcome = {
      status: run.status === "done" ? "done" : "error",
      // A `pr` output opened a PR (Tier-2, no gate) → surface the url as the summary and
      // carry the structured result so the run detail renders the link + line totals.
      summary: run.prOutput
        ? `PR otevřen: ${run.prOutput.url}`
        : (run.failedReason ??
          (run.operatorTodos
            ? `Čeká na tebe (${run.operatorTodos.items.length}): ${run.operatorTodos.items[0]}`.slice(
                0,
                SUMMARY_MAX_CHARS,
              )
            : (await this.workflowSummaryLine(run)) ||
              `${run.stageRuns.length} stages, ${run.status}`)),
      finishedAt: new Date().toISOString(),
      ...(run.prOutput ? { pr: run.prOutput } : {}),
    };
    // Finding #7: same `onRunStatus`-fast-path-vs-`reconcileOutcome` race as
    // `writeAgentOutcome` — see the lock comment there. This writer doesn't open a PR
    // itself (the workflow runner already did, before this method ever runs), so the
    // race here is lower-harm (a duplicate activity line / lost-update on which run's
    // summary wins), but all four `writeXOutcome` writers lock the same way for
    // consistency.
    await withPathLock(`task:${taskId}`, async () => {
      try {
        if (run.status === "interrupted") {
          const stuck = (await this.storage.get(taskId)).stuck;
          if (stuck?.gaveUpAt) outcome.summary = stuckSummary(stuck);
        }
        // todo-4 — a PR-inbox review run as a workflow (level thorough/tested) parks
        // its final phase's `produces` (zibby-pr-review.md) exactly like the agent
        // path's handleTerminal — or, when the operator already approved the final
        // phase at its gate, posts it on that sign-off. Gated on `running` so the onRunStatus fast path and
        // the reconcile sweep park one approval, not two.
        if (run.status === "done") {
          const existing = await this.storage.get(taskId);
          if (existing.prReview?.state === "running") {
            const artifact = await this.workflowRunner
              .readArtifact(run.workflowRunId, PR_REVIEW_ARTIFACT)
              .catch(() => null);
            const delivery = await this.taskOutput
              .parkPrReview(
                existing,
                artifact?.content ?? "",
                run.approvedFinalGate,
                run.approvedReviewEvent,
                run.approvedOwnReview,
              )
              .catch(async (error: unknown) => {
                this.log.warn("pr review park failed (soft)", {
                  taskId,
                  err: error instanceof Error ? error.message : String(error),
                });
                // Don't leave the row `running` forever when parking threw.
                await this.storage
                  .setPrReview(taskId, (c) =>
                    c ? { ...c, state: "failed", note: "park failed" } : c,
                  )
                  .catch(() => undefined);
                return null;
              });
            if (delivery?.summary) outcome.summary = delivery.summary;
          }
          // todo-11 — a PR-inbox rebase: park (or, conflict-free, push) the report.
          // Gated on `running` so the fast path and the reconcile sweep park once.
          if (existing.prRebase?.state === "running") {
            const artifact = await this.workflowRunner
              .readArtifact(run.workflowRunId, PR_REBASE_ARTIFACT)
              .catch(() => null);
            const delivery = await this.taskOutput
              .parkPrRebase(existing, artifact?.content ?? "", run.workspace?.path)
              .catch(async (error: unknown) => {
                this.log.warn("pr rebase park failed (soft)", {
                  taskId,
                  err: error instanceof Error ? error.message : String(error),
                });
                await this.storage
                  .setPrRebase(taskId, (c) =>
                    c ? { ...c, state: "failed", note: "park failed" } : c,
                  )
                  .catch(() => undefined);
                return null;
              });
            if (delivery?.summary) outcome.summary = delivery.summary;
          }
          // PR inbox redesign — Address review comments: park (or, `Addressed: all`, push) the fixes.
          // Gated on `running` so the fast path and the reconcile sweep park once.
          if (existing.prAddressComments?.state === "running") {
            const artifact = await this.workflowRunner
              .readArtifact(run.workflowRunId, PR_ADDRESS_COMMENTS_ARTIFACT)
              .catch(() => null);
            // A missing reply file never blocks the push — it just means no replies.
            const replies = await this.workflowRunner
              .readArtifact(run.workflowRunId, PR_REPLIES_ARTIFACT)
              .catch(() => null);
            const description = await this.workflowRunner
              .readArtifact(run.workflowRunId, PR_DESCRIPTION_ARTIFACT)
              .catch(() => null);
            const delivery = await this.taskOutput
              .parkPrAddressComments(
                existing,
                artifact?.content ?? "",
                run.workspace?.path,
                replies?.content,
                description?.content,
              )
              .catch(async (error: unknown) => {
                this.log.warn("pr address-comments park failed (soft)", {
                  taskId,
                  err: error instanceof Error ? error.message : String(error),
                });
                await this.storage
                  .setPrAddressComments(taskId, (c) =>
                    c ? { ...c, state: "failed", note: "park failed" } : c,
                  )
                  .catch(() => undefined);
                return null;
              });
            if (delivery?.summary) outcome.summary = delivery.summary;
          }
          await this.failUndeliveredAddressComments(taskId);
          // "Fix CI": park (or, `Fixed: all` on the operator's own PR, push) the fix.
          if (existing.prFixCi?.state === "running") {
            const artifact = await this.workflowRunner
              .readArtifact(run.workflowRunId, PR_FIX_CI_ARTIFACT)
              .catch(() => null);
            const delivery = await this.taskOutput
              .parkPrFixCi(existing, artifact?.content ?? "", run.workspace?.path)
              .catch(async (error: unknown) => {
                this.log.warn("pr fix-ci park failed (soft)", {
                  taskId,
                  err: error instanceof Error ? error.message : String(error),
                });
                await this.storage
                  .setPrFixCi(taskId, (c) =>
                    c ? { ...c, state: "failed", note: "park failed" } : c,
                  )
                  .catch(() => undefined);
                return null;
              });
            if (delivery?.summary) outcome.summary = delivery.summary;
          }
          // CI auto-fix: record the triage verdict; the heartbeat decides what follows.
          if (existing.prCiTriage?.state === "running") {
            const artifact = await this.workflowRunner
              .readArtifact(run.workflowRunId, PR_CI_TRIAGE_ARTIFACT)
              .catch(() => null);
            const delivery = await this.taskOutput
              .parkPrCiTriage(existing, artifact?.content ?? "")
              .catch(async (error: unknown) => {
                this.log.warn("pr ci-triage park failed (soft)", {
                  taskId,
                  err: error instanceof Error ? error.message : String(error),
                });
                await this.storage
                  .setPrCiTriage(taskId, (c) =>
                    c ? { ...c, state: "failed", note: "park failed" } : c,
                  )
                  .catch(() => undefined);
                return null;
              });
            if (delivery?.summary) outcome.summary = delivery.summary;
          }
        } else {
          await this.failUndeliveredAddressComments(taskId);
          if (run.status === "failed") {
            // A failed triage run must not stay `running`: the heartbeat would wait on it forever.
            await this.storage
              .setPrCiTriage(taskId, (c) =>
                c?.state === "running"
                  ? {
                      ...c,
                      state: "failed",
                      note: (run.failedReason ?? "run failed").slice(0, 300),
                    }
                  : c,
              )
              .catch(() => undefined);
          }
        }
        const task = await this.storage.writeOutcome(taskId, outcome);
        if (outcome.status === "done") {
          await this.projectTodo?.closeForTask(task, outcome.pr?.url);
        }
        this.log.info("task outcome written", {
          taskId,
          runRef: run.workflowRunId,
          status: run.status,
        });
        void this.activity.record({
          kind: "task-outcome",
          summary: `task ${outcome.status}: ${outcome.summary}`,
          refs: {
            taskId,
            runRef: run.workflowRunId,
            status: outcome.status,
            ...(task.projectId ? { projectId: task.projectId } : {}),
          },
        });
        await this.recordRunCost(
          task.projectId,
          taskId,
          run.workflowRunId,
          "workflow",
          sumStageCosts(run.stageRuns),
        );
      } catch (error) {
        this.log.debug("task outcome write skipped", {
          taskId,
          err: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  /**
   * The in-run gate was approved but the run ended before the `deliver` phase settled it (cancelled,
   * failed earlier): the task must not sit in `approved` forever.
   */
  private async failUndeliveredAddressComments(taskId: string): Promise<void> {
    await this.storage
      .setPrAddressComments(taskId, (c) =>
        c?.state === "approved" ? { ...c, state: "failed", note: "run ended before delivery" } : c,
      )
      .catch(() => undefined);
  }

  /**
   * Gate presenter (docs/plans/workflow-branching.md §3): a `pr-address-comments` run parked at its
   * `describe` gate gets the address-comments approval + card instead of the generic
   * `workflow-gate` one. Any other run falls through to the default gate.
   */
  private async presentAddressCommentsGate(ctx: {
    run: WorkflowRun;
    workflow: Workflow;
  }): Promise<"handled" | "fail" | "default"> {
    const { run } = ctx;
    if (!run.taskId) return "default";
    const task = await this.storage.get(run.taskId).catch(() => null);
    if (task?.prAddressComments?.state !== "running") return "default";
    const read = async (name: string) =>
      (await this.workflowRunner.readArtifact(run.workflowRunId, name).catch(() => null))?.content;
    try {
      await this.taskOutput.parkPrAddressComments(
        task,
        (await read(PR_ADDRESS_COMMENTS_ARTIFACT)) ?? "",
        run.workspace?.path,
        await read(PR_REPLIES_ARTIFACT),
        await read(PR_DESCRIPTION_ARTIFACT),
        run.workflowRunId,
      );
    } catch (error) {
      this.log.warn("pr address-comments gate park failed (soft)", {
        taskId: task.id,
        err: error instanceof Error ? error.message : String(error),
      });
      await this.storage
        .setPrAddressComments(task.id, (c) =>
          c ? { ...c, state: "failed", note: "park failed" } : c,
        )
        .catch(() => undefined);
      return "fail";
    }
    const after = await this.storage.get(task.id).catch(() => null);
    return after?.prAddressComments?.state === "failed" ? "fail" : "handled";
  }

  /** One-line excerpt of the workflow run's engine-written summary.md; "" when absent. */
  private async workflowSummaryLine(run: WorkflowRun): Promise<string> {
    const file = await this.workflowRunner
      .readArtifact(run.workflowRunId, "summary.md")
      .catch(() => null);
    return summaryLine(file?.content ?? "", SUMMARY_MAX_CHARS);
  }

  private async writeLoopOutcome(taskId: string, run: LoopRun): Promise<void> {
    if (run.status !== "done" && run.status !== "failed") return;
    const verified = run.iterations.filter((i) => i.verifier.satisfied).length;
    const outcome: TaskOutcome = {
      status: run.status === "done" ? "done" : "error",
      summary: `${run.iterations.length} iterations, ${run.status}${verified ? `, verified` : ""}`,
      finishedAt: new Date().toISOString(),
    };
    // Finding #7 — see the lock comment on `writeAgentOutcome`.
    await withPathLock(`task:${taskId}`, async () => {
      try {
        const task = await this.storage.writeOutcome(taskId, outcome);
        this.log.info("task outcome written", {
          taskId,
          runRef: run.loopRunId,
          status: run.status,
        });
        void this.activity.record({
          kind: "task-outcome",
          summary: `task ${outcome.status}: ${outcome.summary}`,
          refs: {
            taskId,
            runRef: run.loopRunId,
            status: outcome.status,
            ...(task.projectId ? { projectId: task.projectId } : {}),
          },
        });
        // Phase 12: no cost line here — `LoopRunSchema` carries no top-level `costUsd`
        // (only its per-iteration makers do, tracked by `loop-runner.service.ts`'s own
        // `recordDispatch`, dispatch-only). Cost lines currently flow only from the
        // agent/workflow outcome paths above.
      } catch (error) {
        this.log.debug("task outcome write skipped", {
          taskId,
          err: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  /**
   * Best-effort cost-line write for a finished run (Phase 12) — only when both a
   * project and a known price exist; awaited so it lands before the caller's outer
   * try/catch returns, but {@link BudgetService.recordCost} itself never throws.
   */
  private recordRunCost(
    projectId: string | undefined,
    taskId: string,
    runRef: string,
    kind: string,
    costUsd: number | undefined,
  ): Promise<void> {
    if (!projectId || costUsd == null) return Promise.resolve();
    return this.budget.recordCost({ projectId, taskId, runRef, kind, costUsd });
  }

  /**
   * Why an agent run was interrupted: a rejected approval of that run (the reject
   * cancels it), otherwise a manual stop or an API restart.
   */
  private async interruptedRunSummary(runId: string): Promise<string> {
    const rejected = await this.approvals
      .list("rejected")
      .then((all) => all.filter((a) => a.runId === runId))
      .catch(() => []);
    const approval = rejected.sort((a, b) =>
      (b.decidedAt ?? "").localeCompare(a.decidedAt ?? ""),
    )[0];
    if (!approval) return "Běh přerušen — zastaven ručně nebo restartem API.";
    let label = approval.action;
    try {
      const detail: unknown = JSON.parse(approval.detail);
      if (detail && typeof detail === "object" && "summary" in detail) {
        label = `${String(detail.summary)} (${approval.action})`;
      }
    } catch {
      // plain-text detail — keep the action
    }
    const text = `Zrušeno: zamítnutý approval „${label}“${approval.reason ? ` — ${approval.reason}` : ""}`;
    return text.length > SUMMARY_MAX_CHARS ? `${text.slice(0, SUMMARY_MAX_CHARS - 1)}…` : text;
  }

  /**
   * The agent's run summary: a one-line excerpt (task outcome) plus the full prose (file/PR
   * sinks) from the engine's `output/summary.md`. Falls back to the last log line only when
   * that file can't be produced.
   */
  private async agentRunSummary(
    runId: string,
    echo: string,
  ): Promise<{ line: string; full: string }> {
    const md = await Promise.resolve()
      .then(() => this.agentRunner.ensureSummary(runId))
      .catch(() => null);
    const full = md ? summaryBody(md) : "";
    // The placeholder body ("no run summary") counts as nothing: fall back to the last log line.
    if (full) return { line: summaryLine(md ?? "", SUMMARY_MAX_CHARS, echo), full };
    return { line: await this.lastLogLine(runId), full: "" };
  }

  /** Last non-empty log line of an agent run, truncated to one readable line. */
  private async lastLogLine(runId: string): Promise<string> {
    const log = await this.agentRunner.readLog(runId, 0).catch(() => null);
    if (!log) return "";
    const lines = log.content.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const last = lines[lines.length - 1] ?? "";
    return last.length > SUMMARY_MAX_CHARS ? `${last.slice(0, SUMMARY_MAX_CHARS - 1)}…` : last;
  }
}

/** Display id of a routing target (the orchestrator is synthetic, with no id). */
function targetIdOf(target: TaskTarget): string {
  return target.kind === "orchestrator" ? "orchestrator" : target.id;
}

/**
 * Project a stored workflow definition onto the routing-target shape — Phase 91's
 * 1-owned direct-dispatch path (mirrors `TaskClassifierService`'s own candidate
 * projection, minus the internal `search` blob this call site has no use for).
 */
function workflowTaskTarget(p: Workflow): TaskTarget {
  return { kind: "workflow", id: p.id, name: p.name ?? p.id, glyph: "flow", avatar: p.avatar };
}

/**
 * F2b — the agent counterpart of {@link workflowTaskTarget}: project a stored
 * agent definition onto the routing-target shape for the 1-owned direct-dispatch
 * path (a department that owns exactly one agent and no workflow).
 */
function agentTaskTarget(a: Agent): TaskTarget {
  return {
    kind: "agent",
    id: a.id,
    name: a.name ?? a.id,
    glyph: a.glyph ?? "bot",
    avatar: a.avatar,
  };
}

/** The activity ref the target contributes (agentId / workflowId), if any. */
function refForTarget(target: TaskTarget): {
  agentId?: string;
  workflowId?: string;
} {
  if (target.kind === "agent") return { agentId: target.id };
  if (target.kind === "workflow") return { workflowId: target.id };
  return {};
}
