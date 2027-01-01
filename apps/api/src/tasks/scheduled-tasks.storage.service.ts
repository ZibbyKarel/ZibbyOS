import { Inject, Injectable } from "@nestjs/common";
import {
  type Attachment,
  type ClassificationTrace,
  type CreateTaskInput,
  type DepartmentId,
  type ScheduledTask,
  ScheduledTaskSchema,
  type StuckState,
  type TaskOutcome,
  type TaskSource,
  type TaskTarget,
} from "@zibby/contracts";
import { EntityFileStore, collisionResistantId } from "../shared/file-storage";

/** A create input carrying its attachment set's resolved metadata (Task 6). */
type CreateTaskInputWithAttachments = Omit<CreateTaskInput, "source"> & {
  /** The creator's stamp (server legs are wider than the client's `CreateTaskInput.source`). */
  source?: TaskSource;
  attachments?: Attachment[];
  baseBranch?: string;
  /** Server-stamped by the scheduler from `projectTodo`; never client input. */
  projectTodoStamp?: ScheduledTask["projectTodo"];
  /** Server-set stacked PR base (todo-1); never client input. */
  prBaseBranch?: string;
};

/**
 * What a `queued` task remembers about its pending dispatch: the resolved `target` +
 * `classification` so the next attempt dispatches straight to it without re-classifying.
 */
export interface QueuedExtra {
  target?: TaskTarget;
  classification?: ClassificationTrace;
}

function queuedFields(extra: QueuedExtra): Partial<ScheduledTask> {
  return {
    ...(extra.target ? { target: extra.target } : {}),
    ...(extra.classification ? { classification: extra.classification } : {}),
  };
}

/** Fields carried verbatim from the create input onto every persisted shape. */
function provenanceFields(
  input: CreateTaskInputWithAttachments,
): Pick<
  ScheduledTask,
  | "source"
  | "immediate"
  | "automationId"
  | "goalId"
  | "engine"
  | "engineModel"
  | "priority"
  | "projectTodo"
  | "fromRunRef"
> {
  return {
    ...(input.source ? { source: input.source } : {}),
    ...(input.immediate ? { immediate: true as const } : {}),
    ...(input.automationId ? { automationId: input.automationId } : {}),
    ...(input.goalId ? { goalId: input.goalId } : {}),
    ...(input.priority ? { priority: input.priority } : {}),
    ...(input.projectTodoStamp ? { projectTodo: input.projectTodoStamp } : {}),
    ...(input.fromRunRef ? { fromRunRef: input.fromRunRef } : {}),
    ...(input.engine ? { engine: input.engine, engineModel: input.engineModel } : {}),
  };
}

export const TASKS_DIR = "TASKS_DIR";

/** Filename-safe ids (the path-containment guard is applied on top). */
const TASK_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

/** Statuses a task can still be cancelled from — it never dispatched (Phase 8). */
const CANCELLABLE = new Set<ScheduledTask["status"]>(["scheduled", "queued", "held"]);

/** A task whose run is still open: dispatched, with no outcome written. */
const isLive = (task: ScheduledTask): boolean => task.status === "dispatched" && !task.outcome;

/** Put `task` into `index` when it is live, else take `id` out. */
function reindex(index: Map<string, ScheduledTask>, id: string, task: ScheduledTask | null): void {
  if (task && isLive(task)) index.set(id, task);
  else index.delete(id);
}

export class ScheduledTaskNotFoundError extends Error {
  constructor(public readonly id: string) {
    super(`Scheduled task "${id}" not found`);
    this.name = "ScheduledTaskNotFoundError";
  }
}
export class InvalidScheduledTaskIdError extends Error {
  constructor(public readonly id: string) {
    super(`Invalid scheduled task id: "${id}"`);
    this.name = "InvalidScheduledTaskIdError";
  }
}

/**
 * Internal-only signal: a mutator's `updateEntity` callback throws this to abort
 * the write when the call is already a no-op (an idempotent guard, e.g. "outcome
 * already set" / "not in a cancellable status") — caught immediately below and the
 * CURRENT, unwritten value is returned instead of propagating. Keeps the
 * read-then-decide guard atomic with the write (Task 3) while preserving the exact
 * "no write on no-op" behavior the unlocked version had.
 */
