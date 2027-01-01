import type { ScheduledTask } from "@zibby/contracts";
import { AgentRunnerService } from "../agents/agent-runner.service";
import { BudgetService } from "../budget/budget.service";
import { type RunSlot, RunSlots } from "../run-slots/run-slots.service";
import { LoopRunnerService } from "../loops/loop-runner.service";
import { WorkflowRunnerService } from "../workflows/workflow-runner.service";
import { ScheduledTasksStorageService } from "./scheduled-tasks.storage.service";
import { UNCOUNTED_SLOT } from "./task-scheduler.helpers";

/** Which dispatched run holds which run slot: taken, released on park, re-taken to continue. */
export class TaskRunSlotKeeper {
  /**
   * The run slot each in-flight dispatched run holds, keyed by its run ref (agent
   * `runId`, `workflowRunId` or `loopRunId`) — taken in {@link dispatch}, released on
   * the run's terminal status. Runs a run starts itself (a workflow's sub-run, a
   * loop's maker/verifier iterations) are not dispatched here and ride on the
   * parent's slot.
   */
  readonly runSlots = new Map<string, RunSlot>();
  /**
   * Runs that gave their slot back when they parked / awaited an approval, keyed by run
   * ref → the backing task id. Only these need a slot re-taken to continue; a run that
   * never held a counted slot (immediate, a sub-run) is not listed and resumes freely.
   */
  readonly parkedReleased = new Map<string, string>();
  /** Resume closures of approvals decided while the run held no slot, run once one is taken. */
  readonly deferredResumes = new Map<string, () => Promise<void>>();
  /** Runs mid-continue under a freshly taken slot (their `running` event must not re-take one). */
  readonly resuming = new Set<string>();

  constructor(
    private readonly storage: ScheduledTasksStorageService,
    private readonly agentRunner: AgentRunnerService,
    private readonly workflowRunner: WorkflowRunnerService,
    private readonly loopRunner: LoopRunnerService,
    private readonly slots: RunSlots,
    private readonly budget: BudgetService,
    private readonly queueContinue: (
      taskId: string,
      run: NonNullable<ScheduledTask["continueRun"]>,
    ) => Promise<unknown>,
  ) {}

  /** The effective per-project run cap (company defaults merged), absent = global only. */
  async projectRunCap(projectId: string | undefined): Promise<number | undefined> {
    return projectId ? this.budget.maxConcurrent(projectId) : undefined;
  }

  /** A run slot under the global + project cap, or null when either is full. */
  async takeRunSlot(projectId: string | undefined, immediate?: boolean): Promise<RunSlot | null> {
    // ponytail: an immediate run is invisible to RunSlots, so any "N running" figure
    // derived from inUse() will not include it.
    if (immediate) return UNCOUNTED_SLOT;
    return this.slots.tryTake(projectId, await this.projectRunCap(projectId));
  }

  releaseRunSlot(runRef: string): void {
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
  releaseOnPark(runRef: string, taskId: string | undefined): void {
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
  reclaimOnRunning(runRef: string): void {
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
  async slotGate(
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
  async startHolding<R>(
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
  liveStatus<S>(get: () => { status: S }, snapshot: { status: S }): S {
    try {
      return get().status;
    } catch {
      return snapshot.status;
    }
  }

  /**
   * Slots are in-memory: after a restart they start empty while runs that survived it keep
   * working. Re-take one for every dispatched, still-working run (`running` / `paused-limit`
   * — a parked or approval-waiting run holds none) BEFORE the boot drain, so the drain does
   * not admit `maxConcurrentRuns` new runs on top of the survivors. The slot is released by
   * the run's terminal status like any other. Immediate runs were never counted.
   */
  async holdSurvivorSlots(): Promise<void> {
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
}
