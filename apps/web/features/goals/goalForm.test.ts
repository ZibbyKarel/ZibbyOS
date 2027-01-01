import { describe, expect, it } from "vitest";
import { type Goal, GoalVerbSchema } from "@zibby/contracts";
import {
  EMPTY_GOAL_FORM,
  buildCreateGoalInput,
  buildUpdateGoalInput,
  goalToFormValues,
  isGoalFormValid,
  triageToggleLocked,
} from "./goalForm";

const base = { ...EMPTY_GOAL_FORM, name: "Moje PR", outcome: "Všechny PR jsou zelené." };

describe("buildCreateGoalInput", () => {
  it("creates a paused goal with a slug id and only the one-off side", () => {
    const input = buildCreateGoalInput({ ...base, deadline: "2026-12-01T10:00" });
    expect(input).toMatchObject({ id: "moje-pr", enabled: false, scope: { kind: "none" } });
    expect(input.deadline).toBeDefined();
    expect(input).not.toHaveProperty("cadence");
    expect(input).not.toHaveProperty("cycleHours");
  });

  it("emits cadence (and cycleHours) but no deadline for a standing goal", () => {
    const input = buildCreateGoalInput({
      ...base,
      timing: "standing",
      deadline: "2026-12-01T10:00",
      cadenceHour: "7",
      cycleHours: "6",
    });
    expect(input.cadence).toEqual({ every: "weekday", hour: 7 });
    expect(input.cycleHours).toBe(6);
    expect(input).not.toHaveProperty("deadline");
  });

  it("emits weekday only for a weekly cadence that is not Monday", () => {
    const weekly = { ...base, timing: "standing" as const, cadenceEvery: "week" as const };
    expect(buildCreateGoalInput({ ...weekly, cadenceWeekday: "0" }).cadence).toEqual({
      every: "week",
      hour: 9,
      weekday: 0,
    });
    expect(buildCreateGoalInput(weekly).cadence).toEqual({ every: "week", hour: 9 });
    expect(
      buildCreateGoalInput({ ...weekly, cadenceEvery: "day", cadenceWeekday: "0" }).cadence,
    ).toEqual({ every: "day", hour: 9 });
  });
});

describe("buildUpdateGoalInput", () => {
  it("sends null for every emptied clearable field", () => {
    expect(buildUpdateGoalInput(base)).toMatchObject({
      predicate: null,
      deadline: null,
      cadence: null,
      cycleHours: null,
      budget: null,
    });
  });

  it("nulls the deadline when switching a one-off goal to standing", () => {
    const body = buildUpdateGoalInput({ ...base, timing: "standing", cadenceHour: "8" });
    expect(body.deadline).toBeNull();
    expect(body.cadence).toEqual({ every: "weekday", hour: 8 });
  });

  it("nulls cadence and cycleHours when switching standing to one-off", () => {
    const body = buildUpdateGoalInput({ ...base, timing: "oneoff", cycleHours: "6" });
    expect(body.cadence).toBeNull();
    expect(body.cycleHours).toBeNull();
  });

  it("round-trips a goal through the form values", () => {
    const goal: Goal = {
      id: "g",
      name: "G",
      outcome: "O",
      scope: { kind: "projects", projectIds: ["a"] },
      cadence: { every: "day", hour: 7 },
      verbs: ["triage-ticket", "start-task"],
      cycleHours: 4,
      budget: { maxRunsPerCycle: 3 },
      ceiling: "tier1",
      enabled: true,
      createdAt: "2026-11-26T10:00:00.000Z",
      updatedAt: "2026-11-26T10:00:00.000Z",
    };
    expect(goalToFormValues(goal).triageTickets).toBe(true);
    const body = buildUpdateGoalInput(goalToFormValues(goal));
    expect(body).toMatchObject({
      scope: goal.scope,
      cadence: goal.cadence,
      cycleHours: 4,
      budget: { maxRunsPerCycle: 3 },
      ceiling: "tier1",
      deadline: null,
    });
  });
});

describe("isGoalFormValid", () => {
  it("needs a name, an outcome, and a project when the scope is projects", () => {
    expect(isGoalFormValid(EMPTY_GOAL_FORM)).toBe(false);
    expect(isGoalFormValid(base)).toBe(true);
    expect(isGoalFormValid({ ...base, scopeKind: "projects" })).toBe(false);
    expect(isGoalFormValid({ ...base, scopeKind: "projects", projectIds: ["a"] })).toBe(true);
  });
});

describe("blank numeric inputs", () => {
  const standing = { ...base, timing: "standing" as const };

  it("treats a blank cadence hour as invalid, not midnight", () => {
    expect(isGoalFormValid({ ...standing, cadenceHour: "" })).toBe(false);
    expect(isGoalFormValid({ ...standing, cadenceHour: "  " })).toBe(false);
    expect(isGoalFormValid({ ...standing, cadenceHour: "0" })).toBe(true);
  });

  it("treats blank optional numbers as not set", () => {
    const input = buildCreateGoalInput({ ...standing, cycleHours: "", maxRuns: " ", maxCost: "" });
    expect(input).not.toHaveProperty("cycleHours");
    expect(input).not.toHaveProperty("budget");
    expect(isGoalFormValid({ ...standing, cycleHours: "", maxRuns: "", maxCost: "" })).toBe(true);
  });

  it("keeps junk optional numbers invalid instead of dropping them", () => {
    expect(isGoalFormValid({ ...standing, cycleHours: "abc" })).toBe(false);
    expect(isGoalFormValid({ ...base, maxRuns: "abc" })).toBe(false);
  });
});

