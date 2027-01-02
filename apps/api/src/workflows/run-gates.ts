import { randomUUID } from "node:crypto";
import { intentApprovalDetail } from "../gates/intent-approval-detail";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import {
  type Approval,
  type DepartmentId,
  type IntendedAction,
  type PrReviewEvent,
  type Workflow,
  type WorkflowRun,
} from "@zibby/contracts";
import { PR_REVIEW_ARTIFACT } from "../tasks/task-output.service";
import { WorkflowRunNotFoundError } from "./workflow-runner.errors";
import type { WorkflowRunnerService } from "./workflow-runner.service";
import type { GatePresenter } from "./workflow-runner.service";

/** What RunGates reads from the runner, looked up at call time. */
export interface RunGatesHost {
  readonly runs: WorkflowRunnerService["runs"];
  readonly readAggregate: WorkflowRunnerService["readAggregate"];
  readonly workflows: WorkflowRunnerService["workflows"];
  readonly latestStageDir: WorkflowRunnerService["latestStageDir"];
  readonly writeAggregate: WorkflowRunnerService["writeAggregate"];
  readonly writeProgress: WorkflowRunnerService["writeProgress"];
  readonly gatePresenter: WorkflowRunnerService["gatePresenter"];
  readonly log: WorkflowRunnerService["log"];
  readonly approvals: WorkflowRunnerService["approvals"];
  readonly tasks: WorkflowRunnerService["tasks"];
  readonly gates: WorkflowRunnerService["gates"];
  readonly projectForRun: WorkflowRunnerService["projectForRun"];
  readonly composeResumeContext: WorkflowRunnerService["composeResumeContext"];
  readonly trace: WorkflowRunnerService["trace"];
  readonly drive: WorkflowRunnerService["drive"];
  readonly recomputeHandoff: WorkflowRunnerService["recomputeHandoff"];
  readonly artifactPath: WorkflowRunnerService["artifactPath"];
  readonly runOutputs: WorkflowRunnerService["runOutputs"];
  readonly pendingRetryBrief: WorkflowRunnerService["pendingRetryBrief"];
  readonly pendingFailureText: WorkflowRunnerService["pendingFailureText"];
  readonly openPrOutput: WorkflowRunnerService["openPrOutput"];
  readonly parkUndeliveredPr: WorkflowRunnerService["parkUndeliveredPr"];
  readonly core: WorkflowRunnerService["core"];
  readonly agents: WorkflowRunnerService["agents"];
  readonly autonomy: WorkflowRunnerService["autonomy"];
  readonly workspace: WorkflowRunnerService["workspace"];
}

/**
 * Parking and the gates of a run: phase-boundary gates, their resume, and a live stage's announced actions.
 */
export class RunGates {
  constructor(private readonly host: RunGatesHost) {}

  private get runs() {
    return this.host.runs;
  }
  private get readAggregate() {
    return this.host.readAggregate;
  }
  private get workflows() {
    return this.host.workflows;
  }
  private get latestStageDir() {
    return this.host.latestStageDir;
  }
  private get writeAggregate() {
    return this.host.writeAggregate;
  }
  private get writeProgress() {
    return this.host.writeProgress;
  }
  private get gatePresenter() {
    return this.host.gatePresenter;
  }
  private get log() {
    return this.host.log;
  }
  private get approvals() {
    return this.host.approvals;
  }
  private get tasks() {
    return this.host.tasks;
  }
  private get gates() {
    return this.host.gates;
  }
  private get projectForRun() {
    return this.host.projectForRun;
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
  private get recomputeHandoff() {
    return this.host.recomputeHandoff;
  }
  private get artifactPath() {
    return this.host.artifactPath;
  }
  private get runOutputs() {
    return this.host.runOutputs;
  }
  private get pendingRetryBrief() {
    return this.host.pendingRetryBrief;
  }
  private get pendingFailureText() {
    return this.host.pendingFailureText;
  }
  private get openPrOutput() {
    return this.host.openPrOutput;
  }
  private get parkUndeliveredPr() {
    return this.host.parkUndeliveredPr;
  }
  private get core() {
    return this.host.core;
  }
  private get agents() {
    return this.host.agents;
  }
  private get autonomy() {
    return this.host.autonomy;
  }
  private get workspace() {
    return this.host.workspace;
  }

  /** Write the operator's edited output of the gated phase (what `pendingGate.phaseId` produced). */
  async replaceGatedArtifact(workflowRunId: string, content: string): Promise<void> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    const gate = run?.pendingGate;
    if (!run || !gate) return;
    const workflow = await this.workflows.get(run.workflowId);
    const name = workflow.phases.find((p) => p.id === gate.phaseId)?.produces;
    if (name) await this.replaceArtifact(workflowRunId, name, content);
  }

