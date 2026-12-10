import { Injectable, Optional } from "@nestjs/common";
import type {
  DepartmentId,
  GateEvaluation,
  GateRule,
  GateRuleInput,
  GlobalGateRuleInput,
  IntendedAction,
  MatchCondition,
  PolicyViolation,
} from "@zibby/contracts";
import { isSystemGateRule } from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import {
  type AutopilotAt,
  type AutopilotContext,
  AutopilotService,
} from "../autopilot/autopilot.service";
import { DepartmentNotFoundError } from "../departments/departments.errors";
import { DepartmentsStorageService } from "../departments/departments.storage.service";
import { GateRulesStorageService } from "../gate-rules/gate-rules.storage.service";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { DECISION_RANK } from "./decision-rank";
import { PolicyStorageService } from "./policy.storage.service";

/**
 * Phase 4 — `gh.pr_comment` was split out of `gh.api_write`, so it stays its subclass:
 * a rule on `gh.api_write` also matches a comment POST (an existing tightening keeps
 * holding without migrating stored rules).
 */
const ACTION_PARENT: Readonly<Record<string, string>> = { "gh.pr_comment": "gh.api_write" };

/** Whether intent `action` falls under a rule's `ruleAction` (itself or its parent class). */
export function actionInClass(action: string, ruleAction: string): boolean {
  return action === ruleAction || ACTION_PARENT[action] === ruleAction;
}

/** What a runner/controller passes to assemble an agent's effective rule list. */
export interface AgentPolicyInput {
  gates?: GateRuleInput[];
  requires_approval?: boolean;
}

/**
 * The gate policy engine. Pure with respect to entities — it reads only the global
 * rules (the "floor" bucket, via {@link PolicyStorageService}), the global gate-rule catalog (NS2 F3a,
 * via {@link GateRulesStorageService}, for the per-department bucket) and whatever
 * rules a caller hands it, so it has no dependency on the agents store (avoiding a
 * module cycle: the runner and the gates controller both depend on this, and the
 * controller loads agents).
 *
 * Precedence: an agent's own rules, the acting department's catalog rules (NS2
 * F3a, present only when the acting unit is department-owned) and the locked floor
 * rules are evaluated INDEPENDENTLY (bucketed in {@link matchOnce}, not by array
 * order), and the STRICTEST of the matching bucket decisions wins — never the
 * floor's alone, never the agent's alone. This is what makes the floor
 * *structurally* un-bypassable: it holds even for an own rule that matches on an
 * axis (`tool`, `scope`, …) the floor rule doesn't share, and even if
 * {@link validateHardenOnly} never ran (e.g. `agent.gates` written outside
 * `replaceAgentGates`). {@link validateHardenOnly} additionally rejects an
 * obviously-weakening own rule at write time (a UX nicety on top of the runtime
 * guarantee, not the security boundary itself).
 */
@Injectable()
export class GateEvaluatorService {
  private readonly log?: ScopedLogger;
  /** Departments whose lookup is failing right now, so the failure is logged once, not per evaluation. */
  private readonly unreadableDepartments = new Set<string>();

  constructor(
    private readonly policy: PolicyStorageService,
    // Optional so the unit test can `new GateEvaluatorService(policy)`.
    @Optional() logger?: LoggerService,
    // Optional for the same reason; the global ActivityLogModule supplies it live.
    @Optional() private readonly activity?: ActivityLogService,
    // NS2 F3a — the global gate-rule catalog, the source of the per-department
    // bucket. Optional so `new GateEvaluatorService(policy)` keeps working in
    // unit tests: absence = an always-empty department bucket, never a crash.
    @Optional() private readonly catalog?: GateRulesStorageService,
    // D-022 — the department store, the source of each department's `tierDefault`.
    // Optional like `catalog`: absence = no tier-default catch-all.
    @Optional() private readonly departments?: DepartmentsStorageService,
    // Phase 4 — the autopilot overlay. Optional: absence = autopilot off.
    @Optional() private readonly autopilot?: AutopilotService,
  ) {
    this.log = logger?.child(GateEvaluatorService.name);
  }

