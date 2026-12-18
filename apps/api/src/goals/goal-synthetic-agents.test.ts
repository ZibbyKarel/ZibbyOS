import { describe, expect, it } from "vitest";
import { isGoalSyntheticRun, isPlannerRun } from "./goal-synthetic-agents";

describe("isGoalSyntheticRun", () => {
  it("matches by run-id prefix", () => {
    expect(isGoalSyntheticRun({ runId: "goal-planner_1797240026770_44071" })).toBe(true);
    expect(isGoalSyntheticRun({ runId: "goal-director_1" })).toBe(true);
  });
  it("matches by owner", () => {
    expect(isGoalSyntheticRun({ runId: "x", owner: "goal-verifier" })).toBe(true);
  });
  it("leaves normal runs alone", () => {
    expect(isGoalSyntheticRun({ runId: "delivery_1", owner: "koder" })).toBe(false);
  });
  it("isPlannerRun is planner-only", () => {
    expect(isPlannerRun("goal-planner_1")).toBe(true);
    expect(isPlannerRun("goal-verifier_1")).toBe(false);
  });
});
