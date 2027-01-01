import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { type StageRun, type WorkflowRun, WorkflowRunSchema } from "@zibby/contracts";
import { isPrimaryInstance } from "../shared/instance-role";
import { AGGREGATE_FILE } from "./workflow-runner.helpers";
import type { WorkflowRunnerService } from "./workflow-runner.service";

/** What BootRecovery reads from the runner, looked up at call time. */
export interface BootRecoveryHost {
  readonly core: WorkflowRunnerService["core"];
  readonly dir: WorkflowRunnerService["dir"];
  readonly runs: WorkflowRunnerService["runs"];
  readonly writeAggregate: WorkflowRunnerService["writeAggregate"];
  readonly onChildStatus: WorkflowRunnerService["onChildStatus"];
  readonly settleBranches: WorkflowRunnerService["settleBranches"];
  readonly stageDirName: WorkflowRunnerService["stageDirName"];
  readonly workflows: WorkflowRunnerService["workflows"];
  readonly recomputeHandoff: WorkflowRunnerService["recomputeHandoff"];
  readonly projectForRun: WorkflowRunnerService["projectForRun"];
  readonly trace: WorkflowRunnerService["trace"];
  readonly drive: WorkflowRunnerService["drive"];
  readonly log: WorkflowRunnerService["log"];
}

/**
 * Brings runs back from disk after a restart and adopts the stages that survived it.
 */
export class BootRecovery {
  constructor(private readonly host: BootRecoveryHost) {}

  private get core() {
    return this.host.core;
  }
  private get dir() {
    return this.host.dir;
  }
  private get runs() {
    return this.host.runs;
  }
  private get writeAggregate() {
    return this.host.writeAggregate;
  }
  private get onChildStatus() {
    return this.host.onChildStatus;
  }
  private get settleBranches() {
    return this.host.settleBranches;
  }
  private get stageDirName() {
    return this.host.stageDirName;
  }
  private get workflows() {
    return this.host.workflows;
  }
  private get recomputeHandoff() {
    return this.host.recomputeHandoff;
  }
  private get projectForRun() {
    return this.host.projectForRun;
  }
  private get trace() {
    return this.host.trace;
  }
  private get drive() {
    return this.host.drive;
  }
  private get log() {
    return this.host.log;
  }

  /**
   * True when `stageRunId`'s stage record survived {@link RunnerCore.init} as a
   * LIVE orphan (Phase 6: a detached child that outlived a hard crash — its pgid
   * is still alive, so `init()` reattaches an exit monitor instead of reconciling
   * it to `interrupted`). `core.get` throws `RunNotFoundError` for anything not in
   * the rebuilt registry (dead orphan, no stage record at all), which reads here
   * as "not surviving".
   */
  private stageStillRunning(stageRunId: string): boolean {
    try {
      const status = this.core.get(stageRunId).status;
      return status === "running" || status === "awaiting-approval";
    } catch {
      return false;
    }
  }

