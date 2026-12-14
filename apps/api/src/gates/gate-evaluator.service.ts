import { Injectable, Optional } from "@nestjs/common";
import type {
  AutopilotScopeKey,
  GateEvaluation,
  GateRule,
  IntendedAction,
  MatchCondition,
} from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import { type AutopilotAt, AutopilotService } from "../autopilot/autopilot.service";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { DECISION_RANK } from "./decision-rank";
import { PolicyStorageService } from "./policy.storage.service";

/**
 * Phase 4 — `gh.pr_comment` was split out of `gh.api_write`, so it stays its subclass:
 * a rule on `gh.api_write` also matches a comment POST.
 */
const ACTION_PARENT: Readonly<Record<string, string>> = { "gh.pr_comment": "gh.api_write" };

/** Whether intent `action` falls under a rule's `ruleAction` (itself or its parent class). */
export function actionInClass(action: string, ruleAction: string): boolean {
  return action === ruleAction || ACTION_PARENT[action] === ruleAction;
}

/**
 * The gate policy engine. The ONLY rule source is the floor: the system rules computed from the
 * autonomy actions (the "Úrovně autonomie" table) at the place where an intent happens, plus
 * the compiled `pushBranches` rules (see {@link PolicyStorageService}). There are no agent,
 * department or operator rules: every matching rule is evaluated and the STRICTEST wins
 * (deny > ask > notify > allow); no match at all fails closed to `ask`.
 */
@Injectable()
export class GateEvaluatorService {
  private readonly log?: ScopedLogger;

  constructor(
    private readonly policy: PolicyStorageService,
    // Optional so the unit test can `new GateEvaluatorService(policy)`.
    @Optional() logger?: LoggerService,
    // Optional for the same reason; the global ActivityLogModule supplies it live.
    @Optional() private readonly activity?: ActivityLogService,
    // Only for `autoApproves` (the capability table). Optional: absence = ZIBBY never approves itself.
    @Optional() private readonly autopilot?: AutopilotService,
  ) {
    this.log = logger?.child(GateEvaluatorService.name);
  }

  /** The floor at the place an intent happens (none = the root, several = the strictest). */
  floor(at?: AutopilotAt): Promise<GateRule[]> {
    return this.policy.floor(at);
  }

  /** Evaluate an action against a rule list (normally {@link floor}) — strictest match wins. */
  evaluate(rules: GateRule[], action: IntendedAction): GateEvaluation {
    const evaluation = this.matchOnce(rules, action);
    this.recordEvaluation(action, evaluation);
    return evaluation;
  }

  /** Evaluate an action against the floor at `at` (what every runner does). */
  async evaluateAt(action: IntendedAction, at?: AutopilotAt): Promise<GateEvaluation> {
    return this.evaluate(await this.floor(at), action);
  }

  /**
   * THE one rule for ZIBBY approving a freshly parked approval itself (no operator click): not
   * paused, the capability `scope` is `auto` at `at` (mode and cell, any of several places), and
   * the autonomy table allows the underlying `intent` at `gateAt` (default `at`): `allow` or
   * `notify`. No intent = nothing to ask the table (the caller already did). Content conditions
   * (open question, confidence, own PR…) stay with the park site. A silent probe: the approve
   * records its own `autopilot-action`. Throws when the policy is unreadable: callers fail closed.
   */
  async autoApproves(
    scope: AutopilotScopeKey,
    at: AutopilotAt,
    intent?: IntendedAction,
    gateAt: AutopilotAt = at,
  ): Promise<boolean> {
    if (!this.autopilot?.scope(at)[scope]) return false;
    if (!intent) return true;
    const { decision } = this.matchOnce(await this.floor(gateAt), intent);
    return decision === "allow" || decision === "notify";
  }

  /**
   * Pure rule matching, no logging/activity side effects. Every matching rule competes and the
   * strictest wins (the first one on a tie). No capability cell changes a decision.
   *
   * When NO rule matches, the action is genuinely unknown — fail closed to `ask`, not `allow`:
   * an unrecognized action must surface for a human, not silently proceed. `agent.delegate`
   * (and any other action that stays Tier-1 logged-not-asked) gets there via its system rule at
   * `auto`, not via this fallback — see `SYSTEM_RULES` and the autonomy actions in
   * `@zibby/contracts`.
   */
  private matchOnce(rules: GateRule[], action: IntendedAction): GateEvaluation {
    let best: GateEvaluation | null = null;
    for (const rule of rules) {
      if (!rule.match.every((cond) => this.matches(cond, action))) continue;
      const hit: GateEvaluation = {
        decision: rule.decision,
        ruleId: rule.id,
        resolve: rule.resolve,
      };
      if (!best || DECISION_RANK[hit.decision] > DECISION_RANK[best.decision]) best = hit;
    }
    return best ?? { decision: "ask", resolve: { type: "human" } };
  }

  /** Debug-log + activity-record one evaluation result. */
  private recordEvaluation(action: IntendedAction, evaluation: GateEvaluation): void {
    this.log?.debug("gate evaluated", {
      action: action.action,
      tool: action.tool,
      decision: evaluation.decision,
      ruleId: evaluation.ruleId,
    });
    // Record only when a rule actually FIRED (a real decision) — a no-match
    // default-allow is silent, so the feed stays free of gate-check noise. The
    // run scope is inherited from the active ALS store (the runner re-enters it
    // before evaluating), so the entry links back to its run for free.
    if (evaluation.ruleId !== undefined) {
      void this.activity?.record({
        kind: "gate-decision",
        summary: `gate ${evaluation.decision} on ${action.action}`,
        refs: { action: action.action, decision: evaluation.decision, status: evaluation.ruleId },
      });
    }
  }

  private matches(cond: MatchCondition, action: IntendedAction): boolean {
    switch (cond.type) {
      case "tool":
        return action.tool === cond.tool;
      case "action":
        if (!actionInClass(action.action, cond.action)) return false;
        if (cond.branch === undefined || cond.branch === "*") return true;
        return action.branch === cond.branch || (action.branches ?? []).includes(cond.branch);
      case "scope":
        if (cond.scope.endsWith("*"))
          return (action.scope ?? "").startsWith(cond.scope.slice(0, -1));
        return action.scope === cond.scope;
      case "context":
        return cond.context === "*" || action.context === cond.context;
      case "threshold": {
        const value = action.metrics?.[cond.metric];
        if (value === undefined) return false;
        switch (cond.op) {
          case "gt":
            return value > cond.value;
          case "gte":
            return value >= cond.value;
          case "lt":
            return value < cond.value;
          case "lte":
            return value <= cond.value;
          case "eq":
            return value === cond.value;
        }
      }
    }
  }
}