  /** The floor at the place an intent happens (none = the root, several = the strictest). */
  floor(at?: AutopilotAt): Promise<GateRule[]> {
    return this.policy.floor(at);
  }

  /** The effective rule list for an agent: own rules then the floor. {@link matchOnce}
   * no longer relies on this order for own-vs-floor precedence (it buckets by
   * `rule.locked`) — the concatenation order only matters for first-match-wins
   * WITHIN a bucket. */
  async rulesForAgent(input: AgentPolicyInput, at?: AutopilotAt): Promise<GateRule[]> {
    const floor = await this.floor(at);
    const own = this.ownRules(input);
    return [...own, ...floor];
  }

  /**
   * NS2 F3a — the effective rule list for an agent acting on behalf of a
   * department-owned unit: own rules, then the owning department's catalog rules,
   * then the locked floor. `departmentId` absent (an unowned unit) degrades to
   * exactly {@link rulesForAgent} — the two-bucket result, unchanged. Order only
   * matters WITHIN a bucket (first-match-wins); across buckets {@link matchOnce}
   * takes the strictest, so a department rule can only tighten, never weaken.
   */
  async rulesForAgentInDepartment(
    input: AgentPolicyInput,
    departmentId?: DepartmentId,
    at?: AutopilotAt,
  ): Promise<GateRule[]> {
    if (!departmentId) return this.rulesForAgent(input, at);
    const [floor, department] = await Promise.all([
      this.floor(at),
      this.departmentRules(departmentId),
    ]);
    return [...this.ownRules(input), ...department, ...floor];
  }

