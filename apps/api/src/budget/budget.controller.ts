import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { type GlobalBudget, type ScheduledTask, budgetContract } from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import {
  ApprovalAlreadyDecidedError,
  ApprovalNotFoundError,
  ApprovalOwnedElsewhereError,
} from "../approvals/approvals.errors";
import { ApprovalsService } from "../approvals/approvals.service";
import { requireOperatorTokenIf } from "../approvals/operator-token.guard";
import { OperatorTokenService } from "../approvals/operator-token.service";
import { AutopilotService } from "../autopilot/autopilot.service";
import {
  ScheduledTaskNotFoundError,
  ScheduledTasksStorageService,
} from "../tasks/scheduled-tasks.storage.service";
import { BudgetConfigStore } from "./budget-config.store";
import { BudgetService } from "./budget.service";

const THRESHOLDS = [
  "pauseAtRollingPct",
  "pauseAtWeeklyPct",
  "warnAtRollingPct",
  "warnAtWeeklyPct",
] as const;

/** Does `next` raise or remove a threshold of `before` (absent = never pause/warn)? */
export function budgetConfigWidens(before: GlobalBudget, next: GlobalBudget): boolean {
  return THRESHOLDS.some((k) => {
    const was = before[k];
    const now = next[k];
    return was !== undefined && (now === undefined || now > was);
  });
}

/**
 * Implements `budgetContract`: the per-engagement budget readout plus the
 * operator-owned global pause thresholds. All three routes are thin adapters —
 * `getBudget` assembles a pure read, the config routes own `data/budget.json`. Raising or
 * removing a threshold, or rewriting an unreadable file, needs the operator token.
 *
 * `releaseHeldTask` is the operator's release of ONE budget-held task: it approves that
 * task's own `spend-past-cap` approval (the decided record on disk is the per-task
 * override), so the existing kind-"task" resume dispatches it once past the cap. No cap
 * changes; the run still passes every gate like any other. Operator token always.
 */
@Controller()
export class BudgetController {
  constructor(
    private readonly budget: BudgetService,
    private readonly config: BudgetConfigStore,
    private readonly tokens: OperatorTokenService,
    private readonly tasks: ScheduledTasksStorageService,
    private readonly approvals: ApprovalsService,
    private readonly autopilot: AutopilotService,
    private readonly activity: ActivityLogService,
  ) {}

  @TsRestHandler(budgetContract)
  handler() {
    return tsRestHandler(budgetContract, {
      getBudget: async () => ({ status: 200, body: await this.budget.status() }),
      getBudgetConfig: async () => ({ status: 200, body: await this.config.read() }),
      updateBudgetConfig: async ({ body, headers }) => {
        // An unreadable file holds every dispatch (fail closed): repairing it is the operator's.
        const before = await this.config.read().catch(() => null);
        requireOperatorTokenIf(
          before === null || budgetConfigWidens(before, body),
          this.tokens,
          headers,
          "Raising or removing a budget threshold",
        );
        return { status: 200, body: await this.config.write(body) };
      },
      releaseHeldTask: async ({ params: { taskId }, headers }) => {
        requireOperatorTokenIf(true, this.tokens, headers, "Releasing a held task");
        const task = await this.tasks.get(taskId).catch((error: unknown) => {
          if (error instanceof ScheduledTaskNotFoundError) return null;
          throw error;
        });
        if (!task) return { status: 404, body: { message: `Task "${taskId}" not found` } };
        const refused = this.releaseRefusal(task);
        if (refused) return { status: 409, body: { message: refused } };
        const approvalId = task.approvalId as string;
        try {
          await this.approvals.approve(approvalId);
        } catch (error) {
          // Decided meanwhile (another click, a reject), gone, or owned by another machine.
          if (
            error instanceof ApprovalAlreadyDecidedError ||
            error instanceof ApprovalNotFoundError ||
            error instanceof ApprovalOwnedElsewhereError
          ) {
            return { status: 409, body: { message: error.message } };
          }
          throw error;
        }
        const bypassed = task.heldReason ?? "budget cap reached";
        void this.activity.record({
          kind: "task-released",
          summary: `operator released held task "${(task.title ?? task.text).slice(0, 80)}" past its budget hold: ${bypassed}`,
          refs: {
            taskId,
            approvalId,
            status: bypassed,
            ...(task.projectId ? { projectId: task.projectId } : {}),
          },
        });
        const after = await this.tasks.get(taskId);
        return { status: 200, body: { taskId, status: after.status } };
      },
    });
  }

  /** Why a release is refused (a plain sentence), or null when it may go ahead. */
  private releaseRefusal(task: ScheduledTask): string | null {
    if (this.autopilot.isPaused())
      return "ZIBBY is paused: nothing new starts, so a held task cannot be released.";
    if (task.status !== "held") return "This task is not held any more.";
    if (!task.approvalId) return "This held task has no spend-past-cap approval to release.";
    return null;
  }
}
