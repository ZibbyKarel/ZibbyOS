import type {
  Agent,
  ClassificationTrace,
  DepartmentId,
  Project,
  ScheduledTask,
  TaskTarget,
  Workflow,
} from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { BudgetService } from "../budget/budget.service";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import { type ScopedLogger } from "../shared/logging/logger.service";
import { ScheduledTasksStorageService } from "./scheduled-tasks.storage.service";
import {
  type CreateTaskInputResolved,
  type Dispatched,
  refForTarget,
  targetIdOf,
} from "./task-scheduler.helpers";

/** What a dispatch, a queueing or a deferral leaves on record: task, ledger line and activity entry. */
export class TaskDispatchRecords {
  constructor(
    private readonly storage: ScheduledTasksStorageService,
    private readonly budget: BudgetService,
    private readonly activity: ActivityLogService,
    private readonly workflowsStore: WorkflowsStorageService,
    private readonly agentsStore: AgentsStorageService,
    private readonly log: ScopedLogger,
  ) {}

  /** Persist an immediately-dispatched task + its activity (the create path). */
  async persistDispatched(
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
  recordLedger(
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
  async recordDispatchedActivity(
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
  async ownerDepartmentOf(dispatched: {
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

  recordQueued(task: ScheduledTask, project: Project | null): void {
    void this.activity.record({
      kind: "task-queued",
      summary: `task queued — waiting for a run slot${project ? ` (${project.name})` : ""}`,
      refs: { taskId: task.id, ...(task.projectId ? { projectId: task.projectId } : {}) },
    });
    this.log.info("task queued", { id: task.id, projectId: task.projectId });
  }

  /** Record a window-deferred task (Tier 1 — silent, recorded; the briefing reads it). */
  recordDeferredLimit(task: ScheduledTask): void {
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
}