class NoopUpdate extends Error {
  constructor(public readonly current: ScheduledTask) {
    super("no-op update — internal control flow, never thrown to a caller");
  }
}

/**
 * Durable, file-backed persistence for deferred tasks — one `<id>.json` each.
 * Mirrors {@link AutomationsStorageService}: the base owns the crash-safe write,
 * id guard and tolerant listing; this subclass adds task-shaped create/patch
 * helpers the scheduler drives.
 */
@Injectable()
export class ScheduledTasksStorageService extends EntityFileStore<ScheduledTask> {
  protected readonly fileExt = ".json";
  protected readonly idRegex = TASK_ID_REGEX;

  /** Live tasks by id; null until the first full listing. */
  private live: Map<string, ScheduledTask> | null = null;
  /** One per listing in flight: the writes (null = deleted) its snapshot may have missed. */
  private readonly listings = new Set<Map<string, ScheduledTask | null>>();

  constructor(@Inject(TASKS_DIR) dir: string) {
    super(dir);
  }

  /** Every full listing also rebuilds the live index, so an edit made by hand heals. */
  override async list(): Promise<ScheduledTask[]> {
    const written = new Map<string, ScheduledTask | null>();
    this.listings.add(written);
    let all: ScheduledTask[];
    try {
      all = await super.list();
    } finally {
      this.listings.delete(written);
    }
    const live = new Map(all.filter(isLive).map((task) => [task.id, task]));
    for (const [id, task] of written) reindex(live, id, task);
    this.live = live;
    return all;
  }

  /** Dispatched tasks with no outcome on `projectId`, from the in-memory index (no directory scan after the first). */
  async listActive(projectId: string): Promise<ScheduledTask[]> {
    if (!this.live) await this.list();
    return [...(this.live?.values() ?? [])]
      .filter((task) => task.projectId === projectId)
      .sort((a, b) => this.compare(a, b));
  }

  protected override afterWrite(task: ScheduledTask): void {
    for (const written of this.listings) written.set(task.id, task);
    if (this.live) reindex(this.live, task.id, task);
  }

  protected override afterDelete(id: string): void {
    for (const written of this.listings) written.set(id, null);
    this.live?.delete(id);
  }

  /** A fresh collision-resistant task id (exposed so a run can be born linked). */
  newId(): string {
    return collisionResistantId("task");
  }

  /** Persist a fresh `scheduled` task built from the create input. */
  async create(
    input: CreateTaskInputWithAttachments & { scheduledAt: number },
    createdAt: string,
    projectId?: string,
  ): Promise<ScheduledTask> {
    const task: ScheduledTask = {
      id: this.newId(),
      title: input.title ?? "",
      text: input.text,
      paths: input.paths ?? [],
      toolGrants: input.toolGrants ?? [],
      ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
      ...(input.prBaseBranch ? { prBaseBranch: input.prBaseBranch } : {}),
      attachments: input.attachments ?? [],
      scheduledAt: input.scheduledAt,
      status: "scheduled",
      createdAt,
      ...(projectId ? { projectId } : {}),
      ...(input.attachmentSetId ? { attachmentSetId: input.attachmentSetId } : {}),
      ...(input.output ? { output: input.output } : {}),
      // Phase 11: a scheduled loop carries its `{ kind: "loop", id }` target so the
      // tick re-dispatches to it instead of re-classifying (loops are never routed).
      ...(input.target ? { target: input.target } : {}),
      ...provenanceFields(input),
    };
    await this.writeEntity(task);
    return task;
  }

  /** Shared base for a pre-dispatch hold (`held` / `queued`): a task with no run yet. */
  private parkedTask(
    id: string,
    input: CreateTaskInputWithAttachments,
    status: "held" | "queued",
    projectId: string | undefined,
    now: number,
  ): ScheduledTask {
    return {
      id,
      title: input.title ?? "",
      text: input.text,
      paths: input.paths ?? [],
      toolGrants: input.toolGrants ?? [],
      ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
      ...(input.prBaseBranch ? { prBaseBranch: input.prBaseBranch } : {}),
      attachments: input.attachments ?? [],
      scheduledAt: now,
      status,
      createdAt: new Date(now).toISOString(),
      ...(projectId ? { projectId } : {}),
      ...(input.attachmentSetId ? { attachmentSetId: input.attachmentSetId } : {}),
      ...(input.output ? { output: input.output } : {}),
      ...provenanceFields(input),
    };
  }

