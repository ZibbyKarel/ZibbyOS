import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import {
  type Project,
  type StageRun,
  type Workflow,
  type WorkflowPhase,
  type WorkflowRun,
} from "@zibby/contracts";
import { branchLabel, branchWorkflowId, isInlineBranch } from "./inline-branch";
import { runSpend } from "./workflow-runner.helpers";
import type { WorkflowRunnerService } from "./workflow-runner.service";

/** How deep `workflow` phases may nest sub-runs (parent → child → grandchild …). */
const MAX_SUB_RUN_DEPTH = 3;

/** What SubRuns reads from the runner, looked up at call time. */
export interface SubRunsHost {
  readonly log: WorkflowRunnerService["log"];
  readonly start: WorkflowRunnerService["start"];
  readonly writeAggregate: WorkflowRunnerService["writeAggregate"];
  readonly writeProgress: WorkflowRunnerService["writeProgress"];
  readonly runs: WorkflowRunnerService["runs"];
  readonly readLatestArtifact: WorkflowRunnerService["readLatestArtifact"];
  readonly resolveInside: WorkflowRunnerService["resolveInside"];
  readonly workflows: WorkflowRunnerService["workflows"];
  readonly projectForRun: WorkflowRunnerService["projectForRun"];
  readonly trace: WorkflowRunnerService["trace"];
  readonly drive: WorkflowRunnerService["drive"];
  readonly readAggregate: WorkflowRunnerService["readAggregate"];
  readonly ensurePartial: WorkflowRunnerService["ensurePartial"];
}

/**
 * `workflow` and `parallel` phases: starting child runs and settling their results into the parent.
 */
export class SubRuns {
  /** Per parent run: the tail of its serialized branch-settle chain (see settleBranches). */
  private readonly branchChains = new Map<string, Promise<void>>();
  constructor(private readonly host: SubRunsHost) {}

