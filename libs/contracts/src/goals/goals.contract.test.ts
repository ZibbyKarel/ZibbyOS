import { describe, expect, it } from "vitest";
import {
  CreateGoalSchema,
  GOAL_ACTION_RESTRICTABLE,
  GOAL_LEDGER_MAX_CHARS,
  GOAL_PRESETS,
  GoalActionSchema,
  GoalCriterionSchema,
  GoalDirectorConfigSchema,
  GoalDirectorNoteInputSchema,
  GoalDirectorSessionSchema,
  GoalDirectorViewSchema,
  type GoalInstance,
  GoalJournalEntrySchema,
  GoalSchema,
  type GoalState,
  type GoalStep,
  GoalVerbSchema,
  SetMergeGrantSchema,
  UpdateGoalSchema,
  emptyGoalState,
  goalExpired,
  goalsContract,
  rollupGoal,
  verbsAllow,
} from "../index";

const base = {
  id: "my-goal",
  name: "My goal",
  outcome: "Everything is fine.",
  scope: { kind: "none" as const },
  enabled: true,
};

describe("goalsContract", () => {
  it("mounts under /api/goals", () => {
    expect(goalsContract.createGoal.path).toBe("/api/goals");
    expect(goalsContract.resumeGoalInstance.path).toBe("/api/goals/:id/instances/:instance/resume");
    expect(goalsContract.setGoalMergeGrant.path).toBe("/api/goals/:id/merge-grant");
    expect(goalsContract.clearGoalMergeGrant.method).toBe("DELETE");
  });
});

describe("merge grant", () => {
  it("SetMergeGrantSchema needs projects, takes no grantedAt (the server sets it)", () => {
    const until = "2026-12-01T00:00:00.000Z";
    expect(SetMergeGrantSchema.safeParse({ projectIds: ["p"], until }).success).toBe(true);
    expect(SetMergeGrantSchema.safeParse({ projectIds: [], until }).success).toBe(false);
    expect(
      SetMergeGrantSchema.safeParse({ projectIds: ["p"], until, grantedAt: until }).success,
    ).toBe(false);
  });

  it("the merge action carries an actionId, the project and a full approved SHA", () => {
    const merge = {
      type: "merge",
      actionId: "m1",
      projectId: "p",
      repo: "o/r",
      number: 1,
      approvedSha: "a".repeat(40),
    };
    expect(GoalActionSchema.safeParse(merge).success).toBe(true);
    expect(GoalActionSchema.safeParse({ ...merge, actionId: undefined }).success).toBe(false);
    expect(GoalActionSchema.safeParse({ ...merge, approvedSha: "abc" }).success).toBe(false);
  });
});

describe("CreateGoalSchema", () => {
  it("defaults ceiling to tier2", () => {
    expect(CreateGoalSchema.parse(base).ceiling).toBe("tier2");
  });

  it("rejects deadline together with cadence", () => {
    const r = CreateGoalSchema.safeParse({
      ...base,
      deadline: "2026-12-01T00:00:00.000Z",
      cadence: { every: "day", hour: 9 },
    });
    expect(r.success).toBe(false);
  });

  it("accepts weekday only with every: week, in create, stored and patch bodies", () => {
    const sunday = { every: "week" as const, hour: 17, weekday: 0 };
    expect(CreateGoalSchema.safeParse({ ...base, cadence: sunday }).success).toBe(true);
    expect(
      CreateGoalSchema.safeParse({ ...base, cadence: { every: "week", hour: 17 } }).success,
    ).toBe(true);
    expect(
      CreateGoalSchema.safeParse({ ...base, cadence: { ...sunday, every: "day" } }).success,
    ).toBe(false);
    expect(
      CreateGoalSchema.safeParse({ ...base, cadence: { ...sunday, weekday: 7 } }).success,
    ).toBe(false);
    expect(UpdateGoalSchema.safeParse({ cadence: sunday }).success).toBe(true);
    expect(
      GoalSchema.safeParse({
        ...base,
        cadence: { every: "month", hour: 9, weekday: 2 },
        createdAt: "2026-11-27T00:00:00.000Z",
        updatedAt: "2026-11-27T00:00:00.000Z",
      }).success,
    ).toBe(false);
  });

  it("rejects cycleHours without cadence, accepts it with cadence", () => {
    expect(CreateGoalSchema.safeParse({ ...base, cycleHours: 6 }).success).toBe(false);
    expect(
      CreateGoalSchema.safeParse({ ...base, cadence: { every: "day", hour: 9 }, cycleHours: 6 })
        .success,
    ).toBe(true);
  });

  it("rejects mergeGrant on create and update", () => {
    const mergeGrant = {
      projectIds: ["p"],
      until: "2026-12-01T00:00:00.000Z",
      grantedAt: "2026-11-30T00:00:00.000Z",
    };
    expect(CreateGoalSchema.safeParse({ ...base, mergeGrant }).success).toBe(false);
    expect(UpdateGoalSchema.safeParse({ mergeGrant }).success).toBe(false);
  });

  it("update applies no defaults: a lone enabled patch carries only enabled", () => {
    expect(Object.keys(UpdateGoalSchema.parse({ enabled: true }))).toEqual(["enabled"]);
    expect(Object.keys(UpdateGoalSchema.parse({}))).toEqual([]);
    expect(UpdateGoalSchema.parse({ ceiling: "tier3" })).toEqual({ ceiling: "tier3" });
  });

  it("update accepts a lone cycleHours (timing is checked on the merged goal) and null clears", () => {
    expect(UpdateGoalSchema.safeParse({ cycleHours: 12 }).success).toBe(true);
    expect(
      UpdateGoalSchema.safeParse({ deadline: null, cadence: { every: "day", hour: 9 } }).success,
    ).toBe(true);
    expect(UpdateGoalSchema.safeParse({ outcome: null }).success).toBe(false);
  });

  it("GoalSchema accepts mergeGrant", () => {
    const r = GoalSchema.safeParse({
      ...base,
      ceiling: "tier3",
      createdAt: "2026-11-26T00:00:00.000Z",
      updatedAt: "2026-11-26T00:00:00.000Z",
      mergeGrant: {
        projectIds: ["p"],
        until: "2026-12-01T00:00:00.000Z",
        grantedAt: "2026-11-30T00:00:00.000Z",
      },
    });
    expect(r.success).toBe(true);
  });
});

