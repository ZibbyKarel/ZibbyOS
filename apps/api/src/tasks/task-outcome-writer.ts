import type {
  AgentRun,
  LoopRun,
  ScheduledTask,
  TaskOutcome,
  Workflow,
  WorkflowRun,
} from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import { summaryBody, summaryLine } from "../agents/agent-run-summary";
import { AgentRunnerService } from "../agents/agent-runner.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { BudgetService } from "../budget/budget.service";
import { LoopRunnerService } from "../loops/loop-runner.service";
import { WorkflowRunnerService } from "../workflows/workflow-runner.service";
import { withPathLock } from "../shared/file-storage";
import { ProjectTodoService } from "../todo/project-todo.service";
import { type ScopedLogger } from "../shared/logging/logger.service";
import { ScheduledTasksStorageService } from "./scheduled-tasks.storage.service";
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
import {
  SUMMARY_MAX_CHARS,
  queuedContinueOf,
  stuckSummary,
  sumStageCosts,
} from "./task-scheduler.helpers";

/** Writes a finished (or parked) run's verdict onto the task that started it. */
export class TaskOutcomeWriter {
  constructor(
    private readonly storage: ScheduledTasksStorageService,
    private readonly agentRunner: AgentRunnerService,
    private readonly workflowRunner: WorkflowRunnerService,
    private readonly loopRunner: LoopRunnerService,
    private readonly taskOutput: TaskOutputService,
    private readonly activity: ActivityLogService,
    private readonly approvals: ApprovalsService,
    private readonly budget: BudgetService,
    private readonly log: ScopedLogger,
    private readonly projectTodo: ProjectTodoService | undefined,
  ) {}

  /** Sweep every dispatched-without-outcome task against its runner once. */
  async sweepOutcomes(): Promise<void> {
    const tasks = await this.storage.list().catch((): ScheduledTask[] => []);
    for (const task of tasks) {
      if (task.status !== "dispatched" || task.outcome || !task.runRef) continue;
      await this.reconcileOutcome(task);
    }
  }

  /** Resolve one task's run; if it already ended, write the outcome now. */
  async reconcileOutcome(task: ScheduledTask): Promise<void> {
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

  async writeAgentOutcome(taskId: string, run: AgentRun): Promise<void> {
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
        } else {
          // A failed triage run must not stay `running`: the heartbeat would wait on it forever.
          await this.storage
            .setPrCiTriage(taskId, (c) =>
              c?.state === "running"
                ? {
                    ...c,
                    state: "failed",
                    note: run.status === "interrupted" ? "interrupted" : "run failed",
                  }
                : c,
            )
            .catch(() => undefined);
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

  async writeWorkflowOutcome(taskId: string, run: WorkflowRun): Promise<void> {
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
  async presentAddressCommentsGate(ctx: {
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

  async writeLoopOutcome(taskId: string, run: LoopRun): Promise<void> {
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