  private get log() {
    return this.host.log;
  }
  private get start() {
    return this.host.start;
  }
  private get writeAggregate() {
    return this.host.writeAggregate;
  }
  private get writeProgress() {
    return this.host.writeProgress;
  }
  private get runs() {
    return this.host.runs;
  }
  private get readLatestArtifact() {
    return this.host.readLatestArtifact;
  }
  private get resolveInside() {
    return this.host.resolveInside;
  }
  private get workflows() {
    return this.host.workflows;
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
  private get readAggregate() {
    return this.host.readAggregate;
  }
  private get ensurePartial() {
    return this.host.ensurePartial;
  }

  /**
   * Start a `workflow` phase's sub-run. The child gets the handoff file's content as
   * its input, the parent's workspace and the parent's remaining spend as its cap.
   * Returns null once the child is running (the parent now waits on `pendingChild`),
   * or an `error` stage when the child cannot start (unknown workflow, cycle, depth).
   */
  async startChild(
    run: WorkflowRun,
    phase: WorkflowPhase,
    stageDir: string,
    attempt: number,
    handoffSource: string | null,
    retries: Map<string, number>,
    phaseIds: readonly string[],
    project: Project | null,
  ): Promise<StageRun | null> {
    const fail = async (reason: string): Promise<StageRun> => {
      this.log.warn("sub-run refused", { phase: phase.id, child: phase.workflow, reason });
      await fs
        .writeFile(path.join(run.cwd, stageDir, "sub-run.error.txt"), reason, "utf8")
        .catch(() => {});
      return {
        phaseId: phase.id,
        runId: `${run.workflowRunId}.${phase.id}.sub-run`,
        attempt,
        status: "error",
        dir: stageDir,
      };
    };
    const childId = phase.workflow;
    if (!childId) return fail("no child workflow named");
    const ancestry = await this.ancestry(run);
    if (ancestry.includes(childId)) return fail(`cycle: ${[...ancestry, childId].join(" → ")}`);
    if (ancestry.length > MAX_SUB_RUN_DEPTH)
      return fail(`sub-runs nest at most ${MAX_SUB_RUN_DEPTH} deep`);
    const input = handoffSource ? await fs.readFile(handoffSource, "utf8").catch(() => "") : "";
    let child: WorkflowRun;
    try {
      child = await this.start(
        childId,
        undefined,
        project?.id,
        run.matchedTerms,
        run.workspace,
        undefined,
        input,
        {
          parentRunId: run.workflowRunId,
          ...(run.budget
            ? { maxCostUsd: Math.max(0, run.budget.maxCostUsd - run.budget.spentUsd) }
            : {}),
        },
      );
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
    run.pendingChild = {
      phaseId: phase.id,
      childRunId: child.workflowRunId,
      attempt,
      stageDir,
      handoffSource,
    };
    run.retries = Object.fromEntries(retries);
    await this.writeAggregate(run);
    await this.writeProgress(run, phaseIds);
    this.log.info("sub-run started", { phase: phase.id, child: child.workflowRunId });
    // A child born terminal (e.g. its worktree setup failed) emitted before we waited.
    if (child.status !== "running") void this.onChildStatus(child);
    return null;
  }

  /**
   * Start a `parallel` phase: persist `pendingBranches` with ALL branches first (so a
   * child that settles instantly, even inside `start()`, finds its entry), then start
   * each child with an even share of the parent's remaining spend. A branch that cannot
   * start is recorded `failed` at once. Always returns null — the parent now waits and
   * {@link settleBranches} re-enters the phase when the last branch is terminal.
   */
  async startBranches(
    run: WorkflowRun,
    workflow: Workflow,
    phase: WorkflowPhase,
    stageDir: string,
    attempt: number,
    handoffSource: string | null,
    retries: Map<string, number>,
    phaseIds: readonly string[],
    project: Project | null,
  ): Promise<null> {
    const branches = phase.branches ?? [];
    const phaseIndex = workflow.phases.findIndex((p) => p.id === phase.id);
    // An inline (agent/tool) branch runs as a child of its synthetic one-phase workflow.
    const inline = new Set(branches.filter(isInlineBranch).map((b) => b.id));
    const pending: NonNullable<WorkflowRun["pendingBranches"]> = {
      phaseId: phase.id,
      attempt,
      stageDir,
      handoffSource,
      startedAt: new Date().toISOString(),
      branches: branches.map((b, j) => ({
        id: b.id,
        workflow: isInlineBranch(b)
          ? branchWorkflowId(workflow.id, phaseIndex, j)
          : (b.workflow ?? ""),
        produces: b.produces ?? `${b.id}.md`,
      })),
    };
    run.pendingBranches = pending;
    run.retries = Object.fromEntries(retries);
    await this.writeAggregate(run);
    await this.writeProgress(run, phaseIds);

    const ancestry = await this.ancestry(run);
    const input = handoffSource ? await fs.readFile(handoffSource, "utf8").catch(() => "") : "";
    const share = run.budget
      ? Math.max(0, run.budget.maxCostUsd - run.budget.spentUsd) / Math.max(1, branches.length)
      : undefined;
    for (const b of pending.branches) {
      const refuse = async (reason: string): Promise<void> => {
        this.log.warn("branch refused", { phase: phase.id, branch: b.id, reason });
        await fs
          .writeFile(path.join(run.cwd, stageDir, `${b.id}.error.txt`), reason, "utf8")
          .catch(() => {});
        b.status = "failed";
      };
      if (!inline.has(b.id) && ancestry.includes(b.workflow)) {
        await refuse(`cycle: ${[...ancestry, b.workflow].join(" → ")}`);
        continue;
      }
      if (ancestry.length > MAX_SUB_RUN_DEPTH) {
        await refuse(`sub-runs nest at most ${MAX_SUB_RUN_DEPTH} deep`);
        continue;
      }
      let child: WorkflowRun;
      try {
        child = await this.start(
          b.workflow,
          undefined,
          project?.id,
          run.matchedTerms,
          run.workspace,
          undefined,
          input,
          {
            parentRunId: run.workflowRunId,
            ...(share !== undefined ? { maxCostUsd: share } : {}),
          },
        );
      } catch (error) {
        await refuse(error instanceof Error ? error.message : String(error));
        continue;
      }
      b.childRunId = child.workflowRunId;
      this.log.info("branch started", { phase: phase.id, branch: b.id, child: b.childRunId });
      // Re-check after recording the id: a child that settled (or parked) before it was
      // recorded emitted an event nobody could match.
      await this.settleBranches(run.workflowRunId, child);
    }
    // Every branch may have been refused at start — nothing else would trigger the join.
    await this.settleBranches(run.workflowRunId);
    return null;
  }

  /**
   * Apply a branch child's state (or just re-evaluate, without a child) on the parent
   * waiting on its `pendingBranches`. All work for one parent runs on a promise chain,
   * so two children finishing in the same tick are handled one after the other and
   * only the last terminal one joins and re-enters `drive()`.
   */
  settleBranches(parentId: string, child?: WorkflowRun): Promise<void> {
    const prev = this.branchChains.get(parentId) ?? Promise.resolve();
    const next = prev.then(() => this.applyBranches(parentId, child));
    this.branchChains.set(parentId, next);
    void next.finally(() => {
      if (this.branchChains.get(parentId) === next) this.branchChains.delete(parentId);
    });
    return next;
  }

  private async applyBranches(parentId: string, child?: WorkflowRun): Promise<void> {
    try {
      const parent = this.runs.get(parentId);
      const pending = parent?.pendingBranches;
      if (!parent || !pending) return;
      const live = (s: string | undefined) => !s || s === "running";
      const open = (s: string | undefined) => live(s) || s === "parked" || s === "paused-limit";
      if (child) {
        const b = pending.branches.find((x) => x.childRunId === child.workflowRunId);
        if (!b || !open(b.status)) return; // unknown child, or already settled
        if (open(child.status)) {
          b.status = child.status;
        } else {
          let artifactPath: string | undefined;
          if (child.status === "done") {
            const artifact = await this.readLatestArtifact(child.workflowRunId);
            const dest = this.resolveInside(path.join(parent.cwd, pending.stageDir), b.produces);
            if (artifact && dest) {
              await fs.writeFile(dest, artifact.content, "utf8");
              artifactPath = dest;
            }
          }
          b.costUsd = runSpend(child);
          if (artifactPath) b.artifact = artifactPath;
          b.status = child.status;
        }
      }
      if (pending.branches.some((b) => open(b.status))) {
        const anyRunning = pending.branches.some((b) => live(b.status));
        const anyParked = pending.branches.some(
          (b) => b.status === "parked" || b.status === "paused-limit",
        );
        if (!anyRunning && anyParked) {
          parent.status = "parked";
          parent.parkedReason = "child";
        } else if (parent.status === "parked" && parent.parkedReason === "child") {
          parent.status = "running";
          delete parent.parkedReason;
        }
        await this.writeAggregate(parent);
        return;
      }

      // The last branch is terminal: join.
      const workflow = await this.workflows.get(parent.workflowId);
      const phase = workflow.phases.find((p) => p.id === pending.phaseId);
      const stageCwd = path.join(parent.cwd, pending.stageDir);
      const sections: string[] = [`# ${pending.phaseId}`];
      for (const b of pending.branches) {
        const def = phase?.branches?.find((x) => x.id === b.id);
        const dest = this.resolveInside(stageCwd, b.produces);
        const content = b.artifact && dest ? await fs.readFile(dest, "utf8").catch(() => "") : "";
        const startError = b.childRunId
          ? ""
          : await fs.readFile(path.join(stageCwd, `${b.id}.error.txt`), "utf8").catch(() => "");
        sections.push(
          `## ${b.id} — ${def ? branchLabel(def) : b.workflow} (${b.status})`,
          ...(b.childRunId ? [`Run: ${b.childRunId}`] : []),
          content.trim() ||
            (startError ? `Could not start: ${startError.trim()}` : "_no artifact_"),
        );
      }
      if (phase?.produces) {
        const dest = this.resolveInside(stageCwd, phase.produces);
        if (dest) await fs.writeFile(dest, `${sections.join("\n\n")}\n`, "utf8");
      }
      const allDone = pending.branches.every((b) => b.status === "done");
      const stageRun: StageRun = {
        phaseId: pending.phaseId,
        runId: `${parent.workflowRunId}.${pending.phaseId}.parallel`,
        attempt: pending.attempt,
        status: allDone ? "done" : "error",
        dir: pending.stageDir,
        costUsd: pending.branches.reduce((sum, b) => sum + (b.costUsd ?? 0), 0),
        branches: pending.branches.map((b) => ({
          id: b.id,
          workflow: b.workflow,
          ...(b.childRunId ? { childRunId: b.childRunId } : {}),
          status: b.status ?? "failed",
          ...(b.costUsd !== undefined ? { costUsd: b.costUsd } : {}),
        })),
        startedAt: pending.startedAt,
        finishedAt: new Date().toISOString(),
      };
      delete parent.pendingBranches; // settle exactly once
      parent.status = "running";
      delete parent.parkedReason;
      await this.writeAggregate(parent);
      const project = await this.projectForRun(parent);
      const traceId = this.trace.getTraceId() ?? randomUUID();
      void this.trace.run({ traceId, runId: parent.workflowRunId }, () =>
        this.drive(parent, workflow, project, {
          cursor: pending.phaseId,
          handoffSource: pending.handoffSource,
          retries: new Map(Object.entries(parent.retries ?? {})),
          child: stageRun,
        }),
      );
    } catch (error) {
      this.log.error("branch settle failed", {
        parent: parentId,
        child: child?.workflowRunId,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Workflow ids from this run up through its parents (this run first). */
  private async ancestry(run: WorkflowRun): Promise<string[]> {
    const ids = [run.workflowId];
    let parentId = run.parentRunId;
    while (parentId && ids.length <= MAX_SUB_RUN_DEPTH + 1) {
      const parent = this.runs.get(parentId) ?? (await this.readAggregate(parentId));
      if (!parent) break;
      ids.push(parent.workflowId);
      parentId = parent.parentRunId;
    }
    return ids;
  }

  /**
   * Mirror a sub-run's state onto the parent waiting on it: parked/paused → the parent
   * parks (`child`), running → it runs again, terminal → the parent's `workflow` stage
   * settles (the child's latest artifact becomes its `produces`, the child's spend its
   * cost) and the driver re-enters that phase.
   */
  async onChildStatus(child: WorkflowRun): Promise<void> {
    if (!child.parentRunId) return;
    try {
      const parent =
        this.runs.get(child.parentRunId) ?? (await this.readAggregate(child.parentRunId));
      if (parent?.pendingBranches) {
        this.runs.set(parent.workflowRunId, parent);
        await this.settleBranches(parent.workflowRunId, child);
        return;
      }
      const pending = parent?.pendingChild;
      if (!parent || !pending || pending.childRunId !== child.workflowRunId) return;
      this.runs.set(parent.workflowRunId, parent);
      if (child.status === "running") {
        if (parent.status === "parked" && parent.parkedReason === "child") {
          parent.status = "running";
          delete parent.parkedReason;
          await this.writeAggregate(parent);
        }
        return;
      }
      if (child.status === "parked" || child.status === "paused-limit") {
        if (parent.status !== "parked") {
          parent.status = "parked";
          parent.parkedReason = "child";
          await this.writeAggregate(parent);
        }
        return;
      }
      delete parent.pendingChild; // settle exactly once
      const workflow = await this.workflows.get(parent.workflowId);
      const phase = workflow.phases.find((p) => p.id === pending.phaseId);
      let status: StageRun["status"] =
        child.status === "done" ? "done" : child.status === "interrupted" ? "interrupted" : "error";
      let steppedPast = false;
      if (status === "done" && phase?.produces) {
        const artifact = await this.readLatestArtifact(child.workflowRunId);
        const stageCwd = path.join(parent.cwd, pending.stageDir);
        const dest = this.resolveInside(stageCwd, phase.produces);
        if (artifact && dest) await fs.writeFile(dest, artifact.content, "utf8");
        else if (dest && child.stageRuns.some((s) => s.steppedPast)) {
          // A skipped phase left the child empty-handed: step past here too.
          steppedPast = true;
          await this.ensurePartial(parent, workflow, phase, stageCwd);
        } else status = "error";
      }
      const stageRun: StageRun = {
        phaseId: pending.phaseId,
        runId: child.workflowRunId,
        childRunId: child.workflowRunId,
        attempt: pending.attempt,
        status,
        ...(steppedPast ? { steppedPast } : {}),
        dir: pending.stageDir,
        costUsd: runSpend(child),
        startedAt: child.startedAt,
        finishedAt: new Date().toISOString(),
      };
      parent.status = "running";
      delete parent.parkedReason;
      await this.writeAggregate(parent);
      const project = await this.projectForRun(parent);
      const traceId = this.trace.getTraceId() ?? randomUUID();
      void this.trace.run({ traceId, runId: parent.workflowRunId }, () =>
        this.drive(parent, workflow, project, {
          cursor: pending.phaseId,
          handoffSource: pending.handoffSource,
          retries: new Map(Object.entries(parent.retries ?? {})),
          child: stageRun,
        }),
      );
    } catch (error) {
      this.log.error("sub-run settle failed", {
        child: child.workflowRunId,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