describe("GOAL_PRESETS", () => {
  it("has 11 unique, disabled presets that all parse through CreateGoalSchema", () => {
    expect(GOAL_PRESETS).toHaveLength(11);
    expect(new Set(GOAL_PRESETS.map((p) => p.id)).size).toBe(11);
    for (const { group, ...preset } of GOAL_PRESETS) {
      expect(["pr-ci", "maintenance", "brain", "directional"]).toContain(group);
      expect(preset.enabled).toBe(false);
      const r = CreateGoalSchema.safeParse(preset);
      expect(r.success, preset.id).toBe(true);
    }
  });
});

describe("mandate verbs", () => {
  it("restricts only the work/effect kinds, and the schema lists exactly those", () => {
    const restrictable = Object.entries(GOAL_ACTION_RESTRICTABLE)
      .filter(([, r]) => r)
      .map(([k]) => k)
      .sort();
    expect([...GoalVerbSchema.options].sort()).toEqual(restrictable);
    expect(restrictable).toEqual(
      [
        "merge",
        "message",
        "pr-action",
        "propose",
        "run-loop",
        "start-task",
        "triage-ticket",
      ].sort(),
    );
  });

  it("absent verbs allow everything; present verbs allow only the listed work kinds", () => {
    expect(verbsAllow(undefined, "merge")).toBe(true);
    // Opt-in: an upgrade must not make an existing goal pay for triage.
    expect(verbsAllow(undefined, "triage-ticket")).toBe(false);
    expect(verbsAllow(["triage-ticket"], "triage-ticket")).toBe(true);
    expect(verbsAllow(["start-task"], "start-task")).toBe(true);
    expect(verbsAllow(["start-task"], "message")).toBe(false);
    // Bookkeeping is never restricted.
    for (const t of ["note", "report", "wait", "done", "park", "update-checklist"] as const) {
      expect(verbsAllow(["start-task"], t)).toBe(true);
    }
  });

  it("create accepts a non-empty list of work kinds and rejects anything else", () => {
    expect(CreateGoalSchema.safeParse({ ...base, verbs: ["start-task", "message"] }).success).toBe(
      true,
    );
    expect(CreateGoalSchema.safeParse({ ...base, verbs: [] }).success).toBe(false);
    expect(CreateGoalSchema.safeParse({ ...base, verbs: ["note"] }).success).toBe(false);
    expect(CreateGoalSchema.safeParse({ ...base, verbs: ["deploy"] }).success).toBe(false);
  });

  it("a patch may clear verbs and expiresAt with null", () => {
    expect(UpdateGoalSchema.safeParse({ verbs: null, expiresAt: null }).success).toBe(true);
  });
});

