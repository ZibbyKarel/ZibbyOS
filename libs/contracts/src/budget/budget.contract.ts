import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { ErrorSchema } from "../common.schema";
import { ScheduledTaskStatusSchema } from "../tasks/task.schema";
import { BudgetStatusSchema, GlobalBudgetSchema } from "./budget.schema";

/** What a release did: the task's status right after (it may still wait for a run slot or the usage window). */
export const ReleaseHeldTaskResultSchema = z.object({
  taskId: z.string(),
  status: ScheduledTaskStatusSchema,
});
export type ReleaseHeldTaskResult = z.infer<typeof ReleaseHeldTaskResultSchema>;

const c = initContract();

/**
 * Budget (Phase 8.1): a READ of the per-engagement spend position plus the
 * operator-owned global ceiling. `GET /api/budget` is a pure read assembled from
 * the dispatch ledger, the runner registries and the task store; the config routes
 * own `data/budget.json` (the global pause thresholds). There is deliberately no
 * write path for the per-project caps here — those live on the project record
 * (`PATCH /projects/:id`), the single source of truth for an engagement.
 */
export const budgetContract = c.router(
  {
    getBudget: {
      method: "GET",
      path: "/budget",
      responses: { 200: BudgetStatusSchema },
      summary: "Per-engagement budget status + global account ceiling",
    },
    getBudgetConfig: {
      method: "GET",
      path: "/budget/config",
      responses: { 200: GlobalBudgetSchema },
      summary: "Read the operator-owned global pause thresholds",
    },
    updateBudgetConfig: {
      method: "PUT",
      path: "/budget/config",
      body: GlobalBudgetSchema,
      responses: { 200: GlobalBudgetSchema, 401: ErrorSchema },
      summary:
        "Replace the global pause thresholds (data/budget.json); raising or removing one needs the operator token",
    },
    releaseHeldTask: {
      method: "POST",
      path: "/budget/held/:taskId/release",
      pathParams: z.object({ taskId: z.string().min(1) }),
      body: c.noBody(),
      responses: {
        200: ReleaseHeldTaskResultSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
      },
      summary:
        "Operator release of ONE budget-held task: approves its spend-past-cap approval so it starts once past the cap; never changes a cap (operator token; refused while paused or when not held)",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type BudgetContract = typeof budgetContract;
