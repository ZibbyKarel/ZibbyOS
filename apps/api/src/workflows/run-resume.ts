import { randomUUID } from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import * as path from "node:path";
import { type Workflow, type WorkflowRun } from "@zibby/contracts";
import { RunNotRetriesParkedError, WorkflowRunNotFoundError } from "./workflow-runner.errors";
import type { WorkflowRunnerService } from "./workflow-runner.service";

/** What RunResume reads from the runner, looked up at call time. */
export interface RunResumeHost {
  readonly runs: WorkflowRunnerService["runs"];
  readonly readAggregate: WorkflowRunnerService["readAggregate"];
  readonly workflows: WorkflowRunnerService["workflows"];
  readonly recordDeliveredNote: WorkflowRunnerService["recordDeliveredNote"];
  readonly pendingRetryBrief: WorkflowRunnerService["pendingRetryBrief"];
  readonly recomputeHandoff: WorkflowRunnerService["recomputeHandoff"];
  readonly stopRequested: WorkflowRunnerService["stopRequested"];
  readonly writeAggregate: WorkflowRunnerService["writeAggregate"];
  readonly log: WorkflowRunnerService["log"];
  readonly projectForRun: WorkflowRunnerService["projectForRun"];
  readonly pendingFailureText: WorkflowRunnerService["pendingFailureText"];
  readonly composeResumeContext: WorkflowRunnerService["composeResumeContext"];
  readonly trace: WorkflowRunnerService["trace"];
  readonly drive: WorkflowRunnerService["drive"];
  readonly consumedHandoff: WorkflowRunnerService["consumedHandoff"];
  readonly stepPast: WorkflowRunnerService["stepPast"];
  readonly runOutputs: WorkflowRunnerService["runOutputs"];
  readonly queueOperatorMessage: WorkflowRunnerService["queueOperatorMessage"];
  readonly list: WorkflowRunnerService["list"];
  readonly core: WorkflowRunnerService["core"];
  readonly tailLog: WorkflowRunnerService["tailLog"];
}

/**
 * Bringing a parked, limit-paused or failed run back into the driver.
 */
export class RunResume {
  constructor(private readonly host: RunResumeHost) {}

  private get runs() {
    return this.host.runs;
  }
  private get readAggregate() {
    return this.host.readAggregate;
  }
  private get workflows() {
    return this.host.workflows;
  }
  private get recordDeliveredNote() {
    return this.host.recordDeliveredNote;
  }
  private get pendingRetryBrief() {
    return this.host.pendingRetryBrief;
  }
  private get recomputeHandoff() {
    return this.host.recomputeHandoff;
  }
  private get stopRequested() {
    return this.host.stopRequested;
  }
  private get writeAggregate() {
    return this.host.writeAggregate;
  }
  private get log() {
    return this.host.log;
  }
  private get projectForRun() {
    return this.host.projectForRun;
  }
  private get pendingFailureText() {
    return this.host.pendingFailureText;
  }
  private get composeResumeContext() {
    return this.host.composeResumeContext;
  }
  private get trace() {
    return this.host.trace;
  }
  private get drive() {
    return this.host.drive;
  }
  private get consumedHandoff() {
    return this.host.consumedHandoff;
  }
  private get stepPast() {
    return this.host.stepPast;
  }
  private get runOutputs() {
    return this.host.runOutputs;
  }
  private get queueOperatorMessage() {
    return this.host.queueOperatorMessage;
  }
  private get list() {
    return this.host.list;
  }
  private get core() {
    return this.host.core;
  }
  private get tailLog() {
    return this.host.tailLog;
  }