describe("goalExpired", () => {
  const now = Date.parse("2026-12-10T12:00:00.000Z");
  it("no expiresAt never expires; past or equal expires; future does not", () => {
    expect(goalExpired({}, now)).toBe(false);
    expect(goalExpired({ expiresAt: "2026-12-10T11:00:00.000Z" }, now)).toBe(true);
    expect(goalExpired({ expiresAt: "2026-12-10T12:00:00.000Z" }, now)).toBe(true);
    expect(goalExpired({ expiresAt: "2026-12-11T00:00:00.000Z" }, now)).toBe(false);
  });
  it("fails closed on an unparseable value", () => {
    expect(goalExpired({ expiresAt: "not a date" }, now)).toBe(true);
  });
});

describe("rollupGoal", () => {
  const inst = (status: GoalInstance["status"], parkedReason?: GoalInstance["parkedReason"]) =>
    ({ status, taskIds: [], parkedReason }) satisfies GoalInstance;
  const stateOf = (instances: Record<string, GoalInstance>): GoalState => ({
    ...emptyGoalState("g", "2026-11-26T00:00:00.000Z"),
    instances,
  });

  it("is paused when disabled", () => {
    expect(rollupGoal({ enabled: false }, stateOf({ a: inst("acting") })).status).toBe("paused");
  });

  it("an expired mandate is paused and flagged expired", () => {
    const r = rollupGoal(
      { enabled: true, expiresAt: "2026-01-01T00:00:00.000Z" },
      stateOf({ a: inst("parked", "expired") }),
      new Date("2026-12-10T00:00:00.000Z"),
    );
    expect(r.status).toBe("paused");
    expect(r.expired).toBe(true);
    const live = rollupGoal(
      { enabled: true, expiresAt: "2027-01-01T00:00:00.000Z" },
      stateOf({ a: inst("acting") }),
      new Date("2026-12-10T00:00:00.000Z"),
    );
    expect(live.status).toBe("acting");
    expect(live.expired).toBeUndefined();
  });

  it("is planning with no instances", () => {
    const r = rollupGoal({ enabled: true }, emptyGoalState("g", "2026-11-26T00:00:00.000Z"));
    expect(r).toEqual({
      status: "planning",
      counts: { total: 0, done: 0, parked: 0, active: 0 },
      needsYou: 0,
    });
  });

  it("7/9 done + 1 needs-you + 1 failed", () => {
    const instances: Record<string, GoalInstance> = {
      u: inst("parked", "needs-operator"),
      f: inst("parked", "failed"),
    };
    for (let i = 0; i < 7; i++) instances[`d${i}`] = inst("done");
    const r = rollupGoal({ enabled: true }, stateOf(instances));
    expect(r.status).toBe("needs-you");
    expect(r.counts).toEqual({ total: 9, done: 7, parked: 2, active: 0 });
    expect(r.needsYou).toBe(2);
  });

  it("is done when all done", () => {
    expect(
      rollupGoal({ enabled: true }, stateOf({ a: inst("done"), b: inst("done") })).status,
    ).toBe("done");
  });

  it("picks the busiest status when mixed", () => {
    const s = (...st: GoalInstance["status"][]) =>
      rollupGoal(
        { enabled: true },
        stateOf(Object.fromEntries(st.map((x, i) => [`i${i}`, inst(x)]))),
      ).status;
    expect(s("done", "waiting", "planning", "acting")).toBe("acting");
    expect(s("done", "waiting", "planning")).toBe("planning");
    expect(s("done", "waiting")).toBe("waiting");
  });

  describe("steps", () => {
    const withSteps = (statuses: GoalStep["status"][]): GoalInstance => ({
      ...inst("acting"),
      steps: statuses.map((status, i) => ({ id: `s${i}`, title: `Step ${i}`, status })),
    });
    it("omits steps when no instance has any", () => {
      expect(rollupGoal({ enabled: true }, stateOf({ a: inst("acting") })).steps).toBeUndefined();
    });
    it("sums done of total over instances with steps; skipped is not counted", () => {
      const r = rollupGoal(
        { enabled: true },
        stateOf({
          a: withSteps(["done", "done", "running", "pending", "skipped"]),
          b: withSteps(["done", "failed"]),
          c: inst("acting"),
        }),
      );
      expect(r.steps).toEqual({ done: 3, total: 6 });
    });
  });

  describe("held", () => {
    const held = (status: GoalInstance["status"]): GoalInstance => ({
      ...inst(status),
      held: "autonomy-manual",
    });
    const r = (enabled: boolean, instances: Record<string, GoalInstance>) =>
      rollupGoal({ enabled }, stateOf(instances)).status;

    it("is held when every active instance is held", () => {
      expect(r(true, { a: held("planning"), b: held("waiting"), c: inst("done") })).toBe("held");
    });
    it("one held + one acting → acting", () => {
      expect(r(true, { a: held("planning"), b: inst("acting") })).toBe("acting");
    });
    it("held + parked → needs-you", () => {
      expect(r(true, { a: held("planning"), b: inst("parked", "needs-operator") })).toBe(
        "needs-you",
      );
    });
    it("disabled + held → paused", () => {
      expect(r(false, { a: held("planning") })).toBe("paused");
    });
    it("all done → done", () => {
      expect(r(true, { a: inst("done"), b: inst("done") })).toBe("done");
    });
  });
});