  /** Persist a task held over a budget cap (Phase 8.1), carrying the reason. */
  async createHeld(
    id: string,
    input: CreateTaskInputWithAttachments,
    projectId: string | undefined,
    heldReason: string,
    now: number,
  ): Promise<ScheduledTask> {
    const task: ScheduledTask = {
      ...this.parkedTask(id, input, "held", projectId, now),
      heldReason,
    };
    await this.writeEntity(task);
    return task;
  }

  /**
   * Persist a freshly-accepted task as `pending`: its guards (limit/budget/capacity)
   * already passed synchronously, and its dispatch (classify + spawn) is about to run
   * in the BACKGROUND. The `id` is pre-generated so the run is born linked, and the
   * chosen `target` (a loop, an approved proposal) rides along so the background
   * dispatch routes to it instead of re-classifying. Flips to `dispatched` on success
   * or `failed` if it can't route.
   */
  async createPending(
    id: string,
    input: CreateTaskInputWithAttachments,
    projectId: string | undefined,
    now: number,
    target?: TaskTarget,
  ): Promise<ScheduledTask> {
    const task: ScheduledTask = {
      id,
      title: input.title ?? "",
      text: input.text,
      paths: input.paths ?? [],
      toolGrants: input.toolGrants ?? [],
      ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
      ...(input.prBaseBranch ? { prBaseBranch: input.prBaseBranch } : {}),
      attachments: input.attachments ?? [],
      scheduledAt: now,
      status: "pending",
      createdAt: new Date(now).toISOString(),
      ...(projectId ? { projectId } : {}),
      ...(input.attachmentSetId ? { attachmentSetId: input.attachmentSetId } : {}),
      ...(input.output ? { output: input.output } : {}),
      ...(target ? { target } : {}),
      ...provenanceFields(input),
    };
    await this.writeEntity(task);
    return task;
  }

