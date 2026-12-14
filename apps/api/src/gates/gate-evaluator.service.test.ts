import {
  type AutonomyActions,
  type GateRule,
  type IntendedAction,
  NO_ACTION_OVERRIDES,
} from "@zibby/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import type { AutopilotService } from "../autopilot/autopilot.service";
import { GateRulesStorageService } from "../gate-rules/gate-rules.storage.service";
import { GateEvaluatorService } from "./gate-evaluator.service";
import { PolicyStorageService } from "./policy.storage.service";

/** An evaluator over the floor computed from `actions` (the only rule source). */
const evaluatorFor = (actions: () => AutonomyActions, ...rest: unknown[]) =>
  new GateEvaluatorService(
    new PolicyStorageService(
      new GateRulesStorageService({ actions } as unknown as AutopilotService),
    ),
    ...(rest as []),
  );

describe("GateEvaluatorService", () => {
  let actions: AutonomyActions;
  let evaluator: GateEvaluatorService;

  beforeEach(() => {
    actions = structuredClone(NO_ACTION_OVERRIDES);
    evaluator = evaluatorFor(() => actions);
  });

  const decide = async (action: IntendedAction, at?: Parameters<typeof evaluator.floor>[0]) =>
    (await evaluator.evaluateAt(action, at)).decision;

  const rule = (r: Partial<GateRule> & Pick<GateRule, "match" | "decision">): GateRule => ({
    id: "r",
    source: "system",
    locked: true,
    ...r,
  });

  describe("the original bug: only the autonomy table decides", () => {
    it("builder in dev, rel, ops, inc, sec: overwrite at the project place is floor-overwrite → allow", async () => {
      // `overwrite` defaults to auto in the actions. Before, `inc`'s tier default (ask) made
      // every overwrite ask for an agent sitting in `inc`; departments no longer take part.
      const project = { projectId: "p" };
      expect(await evaluator.evaluateAt({ action: "overwrite" }, project)).toMatchObject({
        decision: "allow",
        ruleId: "floor-overwrite",
      });
    });

    it("the evaluator knows no agents or departments: no per-agent or per-department API is left", () => {
      for (const gone of [
        "rulesForAgent",
        "rulesForAgentInDepartment",
        "evaluateInDepartments",
        "evaluateForOrchestrator",
        "departmentRules",
        "ownRules",
        "validateHardenOnly",
      ])
        expect(evaluator).not.toHaveProperty(gone);
    });
  });

  describe("A28 — MCP calls on the default floor", () => {
    const mcpCall = (action: string, scope: string): IntendedAction => ({
      action,
      scope,
      tool: `mcp__${scope}__x`,
    });

    it("a read proceeds, a write asks a human, a Never action stays denied", async () => {
      expect((await evaluator.evaluateAt(mcpCall("mcp.read", "claude_ai_Slack"))).decision).toBe(
        "allow",
      );
      expect(await evaluator.evaluateAt(mcpCall("mcp.write", "claude_ai_Slack"))).toMatchObject({
        decision: "ask",
        ruleId: "floor-mcp.write",
        resolve: { type: "human" },
      });
      expect((await evaluator.evaluateAt(mcpCall("pr.merge", "github"))).decision).toBe("deny");
    });
  });

  describe("the floor compiled from autonomy actions at the place", () => {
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

    it("an auto level allows without a rule hit being lost: the ruleId is the floor rule's", async () => {
      actions.defaults = { deploy: "auto" };
      expect(await evaluator.evaluateAt({ action: "deploy" })).toMatchObject({
        decision: "allow",
        ruleId: "floor-deploy",
      });
    });
  });

  describe("matching + precedence", () => {
    it("the strictest matching rule wins, whatever the list order (the first on a tie)", () => {
      const push = (id: string, decision: "allow" | "ask" | "notify"): GateRule =>
        rule({
          id,
          match: [{ type: "action", action: "git.push" }],
          decision,
          ...(decision === "ask" ? { resolve: { type: "human" as const } } : {}),
        });
      const action = { action: "git.push", branch: "main" };
      for (const order of [
        [push("a", "allow"), push("b", "ask"), push("c", "notify")],
        [push("c", "notify"), push("b", "ask"), push("a", "allow")],
      ])
        expect(evaluator.evaluate(order, action)).toMatchObject({ decision: "ask", ruleId: "b" });
      expect(evaluator.evaluate([push("x", "notify"), push("y", "notify")], action).ruleId).toBe(
        "x",
      );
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
      // The rule doesn't fire for context "dev": nothing matches, so it fails closed (ask).
      expect(evaluator.evaluate(rules, { action: "deploy", context: "dev" }).decision).toBe("ask");
    });

    it("evaluates threshold operators against metrics", () => {
      const rules = [
        rule({
          match: [{ type: "threshold", metric: "purchase.amount", op: "gt", value: 500 }],
          decision: "deny",
        }),
      ];
      const big: IntendedAction = { action: "purchase", metrics: { "purchase.amount": 540 } };
      const small: IntendedAction = { action: "purchase", metrics: { "purchase.amount": 120 } };
      expect(evaluator.evaluate(rules, big).decision).toBe("deny");
      expect(evaluator.evaluate(rules, small).decision).toBe("ask");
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
      expect(
        evaluator.evaluate([anyBranch], { action: "git.push", branch: "feature/x" }).ruleId,
      ).toBe("any");
      expect(evaluator.evaluate([starBranch], { action: "git.push" }).ruleId).toBe("star");
      expect(evaluator.evaluate([mainOnly], { action: "git.push", branch: "main" }).decision).toBe(
        "deny",
      );
      expect(evaluator.evaluate([mainOnly], { action: "git.push", branch: "dev" }).decision).toBe(
        "ask",
      );
    });

    it("gh.pr_comment falls under a gh.api_write rule (its parent class)", () => {
      const write = rule({
        match: [{ type: "action", action: "gh.api_write" }],
        decision: "deny",
      });
      expect(evaluator.evaluate([write], { action: "gh.pr_comment" }).decision).toBe("deny");
    });
  });

  describe("fail closed", () => {
    it("nothing matches → ask a human, not allow", async () => {
      const result = evaluator.evaluate([], { action: "anything" });
      expect(result.decision).toBe("ask");
      expect(result.resolve).toEqual({ type: "human" });
      expect((await evaluator.evaluateAt({ action: "some-future-unlisted-action" })).decision).toBe(
        "ask",
      );
    });

    it("agent.delegate keeps its Tier-1 default through its floor rule, not the fallback", async () => {
      expect(
        await evaluator.evaluateAt({ action: "agent.delegate", scope: "cleaner" }),
      ).toMatchObject({ decision: "allow", ruleId: "floor-agent.delegate" });
    });

    it("an unreadable floor rejects, so every runner fails safe to a deny", async () => {
      const broken = new GateEvaluatorService({
        floor: async () => {
          throw new Error("EACCES");
        },
      } as never);
      await expect(broken.evaluateAt({ action: "git.push" })).rejects.toThrow("EACCES");
      await expect(broken.autopilotDecides({ action: "git.push" })).rejects.toThrow("EACCES");
    });

    it("an unreadable autonomy-actions file means every action is manual: all system rules deny", async () => {
      // AutopilotService fails closed to allManual(); the floor then denies every system action.
      actions.defaults = { push: "manual", deploy: "manual", delete: "manual", merge: "manual" };
      for (const action of ["git.push", "deploy", "delete", "pr.merge"])
        expect(await decide({ action }), action).toBe("deny");
    });
  });

  describe("recording", () => {
    it("records one activity entry per evaluation that fired a rule", async () => {
      const recorded: unknown[] = [];
      const scoped = evaluatorFor(() => actions, undefined, {
        record: (entry: unknown) => void recorded.push(entry),
      } as never);
      await scoped.evaluateAt({ action: "deploy" });
      expect(recorded).toHaveLength(1);
    });
  });
});
