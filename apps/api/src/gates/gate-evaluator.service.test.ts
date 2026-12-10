import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  type AutonomyActions,
  type GateRule,
  type GateRuleInput,
  type IntendedAction,
  NO_ACTION_OVERRIDES,
} from "@zibby/contracts";
import type { AutopilotService } from "../autopilot/autopilot.service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DepartmentNotFoundError } from "../departments/departments.errors";
import { DepartmentsStorageService } from "../departments/departments.storage.service";
import { GateRulesStorageService } from "../gate-rules/gate-rules.storage.service";
import { type AgentPolicyInput, GateEvaluatorService } from "./gate-evaluator.service";
import { PolicyStorageService } from "./policy.storage.service";

describe("GateEvaluatorService", () => {
  let dir: string;
  let evaluator: GateEvaluatorService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "policy-"));
    const policy = new PolicyStorageService(new GateRulesStorageService(dir));

    evaluator = new GateEvaluatorService(policy);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const rule = (r: Partial<GateRule> & Pick<GateRule, "match" | "decision">): GateRule => ({
    id: "r",
    source: "agent",
    locked: false,
    ...r,
  });

  describe("A28 — MCP calls on the default floor", () => {
    const mcpCall = (action: string, scope: string): IntendedAction => ({
      action,
      scope,
      tool: `mcp__${scope}__x`,
    });

    it("a read notifies, a write asks a human, an unknown action asks", async () => {
      const rules = await evaluator.rulesForAgent({});
      expect(evaluator.evaluate(rules, mcpCall("mcp.read", "claude_ai_Slack")).decision).toBe(
        "notify",
      );
      expect(evaluator.evaluate(rules, mcpCall("mcp.write", "claude_ai_Slack"))).toMatchObject({
        decision: "ask",
        ruleId: "floor-mcp.write",
        resolve: { type: "human" },
      });
      // a Never-rule-like MCP name keeps its own floor
      expect(evaluator.evaluate(rules, mcpCall("pr.merge", "github")).decision).toBe("deny");
    });

    it("per-server exemption: MCP write at auto + a scoped global ask", async () => {
      const actions = { ...structuredClone(NO_ACTION_OVERRIDES), defaults: { mcpWrite: "auto" } };
      const catalog = new GateRulesStorageService(dir, {
        actions: () => actions,
      } as unknown as AutopilotService);
      const evaluator = new GateEvaluatorService(new PolicyStorageService(catalog));
      await catalog.create({
        match: [
          { type: "action", action: "mcp.write" },
          { type: "scope", scope: "claude_ai_*" },
        ],
        decision: "ask",
        resolve: { type: "human" },
      });
      const rules = await evaluator.rulesForAgent({});
      expect(evaluator.evaluate(rules, mcpCall("mcp.write", "playwright")).decision).toBe("allow");
      expect(evaluator.evaluate(rules, mcpCall("mcp.write", "claude_ai_Slack")).decision).toBe(
        "ask",
      );
    });

    it("an agent's own allow cannot weaken the mcp.write floor", async () => {
      const rules = await evaluator.rulesForAgent({
        gates: [{ match: [{ type: "action", action: "mcp.write" }], decision: "allow" }],
      });
      expect(evaluator.evaluate(rules, mcpCall("mcp.write", "playwright")).decision).toBe("ask");
    });
  });

  describe("todo-32 — the floor compiled from autonomy actions at the place", () => {
    let actions: AutonomyActions;
    let catalog: GateRulesStorageService;
    let placed: GateEvaluatorService;
    beforeEach(() => {
      actions = structuredClone(NO_ACTION_OVERRIDES);
      catalog = new GateRulesStorageService(dir, {
        actions: () => actions,
      } as unknown as AutopilotService);
      placed = new GateEvaluatorService(
        new PolicyStorageService(catalog),
        undefined,
        undefined,
        catalog,
      );
    });
    const decide = async (
      action: IntendedAction,
      at?: Parameters<GateEvaluatorService["floor"]>[0],
      own: Parameters<GateEvaluatorService["ownRules"]>[0] = {},
    ) => placed.evaluate(await placed.rulesForAgent(own, at), action).decision;

    it("a project's merge override applies at that project only; several places take the strictest", async () => {
      actions.projects = { p: { merge: "auto" } };
      expect(await decide({ action: "pr.merge" }, { projectId: "p" })).toBe("allow");
      expect(await decide({ action: "pr.merge" })).toBe("deny");
      expect(await decide({ action: "pr.merge" }, [{ projectId: "p" }, { projectId: "q" }])).toBe(
        "deny",
      );
    });

    it("merge defaults to manual: a deny with no actions stored", async () => {
      expect(await decide({ action: "pr.merge" })).toBe("deny");
    });

    it("pushBranches.main semi over push auto: main asks, a feature branch is allowed", async () => {
      actions.defaults = { push: "auto" };
      actions.pushBranches = { main: "semi" };
      expect(await decide({ action: "git.push", branch: "main" })).toBe("ask");
      expect(await decide({ action: "git.push", branch: "feat/x" })).toBe("allow");
    });

    it("a branch entry never beats a stricter push: push manual + main auto still denies main", async () => {
      actions.defaults = { push: "manual" };
      actions.pushBranches = { main: "auto" };
      expect(await decide({ action: "git.push", branch: "main" })).toBe("deny");
    });

    it("payment stored auto at every node still asks (the ceiling)", async () => {
      actions = {
        defaults: { payment: "auto" },
        companies: { c: { payment: "auto" } },
        teams: { t: { payment: "auto" } },
        projects: { p: { payment: "auto" } },
        pushBranches: {},
      };
      for (const at of [{}, { companyId: "c", teamId: "t", projectId: "p" }])
        for (const action of ["payment", "purchase", "spend-past-cap"])
          expect(await decide({ action }, at), action).toBe("ask");
    });

    it("never-rules stay out of reach: an agent's and a department's allow can't loosen merge or payment", async () => {
      await catalog.create({
        match: [{ type: "action", action: "pr.merge" }],
        decision: "allow",
        department: "dev",
      });
      const own = {
        gates: [
          { match: [{ type: "action", action: "pr.merge" }], decision: "allow" },
          { match: [{ type: "action", action: "payment" }], decision: "allow" },
        ] satisfies GateRuleInput[],
      };
      const rules = await placed.rulesForAgentInDepartment(own, "dev");
      expect(placed.evaluate(rules, { action: "pr.merge" }).decision).toBe("deny");
      expect(placed.evaluate(rules, { action: "payment" }).decision).toBe("ask");
    });

    it("validateHardenOnly still rejects an agent allow on pr.merge", async () => {
      const violation = placed.validateHardenOnly(await placed.floor(), [
        { match: [{ type: "action", action: "pr.merge" }], decision: "allow" },
      ]);
      expect(violation?.reason).toMatch(/deny/);
    });

    it("a department-tagged rule still hardens a place's raise", async () => {
      actions.projects = { p: { push: "auto" } };
      await catalog.create({
        match: [{ type: "action", action: "git.push" }],
        decision: "ask",
        resolve: { type: "human" },
        department: "dev",
      });
      const rules = await placed.rulesForAgentInDepartment({}, "dev", { projectId: "p" });
      expect(placed.evaluate(rules, { action: "git.push", branch: "x" }).decision).toBe("ask");
      expect(await decide({ action: "git.push", branch: "x" }, { projectId: "p" })).toBe("allow");
    });

    it("autopilotDecides reads the floor at context.at", async () => {
      const spy = vi.spyOn(placed, "rulesForAgentInDepartment");
      await placed.autopilotDecides({ action: "git.push" }, [], ["dev"], {
        at: { projectId: "p" },
      });
      expect(spy).toHaveBeenCalledWith({}, "dev", { projectId: "p" });
    });
  });

  describe("matching + precedence", () => {
    it("first matching rule wins", () => {
      const rules: GateRule[] = [
        rule({
          id: "a",
          match: [{ type: "action", action: "git.push", branch: "feature/x" }],
          decision: "allow",
        }),
        rule({
          id: "b",
          match: [{ type: "action", action: "git.push" }],
          decision: "ask",
          resolve: { type: "human" },
        }),
      ];
      expect(evaluator.evaluate(rules, { action: "git.push", branch: "feature/x" }).decision).toBe(
        "allow",
      );
      expect(evaluator.evaluate(rules, { action: "git.push", branch: "main" }).ruleId).toBe("b");
    });

    it("AND-s all conditions in a rule", () => {
      const rules = [
        rule({
          match: [
            { type: "action", action: "deploy" },
            { type: "context", context: "prod" },
          ],
          decision: "deny",
        }),
      ];
      expect(evaluator.evaluate(rules, { action: "deploy", context: "prod" }).decision).toBe(
        "deny",
      );
      // context: "dev" doesn't satisfy the AND-ed rule, so it doesn't fire — the
      // bare rule list (no floor) then falls through to the claim-3 default (ask).
      expect(evaluator.evaluate(rules, { action: "deploy", context: "dev" }).decision).toBe("ask");
    });

    it("evaluates threshold operators against metrics", () => {
      const rules = [
        rule({
          match: [{ type: "threshold", metric: "purchase.amount", op: "gt", value: 500 }],
          decision: "ask",
          resolve: { type: "human" },
        }),
      ];
      const big: IntendedAction = { action: "purchase", metrics: { "purchase.amount": 540 } };
      const small: IntendedAction = { action: "purchase", metrics: { "purchase.amount": 120 } };
      expect(evaluator.evaluate(rules, big).decision).toBe("ask");
      // Below the threshold, the rule doesn't fire — the bare rule list (no floor)
      // then falls through to the claim-3 default (ask), not allow.
      expect(evaluator.evaluate(rules, small).decision).toBe("ask");
    });

    it("defaults to ask when nothing matches (claim 3 — fail-open regression)", () => {
      const result = evaluator.evaluate([], { action: "anything" });
      expect(result.decision).toBe("ask");
      expect(result.resolve).toEqual({ type: "human" });
    });

    it("an own rule matching only on tool (no action condition) cannot weaken the locked floor at eval time (claim 1 — runtime bypass regression)", async () => {
      const floor = await evaluator.floor();
      const toolOnlyAllow = rule({
        id: "own-tool-only",
        match: [{ type: "tool", tool: "gh" }],
        decision: "allow",
      });
      const rules = [toolOnlyAllow, ...floor];
      // pr.merge is a locked `deny` on the floor; the own rule matches the same
      // IntendedAction (tool: "gh") on an independent axis but must never win.
      expect(evaluator.evaluate(rules, { action: "pr.merge", tool: "gh" }).decision).toBe("deny");
      // purchase is `ask` on the floor.
      expect(evaluator.evaluate(rules, { action: "purchase", tool: "gh" }).decision).toBe("ask");
      // An action the floor doesn't cover at all still lets the own rule win.
      expect(evaluator.evaluate(rules, { action: "tweet", tool: "gh" }).decision).toBe("allow");
    });

    it("(D-ASK) an allow rule on operator.question cannot override the floor's ask:human", async () => {
      const floor = await evaluator.floor();
      const allow = rule({
        match: [{ type: "action", action: "operator.question" }],
        decision: "allow",
      });
      const result = evaluator.evaluate([allow, ...floor], { action: "operator.question" });
      expect(result.decision).toBe("ask");
      expect(result.resolve).toEqual({ type: "human" });
    });

    it("a more specific own rule still wins over a less specific own rule (first-match-wins survives bucketing)", () => {
      const rules: GateRule[] = [
        rule({
          id: "specific",
          match: [{ type: "action", action: "git.push", branch: "feature/x" }],
          decision: "allow",
        }),
        rule({
          id: "general",
          match: [{ type: "action", action: "git.push" }],
          decision: "deny",
        }),
      ];
      expect(evaluator.evaluate(rules, { action: "git.push", branch: "feature/x" }).ruleId).toBe(
        "specific",
      );
    });

    it("an action rule with no branch (or `*`) matches any branch; a per-branch rule is exact", () => {
      const anyBranch = rule({
        id: "any",
        match: [{ type: "action", action: "git.push" }],
        decision: "ask",
        resolve: { type: "human" },
      });
      const starBranch = rule({
        id: "star",
        match: [{ type: "action", action: "git.push", branch: "*" }],
        decision: "ask",
        resolve: { type: "human" },
      });
      const mainOnly = rule({
        id: "main",
        match: [{ type: "action", action: "git.push", branch: "main" }],
        decision: "deny",
      });

      // No-branch / `*` rules fire regardless of the action's branch.
      expect(
        evaluator.evaluate([anyBranch], { action: "git.push", branch: "feature/x" }).ruleId,
      ).toBe("any");
      expect(evaluator.evaluate([starBranch], { action: "git.push" }).ruleId).toBe("star");
      // A per-branch rule matches only its branch (operators can harden one branch).
      expect(evaluator.evaluate([mainOnly], { action: "git.push", branch: "main" }).decision).toBe(
        "deny",
      );
      // mainOnly doesn't match branch: "dev" at all — the bare rule list (no
      // floor) then falls through to the claim-3 default (ask), not allow.
      expect(evaluator.evaluate([mainOnly], { action: "git.push", branch: "dev" }).decision).toBe(
        "ask",
      );
    });
  });

  describe("agent rules + legacy desugar", () => {
    it("desugars requires_approval to a catch-all ask:human when no gates", () => {
      const own = evaluator.ownRules({ requires_approval: true });
      expect(own).toHaveLength(1);
      expect(own[0]?.decision).toBe("ask");
      expect(evaluator.evaluate(own, { action: "run" }).decision).toBe("ask");
    });

    it("places agent rules before the floor so a stricter agent rule wins", async () => {
      const gates: GateRuleInput[] = [
        { match: [{ type: "action", action: "purchase" }], decision: "deny" },
      ];
      const rules = await evaluator.rulesForAgent({ gates });
      // Floor has purchase → ask; the agent's stricter deny is first → wins.
      expect(evaluator.evaluate(rules, { action: "purchase" }).decision).toBe("deny");
    });
  });

  describe("harden-only validation", () => {
    it("rejects an agent rule that weakens a floor action", async () => {
      const floor = await evaluator.floor();
      const violation = evaluator.validateHardenOnly(floor, [
        { match: [{ type: "action", action: "purchase" }], decision: "allow" },
      ]);
      expect(violation).not.toBeNull();
      expect(violation?.ruleIndex).toBe(0);
    });

    it("allows an agent rule that hardens (ask → deny) the same action", async () => {
      const floor = await evaluator.floor();
      const violation = evaluator.validateHardenOnly(floor, [
        { match: [{ type: "action", action: "purchase" }], decision: "deny" },
      ]);
      expect(violation).toBeNull();
    });

    it("allows agent rules on actions the floor doesn't cover", async () => {
      const floor = await evaluator.floor();
      const violation = evaluator.validateHardenOnly(floor, [
        { match: [{ type: "action", action: "tweet" }], decision: "allow" },
      ]);
      expect(violation).toBeNull();
    });

    it("rejects an agent rule that matches only on tool with no action condition (claim 1 — write-time bypass regression)", async () => {
      const floor = await evaluator.floor();
      const violation = evaluator.validateHardenOnly(floor, [
        { match: [{ type: "tool", tool: "gh" }], decision: "allow" },
      ]);
      // A tool-only rule is never provably disjoint from an action-only floor rule
      // (they constrain independent axes of the same IntendedAction) — it must be
      // rejected at write time instead of silently accepted and only neutralized at
      // eval time.
      expect(violation).not.toBeNull();
    });

    it("rejects an agent rule that weakens the floor's deploy decision (claim 4)", async () => {
      const floor = await evaluator.floor();
      const violation = evaluator.validateHardenOnly(floor, [
        { match: [{ type: "action", action: "deploy" }], decision: "allow" },
      ]);
      expect(violation).not.toBeNull();
    });

    it("allows an agent rule that hardens deploy (ask → deny)", async () => {
      const floor = await evaluator.floor();
      const violation = evaluator.validateHardenOnly(floor, [
        { match: [{ type: "action", action: "deploy" }], decision: "deny" },
      ]);
      expect(violation).toBeNull();
    });
  });

  describe("evaluateForOrchestrator (Fáze 2b — strictest union)", () => {
    it("falls through to the locked agent.delegate floor (notify) when neither the orchestrator nor any catalog agent has a rule (claim 3 — agent.delegate keeps its Tier-1 logged-not-asked default via an explicit floor rule, not implicit fail-open)", async () => {
      const result = await evaluator.evaluateForOrchestrator({}, [{}, {}], {
        action: "agent.delegate",
        scope: "cleaner",
      });
      expect(result.decision).toBe("notify");
    });

    it("defaults to ask (not allow) when nothing — not even the floor — matches at all (claim 3 — true fail-open regression)", async () => {
      const result = await evaluator.evaluateForOrchestrator({}, [{}, {}], {
        action: "some-future-unlisted-action",
      });
      expect(result.decision).toBe("ask");
    });

    it("picks up a catalog subagent's OWN rule even though the orchestrator has none (mitigates Zjištění 3a)", async () => {
      const cleaner: AgentPolicyInput = {
        gates: [{ match: [{ type: "action", action: "agent.delegate" }], decision: "deny" }],
      };
      const result = await evaluator.evaluateForOrchestrator({}, [cleaner], {
        action: "agent.delegate",
      });
      expect(result.decision).toBe("deny");
    });

    it("the strictest decision across orchestrator + catalog wins (deny > ask > allow)", async () => {
      const orchestrator: AgentPolicyInput = {
        gates: [{ match: [{ type: "action", action: "agent.delegate" }], decision: "allow" }],
      };
      const askAgent: AgentPolicyInput = { requires_approval: true };
      const denyAgent: AgentPolicyInput = {
        gates: [{ match: [{ type: "action", action: "agent.delegate" }], decision: "deny" }],
      };
      // allow (orchestrator) + ask (one catalog agent) → ask wins.
      expect(
        (
          await evaluator.evaluateForOrchestrator(orchestrator, [askAgent], {
            action: "agent.delegate",
          })
        ).decision,
      ).toBe("ask");
      // allow + ask + deny → deny wins (the strictest of all three).
      expect(
        (
          await evaluator.evaluateForOrchestrator(orchestrator, [askAgent, denyAgent], {
            action: "agent.delegate",
          })
        ).decision,
      ).toBe("deny");
    });

    it("still applies the locked floor per agent (a floor action can't be missed just because one agent has no rule)", async () => {
      const result = await evaluator.evaluateForOrchestrator({}, [{}], { action: "purchase" });
      // No agent has its own rule for `purchase`, but the floor (ask:human) applies
      // to every probed rule set, so the union still surfaces it.
      expect(result.decision).toBe("ask");
    });

    it("records only ONE activity entry for the whole union (no per-agent log spam)", async () => {
      const recorded: unknown[] = [];
      const activity = { record: (entry: unknown) => void recorded.push(entry) };
      const scoped = new GateEvaluatorService(
        new PolicyStorageService(new GateRulesStorageService(dir)),
        undefined,
        activity as never,
      );
      const denyAgent: AgentPolicyInput = {
        gates: [{ match: [{ type: "action", action: "agent.delegate" }], decision: "deny" }],
      };
      await scoped.evaluateForOrchestrator({}, [{}, {}, denyAgent], { action: "agent.delegate" });
      expect(recorded).toHaveLength(1);
    });
  });

  describe("department bucket (NS2 F3a — three-bucket evaluation)", () => {
    let catalogDir: string;
    let catalog: GateRulesStorageService;
    let departmentsDir: string;
    let departments: DepartmentsStorageService;
    let scoped: GateEvaluatorService;

    beforeEach(async () => {
      catalogDir = await fs.mkdtemp(path.join(os.tmpdir(), "gate-catalog-"));
      catalog = new GateRulesStorageService(catalogDir);
      await catalog.onModuleInit();
      departmentsDir = await fs.mkdtemp(path.join(os.tmpdir(), "gate-departments-"));
      departments = new DepartmentsStorageService(departmentsDir);
      await departments.onModuleInit();
      scoped = new GateEvaluatorService(
        new PolicyStorageService(new GateRulesStorageService(dir)),
        undefined,
        undefined,
        catalog,
        departments,
      );
    });
    afterEach(async () => {
      await fs.rm(catalogDir, { recursive: true, force: true });
      await fs.rm(departmentsDir, { recursive: true, force: true });
    });

    it("department ask + floor notify → ask (department hardens the floor)", async () => {
      await catalog.create({
        match: [{ type: "action", action: "channel-reply" }],
        decision: "ask",
        resolve: { type: "human" },
        department: "com",
      });
      const rules = await scoped.rulesForAgentInDepartment({}, "com");
      // floor-channel-reply is notify; the comms-tagged ask must win (strictest).
      expect(scoped.evaluate(rules, { action: "channel-reply" }).decision).toBe("ask");
    });

    it("department notify + floor ask → ask (a department rule can never weaken the floor)", async () => {
      await catalog.create({
        match: [{ type: "action", action: "purchase" }],
        decision: "notify",
        department: "dev",
      });
      const rules = await scoped.rulesForAgentInDepartment({}, "dev");
      // floor-purchase is ask; the weaker dev-tagged notify must NOT win.
      expect(scoped.evaluate(rules, { action: "purchase" }).decision).toBe("ask");
    });

    it("no department id → identical to the two-bucket result (regression lock)", async () => {
      const input: AgentPolicyInput = {
        gates: [{ match: [{ type: "action", action: "tweet" }], decision: "notify" }],
      };
      const twoBucket = await scoped.rulesForAgent(input);
      const viaDepartmentPath = await scoped.rulesForAgentInDepartment(input);
      expect(viaDepartmentPath).toEqual(twoBucket);
      for (const action of [
        { action: "tweet" },
        { action: "purchase" },
        { action: "pr.merge" },
        { action: "unknown-action" },
      ]) {
        expect(scoped.evaluate(viaDepartmentPath, action)).toEqual(
          scoped.evaluate(twoBucket, action),
        );
      }
    });

    it("incident's tier-default catch-all hardens pr.open (floor notify) to ask", async () => {
      const rules = await scoped.rulesForAgentInDepartment({}, "inc");
      const result = scoped.evaluate(rules, { action: "pr.open" });
      expect(result.decision).toBe("ask");
      expect(result.ruleId).toBe("department-default-inc");
    });

    it('departmentRules("dev") returns only dev-tagged rules (and no tier default — dev is null)', async () => {
      await catalog.create({
        match: [{ type: "action", action: "deploy" }],
        decision: "deny",
        department: "dev",
      });
      await catalog.create({
        match: [{ type: "action", action: "deploy" }],
        decision: "deny",
        department: "ops",
      });
      const rules = await scoped.departmentRules("dev");
      expect(rules).toHaveLength(1);
      expect(rules[0]?.source).toBe("department");
      expect(rules[0]?.locked).toBe(false);
      expect(rules[0]?.decision).toBe("deny");
    });

    it("a dev-tagged rule fires on a dev-owned run and NOT on a ops-owned run (scope proof)", async () => {
      await catalog.create({
        match: [{ type: "action", action: "tweet" }],
        decision: "deny",
        department: "dev",
      });
      const own: AgentPolicyInput = {
        gates: [{ match: [{ type: "action", action: "tweet" }], decision: "notify" }],
      };
      const devRules = await scoped.rulesForAgentInDepartment(own, "dev");
      expect(scoped.evaluate(devRules, { action: "tweet" }).decision).toBe("deny");
      const opsRules = await scoped.rulesForAgentInDepartment(own, "ops");
      // ops doesn't load the dev rule; the agent's own notify wins (floor has
      // no tweet entry, ops has no tier default).
      expect(scoped.evaluate(opsRules, { action: "tweet" }).decision).toBe("notify");
    });

    describe("an agent in several departments (builder = dev, rel, ops, inc, sec)", () => {
      const BUILDER = ["dev", "rel", "ops", "inc", "sec"] as const;
      const RANK = { allow: 0, notify: 1, ask: 2, deny: 3 } as const;

      it("a sec catalog rule applies to builder, not just its first department", async () => {
        await catalog.create({
          match: [{ type: "action", action: "tweet" }],
          decision: "deny",
          department: "sec",
        });
        const own: AgentPolicyInput = {
          gates: [{ match: [{ type: "action", action: "tweet" }], decision: "notify" }],
        };
        const result = await scoped.evaluateInDepartments(own, BUILDER, { action: "tweet" });
        expect(result.decision).toBe("deny");
      });

      it("sec's tierDefault applies to builder", async () => {
        await departments.update("sec", { tierDefault: "deny" });
        const result = await scoped.evaluateInDepartments({}, BUILDER, { action: "pr.open" });
        expect(result).toMatchObject({ decision: "deny", ruleId: "department-default-sec" });
      });

      it("one department's catch-all never shadows another department's stricter rule", async () => {
        await departments.update("dev", { tierDefault: "allow" });
        await catalog.create({
          match: [{ type: "action", action: "tweet" }],
          decision: "ask",
          resolve: { type: "human" },
          department: "sec",
        });
        const result = await scoped.evaluateInDepartments({}, ["dev", "sec"], { action: "tweet" });
        expect(result.decision).toBe("ask");
      });

      it("is never looser than any single department it sits in", async () => {
        await departments.update("dev", { tierDefault: "allow" });
        await departments.update("sec", { tierDefault: "ask" });
        await catalog.create({
          match: [{ type: "action", action: "deploy" }],
          decision: "deny",
          department: "ops",
        });
        const own: AgentPolicyInput = {
          gates: [{ match: [{ type: "action", action: "tweet" }], decision: "allow" }],
        };
        for (const action of [
          { action: "tweet" },
          { action: "deploy" },
          { action: "pr.open" },
          { action: "purchase" },
          { action: "unknown-action" },
        ]) {
          const merged = await scoped.evaluateInDepartments(own, BUILDER, action);
          for (const id of BUILDER) {
            const single = scoped.evaluate(await scoped.rulesForAgentInDepartment(own, id), action);
            expect(RANK[merged.decision]).toBeGreaterThanOrEqual(RANK[single.decision]);
          }
        }
      });

      it("no departments = own rules + floor, as before", async () => {
        const rules = await scoped.rulesForAgent({});
        for (const action of [{ action: "pr.open" }, { action: "unknown-action" }]) {
          expect(await scoped.evaluateInDepartments({}, [], action)).toEqual(
            scoped.evaluate(rules, action),
          );
        }
      });

      it("autopilotDecides is false when any one of the departments asks", async () => {
        const spy = vi.spyOn(scoped, "rulesForAgentInDepartment");
        await departments.update("sec", { tierDefault: "ask" });
        expect(await scoped.autopilotDecides({ action: "git.push" }, [{}], ["dev", "sec"])).toBe(
          false,
        );
        expect(spy).toHaveBeenCalledWith({}, "dev", undefined);
        expect(spy).toHaveBeenCalledWith({}, "sec", undefined);
      });
    });

    it("no catalog service injected → empty department bucket, tier default still applies", async () => {
      const bare = new GateEvaluatorService(
        new PolicyStorageService(new GateRulesStorageService(dir)),
        undefined,
        undefined,
        undefined,
        departments,
      );
      const devRules = await bare.departmentRules("dev");
      expect(devRules).toEqual([]);
      const incidentRules = await bare.departmentRules("inc");
      expect(incidentRules).toHaveLength(1);
      expect(incidentRules[0]?.id).toBe("department-default-inc");
    });

    it("validateDepartmentRuleHardenOnly rejects a tagged rule weakening the floor, allows hardening", async () => {
      const floor = await scoped.floor();
      expect(
        scoped.validateDepartmentRuleHardenOnly(floor, {
          match: [{ type: "action", action: "purchase" }],
          decision: "allow",
          department: "dev",
        }),
      ).not.toBeNull();
      expect(
        scoped.validateDepartmentRuleHardenOnly(floor, {
          match: [{ type: "action", action: "purchase" }],
          decision: "deny",
          department: "dev",
        }),
      ).toBeNull();
    });
  });

  describe("floor rule the operator moved to the allow column", () => {
    const off: GateRule = {
      id: "floor-git.push",
      source: "system",
      locked: true,
      match: [{ type: "action", action: "git.push" }],
      decision: "allow",
    };
    const evaluator = new GateEvaluatorService({ floor: async () => [off] } as never);

    it("evaluates as allow (it still matches, so no fail-closed ask)", () => {
      expect(evaluator.evaluate([off], { action: "git.push" }).decision).toBe("allow");
    });

    it("an own rule can still harden it", () => {
      const own: GateRule = {
        id: "own",
        source: "agent",
        locked: false,
        match: off.match,
        decision: "ask",
        resolve: { type: "human" },
      };
      expect(evaluator.evaluate([own, off], { action: "git.push" }).decision).toBe("ask");
    });

    it("an allow own rule no longer weakens it", () => {
      expect(
        evaluator.validateHardenOnly([off], [{ match: off.match, decision: "allow" }]),
      ).toBeNull();
    });
  });

  describe("fail closed: unreadable gate rules or department lookups ask", () => {
    const allowedByFloor = { action: "agent.delegate" };

    it("a corrupt gate-rules.json → everything asks, a system deny still denies, no autopilot lift", async () => {
      expect(
        evaluator.evaluate(await evaluator.rulesForAgent({}), allowedByFloor).decision,
      ).not.toBe("ask");
      await fs.writeFile(path.join(dir, "gate-rules.json"), "{broken");
      const rules = await evaluator.rulesForAgent({});
      expect(evaluator.evaluate(rules, allowedByFloor)).toMatchObject({
        decision: "ask",
        resolve: { type: "human" },
      });
      expect(evaluator.evaluate(rules, { action: "pr.merge" }).decision).toBe("deny");
      // An agent's own allow can't lift it either.
      const own = await evaluator.rulesForAgent({
        gates: [{ match: [{ type: "action", action: "agent.delegate" }], decision: "allow" }],
      });
      expect(evaluator.evaluate(own, allowedByFloor).decision).toBe("ask");
      expect((await evaluator.evaluateForOrchestrator({}, [{}], allowedByFloor)).decision).toBe(
        "ask",
      );
      const autopilot = { coversRule: () => true } as unknown as AutopilotService;
      const lifted = new GateEvaluatorService(
        new PolicyStorageService(new GateRulesStorageService(dir)),
        undefined,
        undefined,
        undefined,
        undefined,
        autopilot,
      );
      expect(await lifted.autopilotDecides({ action: "pr.open" }, [])).toBe(false);
    });

    it("a department lookup error (not a missing department) → ask", async () => {
      const broken = (get: () => Promise<unknown>, list: () => Promise<unknown>) =>
        new GateEvaluatorService(
          new PolicyStorageService(new GateRulesStorageService(dir)),
          undefined,
          undefined,
          { list } as unknown as GateRulesStorageService,
          { get } as unknown as DepartmentsStorageService,
        );
      const ok = () => Promise.resolve([]);
      const missing = () => Promise.reject(new DepartmentNotFoundError("dev"));
      const failing = () => Promise.reject(new Error("EACCES"));
      // A missing department has no tier default: the floor decides.
      expect(
        (await broken(missing, ok).evaluateInDepartments({}, ["dev"], allowedByFloor)).decision,
      ).not.toBe("ask");
      for (const evaluator of [broken(failing, ok), broken(ok, failing)]) {
        expect(await evaluator.evaluateInDepartments({}, ["dev"], allowedByFloor)).toMatchObject({
          decision: "ask",
          resolve: { type: "human" },
        });
        expect(
          (await evaluator.evaluateInDepartments({}, ["dev"], { action: "pr.merge" })).decision,
        ).toBe("deny");
      }
    });
  });

  it("the strictest matching global rule wins, whatever the list order", () => {
    const global = (id: string, decision: "allow" | "ask" | "notify"): GateRule => ({
      id,
      source: "system",
      locked: true,
      match: [{ type: "action", action: "git.push" }],
      decision,
      ...(decision === "ask" ? { resolve: { type: "human" as const } } : {}),
    });
    const action = { action: "git.push", branch: "main" };
    const rules = [global("a", "allow"), global("b", "ask"), global("c", "notify")];
    expect(evaluator.evaluate(rules, action)).toMatchObject({ decision: "ask", ruleId: "b" });
  });
});