  /**
   * Patch a task's title in place. Used by the background dispatch path: the task is
   * persisted with a synchronous fallback title for an instant card, then the Haiku
   * namer refines it off the response path before the run starts.
   */
  async setTitle(id: string, title: string): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({ ...existing, title }));
  }

  /**
   * Patch the roadmap back-reference in place — the reverse of
   * `RoadmapItem.runs[].taskId`, so a run can name the issue it solves. Called
   * by `RoadmapGateService.release()` right after `createTask` returns.
   *
   * A patch (rather than a 7th positional arg on `createTask`) keeps the
   * scheduler's already-wide signature alone and, more importantly, keeps this
   * a one-way write FROM the roadmap module — the gate's own docblock refuses a
   * hook in the other direction because it would close a second circular
   * provider edge. Server-written only: `roadmapItemId` is provenance, never
   * accepted from a client (Law 4).
   */
  async setRoadmapRef(
    id: string,
    roadmapItemId: string,
    roadmapItemLabel: string,
  ): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      roadmapItemId,
      roadmapItemLabel,
    }));
  }

  /** Bind a PR review pass to the task that opened the PR, and to that task's ticket. */
  async setReworkOf(
    id: string,
    origin: { taskId: string; roadmapItemId?: string; roadmapItemLabel?: string },
  ): Promise<ScheduledTask> {
    const { taskId, roadmapItemId, roadmapItemLabel } = origin;
    return this.updateEntity(id, (existing) => ({
      ...existing,
      reworkOfTaskId: taskId,
      ...(roadmapItemId ? { roadmapItemId, roadmapItemLabel } : {}),
    }));
  }

  /**
   * Phase 129 P2 — patch the PR-inbox code review provenance (`prReview`). Written by
   * the inbox review flow (create → `running`), the terminal hook (→ `awaiting-approval`
   * / `failed`) and the approval decision (→ `posted` / `discarded`). Server-only.
   */
  async setPrReview(
    id: string,
    patch: (current: ScheduledTask["prReview"]) => ScheduledTask["prReview"],
  ): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      prReview: patch(existing.prReview),
    }));
  }

  /** todo-11 — patch the PR-inbox rebase provenance (`prRebase`). Server-only, like `setPrReview`. */
  async setPrRebase(
    id: string,
    patch: (current: ScheduledTask["prRebase"]) => ScheduledTask["prRebase"],
  ): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      prRebase: patch(existing.prRebase),
    }));
  }

  /** PR inbox redesign — patch the address-comments provenance (`prAddressComments`). Server-only. */
  async setPrAddressComments(
    id: string,
    patch: (current: ScheduledTask["prAddressComments"]) => ScheduledTask["prAddressComments"],
  ): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      prAddressComments: patch(existing.prAddressComments),
    }));
  }

  /** "Fix CI" — patch the fix-ci provenance (`prFixCi`). Server-only. */
  async setPrFixCi(
    id: string,
    patch: (current: ScheduledTask["prFixCi"]) => ScheduledTask["prFixCi"],
  ): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      prFixCi: patch(existing.prFixCi),
    }));
  }

  /** todo-10 — stamp a base-branch "Fix CI" task (`baseFixCi`). Server-only. */
  async setBaseFixCi(id: string, baseFixCi: ScheduledTask["baseFixCi"]): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({ ...existing, baseFixCi }));
  }

  /** CI auto-fix — patch the triage provenance (`prCiTriage`). Server-only. */
  async setPrCiTriage(
    id: string,
    patch: (current: ScheduledTask["prCiTriage"]) => ScheduledTask["prCiTriage"],
  ): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      prCiTriage: patch(existing.prCiTriage),
    }));
  }

  /**
   * Patch the stage-1 classification trace in place.
   *
   * `markDispatched` already writes the trace for the UNDIRECTED classify path,
   * but a caller that classified the task ITSELF and then dispatched it with an
   * `explicitTarget` (the roadmap gate's department-first release) never reaches
   * that branch — `TaskSchedulerService.dispatch` only builds a trace when it
   * did the classifying. Without this the run detail's classification panel goes
   * blank for exactly the runs whose routing is most worth explaining.
   *
   * Safe to call after dispatch: `markDispatched` merges its own trace only when
   * it HAS one (`...(classification ? … : {})`), so it never clears this one, and
   * for a synchronous (`background: false`) create — which every roadmap release
   * is — it has already run by the time the caller gets its task id back.
   */
  async setClassification(id: string, classification: ClassificationTrace): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({ ...existing, classification }));
  }

  /** Persist a task queued for a machine-fuse slot. */
  async createQueued(
    id: string,
    input: CreateTaskInputWithAttachments,
    projectId: string | undefined,
    now: number,
    extra: QueuedExtra = {},
  ): Promise<ScheduledTask> {
    const task = {
      ...this.parkedTask(id, input, "queued", projectId, now),
      ...queuedFields(extra),
    };
    await this.writeEntity(task);
    return task;
  }

  /**
   * Phase 9: persist a freshly-created task that hit an exhausted usage window as a
   * `scheduled` task due at the window reset. The existing tick re-fires it; the
   * `deferredReason`/`limitDeferrals` mark it as window-deferred (not operator-timed).
   */
  async createDeferredLimit(
    id: string,
    input: CreateTaskInputWithAttachments,
    projectId: string | undefined,
    resumeAt: number,
    now: number,
  ): Promise<ScheduledTask> {
    const task: ScheduledTask = {
      id,
      title: input.title ?? "",
      text: input.text,
      paths: input.paths ?? [],
      toolGrants: input.toolGrants ?? [],
      ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
      ...(input.prBaseBranch ? { prBaseBranch: input.prBaseBranch } : {}),
      attachments: input.attachments ?? [],
      scheduledAt: resumeAt,
      status: "scheduled",
      createdAt: new Date(now).toISOString(),
      deferredReason: "limit",
      limitDeferrals: 1,
      ...(projectId ? { projectId } : {}),
      ...(input.attachmentSetId ? { attachmentSetId: input.attachmentSetId } : {}),
      ...(input.output ? { output: input.output } : {}),
      ...provenanceFields(input),
    };
    await this.writeEntity(task);
    return task;
  }

  /**
   * Phase 9: re-defer an existing task whose dispatch hit an exhausted window — back
   * to `scheduled`, due at the new `resumeAt`, incrementing the deferral counter.
   * Deferral is cheap (no spawn, no token), so this is unbounded.
   */
  async markDeferredLimit(id: string, resumeAt: number): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      status: "scheduled",
      scheduledAt: resumeAt,
      deferredReason: "limit",
      limitDeferrals: (existing.limitDeferrals ?? 0) + 1,
    }));
  }

  /** Move an existing task to `held` with a reason (the tick fire path). */
  async markHeld(id: string, heldReason: string): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({ ...existing, status: "held", heldReason }));
  }

  /** Move an existing task to `queued` (the tick / release-at-capacity paths). */
  async markQueued(id: string, extra: QueuedExtra = {}): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      status: "queued",
      ...queuedFields(extra),
    }));
  }

  /** Stamp the `spend-past-cap` approval onto a held task. */
  async setApproval(id: string, approvalId: string): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({ ...existing, approvalId }));
  }

  /**
   * Phase 24 Part D: reassign a task's engagement — an explicit operator action
   * (unlike the path-derived `matchProject` attribution at creation time). `null`
   * clears it back to "bez projektu".
   */
  async setProjectId(id: string, projectId: string | null): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => {
      const merged: ScheduledTask = { ...existing };
      if (projectId) merged.projectId = projectId;
      else delete merged.projectId;
      return merged;
    });
  }

  /**
   * Persist an immediately-dispatched task as a `dispatched` record (with the
   * pre-generated `id` its run was born linked to). `scheduledAt` is the dispatch
   * time — there was never a future fire time.
   */
  async createDispatched(
    id: string,
    input: CreateTaskInputWithAttachments,
    runRef: string,
    target: TaskTarget,
    now: number,
    projectId?: string,
    /** F2c — the switchboard's stage-1 classification trace (additive, optional). */
    classification?: ClassificationTrace,
    /** ZB-04a / O-06 — the dispatched unit's owning department (see `ownerDepartmentOf`). */
    department?: DepartmentId,
  ): Promise<ScheduledTask> {
    const task: ScheduledTask = {
      id,
      title: input.title ?? "",
      text: input.text,
      paths: input.paths ?? [],
      toolGrants: input.toolGrants ?? [],
      ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
      ...(input.prBaseBranch ? { prBaseBranch: input.prBaseBranch } : {}),
      attachments: input.attachments ?? [],
      scheduledAt: now,
      status: "dispatched",
      createdAt: new Date(now).toISOString(),
      runRef,
      target,
      ...(projectId ? { projectId } : {}),
      ...(input.attachmentSetId ? { attachmentSetId: input.attachmentSetId } : {}),
      ...(input.output ? { output: input.output } : {}),
      ...(classification ? { classification } : {}),
      ...(department ? { department } : {}),
      ...provenanceFields(input),
    };
    await this.writeEntity(task);
    return task;
  }

  /**
   * Park a dispatched task at the `pr` output gate: status `awaiting-output` with the
   * captured `pendingOutput` (branch + repo + approval). The run already finished
   * `done` — this is the durable gate state, so it survives a restart untouched.
   */
  async markAwaitingOutput(
    id: string,
    pendingOutput: NonNullable<ScheduledTask["pendingOutput"]>,
  ): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      status: "awaiting-output",
      pendingOutput,
    }));
  }

  /**
   * Resolve the output gate (approve or reject decided): drop back to `dispatched`
   * and clear `pendingOutput`. The run's outcome is written separately by the caller.
   */
  async resolveOutput(id: string): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => {
      const merged: ScheduledTask = { ...existing, status: "dispatched" };
      delete merged.pendingOutput;
      return merged;
    });
  }

  /**
   * Write a dispatched run's terminal outcome onto its task — idempotent: the
   * first write wins (the fast path and the catch-up sweep may both fire). The
   * "already has an outcome" guard is evaluated atomically with the write (Task 3):
   * `mutate` aborts via {@link NoopUpdate} rather than writing the same outcome
   * (or racing a second, different one) back.
   */
  async writeOutcome(id: string, outcome: TaskOutcome): Promise<ScheduledTask> {
    try {
      return await this.updateEntity(id, (existing) => {
        if (existing.outcome) throw new NoopUpdate(existing);
        return { ...existing, outcome };
      });
    } catch (error) {
      if (error instanceof NoopUpdate) return error.current;
      throw error;
    }
  }

  /** Stamp a task dispatched: record the chosen target and the started run's ref. */
  async markDispatched(
    id: string,
    runRef: string,
    target: TaskTarget,
    /** F2c — the switchboard's stage-1 classification trace (additive, optional). */
    classification?: ClassificationTrace,
    /** ZB-04a / O-06 — the dispatched unit's owning department (see `ownerDepartmentOf`). */
    department?: DepartmentId,
  ): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => {
      const merged: ScheduledTask = {
        ...existing,
        status: "dispatched",
        runRef,
        target,
        ...(classification ? { classification } : {}),
        ...(department ? { department } : {}),
      };
      delete merged.continueRun;
      return merged;
    });
  }

  /**
   * Queue an operator "continue" of the task's failed/interrupted run: back to
   * `queued` with the {@link ScheduledTask.continueRun} marker, the prior outcome and
   * error cleared so the continued run's terminal writes back (first-write-wins).
   */
  async markQueuedContinue(
    id: string,
    continueRun: NonNullable<ScheduledTask["continueRun"]>,
  ): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => {
      const merged: ScheduledTask = { ...existing, status: "queued", continueRun };
      // An operator continue always takes a run slot, even for a task that first ran
      // uncounted (automation-fired, or a goal task from before goals took slots).
      delete merged.immediate;
      delete merged.outcome;
      delete merged.error;
      // A continue after a give-up is the operator's: the watcher starts over. Otherwise the
      // restart count (backoff) stays and only the owed continue is paid.
      if (merged.stuck?.gaveUpAt) delete merged.stuck;
      else if (merged.stuck) merged.stuck = { ...merged.stuck, pendingRestart: undefined };
      return merged;
    });
  }

  /** Record the stuck-run watcher's state on a task. */
  async markStuck(id: string, stuck: StuckState): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({ ...existing, stuck }));
  }

  /** Stamp a task failed with a short reason (kept for the queue's display). */
  async markFailed(id: string, error: string): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      status: "failed",
      error,
      attempts: (existing.attempts ?? 0) + 1,
    }));
  }

  /**
   * M8: requeue a transient dispatch failure for another attempt — re-`scheduled` at
   * `nextAt` (backoff), incrementing the attempt counter and stamping the error. The
   * existing tick re-fires it when `nextAt` arrives; the caller dead-letters once the
   * attempt cap is reached, so this can never loop unbounded.
   */
  async markRetry(id: string, nextAt: number, error: string): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      status: "scheduled",
      scheduledAt: nextAt,
      error,
      attempts: (existing.attempts ?? 0) + 1,
    }));
  }

  /** M8: terminal dead-letter — a transient dispatch failure that exhausted its retries. */
  async markDeadLettered(id: string, error: string): Promise<ScheduledTask> {
    return this.updateEntity(id, (existing) => ({
      ...existing,
      status: "dead-letter",
      error,
      attempts: (existing.attempts ?? 0) + 1,
    }));
  }

  /**
   * Mark a still-waiting task cancelled. Phase 8 widens "waiting" from `scheduled`
   * to also cover `queued` and `held` (a task that never dispatched); a task that
   * already dispatched/failed/cancelled is returned as-is. Cancelling a HELD task's
   * approval is routed through the approvals service by the caller (single source of
   * truth) — this only flips the record.
   */
  async cancel(id: string): Promise<ScheduledTask> {
    try {
      return await this.updateEntity(id, (existing) => {
        if (!CANCELLABLE.has(existing.status)) throw new NoopUpdate(existing);
        return { ...existing, status: "cancelled" };
      });
    } catch (error) {
      if (error instanceof NoopUpdate) return error.current;
      throw error;
    }
  }

  protected idOf(task: ScheduledTask): string {
    return task.id;
  }

  protected serialize(task: ScheduledTask): string {
    return JSON.stringify(task);
  }

  protected tryParse(raw: string): ScheduledTask | null {
    return this.parseJson(ScheduledTaskSchema, raw);
  }

  /** Newest first — the queue reads most-recent at the top. */
  protected compare(a: ScheduledTask, b: ScheduledTask): number {
    return b.createdAt.localeCompare(a.createdAt);
  }

  protected notFound(id: string): Error {
    return new ScheduledTaskNotFoundError(id);
  }

  protected invalidId(id: string): Error {
    return new InvalidScheduledTaskIdError(id);
  }
}
