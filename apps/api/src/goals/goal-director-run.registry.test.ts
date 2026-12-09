import { describe, expect, it } from "vitest";
import { GoalDirectorRunRegistry } from "./goal-director-run.registry";

const ctx = (goalId: string) => ({
  goalId,
  instanceKey: "_",
  project: "",
  turn: 3,
  startedAt: "2026-12-09T00:00:00.000Z",
});

describe("GoalDirectorRunRegistry", () => {
  it("resolves the exact header id and fails closed on anything else", () => {
    const r = new GoalDirectorRunRegistry();
    r.register("goal-director_1700000000000", ctx("g1"));
    expect(r.lookup("goal-director_1700000000000")?.goalId).toBe("g1");
    expect(r.lookup(undefined)).toBeNull();
    expect(r.lookup("")).toBeNull();
    expect(r.lookup("  ")).toBeNull();
    expect(r.lookup("goal-director_1700000000001")).toBeNull();
    expect(r.lookup("orchestrator_1700000000000")).toBeNull();
    expect(r.lookup("goal-director")).toBeNull();
  });

  it("matches the core id (header id + numeric pid) and stage-style prefixes", () => {
    const r = new GoalDirectorRunRegistry();
    r.register("goal-director_1700000000000", ctx("g1"));
    expect(r.lookup("goal-director_1700000000000_4242")?.goalId).toBe("g1");
    expect(r.lookup("goal-director_1700000000000.stage")?.goalId).toBe("g1");
    // Not a bare numeric pid: another run's id must never match.
    expect(r.lookup("goal-director_1700000000000_4242x")).toBeNull();
    expect(r.lookup("goal-director_1700000000000_x")).toBeNull();
    expect(r.lookup("goal-director_17000000000000")).toBeNull();
  });

  it("matches a header id against a registered core id", () => {
    const r = new GoalDirectorRunRegistry();
    r.register("goal-director_1700000000000_77", ctx("g2"));
    expect(r.lookup("goal-director_1700000000000")?.goalId).toBe("g2");
    expect(r.lookup("goal-director_170000000000")).toBeNull();
  });

  it("keeps runs apart and unregisters by run id or goal", () => {
    const r = new GoalDirectorRunRegistry();
    r.register("goal-director_1", ctx("a"));
    r.register("goal-director_2", ctx("b"));
    expect(r.lookup("goal-director_1")?.goalId).toBe("a");
    expect(r.lookup("goal-director_2")?.goalId).toBe("b");
    r.unregister("goal-director_1");
    expect(r.lookup("goal-director_1")).toBeNull();
    r.unregisterGoal("b");
    expect(r.size).toBe(0);
  });
});
