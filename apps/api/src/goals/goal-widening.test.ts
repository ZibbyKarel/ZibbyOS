import type { Goal, UpdateGoalInput } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { goalPatchWidens } from "./goal-widening";

const stored: Goal = {
  id: "g",
  name: "Goal",
  outcome: "Done",
  scope: { kind: "projects", projectIds: ["a", "b"] },
  ceiling: "tier2",
  enabled: false,
  budget: { maxRunsPerCycle: 5, maxCostUsdPerCycle: 10 },
  directional: { maxDecisionsPerMonth: 4, checklist: [] },
  engine: "planner",
  cadence: { every: "week", hour: 9 },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("goalPatchWidens", () => {
  const cases: [string, UpdateGoalInput, string[]][] = [
    ["rename + outcome", { name: "X", outcome: "Y", predicate: "Z" }, []],
    ["whole goal re-sent unchanged", { ...stored, budget: { ...stored.budget } }, []],
    ["enable", { enabled: true }, ["enabled"]],
    ["disable", { enabled: false }, []],
    ["raise ceiling", { ceiling: "tier3" }, ["ceiling"]],
    ["lower ceiling", { ceiling: "tier1" }, []],
    ["lower a cap", { budget: { maxRunsPerCycle: 3, maxCostUsdPerCycle: 10 } }, []],
    ["raise a cap", { budget: { maxRunsPerCycle: 6, maxCostUsdPerCycle: 10 } }, ["budget"]],
    ["drop a cap by omission", { budget: { maxRunsPerCycle: 5 } }, ["budget"]],
    ["clear the budget", { budget: null }, ["budget"]],
    ["scope to none", { scope: { kind: "none" } }, []],
    ["scope to a project subset", { scope: { kind: "projects", projectIds: ["a"] } }, []],
    ["scope adds a project", { scope: { kind: "projects", projectIds: ["a", "c"] } }, ["scope"]],
    ["scope to company", { scope: { kind: "company", companyId: "c" } }, ["scope"]],
    ["scope to all", { scope: { kind: "all" } }, ["scope"]],
    [
      "raise decisions cap",
      { directional: { maxDecisionsPerMonth: 9, checklist: [] } },
      ["directional"],
    ],
    ["lower decisions cap", { directional: { maxDecisionsPerMonth: 1, checklist: [] } }, []],
    ["clear directional", { directional: null }, []],
    ["switch engine", { engine: "director" }, ["engine"]],
    ["same engine", { engine: "planner" }, []],
    [
      "set director config",
      { director: { stallTurns: 3, maxReplans: 3, maxTurnsPerCycle: 99 } },
      ["director"],
    ],
    ["set a loop", { loop: { loopId: "l" } }, ["loop"]],
    ["clear an absent loop", { loop: null }, []],
    ["planner model", { plannerModel: "opus" }, ["plannerModel"]],
    ["cadence change", { cadence: { every: "day", hour: 9 } }, ["cadence"]],
    ["deadline set", { deadline: "2027-01-01T00:00:00.000Z" }, ["deadline"]],
  ];

  it.each(cases)("%s", (_name, patch, widened) => {
    expect(goalPatchWidens(stored, patch)).toEqual(widened);
  });

  it("adding a directional block widens; an absent engine is the planner", () => {
    const plain: Goal = { ...stored, directional: undefined, engine: undefined };
    expect(
      goalPatchWidens(plain, { directional: { maxDecisionsPerMonth: 1, checklist: [] } }),
    ).toEqual(["directional"]);
    expect(goalPatchWidens(plain, { engine: "planner" })).toEqual([]);
  });

  it("adding a cap to an uncapped goal is narrowing", () => {
    const uncapped: Goal = { ...stored, budget: undefined };
    expect(goalPatchWidens(uncapped, { budget: { maxRunsPerCycle: 1 } })).toEqual([]);
  });

  it("a projects scope never narrows from company/all except to none", () => {
    const all: Goal = { ...stored, scope: { kind: "all" } };
    expect(goalPatchWidens(all, { scope: { kind: "projects", projectIds: ["a"] } })).toEqual([
      "scope",
    ]);
    expect(goalPatchWidens(all, { scope: { kind: "all" } })).toEqual([]);
  });
});