  /**
   * Resume a retries-parked run with an operator note: the note lands in
   * `<phaseId>.note.md` AND is appended to the failure context file (so the
   * retried phase sees failure + guidance in one handoff), the parked phase's
   * retry counter resets, and the driver re-enters the machine at `loop.to`.
   * Throws {@link RunNotRetriesParkedError} (→ 409) for any other state.
   */
  async resumeParked(workflowRunId: string, note?: string): Promise<WorkflowRun> {
    let run = this.runs.get(workflowRunId);
    if (!run) {
      const fromDisk = await this.readAggregate(workflowRunId);
      if (!fromDisk) throw new WorkflowRunNotFoundError(workflowRunId);
      this.runs.set(workflowRunId, fromDisk);
      run = fromDisk;
    }
    // Parked on a sub-run: resume the sub-run (hidden from the feed); `onChildStatus`
    // mirrors it back onto this parent.
    if (run.status === "parked" && run.parkedReason === "child" && run.pendingChild) {
      return this.resumeParked(run.pendingChild.childRunId, note);
    }
    // Parked on branches: resume every parked branch child; settleBranches un-parks us.
    if (run.status === "parked" && run.parkedReason === "child" && run.pendingBranches) {
      let resumed = 0;
      let firstError: unknown;
      for (const b of run.pendingBranches.branches) {
        if (!b.childRunId || (b.status !== "parked" && b.status !== "paused-limit")) continue;
        try {
          await this.resumeParked(b.childRunId, note);
          resumed++;
        } catch (error) {
          firstError ??= error;
        }
      }
      if (resumed === 0 && firstError) throw firstError;
      return run;
    }
    // Phase 9 widens the resumable parkings from `retries`-only to `retries | limit`;
    // a `paused` run re-enters the parked phase in place (no parked surface).
    if (run.status === "parked" && run.parkedReason === "paused") {
      return this.resumeInPlace(run, note);
    }
    const isLimit = run.parkedReason === "limit";
    if (run.status !== "parked" || (run.parkedReason !== "retries" && !isLimit) || !run.parked) {
      throw new RunNotRetriesParkedError(workflowRunId);
    }
    const workflow = await this.workflows.get(run.workflowId);
    const parked = run.parked;
    const phase = workflow.phases.find((p) => p.id === parked.phaseId);
    // A retries-parking re-enters the loop back-edge (needs a loop); a limit-parking
    // re-runs the parked phase itself, so it only needs the phase to still exist.
    if (!phase) throw new RunNotRetriesParkedError(workflowRunId);
    if (!isLimit && !phase.loop) throw new RunNotRetriesParkedError(workflowRunId);

    const trimmed = note?.trim();
    if (trimmed) {
      this.recordDeliveredNote(
        run,
        trimmed,
        isLimit ? parked.phaseId : (phase.loop?.to ?? parked.phaseId),
      );
      await fs
        .writeFile(path.join(run.cwd, `${parked.phaseId}.note.md`), `${trimmed}\n`, "utf8")
        .catch(() => {});
      await fs
        .appendFile(parked.failureFile, `\n\n## Operator note\n\n${trimmed}\n`, "utf8")
        .catch(() => {});
    }

    const retries = new Map(Object.entries(run.retries ?? {}));
    // A limit-parking does NOT reset the loop retry map (the pause never consumed it);
    // a retries-parking resets the parked phase's counter so the loop gets a fresh run.
    if (!isLimit) retries.set(parked.phaseId, 0);

    // Limit: re-run the parked phase in place; retries: take the loop back-edge.
    const cursor = isLimit ? parked.phaseId : (phase.loop as NonNullable<typeof phase.loop>).to;
    // Limit: the failure file is just a flap note — feed the real upstream handoff;
    // retries: the failure context IS the handoff the retried phase consumes.
    const handoffSource = isLimit
      ? (this.pendingRetryBrief(run, workflow, cursor) ??
        this.recomputeHandoff(run, workflow, cursor))
      : parked.failureFile;

    run.status = "running";
    this.stopRequested.delete(workflowRunId); // a stale stop mark must not end the new drive
    delete run.parkedReason;
    delete run.parked;
    run.retries = Object.fromEntries(retries);
    run.currentStage = cursor;
    await this.writeAggregate(run);
    this.log.info("parked workflow run resumed", {
      workflowRunId,
      phase: parked.phaseId,
      reason: isLimit ? "limit" : "retries",
      resumeTo: cursor,
      withNote: Boolean(trimmed),
    });

    const project = await this.projectForRun(run);
    // Phase 9.3: the retried/resumed phase carries the resume-context (progress +
    // committed checkpoints + the operator note, when given). A retries-parking also
    // carries its failure context; a limit-parking's "flap note" file isn't a failure.
    const pendingBrief = isLimit ? this.pendingRetryBrief(run, workflow, cursor) : null;
    const failureTail = isLimit
      ? pendingBrief
        ? await this.pendingFailureText(pendingBrief)
        : undefined
      : await fs.readFile(parked.failureFile, "utf8").catch(() => undefined);
    const resumeContext = await this.composeResumeContext(
      run,
      workflow.phases.map((p) => p.id),
      { note: trimmed, failureTail },
    );
    const traceId = this.trace.getTraceId() ?? randomUUID();
    void this.trace.run({ traceId, runId: workflowRunId }, () =>
      this.drive(run, workflow, project, { cursor, handoffSource, retries, resumeContext }),
    );
    return run;
  }