describe("goal director contract", () => {
  it("routes are mounted under the instance", () => {
    expect(goalsContract.getGoalDirector.path).toBe("/api/goals/:id/instances/:instance/director");
    expect(goalsContract.addGoalDirectorNote.path).toBe(
      "/api/goals/:id/instances/:instance/director/notes",
    );
  });

  it("a goal without engine/director still parses (absent = planner)", () => {
    const parsed = GoalSchema.parse({
      ...base,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(parsed.engine).toBeUndefined();
    expect(parsed.director).toBeUndefined();
  });

  it("create and update accept engine, director, plannerModel, plannerEffort", () => {
    const extra = {
      engine: "director" as const,
      director: { model: "opus" as const, effort: "high" as const },
      plannerModel: "sonnet" as const,
      plannerEffort: "low" as const,
    };
    const created = CreateGoalSchema.parse({ ...base, ...extra });
    expect(created.director).toEqual({
      model: "opus",
      effort: "high",
      stallTurns: 3,
      maxReplans: 3,
      maxTurnsPerCycle: 40,
    });
    expect(UpdateGoalSchema.safeParse(extra).success).toBe(true);
    expect(UpdateGoalSchema.parse({ plannerModel: "haiku" }).engine).toBeUndefined();
    expect(CreateGoalSchema.safeParse({ ...base, engine: "magic" }).success).toBe(false);
  });

  it("director config defaults and validation", () => {
    expect(GoalDirectorConfigSchema.parse({})).toEqual({
      stallTurns: 3,
      maxReplans: 3,
      maxTurnsPerCycle: 40,
    });
    expect(GoalDirectorConfigSchema.safeParse({ stallTurns: 0 }).success).toBe(false);
  });

  it("criterion defaults passes to false and validates verify kind", () => {
    const c = GoalCriterionSchema.parse({
      id: "c1",
      text: "t",
      verify: { kind: "judge", spec: "s" },
    });
    expect(c.passes).toBe(false);
    expect(
      GoalCriterionSchema.safeParse({ id: "c1", text: "t", verify: { kind: "x", spec: "s" } })
        .success,
    ).toBe(false);
  });

  it("journal entry and session", () => {
    expect(
      GoalJournalEntrySchema.safeParse({
        ts: "2026-12-01T00:00:00.000Z",
        turn: 1,
        kind: "turn",
        text: "x",
      }).success,
    ).toBe(true);
    expect(
      GoalJournalEntrySchema.safeParse({
        ts: "2026-12-01T00:00:00.000Z",
        turn: 1,
        kind: "nope",
        text: "x",
      }).success,
    ).toBe(false);
    const s = GoalDirectorSessionSchema.parse({});
    expect(s).toEqual({
      turn: 0,
      turnsThisCycle: 0,
      stall: 0,
      replans: 0,
      modelLevel: 0,
      pendingOperatorNotes: [],
    });
    expect(GoalDirectorSessionSchema.safeParse({ modelLevel: 3 }).success).toBe(false);
    const withResult = GoalDirectorSessionSchema.parse({
      pendingTurnResult: { turn: 2, summary: "s", progress: true, at: "2026-12-01T00:00:00.000Z" },
    });
    expect(withResult.pendingTurnResult?.progress).toBe(true);
    expect(
      GoalDirectorSessionSchema.safeParse({ pendingTurnResult: { turn: 2, summary: "s" } }).success,
    ).toBe(false);
  });

  it("view and note input", () => {
    expect(
      GoalDirectorViewSchema.safeParse({ criteria: [], ledger: "", journal: [], session: {} })
        .success,
    ).toBe(true);
    expect(GOAL_LEDGER_MAX_CHARS).toBe(20000);
    expect(GoalDirectorNoteInputSchema.safeParse({ text: "" }).success).toBe(false);
    expect(GoalDirectorNoteInputSchema.safeParse({ text: "x".repeat(4001) }).success).toBe(false);
    expect(GoalDirectorNoteInputSchema.safeParse({ text: "hi" }).success).toBe(true);
  });
});