describe("directional goals", () => {
  const dir = { ...base, directional: true, maxDecisions: "3", checklist: "A\nB\n\n" };

  it("builds the directional block from the checklist lines", () => {
    expect(buildCreateGoalInput(dir).directional).toEqual({
      maxDecisionsPerMonth: 3,
      checklist: [
        { id: "c1", title: "A", done: false },
        { id: "c2", title: "B", done: false },
      ],
    });
    expect(buildCreateGoalInput(base)).not.toHaveProperty("directional");
  });

  it("keeps id and done of an existing item on edit and clears the block when switched off", () => {
    const previous = {
      maxDecisionsPerMonth: 1,
      checklist: [{ id: "x", title: "A", done: true }],
    };
    expect(buildUpdateGoalInput({ ...dir, matrixNoteId: "m" }, previous).directional).toEqual({
      maxDecisionsPerMonth: 3,
      checklist: [
        { id: "x", title: "A", done: true },
        { id: "c1", title: "B", done: false },
      ],
      matrixNoteId: "m",
    });
    expect(buildUpdateGoalInput(base, previous).directional).toBeNull();
  });

  it("rejects a blank cap", () => {
    expect(isGoalFormValid({ ...dir, maxDecisions: "" })).toBe(false);
  });
});

describe("engine fields", () => {
  it("a planner goal emits no engine; a chosen planner model is sent", () => {
    const plain = buildCreateGoalInput(base);
    expect(plain).not.toHaveProperty("engine");
    expect(plain).not.toHaveProperty("director");
    expect(buildCreateGoalInput({ ...base, plannerModel: "sonnet" })).toMatchObject({
      plannerModel: "sonnet",
    });
  });

  it("a director goal emits engine, model and effort (opus / high by default)", () => {
    expect(buildCreateGoalInput({ ...base, engine: "director" })).toMatchObject({
      engine: "director",
      director: { model: "opus", effort: "high" },
    });
    const input = buildCreateGoalInput({
      ...base,
      engine: "director",
      directorModel: "sonnet",
      directorEffort: "low",
      plannerModel: "haiku",
    });
    expect(input).toMatchObject({ director: { model: "sonnet", effort: "low" } });
    expect(input).not.toHaveProperty("plannerModel");
    expect(isGoalFormValid({ ...base, engine: "director" })).toBe(true);
  });

  it("loads the engine from a stored goal and keeps the unedited director tuning on update", () => {
    const goal: Goal = {
      id: "g",
      name: "G",
      outcome: "O",
      scope: { kind: "none" },
      ceiling: "tier2",
      enabled: true,
      engine: "director",
      director: { model: "fable", stallTurns: 5, maxReplans: 1, maxTurnsPerCycle: 10 },
      createdAt: "2026-11-26T10:00:00.000Z",
      updatedAt: "2026-11-26T10:00:00.000Z",
    };
    const values = goalToFormValues(goal);
    expect(values).toMatchObject({
      engine: "director",
      directorModel: "fable",
      directorEffort: "high",
    });
    expect(buildUpdateGoalInput(values, undefined, goal.director)).toMatchObject({
      engine: "director",
      director: {
        model: "fable",
        effort: "high",
        stallTurns: 5,
        maxReplans: 1,
        maxTurnsPerCycle: 10,
      },
    });
    expect(buildUpdateGoalInput({ ...values, engine: "planner" })).toMatchObject({
      engine: "planner",
    });
    expect(buildUpdateGoalInput({ ...values, engine: "planner" })).not.toHaveProperty("director");
  });
});

describe("ticket triage verb", () => {
  const on = { ...base, triageTickets: true };
  const off = { ...base, triageTickets: false };
  const update = (v: typeof base, previous?: Parameters<typeof buildUpdateGoalInput>[3]) =>
    buildUpdateGoalInput(v, undefined, undefined, previous);

  it("reads the toggle off a goal's verbs", () => {
    const goal = { ...buildCreateGoalInput(base), createdAt: "", updatedAt: "" } as unknown as Goal;
    expect(goalToFormValues(goal).triageTickets).toBe(false);
    expect(goalToFormValues({ ...goal, verbs: ["triage-ticket"] }).triageTickets).toBe(true);
  });

  it("creates a goal that triages with every verb listed", () => {
    expect(buildCreateGoalInput(on).verbs).toEqual(GoalVerbSchema.options);
    expect("verbs" in buildCreateGoalInput(off)).toBe(false);
  });

  it("lists every verb when a goal without a list starts to triage", () => {
    expect(update(on).verbs).toEqual(GoalVerbSchema.options);
  });

  it("keeps a stored verb list and only adds triage-ticket", () => {
    expect(update(on, ["start-task"]).verbs).toEqual(["start-task", "triage-ticket"]);
  });

  it("removes only triage-ticket when it is switched off", () => {
    expect(update(off, ["start-task", "triage-ticket"]).verbs).toEqual(["start-task"]);
  });

  it("sends no verbs when the toggle did not change", () => {
    expect("verbs" in update(off)).toBe(false);
    expect("verbs" in update(on, ["merge", "triage-ticket"])).toBe(false);
  });

  it("never sends an empty or null verb list", () => {
    expect("verbs" in update(off, ["triage-ticket"])).toBe(false);
    expect(triageToggleLocked(["triage-ticket"])).toBe(true);
    expect(triageToggleLocked(["start-task", "triage-ticket"])).toBe(false);
    expect(triageToggleLocked(undefined)).toBe(false);
  });
});