  /**
   * Step past `phase`: the next phase in `order` (null = chain done) plus its handoff.
   * {@link WorkflowRunnerService.stepPast} leaves the phase's `produces` on disk (partial
   * if need be); without one the previous phase's output is handed on. Shared by a loop's
   * `then: "continue"` and {@link skipParked}.
   */
  async continuePast(
    run: WorkflowRun,
    workflow: Workflow,
    phase: Workflow["phases"][number],
    handoff: string | null,
  ): Promise<{ cursor: string | null; handoffSource: string | null }> {
    const order = workflow.phases;
    const dir = await this.stepPast(run, workflow, phase);
    let handoffSource = handoff;
    if (phase.produces) {
      const own = path.join(dir, phase.produces);
      handoffSource = existsSync(own)
        ? own
        : (this.recomputeHandoff(run, workflow, phase.id) ?? handoff);
    }
    const next = order[order.findIndex((p) => p.id === phase.id) + 1];
    if (next)
      handoffSource = this.consumedHandoff(run, order, next, handoffSource, {
        phaseId: phase.id,
        dir,
      });
    return { cursor: next?.id ?? null, handoffSource };
  }

  /**
   * Skip the phase a run is parked on (retries exhausted, or a usage-limit flap): the run
   * continues at the next phase exactly like a loop's `then: "continue"`; with no next
   * phase it delivers its outputs. A run parked on a sub-run skips in the child (every
   * parked branch). Throws {@link RunNotRetriesParkedError} (→ 409) for any other state.
   */
  async skipParked(workflowRunId: string): Promise<WorkflowRun> {
    let run = this.runs.get(workflowRunId);
    if (!run) {
      const fromDisk = await this.readAggregate(workflowRunId);
      if (!fromDisk) throw new WorkflowRunNotFoundError(workflowRunId);
      this.runs.set(workflowRunId, fromDisk);
      run = fromDisk;
    }
    if (run.status === "parked" && run.parkedReason === "child" && run.pendingChild) {
      await this.skipParked(run.pendingChild.childRunId);
      return run; // the task stays on the parent; `onChildStatus` moves it
    }
    if (run.status === "parked" && run.parkedReason === "child" && run.pendingBranches) {
      let skipped = 0;
      let firstError: unknown;
      for (const b of run.pendingBranches.branches) {
        if (!b.childRunId || (b.status !== "parked" && b.status !== "paused-limit")) continue;
        try {
          await this.skipParked(b.childRunId);
          skipped++;
        } catch (error) {
          firstError ??= error;
        }
      }
      if (skipped === 0) throw firstError ?? new RunNotRetriesParkedError(workflowRunId);
      return run;
    }
    if (
      run.status !== "parked" ||
      (run.parkedReason !== "retries" && run.parkedReason !== "limit") ||
      !run.parked
    ) {
      throw new RunNotRetriesParkedError(workflowRunId);
    }
    const workflow = await this.workflows.get(run.workflowId);
    const parked = run.parked;
    const order = workflow.phases;
    const phase = order.find((p) => p.id === parked.phaseId);
    if (!phase) throw new RunNotRetriesParkedError(workflowRunId);
    const phaseIds = order.map((p) => p.id);
    if (!run.parked) throw new RunNotRetriesParkedError(workflowRunId);

    // Claimed before the await below, so a second skip is refused.
    run.status = "running";
    this.stopRequested.delete(workflowRunId); // a stale stop mark must not end the new drive
    delete run.parkedReason;
    delete run.parked;
    const { cursor, handoffSource } = await this.continuePast(
      run,
      workflow,
      phase,
      this.recomputeHandoff(run, workflow, phase.id),
    );
    run.currentStage = cursor;
    await this.writeAggregate(run);
    this.log.warn("parked workflow run: phase skipped (good enough)", {
      workflowRunId,
      phase: parked.phaseId,
      continueAt: cursor,
    });
    const traceId = this.trace.getTraceId() ?? randomUUID();
    if (!cursor) {
      void this.trace.run({ traceId, runId: workflowRunId }, () =>
        this.runOutputs(run, workflow, 0, phaseIds),
      );
      return run;
    }
    const project = await this.projectForRun(run);
    void this.trace.run({ traceId, runId: workflowRunId }, () =>
      this.drive(run, workflow, project, {
        cursor,
        handoffSource,
        retries: new Map(Object.entries(run.retries ?? {})),
      }),
    );
    return run;
  }

