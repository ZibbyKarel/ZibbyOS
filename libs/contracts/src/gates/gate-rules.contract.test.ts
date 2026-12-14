import { describe, expect, it } from "vitest";
import { GlobalGateRuleSchema, gateRulesContract } from "../index";

describe("gateRulesContract", () => {
  it("is a read-only list: no create/update/delete routes", () => {
    expect(gateRulesContract.listGateRules.path).toBe("/api/gate-rules");
    expect(Object.keys(gateRulesContract)).toEqual(["listGateRules"]);
  });
});

describe("GlobalGateRule schema", () => {
  it("keeps the ask/resolve refinement", () => {
    const ok = {
      id: "floor-pr.merge",
      match: [{ type: "action", action: "pr.merge" }],
      decision: "ask",
      resolve: { type: "human" },
    };
    expect(GlobalGateRuleSchema.safeParse(ok).success).toBe(true);
    expect(GlobalGateRuleSchema.safeParse({ ...ok, resolve: undefined }).success).toBe(false);
  });

  it("requires a non-empty match list", () => {
    expect(GlobalGateRuleSchema.safeParse({ id: "x", match: [], decision: "allow" }).success).toBe(
      false,
    );
  });
});
