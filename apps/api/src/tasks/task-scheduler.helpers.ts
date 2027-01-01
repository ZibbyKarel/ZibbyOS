import type {
  Agent,
  AgentRun,
  Attachment,
  ClassificationTrace,
  CreateTaskInput,
  LoopRun,
  ScheduledTask,
  TaskSource,
  TaskTarget,
  Workflow,
  WorkflowRun,
} from "@zibby/contracts";
import { type StuckState } from "@zibby/contracts";
import { type RunSlot } from "../run-slots/run-slots.service";

/** Cap on a prior run's output pasted into an agent prompt. */
export const FROM_RUN_MAX_CHARS = 20_000;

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
export function queuedContinueOf(task: ScheduledTask | null, runRef: string): boolean {
  return (
    task?.status === "queued" &&
    task.continueRun?.runRef === runRef &&
    task.continueRun.parked !== true
  );
}

/** The outcome of a run the stuck-run watcher gave up on. */
export function stuckSummary(stuck: StuckState): string {
  return `stopped: no activity for ${stuck.idleMinutes} min after ${stuck.restarts} restarts`;
}

/** The operator's own task: `department` for an explicit `@department` target, else `operator`. */
export function operatorTaskSource(target: TaskTarget | undefined): "operator" | "department" {
  return target?.kind === "department" ? "department" : "operator";
}
export type CreateTaskInputResolved = ServerCreateTaskInput & { attachments: Attachment[] };

/** A dispatch that started a run. */
export type Dispatched = {
  runRef: string;
  target: TaskTarget;
  classification?: ClassificationTrace;
};
/**
 * A dispatch that resolved its target but could not start it yet (no free run
 * slot — global or project cap). The caller persists it `queued` with the target, so the next attempt
 * dispatches straight to it without re-classifying.
 */
export type QueuedDispatch = {
  queued: true;
  target: TaskTarget;
  classification?: ClassificationTrace;
};

export function isQueued(x: Dispatched | QueuedDispatch): x is QueuedDispatch {
  return "queued" in x;
}

/** The task text, plus the operator's note when a queued continue fell back to a fresh run. */
export function continuedText(task: ScheduledTask): string {
  const note = task.continueRun?.note?.trim();
  return note ? `${task.text}\n\nOperator note: ${note}` : task.text;
}

/** See {@link TaskSchedulerService.resolveDepartmentTargetOrNull}. */
export interface DepartmentResolution {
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
export const SUMMARY_MAX_CHARS = 200;

/** The action name the spend-past-cap floor rule keys on (decision 5). */
export const SPEND_PAST_CAP = "spend-past-cap";

/** M8: total dispatch attempts for a transient failure before the task dead-letters. */
export const MAX_DISPATCH_ATTEMPTS = 3;
/** M8: base backoff (ms) for a retried dispatch; the nth retry waits `base * 2^(n-1)`. */
export const DISPATCH_BACKOFF_MS = 30_000;

/** Release no-op handed to an `immediate` run: it never touched `RunSlots`. */
export const UNCOUNTED_SLOT: RunSlot = () => {};

/** Task 9: an attachment set with no referencing task is orphaned once past this age. */
export const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;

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

/** Display id of a routing target (the orchestrator is synthetic, with no id). */
export function targetIdOf(target: TaskTarget): string {
  return target.kind === "orchestrator" ? "orchestrator" : target.id;
}

/**
 * Project a stored workflow definition onto the routing-target shape — Phase 91's
 * 1-owned direct-dispatch path (mirrors `TaskClassifierService`'s own candidate
 * projection, minus the internal `search` blob this call site has no use for).
 */
export function workflowTaskTarget(p: Workflow): TaskTarget {
  return { kind: "workflow", id: p.id, name: p.name ?? p.id, glyph: "flow", avatar: p.avatar };
}

/**
 * F2b — the agent counterpart of {@link workflowTaskTarget}: project a stored
 * agent definition onto the routing-target shape for the 1-owned direct-dispatch
 * path (a department that owns exactly one agent and no workflow).
 */
export function agentTaskTarget(a: Agent): TaskTarget {
  return {
    kind: "agent",
    id: a.id,
    name: a.name ?? a.id,
    glyph: a.glyph ?? "bot",
    avatar: a.avatar,
  };
}

/** The activity ref the target contributes (agentId / workflowId), if any. */
export function refForTarget(target: TaskTarget): {
  agentId?: string;
  workflowId?: string;
} {
  if (target.kind === "agent") return { agentId: target.id };
  if (target.kind === "workflow") return { workflowId: target.id };
  return {};
}

/**
 * Total cost across a workflow run's stages, or `undefined` when none carry
 * `costUsd` (a run from before the costing feature) — so an old run doesn't show a
 * misleading "$0.00". Shared with `task-scheduler.service.ts`'s cost-line write on
 * workflow outcome (Phase 12) so the two never compute it differently.
 */
export function sumStageCosts(stageRuns: readonly { costUsd?: number }[]): number | undefined {
  const withCost = stageRuns.filter((s) => s.costUsd != null);
  return withCost.length ? withCost.reduce((sum, s) => sum + (s.costUsd ?? 0), 0) : undefined;
}