  /**
   * Re-drive a `paused` run at the phase it stopped before.
   * A pause recorded the exact handoff in `pendingGate` (a loop back-edge's failure
   * file included); otherwise it is recomputed from the nearest upstream phase.
   */
  private async resumeInPlace(run: WorkflowRun, note?: string): Promise<WorkflowRun> {
    const workflow = await this.workflows.get(run.workflowId);
    const gate = run.pendingGate;
    const cursor = gate?.cursor ?? run.currentStage ?? workflow.phases[0]?.id;
    if (!cursor) throw new RunNotRetriesParkedError(run.workflowRunId);
    const brief = this.pendingRetryBrief(run, workflow, cursor);
    const handoffSource = gate
      ? gate.handoffSource
      : (brief ?? this.recomputeHandoff(run, workflow, cursor));
    const reason = run.parkedReason;
    // A paused run's note is a message like any other: queued, delivered into the next agent stage.
    const trimmed = note?.trim();
    if (trimmed) this.queueOperatorMessage(run, trimmed, "all");
    run.status = "running";
    this.stopRequested.delete(run.workflowRunId); // a stale stop mark must not end the new drive
    delete run.parkedReason;
    delete run.pendingGate;
    run.currentStage = cursor;
    await this.writeAggregate(run);
    this.log.info("parked workflow run resumed in place", {
      workflowRunId: run.workflowRunId,
      reason,
      cursor,
    });
    const project = await this.projectForRun(run);
    const resumeContext = await this.composeResumeContext(
      run,
      workflow.phases.map((p) => p.id),
      brief ? { failureTail: await this.pendingFailureText(brief) } : {},
    );
    const retries = new Map(Object.entries(run.retries ?? {}));
    const traceId = this.trace.getTraceId() ?? randomUUID();
    void this.trace.run({ traceId, runId: run.workflowRunId }, () =>
      this.drive(run, workflow, project, { cursor, handoffSource, retries, resumeContext }),
    );
    return run;
  }

  /**
   * Phase 9: the workflow runs currently paused on the usage limit (each carries its
   * `resumeAt` + `limitResumeCycles`). The {@link LimitResumeService} scans this on a
   * tick and resumes the due ones.
   */
  listLimitPaused(): WorkflowRun[] {
    return this.list().filter((r) => r.status === "paused-limit");
  }

