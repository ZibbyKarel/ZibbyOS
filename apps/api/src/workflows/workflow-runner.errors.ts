import { type StageRun } from "@zibby/contracts";

/** Raised when a workflow run id is unknown — controllers map it to a 404. */
export class WorkflowRunNotFoundError extends Error {
  constructor(id: string) {
    super(`Workflow run "${id}" not found`);
    this.name = "WorkflowRunNotFoundError";
  }
}

/**
 * Raised when resume-with-note targets a run that is not retries-parked —
 * controllers map it to a 409. Approval-parked runs resume only through the
 * approvals path, so there is exactly one gate per parking machine.
 */
export class RunNotRetriesParkedError extends Error {
  constructor(id: string) {
    super(`Workflow run "${id}" is not retries-parked`);
    this.name = "RunNotRetriesParkedError";
  }
}

/**
 * Phase 43 — raised when {@link WorkflowRunnerService.stop} targets a run with no
 * live stage child to kill (already terminal, parked, or paused-limit) — controllers
 * map it to a 409. Only a truly `running` run owns a process to interrupt.
 */
export class WorkflowRunNotStoppableError extends Error {
  constructor(id: string) {
    super(`Workflow run "${id}" is not running`);
    this.name = "WorkflowRunNotStoppableError";
  }
}

/**
 * Raised when a pause targets a run that is neither running nor parked on a
 * mid-stage approval (there is no next stage boundary to stop at) → 409.
 */
export class WorkflowRunNotPausableError extends Error {
  constructor(id: string) {
    super(`Workflow run "${id}" cannot be paused (not running)`);
    this.name = "WorkflowRunNotPausableError";
  }
}

/**
 * Raised when an operator message targets a finished run (nothing will start again
 * to receive it) or names a phase that is not an agent phase of the workflow → 409.
 */
export class WorkflowRunNotMessageableError extends Error {
  constructor(id: string, why = "the run is finished") {
    super(`Workflow run "${id}" cannot take a message (${why})`);
    this.name = "WorkflowRunNotMessageableError";
  }
}

/**
 * A stage that could not even be built (unknown `/skill`, missing agent). It is
 * deterministic, so the driver fails the run outright — never the loop/retry path,
 * which would re-run real (paid) earlier phases for nothing. Carries the `error`
 * stage record to append.
 */
export class StageBuildError extends Error {
  constructor(
    message: string,
    readonly stage: StageRun,
  ) {
    super(message);
    this.name = "StageBuildError";
  }
}