  /**
   * NS2 F3a — the gate-rule bucket of one department: every catalog rule tagged
   * `department === id` (re-sourced `"department"`, never locked — the floor
   * stays the only locked bucket), plus the department's tier-default
   * catch-all (`department.tierDefault`, D-022) when it has one. No catalog service
   * (bare-`new` test path) = an empty catalog; no department store = no tier default; an
   * unknown department = no tier default. Any other lookup error fails closed: the bucket is
   * a single LOCKED catch-all `ask` (locked, so it joins the strictest-wins global bucket and
   * a system deny still wins over it).
   */
  async departmentRules(id: DepartmentId): Promise<GateRule[]> {
    try {
      const rules = await this.loadDepartmentRules(id);
      this.unreadableDepartments.delete(id);
      return rules;
    } catch (error) {
      if (!this.unreadableDepartments.has(id)) {
        this.unreadableDepartments.add(id);
        this.log?.warn("department gate rules unreadable: the department asks for everything", {
          departmentId: id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return [
        {
          id: `department-unreadable-${id}`,
          source: "system",
          locked: true,
          match: [{ type: "context", context: "*" }],
          decision: "ask",
          resolve: { type: "human" },
        },
      ];
    }
  }

  private async loadDepartmentRules(id: DepartmentId): Promise<GateRule[]> {
    const all = (await this.catalog?.list()) ?? [];
    const rules: GateRule[] = all
      .filter((r) => r.department === id)
      .map((r) => ({
        id: r.id,
        source: "department",
        locked: false,
        match: r.match,
        decision: r.decision,
        resolve: r.resolve,
      }));
    const department = await this.departments?.get(id).catch((error: unknown) => {
      if (error instanceof DepartmentNotFoundError) return null;
      throw error;
    });
    const tierDefault = department?.tierDefault ?? null;
    if (tierDefault !== null) {
      rules.push({
        id: `department-default-${id}`,
        source: "department",
        locked: false,
        match: [{ type: "context", context: "*" }],
        decision: tierDefault,
        resolve: tierDefault === "ask" ? { type: "human" } : undefined,
      });
    }
    return rules;
  }

  /** An agent's own rules as stored `GateRule`s (with legacy desugar). */
  ownRules(input: AgentPolicyInput): GateRule[] {
    const gates = input.gates ?? [];
    const own: GateRule[] = gates.map((g, i) => ({
      ...g,
      id: `agent-${i}`,
      source: "agent",
      locked: false,
    }));
    // Legacy sugar: `requires_approval: true` with no explicit gates desugars to a
    // single catch-all `ask:human` rule (backwards compatible with Phase 3).
    if (gates.length === 0 && input.requires_approval) {
      own.push({
        id: "legacy-requires-approval",
        source: "agent",
        locked: false,
        match: [{ type: "context", context: "*" }],
        decision: "ask",
        resolve: { type: "human" },
      });
    }
    return own;
  }

  /** Evaluate an action against an ordered rule list — first match wins. */
  evaluate(rules: GateRule[], action: IntendedAction): GateEvaluation {
    const evaluation = this.matchOnce(rules, action);
    this.recordEvaluation(action, evaluation);
    return evaluation;
  }

  /**
   * Evaluate `action` for an agent that sits in several departments: once per department
   * (own rules + that department's bucket + the floor, exactly as a single-department
   * agent was evaluated) and the STRICTEST result wins. An agent's extra departments can
   * therefore only tighten — every department's rules and `tierDefault` still apply, as
   * when the task reached that department's own agent. No departments = own + floor.
   * Records only the winning evaluation.
   */
  async evaluateInDepartments(
    input: AgentPolicyInput,
    departmentIds: readonly DepartmentId[],
    action: IntendedAction,
    at?: AutopilotAt,
  ): Promise<GateEvaluation> {
    let best: GateEvaluation | null = null;
    for (const rules of await this.rulesPerDepartment(input, departmentIds, at)) {
      const evaluation = this.matchOnce(rules, action);
      if (!best || DECISION_RANK[evaluation.decision] > DECISION_RANK[best.decision])
        best = evaluation;
    }
    // rulesPerDepartment always yields at least one rule set.
    const result = best ?? { decision: "ask", resolve: { type: "human" } };
    this.recordEvaluation(action, result);
    return result;
  }

  /** One effective rule list per department (deduped); no departments = one list without a department bucket. */
  private async rulesPerDepartment(
    input: AgentPolicyInput,
    departmentIds: readonly DepartmentId[],
    at?: AutopilotAt,
  ): Promise<GateRule[][]> {
    const ids = [...new Set(departmentIds)];
    return Promise.all(
      (ids.length ? ids : [undefined]).map((id) => this.rulesForAgentInDepartment(input, id, at)),
    );
  }

  /**
   * Phase 4 — the approval-side autopilot check: true only when `action` resolves through
   * the autopilot overlay (and nothing stricter) for EVERY given agent in EVERY given
   * department — an operator, agent or any department's ask/deny on it means false. A
   * silent probe: the approval it gates records its own `autopilot-action`. No agents =
   * the global rules plus the department buckets only.
   */
  async autopilotDecides(
    action: IntendedAction,
    agents: readonly AgentPolicyInput[],
    departmentIds: readonly DepartmentId[] = [],
    context?: AutopilotContext,
  ): Promise<boolean> {
    for (const input of agents.length ? agents : [{}]) {
      for (const rules of await this.rulesPerDepartment(input, departmentIds, context?.at)) {
        if (this.matchOnce(rules, action, context).via !== "autopilot") return false;
      }
    }
    return true;
  }

  /**
   * Fáze 2b — orchestrator strictest-union. Delegation (the `Task` tool) runs
   * inside a single spawned `claude -p` process, so the backend only ever sees the
   * orchestrator's own identity — a subagent's own `gates`/`requires_approval`
   * would otherwise be silently dropped for a delegated action (Zjištění 3a). This
   * evaluates `action` once per agent in `[orchestrator, ...catalogAgents]` — each
   * agent's OWN rules plus the (shared) floor — and returns the STRICTEST decision
   * across the set (deny > ask > notify > allow). Only the winning evaluation is
   * logged/recorded (the per-agent probes stay silent), so a run with a large
   * catalog doesn't spam the activity feed with one entry per candidate.
   */
  async evaluateForOrchestrator(
    orchestrator: AgentPolicyInput,
    catalogAgents: readonly AgentPolicyInput[],
    action: IntendedAction,
    at?: AutopilotAt,
  ): Promise<GateEvaluation> {
    const floor = await this.floor(at);
    let best: GateEvaluation = { decision: "allow" };
    for (const input of [orchestrator, ...catalogAgents]) {
      const rules = [...this.ownRules(input), ...floor];
      const evaluation = this.matchOnce(rules, action);
      if (DECISION_RANK[evaluation.decision] > DECISION_RANK[best.decision]) best = evaluation;
    }
    this.recordEvaluation(action, best);
    return best;
  }

  /**
   * Pure rule matching, no logging/activity side effects (so
   * {@link evaluateForOrchestrator} can probe several agents' rule sets and log
   * only the final, strictest result).
   *
   * Buckets matches into three sets — own (agent, unlocked), department (NS2 F3a:
   * catalog rules of the acting unit's owning department, `source: "department"`,
   * unlocked) and floor (the global rules, locked) — first-match-wins WITHIN the own
   * and department buckets (so a more specific rule still beats a less specific one
   * on the same side), strictest-match within the global bucket,
   * then returns the STRICTEST of the bucket winners. A rule list with no
   * department rules (every call before F3a, and every unowned unit after it)
   * leaves the department bucket empty, reproducing the two-bucket result exactly.
   * This is the structural floor guarantee: it holds independent of array order,
   * independent of match-condition type, and independent of whether
   * {@link validateHardenOnly} ever ran on this rule set — and it is equally why
   * a department bucket can only TIGHTEN: max(own, department, floor) ≥ max(own,
   * floor) for every ranked decision.
   *
   * When NO bucket has a match at all, the action is genuinely unknown to every
   * rule set — fail closed to `ask`, not `allow` (claim 3): an unrecognized
   * action must surface for a human, not silently proceed. `agent.delegate` (and
   * any other action that should stay Tier-1 logged-not-asked) gets there via its
   * system rule at `auto` (an `allow`), not via this fallback — see `SYSTEM_RULES`
   * and the autonomy actions in `@zibby/contracts`.
   */
  private matchOnce(
    rules: GateRule[],
    action: IntendedAction,
    autopilotContext?: AutopilotContext,
  ): GateEvaluation {
    let own: GateEvaluation | null = null;
    let department: GateEvaluation | null = null;
    let floor: GateEvaluation | null = null;
    for (const rule of rules) {
      if (!rule.match.every((cond) => this.matches(cond, action))) continue;
      const hit: GateEvaluation = {
        decision: rule.decision,
        ruleId: rule.id,
        resolve: rule.resolve,
      };
      if (rule.locked) {
        // Phase 4 — the autopilot overlay, applied ONLY to a matching global rule on
        // its allowlist (never to an agent's or a department's own rule, never to a
        // deny): a covered `ask` becomes act-then-report. The stored rule is never
        // touched, and the strictest-of-buckets below still lets any other matching
        // `ask`/`deny` (global, department or agent) win over it.
        if (
          hit.decision === "ask" &&
          this.autopilot?.coversRule(rule.id, action, autopilotContext)
        ) {
          const lifted: GateEvaluation = { decision: "notify", ruleId: rule.id, via: "autopilot" };
          if (!floor || DECISION_RANK[lifted.decision] > DECISION_RANK[floor.decision])
            floor = lifted;
          continue;
        }
        // The global bucket shows on the gates board as decision columns with no
        // cross-column order, so the STRICTEST matching global rule wins, not the first.
        if (!floor || DECISION_RANK[hit.decision] > DECISION_RANK[floor.decision]) floor = hit;
      } else if (rule.source === "department") {
        if (!department) department = hit;
      } else {
        if (!own) own = hit;
      }
    }
    // Strictest non-null bucket wins; on a tie the LATER bucket (floor last) is
    // kept via `>=`, preserving the pre-F3a two-bucket tie behavior (floor wins).
    let best: GateEvaluation | null = null;
    for (const candidate of [own, department, floor]) {
      if (!candidate) continue;
      if (!best || DECISION_RANK[candidate.decision] >= DECISION_RANK[best.decision])
        best = candidate;
    }
    return best ?? { decision: "ask", resolve: { type: "human" } };
  }

  /** Debug-log + activity-record one evaluation result (shared by {@link evaluate}
   * and {@link evaluateForOrchestrator}, which must only record once per intent). */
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
    // Phase 4 — every action the overlay let through is reported (Tier 2).
    if (evaluation.via === "autopilot") {
      void this.activity?.record({
        kind: "autopilot-action",
        summary: `autopilot let ${action.action}${action.branch ? ` (${action.branch})` : ""} through without asking`,
        refs: { action: action.action, decision: evaluation.decision, status: evaluation.ruleId },
      });
    }
  }

  /**
   * Harden-only check: an agent rule may not be weaker than a built-in system rule
   * on the same action. Returns the first violation, or null if the rules only harden.
   * Only the system rules are checked: a broad operator rule (e.g. a scope-only
   * `notify`) would otherwise 422 every unrelated agent `allow`. Runtime stays
   * strictest-of-buckets against ALL global rules either way.
   */
  validateHardenOnly(floor: GateRule[], own: GateRuleInput[]): PolicyViolation | null {
    const system = floor.filter((r) => isSystemGateRule(r.id));
    for (let i = 0; i < own.length; i++) {
      const rule = own[i];
      if (!rule) continue;
      for (const floorRule of system) {
        if (this.provablyDisjoint(rule.match, floorRule.match)) continue;
        if (DECISION_RANK[rule.decision] < DECISION_RANK[floorRule.decision]) {
          this.log?.warn("policy violation: agent rule weakens the floor", {
            ruleIndex: i,
            ruleDecision: rule.decision,
            floorDecision: floorRule.decision,
          });
          return {
            message: `rule ${i} weakens the locked system floor`,
            ruleIndex: i,
            reason: `floor requires "${floorRule.decision}" for this action; rule uses the weaker "${rule.decision}"`,
          };
        }
      }
    }
    return null;
  }

  /**
   * NS2 F3a — write-time harden-only check for a department-tagged CATALOG rule:
   * the same floor-vs-rule comparison as {@link validateHardenOnly} (reusing
   * {@link provablyDisjoint} + `DECISION_RANK`), applied to the single rule being
   * created/updated. A UX nicety like its sibling — {@link matchOnce}'s
   * strictest-of-buckets is the structural guarantee either way.
   */
  validateDepartmentRuleHardenOnly(
    floor: GateRule[],
    rule: GlobalGateRuleInput,
  ): PolicyViolation | null {
    return this.validateHardenOnly(floor, [
      { match: rule.match, decision: rule.decision, resolve: rule.resolve },
    ]);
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

  /**
   * Two match-condition lists CONFLICT (may co-fire on the same `IntendedAction`)
   * unless they are PROVABLY disjoint on at least one axis both sides constrain.
   * `IntendedAction`'s fields (`action`/`tool`/`scope`/`context`/`branch`/`metrics`)
   * are independent of each other, so a rule that only constrains one axis (e.g.
   * `type: "tool"`) says nothing about another (e.g. `action`) — it is never
   * disjoint from a rule that only constrains that other axis, and the two CAN
   * co-fire on the same real action. Only when both sides constrain the SAME axis
   * with non-overlapping values (e.g. `action: "purchase"` vs `action: "tweet"`)
   * can we prove no `IntendedAction` satisfies both. Deliberately conservative:
   * when unprovable, we assume conflict (this only makes write-time validation
   * stricter, never weaker — the eval-time floor in {@link matchOnce} is the actual
   * security boundary regardless of this function's answer).
   *
   * Exception: a rule that carries NO identifying axis at all — only `threshold`
   * conditions — never counts toward a conflict. A threshold-only rule (e.g. "ask
   * above purchase.amount > 500") is a legitimate, pre-existing, cross-cutting
   * pattern (this codebase's own e2e coverage relies on it) that says nothing
   * about WHICH action it targets; it only actually fires when the real
   * `IntendedAction` happens to carry that metric, which most floor actions
   * don't. Treating it as "not disjoint" from every floor rule would 422 a rule
   * that was never a targeted bypass of a specific floor action — the original
   * `sameAction` never flagged it either. This does not weaken the runtime
   * guarantee: `matchOnce` still takes the stricter of own/floor if a threshold
   * rule and a floor rule both happen to match the same real action.
   */
  private provablyDisjoint(a: MatchCondition[], b: MatchCondition[]): boolean {
    if (!this.hasIdentifyingAxis(a) || !this.hasIdentifyingAxis(b)) return true;

    const actionsA = a.filter(
      (c): c is Extract<MatchCondition, { type: "action" }> => c.type === "action",
    );
    const actionsB = b.filter(
      (c): c is Extract<MatchCondition, { type: "action" }> => c.type === "action",
    );
    if (actionsA.length > 0 && actionsB.length > 0) {
      const overlap = actionsA.some((ca) =>
        actionsB.some(
          (cb) =>
            (actionInClass(ca.action, cb.action) || actionInClass(cb.action, ca.action)) &&
            this.branchesOverlap(ca.branch, cb.branch),
        ),
      );
      if (!overlap) return true;
    }

    const toolsA = a.filter(
      (c): c is Extract<MatchCondition, { type: "tool" }> => c.type === "tool",
    );
    const toolsB = b.filter(
      (c): c is Extract<MatchCondition, { type: "tool" }> => c.type === "tool",
    );
    if (toolsA.length > 0 && toolsB.length > 0) {
      const overlap = toolsA.some((ca) => toolsB.some((cb) => ca.tool === cb.tool));
      if (!overlap) return true;
    }

    const scopesA = a.filter(
      (c): c is Extract<MatchCondition, { type: "scope" }> => c.type === "scope",
    );
    const scopesB = b.filter(
      (c): c is Extract<MatchCondition, { type: "scope" }> => c.type === "scope",
    );
    if (scopesA.length > 0 && scopesB.length > 0) {
      const overlap = scopesA.some((ca) =>
        scopesB.some((cb) => this.scopesOverlap(ca.scope, cb.scope)),
      );
      if (!overlap) return true;
    }

    const contextsA = a.filter(
      (c): c is Extract<MatchCondition, { type: "context" }> => c.type === "context",
    );
    const contextsB = b.filter(
      (c): c is Extract<MatchCondition, { type: "context" }> => c.type === "context",
    );
    if (contextsA.length > 0 && contextsB.length > 0) {
      const overlap = contextsA.some((ca) =>
        contextsB.some(
          (cb) => ca.context === "*" || cb.context === "*" || ca.context === cb.context,
        ),
      );
      if (!overlap) return true;
    }

    // `threshold` axes are never provably disjoint here (numeric ranges aren't
    // modeled) — conservative: treat as potentially overlapping.
    return false;
  }

  /** Does this match set have at least one axis (`action`/`tool`/`scope`/`context`)
   * that could identify WHICH action it targets? `threshold` doesn't count — see
   * {@link provablyDisjoint}'s doc comment. */
  private hasIdentifyingAxis(match: MatchCondition[]): boolean {
    return match.some((c) => c.type !== "threshold");
  }

  private branchesOverlap(a: string | undefined, b: string | undefined): boolean {
    const ab = a ?? "*";
    const bb = b ?? "*";
    return ab === "*" || bb === "*" || ab === bb;
  }

  /** `scope` conditions may be an exact string or a `prefix*` wildcard. */
  private scopesOverlap(a: string, b: string): boolean {
    const aPrefix = a.endsWith("*") ? a.slice(0, -1) : null;
    const bPrefix = b.endsWith("*") ? b.slice(0, -1) : null;
    if (aPrefix !== null && bPrefix !== null) {
      return aPrefix.startsWith(bPrefix) || bPrefix.startsWith(aPrefix);
    }
    if (aPrefix !== null) return b.startsWith(aPrefix);
    if (bPrefix !== null) return a.startsWith(bPrefix);
    return a === b;
  }
}