  /**
   * Rebuild aggregates from `<runRoot>/run.json` sidecars. A mid-flight run
   * normally fails (its child died with the previous backend) — UNLESS its
   * current stage survived as a live orphan (see {@link stageStillRunning}), in
   * which case the aggregate is left `running` and the reattached exit monitor
   * drives it to its normal terminal transition.
   */
  async reconstruct(): Promise<void> {
    const adopt: WorkflowRun[] = [];
    const entries = await fs.readdir(this.dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = path.join(this.dir, entry.name, AGGREGATE_FILE);
      const raw = await fs.readFile(file, "utf8").catch(() => null);
      if (raw === null) continue;
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        continue;
      }
      const parsed = WorkflowRunSchema.safeParse(data);
      if (!parsed.success) continue;
      let run = parsed.data;
      if (!isPrimaryInstance()) {
        // Secondary instance: the primary may be executing this run right now —
        // mirror it read-only, never fail or re-sync it (shared/instance-role).
        this.runs.set(run.workflowRunId, run);
        continue;
      }
      // A run left "running" lost its mid-flight child with the previous backend —
      // UNLESS that child survived as a live orphan (Phase 6): its stage record is
      // still `running` after `core.init()` reattached a pgid monitor, so honor
      // that instead of failing a run that is actually still executing.
      const survivingOrphan =
        run.status === "running" &&
        run.currentStageRunId !== undefined &&
        this.stageStillRunning(run.currentStageRunId);
      // An APPROVAL-parked run is the same situation (its blocking child died
      // with the API) → honest reconciliation is `failed`. A RETRIES-parked run
      // has no child at all — it is durable and stays parked, resumable. A
      // `paused-limit` aggregate (Phase 9) is likewise durable: a mid-stage pause's
      // stage record (with its stashed spec) is rebuilt by core.init above, and a
      // boundary pause has no child at all — both survive by status alone, so they
      // fall through and stay resumable by the auto-resume tick.
      // `output` parking (a PR-gate wait after the chain already finished) has no live
      // child either — it is durable like `retries` and survives the restart parked.
      // `gate`/`budget` (P1-02/03) park at a phase boundary with no child — durable too.
      // `paused` (operator pause) parks at a boundary with no child — durable too.
      const durableParks: (string | undefined)[] = [
        "retries",
        "output",
        "gate",
        "budget",
        "child",
        "paused",
      ];
      const approvalParked = run.status === "parked" && !durableParks.includes(run.parkedReason);
      // Durable runs: a stage child that survived the restart (running, held on an
      // approval, or already settled `done` from its file) is ADOPTED — the aggregate
      // gets a driver again instead of failing. A dead stage (interrupted / unknown)
      // still reconciles to `failed` below.
      const adoptable =
        run.currentStageRunId !== undefined &&
        (run.status === "running" ||
          (run.status === "parked" && run.parkedReason === "approval")) &&
        this.stageAdoptable(run.currentStageRunId);
      if (adoptable) adopt.push(run);
      // A parent waiting on a sub-run has no child process of its own — it is settled
      // from the child's state right after this sweep.
      const waitsOnChild = run.pendingChild !== undefined || run.pendingBranches !== undefined;
      if (
        !adoptable &&
        ((run.status === "running" && !survivingOrphan && !waitsOnChild) || approvalParked)
      ) {
        const dead = this.deadStageRecord(run);
        run = {
          ...run,
          stageRuns: dead ? [...run.stageRuns, dead] : run.stageRuns,
          status: "failed",
          currentStage: null,
          currentStageRunId: undefined,
          currentStageStartedAt: undefined,
          parkedReason: undefined,
          parked: undefined,
        };
        await this.writeAggregate(run);
      }
      this.runs.set(run.workflowRunId, run);
    }
    // Second pass, once every aggregate is loaded: re-sync each waiting parent with
    // its sub-run (which the sweep above may just have failed). A vanished child
    // fails the parent's stage like a failed one.
    if (!isPrimaryInstance()) return;
    for (const run of [...this.runs.values()]) {
      const branches = run.pendingBranches?.branches;
      if (branches) {
        // Replay every branch child; one that never got an id (crash mid-start) or has
        // vanished failed. A final evaluation joins when all were already terminal.
        for (const b of branches) {
          if (!b.childRunId) b.status ??= "failed";
        }
        for (const b of branches) {
          if (!b.childRunId) continue;
          await this.onChildStatus(
            this.runs.get(b.childRunId) ?? {
              ...run,
              workflowRunId: b.childRunId,
              parentRunId: run.workflowRunId,
              status: "failed",
              stageRuns: [],
            },
          );
        }
        await this.settleBranches(run.workflowRunId);
        continue;
      }
      const pending = run.pendingChild;
      if (!pending) continue;
      const child = this.runs.get(pending.childRunId);
      await this.onChildStatus(
        child ?? {
          ...run,
          workflowRunId: pending.childRunId,
          parentRunId: run.workflowRunId,
          status: "failed",
          stageRuns: [],
        },
      );
    }
    for (const run of adopt) await this.startAdoptedDriver(run);
  }

  /**
   * The stage that was in flight when the API died, as an `interrupted` entry for
   * `stageRuns`: a stage only lands there when it settles, so `continueFailed` would
   * otherwise re-enter the phase before it (a loop's qualify phase, not its target).
   * Null with no spawned stage, or when a graceful shutdown already recorded it.
   */
  private deadStageRecord(run: WorkflowRun): StageRun | null {
    const runId = run.currentStageRunId;
    if (!run.currentStage || !runId || run.stageRuns.some((s) => s.runId === runId)) return null;
    let phaseId = run.currentStage;
    let attempt = 1;
    try {
      ({ phaseId, attempt } = this.core.get(runId));
    } catch {
      // The stage record is gone: the aggregate's own phase is the best there is.
    }
    const dir = this.stageDirName(run.stageRuns.length + 1, phaseId);
    return { phaseId, runId, attempt, dir, status: "interrupted" };
  }

  /** True when a stage record survived boot in a state the aggregate can adopt. */
  private stageAdoptable(stageRunId: string): boolean {
    if (this.stageStillRunning(stageRunId)) return true;
    try {
      return this.core.get(stageRunId).status === "done";
    } catch {
      return false;
    }
  }

  /**
   * Re-create the driver of an aggregate whose current stage child survived the
   * restart (see {@link adoptLiveStage}); mirrors {@link resumeInPlace}'s re-entry.
   */
  private async startAdoptedDriver(run: WorkflowRun): Promise<void> {
    const stageRunId = run.currentStageRunId;
    if (!stageRunId) return;
    try {
      const rec = this.core.get(stageRunId);
      const workflow = await this.workflows.get(run.workflowId);
      const cursor = rec.phaseId;
      const phase = workflow.phases.find((p) => p.id === cursor);
      if (
        !phase ||
        phase.type === "workflow" ||
        phase.type === "parallel" ||
        phase.type === "system"
      ) {
        throw new Error(`phase "${cursor}" cannot adopt a stage child`);
      }
      const retries = new Map(Object.entries(run.retries ?? {}));
      retries.set(cursor, rec.attempt - 1);
      const handoffSource = this.recomputeHandoff(run, workflow, cursor);
      const project = await this.projectForRun(run);
      const traceId = this.trace.getTraceId() ?? randomUUID();
      void this.trace
        .run({ traceId, runId: run.workflowRunId }, () =>
          this.drive(run, workflow, project, {
            cursor,
            handoffSource,
            retries,
            live: { stageRunId },
          }),
        )
        .catch((err) => this.failAdoption(run, err));
    } catch (err) {
      await this.failAdoption(run, err);
    }
  }

  private async failAdoption(run: WorkflowRun, err: unknown): Promise<void> {
    this.log.error("could not adopt the surviving stage; failing run", {
      workflowRunId: run.workflowRunId,
      err: err instanceof Error ? err.message : String(err),
    });
    run.status = "failed";
    run.currentStage = null;
    delete run.parkedReason;
    delete run.parked;
    await this.writeAggregate(run);
  }
}