  /**
   * Phase 9: auto-resume a limit-paused workflow run. Bumps the resume-cycle counter,
   * discards any mid-stage paused stage record (so the resume scan / a restart can't
   * re-detect it), and re-drives from the current phase — re-running it fresh (with
   * resume-context once 9.3 lands). If the window is still exhausted the driver's
   * boundary check re-pauses it immediately (cheap, no token), burning one cycle.
   */
  async resumeLimitPaused(workflowRunId: string): Promise<WorkflowRun> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    this.runs.set(workflowRunId, run);
    if (run.status !== "paused-limit") return run;
    const workflow = await this.workflows.get(run.workflowId);
    // A stop may have landed during the await above — never revive a stopped run.
    if (run.status !== "paused-limit") return run;
    run.limitResumeCycles = (run.limitResumeCycles ?? 0) + 1;
    run.status = "running";
    run.resumeAt = null;
    for (const s of run.stageRuns) {
      if (s.status === "paused-limit") await this.core.discardPausedLimit(s.runId).catch(() => {});
    }
    await this.writeAggregate(run);
    const project = await this.projectForRun(run);
    const cursor = run.currentStage ?? workflow.phases[0]?.id ?? null;
    const retries = new Map(Object.entries(run.retries ?? {}));
    this.log.info("auto-resumed limit-paused workflow run", {
      workflowRunId,
      phase: cursor,
      cycle: run.limitResumeCycles,
    });
    if (cursor) {
      const brief = this.pendingRetryBrief(run, workflow, cursor);
      const handoffSource = brief ?? this.recomputeHandoff(run, workflow, cursor);
      // Phase 9.3: the resumed phase is a continuation — prefix it with what's already
      // done + committed so it doesn't re-implement completed work.
      const resumeContext = await this.composeResumeContext(
        run,
        workflow.phases.map((p) => p.id),
        brief ? { failureTail: await this.pendingFailureText(brief) } : {},
      );
      const traceId = this.trace.getTraceId() ?? randomUUID();
      void this.trace.run({ traceId, runId: workflowRunId }, () =>
        this.drive(run, workflow, project, { cursor, handoffSource, retries, resumeContext }),
      );
    }
    return run;
  }

  /**
   * Continue a failed/interrupted run from where it stopped: phases that finished stay
   * done, the driver re-enters at the phase that failed (or the one after the last
   * finished phase) with a fresh retry budget and the resume-context (progress +
   * committed checkpoints + the failed attempt's log tail). Returns null when there is
   * no phase to continue at — failed before any stage ran, or every phase finished
   * (the caller falls back to a fresh re-run). An operator `note` joins the resume
   * context and is recorded as a message delivered to the re-entered phase.
   */
  async continueFailed(workflowRunId: string, note?: string): Promise<WorkflowRun | null> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    if (run.status !== "failed" && run.status !== "interrupted") return null;
    const workflow = await this.workflows.get(run.workflowId);
    const order = workflow.phases;
    const last = [...run.stageRuns].reverse().find((s) => !s.runId.endsWith(".escalated"));
    if (!last) return null;
    const lastIdx = order.findIndex((p) => p.id === last.phaseId);
    // A qualify phase that ran clean but graded gap/drift counts as failed.
    // A stage the run already stepped past is not re-run either (its verdict stays as recorded).
    const passed =
      last.steppedPast === true ||
      (last.status === "done" && (!last.verdict || last.verdict === "pass"));
    const cursor = order[passed ? lastIdx + 1 : lastIdx]?.id;
    if (!cursor) return null;

    this.runs.set(workflowRunId, run);
    run.status = "running";
    this.stopRequested.delete(workflowRunId); // a stale stop mark must not end the new drive
    run.currentStage = cursor;
    run.retries = {};
    delete run.failedReason;
    delete run.pendingGate; // the continue owns the cursor now
    const trimmed = note?.trim();
    if (trimmed) this.recordDeliveredNote(run, trimmed, cursor);
    await this.writeAggregate(run);
    this.log.info("failed workflow run continued", { workflowRunId, phase: cursor });

    const project = await this.projectForRun(run);
    const resumeContext = await this.composeResumeContext(
      run,
      order.map((p) => p.id),
      {
        ...(trimmed ? { note: trimmed } : {}),
        ...(passed ? {} : { failureTail: await this.tailLog(last.runId) }),
      },
    );
    const handoffSource =
      this.pendingRetryBrief(run, workflow, cursor) ?? this.recomputeHandoff(run, workflow, cursor);
    const traceId = this.trace.getTraceId() ?? randomUUID();
    void this.trace.run({ traceId, runId: workflowRunId }, () =>
      this.drive(run, workflow, project, {
        cursor,
        handoffSource,
        retries: new Map(),
        resumeContext,
      }),
    );
    return run;
  }

  /**
   * Phase 9: park a limit-paused workflow run that flapped past `LIMIT_RESUME_MAX`.
   * Durable, operator-resumable (`parkedReason: "limit"`, re-enters at the parked
   * phase). Writes a short flap note as the parked surface and discards any stale
   * paused stage record.
   */
  async parkLimitFlapped(workflowRunId: string): Promise<WorkflowRun> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    this.runs.set(workflowRunId, run);
    const phaseId = run.currentStage ?? run.stageRuns[run.stageRuns.length - 1]?.phaseId ?? "?";
    const cycles = run.limitResumeCycles ?? 0;
    const failureFile = path.join(run.cwd, `${phaseId}.limit.txt`);
    await fs
      .writeFile(
        failureFile,
        `Workflow "${run.workflowId}" paused on the usage limit; auto-resume flapped ${cycles} time(s) and was parked for review.\n`,
        "utf8",
      )
      .catch(() => {});
    for (const s of run.stageRuns) {
      if (s.status === "paused-limit") await this.core.discardPausedLimit(s.runId).catch(() => {});
    }
    run.status = "parked";
    run.parkedReason = "limit";
    run.parked = { phaseId, attempts: Math.max(1, cycles), failureFile };
    run.resumeAt = null;
    run.currentStage = phaseId;
    await this.writeAggregate(run);
    this.log.warn("workflow run parked after usage-limit flap", { workflowRunId, phaseId, cycles });
    return run;
  }
}