  /**
   * Rewrite the latest stage copy of the produced file `name` (an operator edit at a gate).
   * The phase left it read-only (444): lift, write, restore.
   */
  async replaceArtifact(workflowRunId: string, name: string, content: string): Promise<void> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new Error(`workflow run ${workflowRunId} not found`);
    const workflow = await this.workflows.get(run.workflowId);
    const producers = new Set(workflow.phases.filter((p) => p.produces === name).map((p) => p.id));
    const stage = [...run.stageRuns]
      .reverse()
      .find((s) => producers.has(s.phaseId) && s.status === "done");
    if (!stage) throw new Error(`no finished stage produced "${name}"`);
    const file = path.join(run.cwd, this.latestStageDir(run, stage.phaseId), name);
    await fs.chmod(file, 0o644).catch(() => {});
    await fs.writeFile(file, content, "utf8");
    await fs.chmod(file, 0o444).catch(() => {});
  }

  /**
   * P1-02/P1-03: park the run durably at a phase boundary and raise a
   * `workflow-gate` approval keyed by the workflowRunId. No live child — the
   * aggregate carries everything {@link resumeGate} needs, so it survives a restart.
   */
  async parkAtGate(
    run: WorkflowRun,
    reason: "gate" | "budget",
    at: {
      workflow: Workflow;
      phaseId: string;
      cursor: string | null;
      handoffSource: string | null;
      retries: Map<string, number>;
      phaseIds: string[];
      approval: {
        skill: string;
        action: string;
        detail: string;
        risk: "low" | "medium" | "high";
        department?: DepartmentId;
        suggestedReviewEvent?: PrReviewEvent;
      };
    },
  ): Promise<void> {
    run.status = "parked";
    run.parkedReason = reason;
    run.pendingGate = { phaseId: at.phaseId, cursor: at.cursor, handoffSource: at.handoffSource };
    run.currentStage = at.cursor;
    run.retries = Object.fromEntries(at.retries);
    await this.writeAggregate(run);
    await this.writeProgress(run, at.phaseIds);
    if (reason === "gate" && this.gatePresenter) {
      let outcome: Awaited<ReturnType<GatePresenter>> = "default";
      try {
        outcome = await this.gatePresenter({
          run,
          workflow: at.workflow,
          phaseId: at.phaseId,
          cursor: at.cursor,
        });
      } catch (error) {
        this.log.warn("gate presenter failed — using the default gate", {
          workflowRunId: run.workflowRunId,
          err: error instanceof Error ? error.message : String(error),
        });
      }
      if (outcome === "handled") {
        this.log.info("workflow run parked at a gate (presented)", {
          workflowRunId: run.workflowRunId,
          phase: at.phaseId,
        });
        return;
      }
      if (outcome === "fail") {
        await this.resumeGate(run.workflowRunId, "rejected");
        return;
      }
    }
    const { department, ...approval } = at.approval;
    const parked = await this.approvals.requestApproval({
      runId: run.workflowRunId,
      kind: "workflow-gate",
      ...approval,
      ...(department ? { department } : {}),
    });
    // Phase 4 — a covered gate (the pr-review sign-off) is approved by autonomy at
    // creation, posted as COMMENT (autonomy never picks APPROVE / REQUEST_CHANGES).
    if (await this.autonomySignsOffGate(run, parked)) {
      void this.approvals.approve(parked.id, { decidedBy: "autopilot" }).catch((err: unknown) =>
        this.log.warn("autonomy gate approve failed — left pending", {
          approvalId: parked.id,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    this.log.info("workflow run parked at a gate", {
      workflowRunId: run.workflowRunId,
      reason,
      phase: at.phaseId,
      next: at.cursor,
    });
  }

  /**
   * Phase 4 — ZIBBY signs off a pr-review gate (one carrying `suggestedReviewEvent`) only for a
   * real pr-review task (the run's task carries `prReview`; the artifact name alone proves
   * nothing), when `reviews` is `auto` at the PR's place and the table allows the comment.
   * Anything it can't establish → false (the gate waits).
   */
  private async autonomySignsOffGate(run: WorkflowRun, parked: Approval): Promise<boolean> {
    if (parked.suggestedReviewEvent === undefined || !run.taskId || !this.tasks) return false;
    try {
      const prReview = (await this.tasks.get(run.taskId)).prReview;
      if (!prReview) return false;
      // Where the PR sits in the tree (its teams / company); none stamped = global.
      return await this.gates.autoApproves("reviews", prReview.autonomyAt ?? {}, {
        action: "gh.pr_comment",
      });
    } catch (error) {
      this.log.warn("autonomy gate check failed — left pending", {
        approvalId: parked.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Continue (approve) or fail (reject) a run parked by {@link parkAtGate}. A budget
   * approval raises the cap by another `maxCostUsd` before re-entering. `revised`
   * ("request changes" on a stage checkpoint) re-runs the gated phase itself with
   * the operator's note as its resume-context — the phase lands green again and
   * parks at the same gate, so the operator reviews the reworked output. Never throws.
   */
  async resumeGate(
    workflowRunId: string,
    decision: "approved" | "rejected" | "revised",
    note?: string,
    reviewEvent?: PrReviewEvent,
    reviewDocument?: string,
    ownReview?: boolean,
  ): Promise<void> {
    try {
      const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
      const gate = run?.pendingGate;
      const gateParked = run?.parkedReason === "gate" || run?.parkedReason === "budget";
      if (!run || run.status !== "parked" || !gateParked || !gate) {
        this.log.warn("gate resume skipped (run not gate-parked)", { workflowRunId, decision });
        return;
      }
      this.runs.set(run.workflowRunId, run);
      const workflow = await this.workflows.get(run.workflowId);
      const phaseIds = workflow.phases.map((p) => p.id);
      const reason = run.parkedReason;
      delete run.parkedReason;
      delete run.pendingGate;
      if (decision === "rejected") {
        run.status = "failed";
        run.currentStage = null;
        await this.writeAggregate(run);
        await this.writeProgress(run, phaseIds);
        this.log.info("gate rejected — run failed", { workflowRunId, reason });
        return;
      }
      if (decision === "revised" && reason === "gate") {
        // Durable trace of the change request next to the run (files are truth).
        await fs
          .appendFile(
            path.join(run.cwd, `${gate.phaseId}.note.md`),
            `${(note ?? "").trim()}\n\n`,
            "utf8",
          )
          .catch(() => {});
        const retries = new Map(Object.entries(run.retries ?? {}));
        // An operator-requested rework is not a failed attempt — give the phase's
        // own loop a fresh budget so its qualify back-edge can still fire.
        retries.set(gate.phaseId, 0);
        run.status = "running";
        run.currentStage = gate.phaseId;
        await this.writeAggregate(run);
        const project = await this.projectForRun(run);
        const resumeContext = await this.composeResumeContext(run, phaseIds, {
          note: `${(note ?? "").trim()}\n\nThe operator reviewed your previous output and sent it back with the change request above. It is authoritative: apply exactly what it asks.`,
        });
        const traceId = this.trace.getTraceId() ?? randomUUID();
        void this.trace.run({ traceId, runId: workflowRunId }, () =>
          this.drive(run, workflow, project, {
            cursor: gate.phaseId,
            handoffSource: this.recomputeHandoff(run, workflow, gate.phaseId),
            retries,
            resumeContext,
          }),
        );
        return;
      }
      if (reason === "budget" && run.budget) {
        run.budget = {
          ...run.budget,
          maxCostUsd: run.budget.spentUsd + run.budget.maxCostUsd,
          warned: false,
        };
      }
      run.status = "running";
      if (reason === "gate" && gate.cursor === null) {
        run.approvedFinalGate = gate.phaseId;
        // todo-10: the operator's PR-review pick travels with the run to parkPrReview.
        if (reviewEvent) run.approvedReviewEvent = reviewEvent;
        // The operator edited the review text at the gate: it replaces the phase's artifact on
        // disk, so the park step reads (and GitHub gets) the edited document. Files stay truth.
        // todo-36: the operator's own review replaces it even when blank (approve, no comment).
        if (ownReview) run.approvedOwnReview = true;
        if (ownReview || reviewDocument?.trim()) {
          const file = await this.artifactPath(workflowRunId, PR_REVIEW_ARTIFACT);
          if (file) {
            // The phase left its `produces` read-only (P1-T2): lift it for the operator's text only.
            await fs.chmod(file, 0o644).catch(() => {});
            await fs.writeFile(file, reviewDocument ?? "", "utf8");
            await fs.chmod(file, 0o444).catch(() => {});
          }
        }
      }
      await this.writeAggregate(run);
      if (gate.cursor === null) {
        await this.runOutputs(run, workflow, 0, phaseIds);
        return;
      }
      const project = await this.projectForRun(run);
      const retries = new Map(Object.entries(run.retries ?? {}));
      // A budget park can sit between a rejection and its retry: rebuild what that retry
      // was to be told, as `resumeLimitPaused` does.
      let resumeContext: string | undefined;
      if (reason === "budget") {
        const brief = this.pendingRetryBrief(run, workflow, gate.cursor);
        resumeContext = await this.composeResumeContext(
          run,
          phaseIds,
          brief ? { failureTail: await this.pendingFailureText(brief) } : {},
        ).catch(() => undefined);
      }
      const traceId = this.trace.getTraceId() ?? randomUUID();
      void this.trace.run({ traceId, runId: workflowRunId }, () =>
        this.drive(run, workflow, project, {
          cursor: gate.cursor as string,
          handoffSource: gate.handoffSource,
          retries,
          resumeContext,
        }),
      );
    } catch (error) {
      this.log.error("gate resume failed", {
        workflowRunId,
        decision,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Resume an `output`-parked run after the operator's decision on its PR gate.
   * Approved → run the gated push and continue any later outputs; rejected → leave the
   * branch work without a PR and continue. Either way the run finishes once the
   * remaining outputs are delivered. Never throws (the approval flow must not crash).
   */
  async resumeOutput(workflowRunId: string, decision: "approved" | "rejected"): Promise<void> {
    try {
      const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
      if (!run || run.parkedReason !== "output" || !run.pendingOutput) {
        this.log.warn("output resume skipped (run not output-parked)", { workflowRunId, decision });
        return;
      }
      this.runs.set(run.workflowRunId, run);
      const workflow = await this.workflows.get(run.workflowId);
      const phaseIds = workflow.phases.map((p) => p.id);
      const index = run.pendingOutput.index;
      const output = (run.outputsOverride ?? workflow.outputs ?? [])[index];
      run.status = "running";
      delete run.parkedReason;
      delete run.pendingOutput;
      await this.writeAggregate(run);
      if (decision === "approved" && output?.type === "pr") {
        const opened = await this.openPrOutput(run, workflow, output);
        if (!opened && (await this.parkUndeliveredPr(run, workflow, phaseIds))) return;
      } else {
        this.log.info("PR output declined — branch work left without a PR", { workflowRunId });
      }
      await this.runOutputs(run, workflow, index + 1, phaseIds);
    } catch (error) {
      this.log.error("output resume failed", {
        workflowRunId,
        decision,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Variant B gate for workflow stages. A live stage announced an external-effect
   * action and is blocking on its decision file: evaluate it against the floor
   * at the run's place and steer the child. `ask` parks the
   * whole workflow run (the driver's await rides through the pause) and raises a
   * `workflow-stage` approval keyed by the STAGE run id. Failures fail safe to deny.
   */
  onStageIntent(stageRunId: string, action: IntendedAction): Promise<void> {
    const traceId = this.trace.getTraceId() ?? randomUUID();
    return this.trace.run({ traceId, runId: stageRunId }, () =>
      this.evaluateStageIntent(stageRunId, action),
    );
  }

  private async evaluateStageIntent(stageRunId: string, action: IntendedAction): Promise<void> {
    try {
      const rec = this.core.get(stageRunId);
      const run = this.runs.get(rec.workflowRunId);
      if (!run) throw new WorkflowRunNotFoundError(rec.workflowRunId);
      const workflow = await this.workflows.get(run.workflowId);
      const phase = workflow.phases.find((p) => p.id === rec.phaseId);
      if (!phase) throw new Error(`Phase "${rec.phaseId}" not found in "${run.workflowId}"`);
      // Tool phases never spawn claude, so they can't raise intents — an
      // agent-less phase here is a malformed signal; the catch denies it.
      if (!phase.agent) throw new Error(`Phase "${rec.phaseId}" carries no agent`);
      const agent = await this.agents.get(phase.agent);
      // A ref that failed to resolve at start (`unresolvedProject`, or the workflow's own
      // binding) is the strictest place, never the root.
      const at = await this.autonomy?.actionAt(
        run.projectPath ?? run.unresolvedProject ?? workflow.project,
        run.projectPath ? await this.projectForRun(run) : null,
      );
      const evaluation = await this.gates.evaluateAt(action, at);
      this.log.info("evaluating mid-run stage intent", {
        workflowRunId: run.workflowRunId,
        phaseId: rec.phaseId,
        action: action.action,
        decision: evaluation.decision,
        ruleId: evaluation.ruleId,
      });

      if (evaluation.decision === "deny") {
        await this.core.denyIntent(stageRunId);
        return;
      }
      if (evaluation.decision === "ask") {
        // Hold the stage (its child keeps blocking) and park the aggregate — the
        // web maps parked+approval → awaiting-approval and refetches approvals.
        await this.core.holdForApproval(stageRunId);
        run.status = "parked";
        run.parkedReason = "approval";
        // Phase 3.3: the PR gate's Tier-3 decision surface is assembled HERE, at
        // park time (not on demand) — for a push/PR gate on a worktree run, write
        // the branch-vs-base diffstat next to the run so the card can show it.
        if ((action.action === "pr.open" || action.action === "git.push") && run.workspace) {
          const diff = await this.workspace
            .diffstat({ worktreePath: run.workspace.path, baseRef: run.workspace.baseRef })
            .catch(() => "");
          if (diff) {
            await fs.writeFile(path.join(run.cwd, "diffstat.txt"), diff, "utf8").catch(() => {});
          }
          // The structured twin of diffstat.txt, for the run detail's per-file list.
          run.pendingDiffstat = await this.workspace
            .diffStats({ worktreePath: run.workspace.path, baseRef: run.workspace.baseRef })
            .catch(() => undefined);
        }
        await this.writeAggregate(run);
        await this.approvals.requestApproval({
          runId: stageRunId,
          kind: "workflow-stage",
          skill: agent.name ?? agent.id,
          action: action.action,
          detail: intentApprovalDetail(
            action,
            `Workflow "${run.workflowId}", fáze "${rec.phaseId}"`,
          ),
          risk: agent.risk ?? "medium",
          // NS2 F3c — attribute the approval to the EXECUTING unit's owner (the
          // workflow, not the phase agent, which may be shared across departments).
          ...(workflow.department ? { department: workflow.department } : {}),
        });
        return;
      }
      // allow / notify: let the action proceed immediately.
      await this.core.allowIntent(stageRunId);
    } catch (error) {
      // Unknown phase/agent or evaluation failure → fail safe: refuse the action.
      this.log.error("stage intent evaluation failed; failing safe to deny", {
        stageRunId,
        err: error instanceof Error ? error.message : String(error),
      });
      await this.core.denyIntent(stageRunId).catch(() => {});
    }
  }
}
