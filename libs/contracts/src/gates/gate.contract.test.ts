import { describe, expect, it } from "vitest";
import { GateRuleSchema, ResolveSchema, gatesContract } from "../index";

describe("gatesContract", () => {
  it("exposes only the policy and evaluate routes (agents have no gates)", () => {
    expect(gatesContract.getSystemPolicy.path).toBe("/api/gates/policy");
    expect(gatesContract.evaluate.path).toBe("/api/gates/evaluate");
    expect(Object.keys(gatesContract)).toEqual(["getSystemPolicy", "evaluate"]);
  });
});

describe("GateRule schema", () => {
  const base = {
    id: "floor-deploy",
    source: "system",
    locked: true,
    match: [{ type: "action", action: "deploy" }],
  };

  it("requires resolve on ask and forbids it otherwise", () => {
    expect(
      GateRuleSchema.safeParse({ ...base, decision: "ask", resolve: { type: "human" } }).success,
    ).toBe(true);
    expect(GateRuleSchema.safeParse({ ...base, decision: "ask" }).success).toBe(false);
    expect(
      GateRuleSchema.safeParse({ ...base, decision: "allow", resolve: { type: "human" } }).success,
    ).toBe(false);
  });

  it("rejects an empty match list and any non-system source", () => {
    expect(GateRuleSchema.safeParse({ ...base, match: [], decision: "allow" }).success).toBe(false);
    expect(GateRuleSchema.safeParse({ ...base, source: "agent", decision: "deny" }).success).toBe(
      false,
    );
  });
});

describe("Resolve schema (recursive)", () => {
  it("parses a nested all/any tree of human/check/agent leaves", () => {
    const tree = {
      type: "all",
      all: [
        { type: "check", check: "ci_green" },
        { type: "any", any: [{ type: "human" }, { type: "agent", agent: "reviewer" }] },
      ],
    };
    expect(ResolveSchema.safeParse(tree).success).toBe(true);
  });
});
