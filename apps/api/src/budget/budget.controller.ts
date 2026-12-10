import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { type GlobalBudget, budgetContract } from "@zibby/contracts";
import { requireOperatorTokenIf } from "../approvals/operator-token.guard";
import { OperatorTokenService } from "../approvals/operator-token.service";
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
 */
@Controller()
export class BudgetController {
  constructor(
    private readonly budget: BudgetService,
    private readonly config: BudgetConfigStore,
    private readonly tokens: OperatorTokenService,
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
    });
  }
}
