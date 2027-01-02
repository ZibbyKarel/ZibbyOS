import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  type ActivityRefs,
  type AutomationLevel,
  type AutonomyAutomation,
  type CreateGoalInput,
  type ScheduledTask,
  emptyGoalState,
  resolveAutonomyLevels,
} from "@zibby/contracts";
import { Logger } from "@nestjs/common";
import { Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityEventsService } from "../activity/activity-events.service";
import { BudgetLedgerStore } from "../budget/ledger.store";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import { GoalActionExecutor } from "./goal-action-executor";
import { GoalEngineService, PLAN_TIMEOUT_MS } from "./goal-engine.service";
import { GoalFactsService, TaskFactsSource } from "./goal-facts";
import { type GoalPlanner, type GoalPlannerContext, PlannerLimitError } from "./goal-planner";
import { PrRefusedError } from "../inbox/inbox-rebase.service";
import { GoalWorkHandlers } from "./goal-work-handlers";
import { GoalStateStore } from "./goal-state.store";
import { GoalsStorageService } from "./goals.storage.service";

const primary = vi.hoisted(() => ({ value: true }));
vi.mock("../shared/instance-role", () => ({ isPrimaryInstance: () => primary.value }));

const fakeLogger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};

const NOW = new Date("2026-11-26T10:00:00.000Z");
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

describe("GoalEngineService", () => {
  let dir: string;
  let goals: GoalsStorageService;
  let store: GoalStateStore;
  let tasks: Map<string, Partial<ScheduledTask>>;
  let planner: GoalPlanner & { plan: ReturnType<typeof vi.fn> };
  let verifier: { verify: ReturnType<typeof vi.fn> };
  let activity: { record: ReturnType<typeof vi.fn> };
  let engine: GoalEngineService;
  let makeEngine: () => GoalEngineService;
  let projectList: { id: string; companyId?: string }[];
  let systemConfig: ReturnType<typeof fakeSystemConfigStore>;
  let executor: GoalActionExecutor;
  let runs: { taskId: string; runId: string; status: string; startedAt: string }[];
  let getArtifact: ReturnType<typeof vi.fn>;
  let paused: boolean;
  const roadmapMirror = { sync: vi.fn(async () => undefined) };
  /** The effective `autoDecideGoals` per instance key (what `goalStartLevel` resolves). */
  let startLevel: (key: string) => Promise<AutomationLevel>;

  beforeEach(async () => {
    paused = false;
    startLevel = async () => "auto";
    const autonomy = { isPaused: () => paused };
    const messages = {
      goalStartLevel: (key: string) => startLevel(key),
      communicationLevel: async () => "manual",
      rejectStale: async () => undefined,
    };
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "goal-engine-"));
    goals = new GoalsStorageService(dir);
    store = new GoalStateStore(dir);
    tasks = new Map();
    runs = [];
    getArtifact = vi.fn(async () => null);
    projectList = [];
    verifier = { verify: vi.fn(async () => [{ id: "predicate", passes: true, evidence: "ok" }]) };
    planner = { plan: vi.fn(async () => ({ plan: "", feasibility: "ok", actions: [] })) };
    activity = { record: vi.fn(async () => undefined) };
    systemConfig = fakeSystemConfigStore();
    executor = new GoalActionExecutor(autonomy as never);
    const taskStore = {
      get: async (id: string) => {
        const t = tasks.get(id);
        if (!t) throw new Error("not found");
        return t;
      },
    };
    const taskRuns = {
      listTaskRuns: async () => runs,
      getArtifact: (...args: unknown[]) => getArtifact(...args),
    };
    makeEngine = () =>
      new GoalEngineService(
        goals,
        store,
        { list: async () => projectList } as never,
        new GoalFactsService([new TaskFactsSource(taskStore as never, taskRuns as never)]),
        planner,
        executor,
        new BudgetLedgerStore(path.join(dir, "ledger")),
        activity as never,
        new ActivityEventsService(),
        { settled: () => new Subject() } as never,
        systemConfig,
        { register: vi.fn() } as never,
        fakeLogger as never,
        messages as never,
        undefined,
        autonomy as never,
        undefined,
        verifier as never,
        undefined,
        taskRuns as never,
        roadmapMirror as never,
      );
    engine = makeEngine();
  });
  afterEach(async () => {
    engine.onModuleDestroy();
    primary.value = true;
    vi.useRealTimers();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const create = (over: Partial<CreateGoalInput> = {}) =>
    goals.create({
      id: "g",
      name: "Goal",
      outcome: "It is done.",
      scope: { kind: "none" },
      enabled: true,
      ...over,
    });
  const state = () => store.read("g", NOW.toISOString());
  const setInstance = async (patch: Record<string, unknown>) =>
    store.update("g", NOW.toISOString(), (s) => {
      const inst = s.instances._;
      if (inst) Object.assign(inst, patch);
    });
  const recorded = (kind: string) =>
    activity.record.mock.calls
      .map(([e]) => e as { kind: string; summary: string; refs: ActivityRefs })
      .filter((e) => e.kind === kind);

  it("creates the instance, plans once, then costs no planner call while facts are unchanged", async () => {
    await create();
    await engine.tick(NOW);
    expect(planner.plan).toHaveBeenCalledTimes(1);
    expect((await state()).instances._?.fingerprint).toBeDefined();
    expect(recorded("goal-started")).toHaveLength(1);
    const changes = vi.fn();
    store.onChange(changes);
    await engine.tick(later(1));
    await engine.tick(later(2));
    expect(planner.plan).toHaveBeenCalledTimes(1);
    // An idle tick writes nothing, so no `goals` SSE event either.
    expect(changes).not.toHaveBeenCalled();
  });

  it("skips a disabled goal entirely", async () => {
    await create({ enabled: false });
    await engine.tick(NOW);
    expect(planner.plan).not.toHaveBeenCalled();
    expect((await state()).instances).toEqual({});
  });

  it("an expired mandate plans nothing and parks its open instances as expired", async () => {
    await create({ expiresAt: later(30).toISOString() });
    await engine.tick(NOW);
    expect(planner.plan).toHaveBeenCalledTimes(1);
    // Something that would re-plan: a due wake.
    await setInstance({ wakeAt: later(10).toISOString() });
    await engine.tick(later(31));
    expect(planner.plan).toHaveBeenCalledTimes(1);
    const inst = (await state()).instances._;
    expect(inst?.status).toBe("parked");
    expect(inst?.parkedReason).toBe("expired");
    expect(recorded("goal-parked")).toHaveLength(1);
    // Parked once: the next tick writes nothing and announces nothing again.
    await engine.tick(later(40));
    expect(recorded("goal-parked")).toHaveLength(1);
    expect(planner.plan).toHaveBeenCalledTimes(1);
  });

  it("an unparseable stored expiresAt never starts the goal (fail closed)", async () => {
    await create();
    await goals.update("g", {});
    // Hand-edited file: GoalSchema rejects a non-ISO value, so the goal is not even listed.
    const file = path.join(dir, "g.goal.md");
    const text = await fs.readFile(file, "utf8");
    await fs.writeFile(file, text.replace("enabled: true", "enabled: true\nexpiresAt: soon"));
    await engine.tick(NOW);
    expect(planner.plan).not.toHaveBeenCalled();
    expect((await state()).instances).toEqual({});
  });

  it("calls the planner again after a task outcome changes", async () => {
    await create();
    await engine.tick(NOW);
    tasks.set("t1", { id: "t1", status: "dispatched" });
    await setInstance({ taskIds: ["t1"] });
    await engine.tick(later(1)); // taskIds changed → new facts
    expect(planner.plan).toHaveBeenCalledTimes(2);
    expect((await state()).instances._?.status).toBe("acting");
    await engine.tick(later(2));
    expect(planner.plan).toHaveBeenCalledTimes(2);
    tasks.set("t1", {
      id: "t1",
      status: "dispatched",
      outcome: { status: "done", summary: "ok", finishedAt: later(3).toISOString() },
    });
    await engine.tick(later(4));
    expect(planner.plan).toHaveBeenCalledTimes(3);
    const ctx = planner.plan.mock.calls[2]?.[0] as GoalPlannerContext;
    expect(ctx.facts.tasks).toEqual({
      tasks: [
        {
          id: "t1",
          status: "dispatched",
          state: "done",
          outcome: "done",
          summary: "ok",
        },
      ],
      wakeAt: null,
    });
  });

  it("gives the planner the reason a task failed", async () => {
    await create();
    await engine.tick(NOW);
    tasks.set("t1", {
      id: "t1",
      status: "dispatched",
      outcome: { status: "error", summary: "no local clone", finishedAt: later(1).toISOString() },
    });
    await setInstance({ taskIds: ["t1"] });
    await engine.tick(later(2));
    const ctx = planner.plan.mock.calls[1]?.[0] as GoalPlannerContext;
    expect(ctx.facts.tasks).toEqual({
      tasks: [
        {
          id: "t1",
          status: "dispatched",
          state: "failed",
          outcome: "error",
          error: "no local clone",
        },
      ],
      wakeAt: null,
    });
  });

  it("waits out a usage limit instead of counting it as a planner failure", async () => {
    await create();
    planner.plan.mockRejectedValue(new PlannerLimitError("r1", later(10).getTime()));
    await engine.tick(NOW);
    const inst = (await state()).instances._;
    expect(inst).toMatchObject({ status: "waiting", limitedUntil: later(10).toISOString() });
    expect(inst?.planFailures).toBeUndefined();
    // Neither a changed fact nor a dirty ref buys another run inside the window.
    await setInstance({ taskIds: ["t1"] });
    engine.markDirty("t1");
    await engine.tick(later(1));
    await engine.tick(later(2));
    await engine.tick(later(3));
    expect(planner.plan).toHaveBeenCalledTimes(1);
    expect((await state()).instances._?.status).toBe("waiting");

    planner.plan.mockResolvedValue({ plan: "", feasibility: "ok", actions: [] });
    await engine.tick(later(11));
    expect(planner.plan).toHaveBeenCalledTimes(2);
    expect((await state()).instances._?.limitedUntil).toBeUndefined();
  });

  it("a dirty ref of the instance forces a plan; an unrelated one does not", async () => {
    await create();
    await engine.tick(NOW);
    await setInstance({ taskIds: ["t1"] });
    await engine.tick(later(1));
    expect(planner.plan).toHaveBeenCalledTimes(2);
    engine.markDirty("someone-else");
    await engine.tick(later(2));
    expect(planner.plan).toHaveBeenCalledTimes(2);
    engine.markDirty("t1");
    await engine.tick(later(3));
    expect(planner.plan).toHaveBeenCalledTimes(3);
  });

  it("wake (cleared fingerprint) and a passed wakeAt re-plan; a consumed wakeAt does not re-fire", async () => {
    await create();
    planner.plan.mockResolvedValueOnce({
      plan: "",
      feasibility: "ok",
      actions: [{ type: "wait", wakeAt: later(30).toISOString() }],
    });
    await engine.tick(NOW);
    expect((await state()).instances._?.status).toBe("waiting");
    await engine.tick(later(10));
    expect(planner.plan).toHaveBeenCalledTimes(1);
    await engine.tick(later(31));
    expect(planner.plan).toHaveBeenCalledTimes(2);
    expect((await state()).instances._?.wakeAt).toBeUndefined();
    await engine.tick(later(32));
    expect(planner.plan).toHaveBeenCalledTimes(2);
    await store.wake("g", NOW.toISOString());
    await engine.tick(later(33));
    expect(planner.plan).toHaveBeenCalledTimes(3);
  });

  it("parks at the deadline and notifies; a parked instance is never re-planned", async () => {
    await create({ deadline: later(60).toISOString() });
    await engine.tick(NOW);
    await engine.tick(later(61));
    const s = await state();
    expect(s.instances._?.status).toBe("parked");
    expect(s.instances._?.parkedReason).toBe("deadline");
    expect(recorded("goal-parked")[0]?.refs).toMatchObject({ goalId: "g", status: "deadline" });
    await store.wake("g", NOW.toISOString());
    await engine.tick(later(62));
    expect(planner.plan).toHaveBeenCalledTimes(1);
    expect(recorded("goal-parked")).toHaveLength(1);
  });

  it("parks on the runs budget once its tasks have finished", async () => {
    await create({ budget: { maxRunsPerCycle: 1 } });
    await engine.tick(NOW);
    tasks.set("t1", { id: "t1", status: "dispatched" });
    await setInstance({ taskIds: ["t1"] });
    // Budget used up with t1 in flight: no paid re-plan, the instance just waits.
    await engine.tick(later(1));
    expect(planner.plan).toHaveBeenCalledTimes(1);
    tasks.set("t1", {
      id: "t1",
      status: "dispatched",
      outcome: { status: "error", summary: "boom", finishedAt: later(2).toISOString() },
    });
    await engine.tick(later(3));
    const s = await state();
    expect(s.instances._?.status).toBe("parked");
    expect(s.instances._?.parkedReason).toBe("budget");
    // Spec step 2: the budget park comes before planning.
    expect(planner.plan).toHaveBeenCalledTimes(1);
  });

  it("never plans again while the budget is used up and a task is still running", async () => {
    executor.register("start-task", async (a, ctx) => {
      await ctx.recordTask(a.text);
    });
    await create({ budget: { maxRunsPerCycle: 2 } });
    planner.plan.mockImplementationOnce(async (ctx: GoalPlannerContext) => {
      await ctx.recordRun("goal-planner_1");
      return {
        plan: "",
        feasibility: "ok",
        actions: [{ type: "start-task", actionId: "a1", text: "t1" }],
      };
    });
    tasks.set("t1", { id: "t1", status: "dispatched" });
    await engine.tick(NOW);
    expect((await state()).instances._?.taskIds).toEqual(["goal-planner_1", "t1"]);
    tasks.set("t1", { id: "t1", status: "awaiting-output" });
    await engine.tick(later(1));
    await engine.tick(later(2));
    expect(planner.plan).toHaveBeenCalledTimes(1);
    expect((await state()).instances._?.status).toBe("acting");
  });

  it("refuses a spending action centrally once the budget is used up", async () => {
    const handler = vi.fn();
    executor.register("start-task", handler);
    await create({ budget: { maxRunsPerCycle: 2 } });
    await engine.tick(NOW);
    tasks.set("t1", { id: "t1", status: "dispatched" });
    await setInstance({ taskIds: ["t1"] });
    // One run left before this plan; the planner's own run takes it.
    planner.plan.mockImplementationOnce(async (ctx: GoalPlannerContext) => {
      await ctx.recordRun("goal-planner_1");
      return {
        plan: "",
        feasibility: "ok",
        actions: [{ type: "start-task", actionId: "a1", text: "one more" }],
      };
    });
    await engine.tick(later(1));
    expect(handler).not.toHaveBeenCalled();
    expect(recorded("goal-acted").map((e) => e.summary)).toEqual([
      expect.stringContaining("Not done: start-task — the cycle's budget is used up."),
    ]);
  });

  it("raises a past wakeAt to the 5 min floor, so the planner is not called every tick", async () => {
    await create();
    planner.plan.mockImplementation(async () => ({
      plan: "",
      feasibility: "ok",
      actions: [{ type: "wait", wakeAt: new Date(0).toISOString() }],
    }));
    for (let m = 0; m < 30; m++) await engine.tick(later(m));
    // Woken at 0, 5, 10, 15, 20, 25 — never once per tick.
    expect(planner.plan).toHaveBeenCalledTimes(6);
    expect((await state()).instances._?.wakeAt).toBe(later(30).toISOString());
  });

  it("a hung planner times out and counts as a failure", async () => {
    await create();
    planner.plan.mockImplementation(() => new Promise(() => undefined));
    // Only the timeout is faked; file I/O needs the real event loop (setImmediate).
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const tick = engine.tick(NOW).then(() => (settled = true));
    while (!settled) {
      await new Promise((r) => setImmediate(r));
      vi.advanceTimersByTime(PLAN_TIMEOUT_MS);
    }
    await tick;
    const s = await state();
    expect(s.instances._?.planFailures).toBe(1);
    expect(s.instances._?.status).toBe("planning");
    // The timeout aborts the planner's signal, so the model run is stopped, not abandoned.
    expect((planner.plan.mock.calls[0]?.[0] as GoalPlannerContext).signal.aborted).toBe(true);
  });

  it("requires feasibility on the first plan of a cycle and records it (and the risk) once", async () => {
    await create();
    planner.plan.mockResolvedValueOnce({ plan: "p", actions: [] });
    await engine.tick(NOW);
    expect((await state()).instances._?.planFailures).toBe(1);

    planner.plan.mockResolvedValueOnce({
      plan: "p",
      feasibility: "Do termínu to nestihnu.",
      atRisk: true,
      actions: [],
    });
    await engine.tick(later(1));
    let s = await state();
    expect(s.instances._?.feasibility).toBe("Do termínu to nestihnu.");
    expect(s.instances._?.planFailures).toBeUndefined();
    expect(s.instances._?.planNoteId).toBe("goal-g-_-plan");
    expect((planner.plan.mock.calls[1]?.[0] as GoalPlannerContext).firstPlan).toBe(true);

    planner.plan.mockResolvedValueOnce({
      plan: "p2",
      feasibility: "Jiná věta.",
      atRisk: true,
      actions: [],
    });
    await setInstance({ fingerprint: "stale" });
    await engine.tick(later(2));
    s = await state();
    expect((planner.plan.mock.calls[2]?.[0] as GoalPlannerContext).firstPlan).toBe(false);
    expect(s.instances._?.feasibility).toBe("Do termínu to nestihnu.");
    const timeline = await store.timeline("g");
    expect(timeline.filter((e) => e.kind === "feasibility").map((e) => e.text)).toEqual([
      "Do termínu to nestihnu.",
    ]);
    const reports = recorded("goal-acted");
    expect(reports).toHaveLength(1);
    expect(reports[0]?.summary).toContain("Cíl je ohrožený: Do termínu to nestihnu.");
  });

  it("a recorded planner run is not work in flight: the instance stays planning", async () => {
    await create();
    planner.plan.mockImplementationOnce(async (ctx: GoalPlannerContext) => {
      await ctx.recordRun("goal-planner_1");
      return { plan: "", feasibility: "ok", actions: [] };
    });
    await engine.tick(NOW);
    expect((await state()).instances._?.status).toBe("planning");
    await engine.tick(later(1));
    expect((await state()).instances._?.status).toBe("planning");
    expect(planner.plan).toHaveBeenCalledTimes(1);
  });

  it("the planner's own run counts against maxRunsPerCycle", async () => {
    await create({ budget: { maxRunsPerCycle: 1 } });
    planner.plan.mockImplementationOnce(async (ctx: GoalPlannerContext) => {
      await ctx.recordRun("goal-planner_1");
      return {
        plan: "",
        feasibility: "ok",
        actions: [{ type: "start-task", actionId: "a1", text: "x" }],
      };
    });
    await engine.tick(NOW);
    expect((await state()).instances._?.taskIds).toEqual(["goal-planner_1"]);
    expect(recorded("goal-acted").map((e) => e.summary)).toEqual([
      expect.stringContaining("budget is used up"),
    ]);
    // Nothing in flight and no runs left: the next tick parks without planning.
    await engine.tick(later(1));
    expect((await state()).instances._?.parkedReason).toBe("budget");
    expect(planner.plan).toHaveBeenCalledTimes(1);
  });

  it("recordTask persists a started task even when the tick result is dropped", async () => {
    executor.register("start-task", async (_a, ctx) => {
      await ctx.recordTask("t9");
      // A concurrent park lands before the engine applies its result.
      await store.update("g", NOW.toISOString(), (s) => {
        const inst = s.instances._;
        if (inst) inst.status = "parked";
      });
    });
    await create();
    planner.plan.mockResolvedValueOnce({
      plan: "",
      feasibility: "ok",
      actions: [{ type: "start-task", actionId: "a1", text: "x" }],
    });
    await engine.tick(NOW);
    expect((await state()).instances._?.taskIds).toEqual(["t9"]);
    const timeline = await store.timeline("g");
    expect(timeline.map((e) => e.text)).toContain(
      "Tick result dropped: the instance was parked meanwhile.",
    );
  });

  it("mirrors steps after a stored tick, not after a dropped one", async () => {
    projectList = [{ id: "acme" }];
    await create({ scope: { kind: "projects", projectIds: ["acme"] } });
    const steps = [{ id: "s1", title: "Jedna", status: "pending" as const }];
    planner.plan.mockResolvedValueOnce({ plan: "", feasibility: "ok", steps, actions: [] });
    roadmapMirror.sync.mockClear();
    await engine.tick(NOW);
    const stored = (await state()).instances.acme;
    expect(roadmapMirror.sync).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "g" }),
      "acme",
      stored,
    );

    roadmapMirror.sync.mockClear();
    planner.plan.mockImplementationOnce(async () => {
      await store.update("g", NOW.toISOString(), (s) => {
        const inst = s.instances.acme;
        if (inst) inst.status = "parked";
      });
      return { plan: "", feasibility: "ok", steps, actions: [] };
    });
    await store.wakeInstance("g", "acme", NOW.toISOString());
    await engine.tick(later(1));
    expect(planner.plan).toHaveBeenCalledTimes(2);
    expect(roadmapMirror.sync).not.toHaveBeenCalled();
  });

  it("resume overrides a deadline park for the rest of the cycle", async () => {
    await create({ deadline: later(60).toISOString() });
    await engine.tick(NOW);
    await engine.tick(later(61));
    expect((await state()).instances._?.status).toBe("parked");
    await store.resume("g", "_", NOW.toISOString());
    await engine.tick(later(62));
    await engine.tick(later(63));
    const s = await state();
    expect(s.instances._?.status).toBe("planning");
    expect(s.instances._?.resumedCycle).toBe(0);
    expect(recorded("goal-parked")).toHaveLength(1);
  });

  it("resume resets planFailures, so a resumed failed instance gets 3 fresh tries", async () => {
    await create();
    planner.plan.mockRejectedValue(new Error("boom"));
    for (let m = 0; m < 3; m++) await engine.tick(later(m));
    expect((await state()).instances._?.parkedReason).toBe("failed");
    await store.resume("g", "_", NOW.toISOString());
    expect((await state()).instances._?.planFailures).toBeUndefined();
    await engine.tick(later(10));
    expect((await state()).instances._?.status).toBe("planning");
  });

  it("resume over budget buys exactly one more plan, then the budget parks again", async () => {
    let run = 0;
    planner.plan.mockImplementation(async (ctx: GoalPlannerContext) => {
      await ctx.recordRun(`goal-planner_${++run}`);
      return { plan: "", feasibility: "ok", actions: [] };
    });
    await create({ budget: { maxRunsPerCycle: 1 } });
    await engine.tick(NOW);
    await engine.tick(later(1));
    expect((await state()).instances._?.parkedReason).toBe("budget");
    await store.resume("g", "_", NOW.toISOString());
    expect((await state()).instances._?.resumedRuns).toBe(1);
    await engine.tick(later(2));
    expect(planner.plan).toHaveBeenCalledTimes(2);
    // Every later wake would pay for another planner run: the budget parks it instead.
    await store.wake("g", NOW.toISOString());
    await engine.tick(later(10));
    await store.wake("g", NOW.toISOString());
    await engine.tick(later(20));
    expect(planner.plan).toHaveBeenCalledTimes(2);
    const s = await state();
    expect(s.instances._?.status).toBe("parked");
    expect(s.instances._?.parkedReason).toBe("budget");
    expect(recorded("goal-parked")).toHaveLength(2);
  });

  it("while Autonomy is paused nothing plans, parks or counts a failure; resume continues", async () => {
    await create({ deadline: later(60).toISOString() });
    await engine.tick(NOW);
    expect(planner.plan).toHaveBeenCalledTimes(1);
    paused = true;
    planner.plan.mockRejectedValue(new Error("boom"));
    await store.wake("g", NOW.toISOString());
    engine.markDirty("t-during-pause");
    for (let m = 1; m <= 4; m++) await engine.tick(later(m * 30)); // past the deadline too
    expect(planner.plan).toHaveBeenCalledTimes(1);
    let s = await state();
    expect(s.instances._?.status).not.toBe("parked");
    expect(s.instances._?.planFailures).toBeUndefined();
    expect(recorded("goal-parked")).toHaveLength(0);
    // After the resume the goal continues where it was (here: its deadline has passed).
    paused = false;
    await engine.tick(later(130));
    s = await state();
    expect(s.instances._?.parkedReason).toBe("deadline");
  });

  it("resumed Autonomy: a waiting instance plans again on the next tick", async () => {
    await create();
    await engine.tick(NOW);
    paused = true;
    await store.wake("g", NOW.toISOString());
    await engine.tick(later(1));
    expect(planner.plan).toHaveBeenCalledTimes(1);
    paused = false;
    await engine.tick(later(2));
    expect(planner.plan).toHaveBeenCalledTimes(2);
  });

  it("a plan finishing after Autonomy was paused starts no spending action", async () => {
    const handler = vi.fn();
    executor.register("start-task", handler);
    await create();
    planner.plan.mockImplementationOnce(async () => {
      paused = true;
      return {
        plan: "",
        feasibility: "ok",
        actions: [{ type: "start-task", actionId: "a1", text: "x" }],
      };
    });
    await engine.tick(NOW);
    expect(handler).not.toHaveBeenCalled();
    expect(recorded("goal-acted").map((e) => e.summary)).toEqual([
      expect.stringContaining("Not done: start-task — Autonomy is paused."),
    ]);
  });

  describe("autonomy: starting and deciding goals (autoDecideGoals)", () => {
    const timeline = async () => (await store.timeline("g")).map((e) => `${e.kind}: ${e.text}`);
    const startTaskPlan = () =>
      planner.plan.mockResolvedValue({
        plan: "",
        feasibility: "ok",
        actions: [{ type: "start-task", actionId: "a1", text: "Fix the build", title: "Fix" }],
      });

    it("manual: holds the instance quietly — no plan, no task, no park, one timeline event", async () => {
      startLevel = async () => "manual";
      const handler = vi.fn();
      executor.register("start-task", handler);
      startTaskPlan();
      await create({ deadline: later(60).toISOString() });
      for (let m = 0; m <= 4; m++) await engine.tick(later(m * 30)); // past the deadline too
      expect(planner.plan).not.toHaveBeenCalled();
      expect(handler).not.toHaveBeenCalled();
      const s = await state();
      expect(s.instances._?.held).toBe("autonomy-manual");
      expect(s.instances._?.status).toBe("planning");
      expect(s.instances._?.planFailures).toBeUndefined();
      expect(s.instances._?.taskIds).toEqual([]);
      expect(recorded("goal-parked")).toHaveLength(0);
      expect(recorded("goal-acted")).toHaveLength(0);
      expect(recorded("goal-started")).toHaveLength(0);
      expect((await timeline()).filter((l) => /started/i.test(l))).toEqual([]);
      expect((await timeline()).filter((l) => l.startsWith("held:"))).toEqual([
        "held: Held: Starting and deciding goals is Manual here, so ZIBBY starts nothing for this goal on its own. Raise the level or wake the goal for one pass that waits for your approval.",
      ]);
    });

    it("manual: a new cycle writes no started activity or timeline line", async () => {
      startLevel = async () => "manual";
      await create({ cadence: { every: "day", hour: 9 } });
      await store.write({
        ...emptyGoalState("g", "2026-11-26T07:00:00.000Z"),
        instances: { _: { status: "planning", taskIds: [], held: "autonomy-manual" } },
      });
      await engine.tick(new Date("2026-11-26T08:05:00.000Z"));
      const s = await state();
      expect(s.cycle.index).toBe(1);
      expect(s.instances._?.held).toBe("autonomy-manual");
      expect(recorded("goal-started")).toHaveLength(0);
      // Neither a started line nor a second held line: the hold carried over.
      expect((await timeline()).filter((l) => /started|^held:/i.test(l))).toEqual([]);
    });

    it("manual: an idle held tick writes nothing", async () => {
      startLevel = async () => "manual";
      await create();
      await engine.tick(NOW);
      const changes = vi.fn();
      store.onChange(changes);
      await engine.tick(later(1));
      await engine.tick(later(2));
      expect(changes).not.toHaveBeenCalled();
    });

    it("raising the level releases the hold: held clears and the instance plans", async () => {
      startLevel = async () => "manual";
      await create();
      await engine.tick(NOW);
      startLevel = async () => "auto";
      await engine.tick(later(1));
      expect(planner.plan).toHaveBeenCalledTimes(1);
      expect((await state()).instances._?.held).toBeUndefined();
    });

    it("an unresolvable level fails closed (manual)", async () => {
      startLevel = async () => {
        throw new Error("project unreadable");
      };
      await create();
      await engine.tick(NOW);
      expect(planner.plan).not.toHaveBeenCalled();
      expect((await state()).instances._?.held).toBe("autonomy-manual");
    });

    it("semi: start-task and run-loop execute; pr-action and merge become reports", async () => {
      startLevel = async () => "semi";
      const handlers = {
        "start-task": vi.fn(),
        "run-loop": vi.fn(),
        "pr-action": vi.fn(),
        merge: vi.fn(),
      };
      for (const [type, h] of Object.entries(handlers)) executor.register(type as "merge", h);
      planner.plan.mockResolvedValue({
        plan: "",
        feasibility: "ok",
        actions: [
          { type: "start-task", actionId: "a1", text: "Fix the build", title: "Fix" },
          { type: "run-loop", actionId: "a2", text: "Run it" },
          {
            type: "pr-action",
            actionId: "a3",
            op: "review",
            projectId: "p",
            repo: "o/r",
            number: 1,
          },
          {
            type: "merge",
            actionId: "a4",
            projectId: "p",
            repo: "o/r",
            number: 1,
            approvedSha: "a".repeat(40),
          },
        ],
      });
      await create({ ceiling: "tier3" });
      await engine.tick(NOW);
      expect(planner.plan).toHaveBeenCalledTimes(1);
      expect((planner.plan.mock.calls[0]?.[0] as GoalPlannerContext).autonomy).toBe("semi");
      expect(handlers["start-task"]).toHaveBeenCalledTimes(1);
      expect(handlers["run-loop"]).toHaveBeenCalledTimes(1);
      expect(handlers["pr-action"]).not.toHaveBeenCalled();
      expect(handlers.merge).not.toHaveBeenCalled();
      const acted = recorded("goal-acted").map((e) => e.summary);
      expect(acted).toHaveLength(2);
      expect(acted[0]).toContain(
        "Not started (Semi-auto): pr-action (review o/r#1) — do it yourself or raise Starting and deciding goals to Auto.",
      );
      expect(acted[1]).toContain("Not started (Semi-auto): merge");
      expect((await state()).instances._?.held).toBeUndefined();
    });

    it("auto: start-task executes", async () => {
      const handler = vi.fn();
      executor.register("start-task", handler);
      startTaskPlan();
      await create();
      await engine.tick(NOW);
      expect(handler).toHaveBeenCalledTimes(1);
      expect((planner.plan.mock.calls[0]?.[0] as GoalPlannerContext).autonomy).toBe("auto");
    });

    it("lowered to manual while the planner ran: the pass starts nothing, the next tick holds", async () => {
      // Bookkeeping, the pass and the post-plan re-read each resolve the level.
      const levels: AutomationLevel[] = ["auto", "auto", "manual"];
      startLevel = async () => levels.shift() ?? "manual";
      const handler = vi.fn();
      executor.register("start-task", handler);
      startTaskPlan();
      await create();
      await engine.tick(NOW);
      expect(planner.plan).toHaveBeenCalledTimes(1);
      expect(handler).not.toHaveBeenCalled();
      expect(recorded("goal-acted")[0]?.summary).toContain("Not started (Manual): start-task");
      expect((await state()).instances._?.appliedActionIds).toBeUndefined();
      await engine.tick(later(1));
      expect((await state()).instances._?.held).toBe("autonomy-manual");
    });

    it("lowered to semi while the planner ran: start-task still starts", async () => {
      const levels: AutomationLevel[] = ["auto", "auto", "semi"];
      startLevel = async () => levels.shift() ?? "semi";
      const handler = vi.fn();
      executor.register("start-task", handler);
      startTaskPlan();
      await create();
      await engine.tick(NOW);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(recorded("goal-acted")).toHaveLength(0);
    });

    it("resume clears a stale operatorWake, so it buys no extra semi pass", async () => {
      await create();
      await engine.tick(NOW);
      await store.update("g", NOW.toISOString(), (s) => {
        const i = s.instances._;
        if (i) Object.assign(i, { status: "parked", parkedReason: "failed", operatorWake: true });
      });
      const resumed = await store.resume("g", "_", NOW.toISOString());
      expect(resumed.instances._?.operatorWake).toBeUndefined();
    });

    it("wake on a manual-held instance runs exactly one report-only pass, then it is held again", async () => {
      startLevel = async () => "manual";
      const handler = vi.fn();
      executor.register("start-task", handler);
      startTaskPlan();
      await create();
      await engine.tick(NOW);
      expect(planner.plan).not.toHaveBeenCalled();
      expect((await store.wake("g", NOW.toISOString())).instances._?.operatorWake).toBe(true);
      await engine.tick(later(1));
      expect(planner.plan).toHaveBeenCalledTimes(1);
      expect((planner.plan.mock.calls[0]?.[0] as GoalPlannerContext).autonomy).toBe("semi");
      expect(handler).not.toHaveBeenCalled();
      expect(recorded("goal-acted")[0]?.summary).toContain("Not started (Manual): start-task");
      let s = await state();
      expect(s.instances._?.operatorWake).toBeUndefined();
      expect(s.instances._?.held).toBe("autonomy-manual");
      await engine.tick(later(2));
      await engine.tick(later(3));
      expect(planner.plan).toHaveBeenCalledTimes(1);
      s = await state();
      expect(s.instances._?.held).toBe("autonomy-manual");
      // Still one held event: the wake pass did not release the hold.
      expect((await timeline()).filter((l) => l.startsWith("held:"))).toHaveLength(1);
    });

    it("a report-only (wake) pass reports run-loop too and starts nothing", async () => {
      startLevel = async () => "manual";
      const handlers = { "start-task": vi.fn(), "run-loop": vi.fn() };
      for (const [type, h] of Object.entries(handlers)) executor.register(type as "run-loop", h);
      planner.plan.mockResolvedValue({
        plan: "",
        feasibility: "ok",
        actions: [
          { type: "start-task", actionId: "a1", text: "Fix", title: "Fix" },
          { type: "run-loop", actionId: "a2", text: "Run it" },
        ],
      });
      await create();
      await engine.tick(NOW);
      await store.wake("g", NOW.toISOString());
      await engine.tick(later(1));
      for (const h of Object.values(handlers)) expect(h).not.toHaveBeenCalled();
      expect(recorded("goal-acted")).toHaveLength(2);
      expect((await state()).instances._?.appliedActionIds).toBeUndefined();
    });

    it("wake marks only held instances; it grants nothing to a running one", async () => {
      await create();
      await engine.tick(NOW);
      expect((await store.wake("g", NOW.toISOString())).instances._?.operatorWake).toBeUndefined();
    });

    it("resume of a parked instance does not bypass the hold", async () => {
      await create({ deadline: later(60).toISOString() });
      await engine.tick(NOW);
      await engine.tick(later(61));
      expect((await state()).instances._?.status).toBe("parked");
      startLevel = async () => "manual";
      await store.resume("g", "_", NOW.toISOString());
      await engine.tick(later(62));
      expect(planner.plan).toHaveBeenCalledTimes(1);
      expect((await state()).instances._?.held).toBe("autonomy-manual");
    });

    it("pause wins over the level: nothing is held, planned or written", async () => {
      startLevel = async () => "manual";
      paused = true;
      await create();
      await engine.tick(NOW);
      expect((await state()).instances).toEqual({});
    });

    it("a manual project cell holds a goal until the cell is raised", async () => {
      let cell: "manual" | "auto" = "manual";
      startLevel = async (key) =>
        resolveAutonomyLevels(
          {
            automation: {
              companies: {},
              teams: {},
              projects: { web: { autoDecideGoals: cell } },
            } satisfies AutonomyAutomation,
          },
          key === "_" ? {} : { projectId: key },
        ).autoDecideGoals;
      projectList = [{ id: "web" }];
      await create({ scope: { kind: "projects", projectIds: ["web"] } });
      await engine.tick(NOW);
      expect(planner.plan).not.toHaveBeenCalled();
      expect((await state()).instances.web?.held).toBe("autonomy-manual");
      // Raising the cell lets the goal start.
      cell = "auto";
      await engine.tick(later(1));
      expect(planner.plan).toHaveBeenCalledTimes(1);
    });
  });

  it("a corrupt state file fails that goal's tick only and is not overwritten", async () => {
    await create();
    await goals.create({
      id: "a",
      name: "A",
      outcome: "x",
      scope: { kind: "none" },
      enabled: true,
    });
    const file = path.join(dir, "state", "a", "state.json");
    await fs.mkdir(path.dirname(file), { recursive: true });
    const corrupt = JSON.stringify({
      goalId: "a",
      instances: { _: { status: "from-the-future" } },
    });
    await fs.writeFile(file, corrupt);
    await expect(engine.tick(NOW)).resolves.toBeUndefined();
    expect(await fs.readFile(file, "utf8")).toBe(corrupt);
    expect(planner.plan).toHaveBeenCalledTimes(1);
    expect((planner.plan.mock.calls[0]?.[0] as GoalPlannerContext).goal.id).toBe("g");
  });

  it("a goal failing every tick does not make another goal re-plan every tick", async () => {
    await create();
    await goals.create({
      id: "a",
      name: "Broken",
      outcome: "x",
      scope: { kind: "projects", projectIds: ["p"] },
      enabled: true,
    });
    await engine.tick(NOW);
    tasks.set("t1", { id: "t1", status: "dispatched" });
    await setInstance({ taskIds: ["t1"] });
    await engine.tick(later(1));
    const calls = planner.plan.mock.calls.filter(
      ([c]) => (c as GoalPlannerContext).goal.id === "g",
    );
    const before = calls.length;
    const update = store.update.bind(store);
    vi.spyOn(store, "update").mockImplementation((id, startedAt, fn) =>
      id === "a" ? Promise.reject(new Error("broken")) : update(id, startedAt, fn),
    );
    engine.markDirty("t1");
    for (let m = 2; m < 8; m++) await engine.tick(later(m));
    const after = planner.plan.mock.calls.filter(
      ([c]) => (c as GoalPlannerContext).goal.id === "g",
    ).length;
    expect(after - before).toBe(1);
  });

  it("one plan cannot overspend: the second start-task sees the run already spent", async () => {
    executor.register("start-task", async (a, ctx) => {
      await ctx.recordTask(`t-${a.text}`);
    });
    await create({ budget: { maxRunsPerCycle: 1 } });
    planner.plan.mockResolvedValueOnce({
      plan: "",
      feasibility: "ok",
      actions: [
        { type: "start-task", actionId: "one", text: "one" },
        { type: "start-task", actionId: "two", text: "two" },
      ],
    });
    await engine.tick(NOW);
    expect((await state()).instances._?.taskIds).toEqual(["t-one"]);
    expect(recorded("goal-acted").map((e) => e.summary)).toEqual([
      expect.stringContaining("Not done: start-task — the cycle's budget is used up."),
    ]);
  });

  describe("steps and one-at-a-time", () => {
    const startAction = (n: number, stepId?: string) => ({
      type: "start-task" as const,
      actionId: `a${n}`,
      text: `work ${n}`,
      ...(stepId ? { stepId } : {}),
    });
    const steps3 = [
      { id: "s1", title: "Jedna", status: "pending" },
      { id: "s2", title: "Dva", status: "pending" },
      { id: "s3", title: "Tři", status: "pending" },
    ];
    let n: number;
    beforeEach(() => {
      n = 0;
      executor.register("start-task", async (a, ctx) => {
        const id = `t${++n}`;
        tasks.set(id, { id, status: "dispatched" });
        await ctx.recordTask(id, a.actionId);
      });
    });
    const inst = async () => (await state()).instances._;
    const timelineText = async () => (await store.timeline("g")).map((l) => l.text);

    it("starts every independent step of one plan at once (the scheduler's queue throttles)", async () => {
      await create();
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: steps3,
        actions: [startAction(1, "s1"), startAction(2, "s2"), startAction(3, "s3")],
      });
      await engine.tick(NOW);
      const i = await inst();
      expect(i?.taskIds).toEqual(["t1", "t2", "t3"]);
      expect(i?.appliedActionIds).toEqual(["a1", "a2", "a3"]);
      expect(i?.steps?.map((s) => [s.id, s.status, s.taskId])).toEqual([
        ["s1", "running", "t1"],
        ["s2", "running", "t2"],
        ["s3", "running", "t3"],
      ]);
    });

    it("starts 16 queued tasks and keeps planning while ten of them sit in the queue", async () => {
      await create();
      const many = Array.from({ length: 16 }, (_, k) => ({
        id: `p${k}`,
        title: `Položka ${k}`,
        status: "pending" as const,
      }));
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: many,
        actions: many.map((s, k) => startAction(k + 1, s.id)),
      });
      await engine.tick(NOW);
      expect((await inst())?.taskIds).toHaveLength(16);
      // Ten wait for a slot: a re-plan must not be refused because of them.
      for (let k = 1; k <= 10; k++) tasks.set(`t${k}`, { id: `t${k}`, status: "queued" });
      await setInstance({ fingerprint: "stale" });
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: [...many, { id: "extra", title: "Navíc", status: "pending" }],
        actions: [startAction(17, "extra")],
      });
      await engine.tick(later(1));
      expect((await inst())?.taskIds).toContain("t17");
      expect((await timelineText()).some((t) => t.startsWith("Not started"))).toBe(false);
    });

    it.each(["dispatched", "queued"] as const)(
      "refuses a second start for a step whose task is still live (%s); a failed step may start again",
      async (status) => {
        await create();
        planner.plan.mockResolvedValueOnce({
          plan: "",
          feasibility: "ok",
          steps: steps3,
          actions: [startAction(1, "s1")],
        });
        await engine.tick(NOW);
        tasks.set("t1", { id: "t1", status });
        await setInstance({ fingerprint: "stale" });
        planner.plan.mockResolvedValueOnce({
          plan: "",
          feasibility: "ok",
          actions: [startAction(2, "s1")],
        });
        await engine.tick(later(1));
        expect((await inst())?.taskIds).toEqual(["t1"]);
        expect(
          (await timelineText()).some((t) => t.startsWith("Not started") && t.includes("s1")),
        ).toBe(true);
        tasks.set("t1", {
          id: "t1",
          status: "dispatched",
          outcome: { status: "error", summary: "boom", finishedAt: later(3).toISOString() },
        });
        planner.plan.mockResolvedValueOnce({
          plan: "",
          feasibility: "ok",
          actions: [startAction(2, "s1")],
        });
        await engine.tick(later(4));
        expect((await inst())?.taskIds).toEqual(["t1", "t2"]);
      },
    );

    it("leaves a running step alone after a restart loses the dirty refs, then settles it once when the outcome lands", async () => {
      await create();
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: steps3,
        actions: [startAction(1, "s1")],
      });
      await engine.tick(NOW);
      engine.onModuleDestroy();
      // API restart: a fresh engine over the same state store has no dirty refs.
      engine = makeEngine();
      await engine.tick(later(1));
      expect((await inst())?.steps?.find((s) => s.id === "s1")?.status).toBe("running");
      // The reattached run settles; sweepOutcomes writes the outcome onto the task.
      tasks.set("t1", {
        id: "t1",
        status: "dispatched",
        outcome: { status: "done", summary: "ok", finishedAt: later(2).toISOString() },
      });
      await engine.tick(later(3));
      expect((await inst())?.steps?.find((s) => s.id === "s1")?.status).toBe("done");
      await engine.tick(later(4));
      expect((await inst())?.steps?.find((s) => s.id === "s1")?.status).toBe("done");
      expect((await inst())?.taskIds).toEqual(["t1"]);
    });

    it("refuses a start for a step whose task is parked on the operator", async () => {
      await create();
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: steps3,
        actions: [startAction(1, "s1")],
      });
      await engine.tick(NOW);
      tasks.set("t1", { id: "t1", status: "awaiting-output" });
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        actions: [startAction(2, "s1")],
      });
      await engine.tick(later(1));
      expect((await inst())?.taskIds).toEqual(["t1"]);
    });

    it("refuses a start for a step that is already done", async () => {
      await create();
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: steps3,
        actions: [startAction(1, "s1")],
      });
      await engine.tick(NOW);
      tasks.set("t1", {
        id: "t1",
        status: "dispatched",
        outcome: { status: "done", summary: "ok", finishedAt: later(1).toISOString() },
      });
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        actions: [startAction(2, "s1")],
      });
      await engine.tick(later(2));
      expect((await inst())?.taskIds).toEqual(["t1"]);
    });

    it("holds a step back until the steps it dependsOn are done", async () => {
      await create();
      const dependent = [
        { id: "s1", title: "Jedna", status: "pending" },
        { id: "s2", title: "Dva", status: "pending", dependsOn: ["s1"] },
      ];
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: dependent,
        actions: [startAction(1, "s1"), startAction(2, "s2")],
      });
      await engine.tick(NOW);
      expect((await inst())?.taskIds).toEqual(["t1"]);
      expect((await inst())?.appliedActionIds).toEqual(["a1"]);
      expect(
        (await timelineText()).some((t) => t.startsWith("Not started") && t.includes("s1")),
      ).toBe(true);
      tasks.set("t1", {
        id: "t1",
        status: "dispatched",
        outcome: { status: "done", summary: "ok", finishedAt: later(1).toISOString() },
      });
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        actions: [startAction(2, "s2")],
      });
      await engine.tick(later(2));
      expect((await inst())?.taskIds).toEqual(["t1", "t2"]);
    });

    it("starts a step with no stepId without the per-step check", async () => {
      await create();
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        actions: [startAction(1), startAction(2)],
      });
      await engine.tick(NOW);
      expect((await inst())?.taskIds).toEqual(["t1", "t2"]);
    });

    it("reports a task waiting on the operator once, with its reason, not on every tick", async () => {
      await create();
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: steps3,
        actions: [startAction(1, "s1")],
      });
      await engine.tick(NOW);
      tasks.set("t1", { id: "t1", status: "awaiting-output" });
      const before = recorded("goal-acted").length;
      await engine.tick(later(1));
      await engine.tick(later(2));
      await engine.tick(later(3));
      const reports = (await store.timeline("g")).filter(
        (l) => l.kind === "report" && l.text.includes("t1"),
      );
      expect(reports).toHaveLength(1);
      expect(recorded("goal-acted").length - before).toBe(1);
      // Waiting only on the operator: the instance waits, it is not "acting".
      expect((await inst())?.status).toBe("waiting");
      // It resumes and parks again later: a new report.
      tasks.set("t1", { id: "t1", status: "dispatched" });
      await engine.tick(later(4));
      tasks.set("t1", { id: "t1", status: "awaiting-output" });
      await engine.tick(later(5));
      expect(
        (await store.timeline("g")).filter((l) => l.kind === "report" && l.text.includes("t1")),
      ).toHaveLength(2);
    });

    it("clears a stale planner-failed summary once a later plan succeeds", async () => {
      await create();
      await engine.tick(NOW);
      await setInstance({
        status: "acting",
        summary: "Planner failed 3 times in a row.",
        fingerprint: "stale",
      });
      await engine.tick(later(1));
      expect((await inst())?.summary).toBeUndefined();
    });

    it("gives the planner a done task's reported outcome", async () => {
      await create();
      await engine.tick(NOW);
      tasks.set("t1", {
        id: "t1",
        status: "dispatched",
        outcome: {
          status: "done",
          summary: "Publikováno: https://shop.example/kniha-1",
          finishedAt: later(1).toISOString(),
        },
      });
      await setInstance({ taskIds: ["t1"] });
      await engine.tick(later(2));
      const ctx = planner.plan.mock.calls.at(-1)?.[0] as GoalPlannerContext;
      expect(JSON.stringify(ctx.facts.tasks)).toContain("https://shop.example/kniha-1");
    });

    it("does not block a report or a note while a task runs", async () => {
      await create();
      tasks.set("t1", { id: "t1", status: "queued" });
      await engine.tick(NOW);
      await setInstance({ taskIds: ["t1"] });
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        actions: [{ type: "report", text: "stav" }],
      });
      await engine.tick(later(1));
      expect(recorded("goal-acted").map((e) => e.summary)).toEqual([
        expect.stringContaining("stav"),
      ]);
    });

    it("stores the plan's steps, marks the started step running and done when its task is done", async () => {
      await create();
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: steps3,
        actions: [startAction(1, "s1")],
      });
      await engine.tick(NOW);
      let i = await inst();
      expect(i?.steps?.map((s) => [s.id, s.status, s.taskId])).toEqual([
        ["s1", "running", "t1"],
        ["s2", "pending", undefined],
        ["s3", "pending", undefined],
      ]);
      tasks.set("t1", {
        id: "t1",
        status: "dispatched",
        outcome: { status: "done", summary: "ok", finishedAt: later(1).toISOString() },
      });
      await engine.tick(later(2));
      // The planner saw the step already done, and it stays done though it restated nothing.
      const ctx = planner.plan.mock.calls.at(-1)?.[0] as GoalPlannerContext;
      expect(ctx.instance.steps?.[0]).toMatchObject({ id: "s1", status: "done", taskId: "t1" });
      i = await inst();
      expect(i?.steps?.[0]?.status).toBe("done");
    });

    it("marks the step failed with the task's error", async () => {
      await create();
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: steps3,
        actions: [startAction(1, "s1")],
      });
      await engine.tick(NOW);
      tasks.set("t1", {
        id: "t1",
        status: "dispatched",
        outcome: {
          status: "error",
          summary: "OpenAI key missing",
          finishedAt: later(1).toISOString(),
        },
      });
      await engine.tick(later(2));
      expect((await inst())?.steps?.[0]).toMatchObject({
        status: "failed",
        note: "OpenAI key missing",
      });
    });

    it("lets the planner's statuses win and keeps a step's taskId it did not restate", async () => {
      await create();
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: steps3,
        actions: [startAction(1, "s1")],
      });
      await engine.tick(NOW);
      tasks.set("t1", {
        id: "t1",
        status: "dispatched",
        outcome: { status: "error", summary: "no credits", finishedAt: later(1).toISOString() },
      });
      planner.plan.mockResolvedValueOnce({
        plan: "",
        feasibility: "ok",
        steps: [
          { id: "s1", title: "Jedna", status: "blocked", note: "došly kredity" },
          { id: "s2", title: "Dva", status: "pending" },
          { id: "s3", title: "Tři", status: "pending" },
        ],
        actions: [],
      });
      await engine.tick(later(2));
      expect((await inst())?.steps?.[0]).toMatchObject({
        status: "blocked",
        note: "došly kredity",
        taskId: "t1",
      });
    });

    it("a new cycle clears the steps", async () => {
      await create({ cadence: { every: "day", hour: 9 } });
      await store.write({
        goalId: "g",
        cycle: { index: 0, startedAt: "2026-11-26T07:00:00.000Z" },
        instances: { _: { status: "waiting", taskIds: ["t1"], steps: steps3 as never } },
        decisionsThisMonth: { month: "2026-11", count: 0 },
        nudges: {},
      });
      await engine.tick(new Date("2026-11-26T08:05:00.000Z"));
      expect((await state()).instances._?.steps).toBeUndefined();
    });

    describe("cycle rollover with live tasks", () => {
      const rollover = async () => {
        await create({ cadence: { every: "day", hour: 9 } });
        tasks.set("t1", { id: "t1", status: "queued" });
        tasks.set("t2", { id: "t2", status: "dispatched" });
        tasks.set("t3", {
          id: "t3",
          status: "dispatched",
          outcome: { status: "done", summary: "ok", finishedAt: "2026-11-26T07:30:00.000Z" },
        });
        tasks.set("t4", { id: "t4", status: "failed" });
        await store.write({
          goalId: "g",
          cycle: { index: 0, startedAt: "2026-11-26T07:00:00.000Z" },
          instances: {
            _: {
              status: "waiting",
              taskIds: ["t1", "t2", "t3", "t4", "goal-planner_x"],
              steps: [
                { id: "s1", title: "Jedna", status: "running", taskId: "t1" },
                { id: "s2", title: "Dva", status: "running", taskId: "t2" },
                { id: "s3", title: "Tři", status: "done", taskId: "t3" },
                { id: "s4", title: "Čtyři", status: "failed", taskId: "t4" },
              ] as never,
            },
          },
          decisionsThisMonth: { month: "2026-11", count: 0 },
          nudges: {},
        });
      };

      it("carries the previous cycle's live tasks into the new cycle's facts, not the ended ones", async () => {
        await rollover();
        await engine.tick(new Date("2026-11-26T08:05:00.000Z"));
        const ctx = planner.plan.mock.calls[0]?.[0] as GoalPlannerContext;
        expect(ctx.facts.tasks).toMatchObject({
          tasks: [
            expect.objectContaining({ id: "t1", state: "queued", carried: true, stepId: "s1" }),
            expect.objectContaining({ id: "t2", state: "running", carried: true, stepId: "s2" }),
          ],
        });
        const inst = (await state()).instances._;
        expect(inst?.taskIds).toEqual([]);
        // The ended ones are not kept for later ticks either.
        expect(inst?.carriedTasks?.map((c) => c.taskId)).toEqual(["t1", "t2"]);
      });

      it("does not start a duplicate of a carried task's step; a new step starts", async () => {
        await rollover();
        planner.plan.mockResolvedValueOnce({
          plan: "",
          feasibility: "ok",
          actions: [startAction(1, "s1"), startAction(2, "s5")],
        });
        await engine.tick(new Date("2026-11-26T08:05:00.000Z"));
        expect((await state()).instances._?.taskIds).toEqual(["t1"]);
        expect((await store.timeline("g")).some((l) => l.text.startsWith("Not started"))).toBe(
          true,
        );
      });

      it("drops a carried task once it ended", async () => {
        await rollover();
        await engine.tick(new Date("2026-11-26T08:05:00.000Z"));
        tasks.set("t1", {
          id: "t1",
          status: "dispatched",
          outcome: { status: "done", summary: "ok", finishedAt: "2026-11-26T08:10:00.000Z" },
        });
        await engine.tick(new Date("2026-11-26T08:15:00.000Z"));
        expect((await state()).instances._?.carriedTasks?.map((c) => c.taskId)).toEqual(["t2"]);
      });

      it("carries tasks across two rollovers while they stay live", async () => {
        await rollover();
        await engine.tick(new Date("2026-11-26T08:05:00.000Z"));
        await engine.tick(new Date("2026-11-27T08:05:00.000Z"));
        const s = await state();
        expect(s.cycle.index).toBe(2);
        expect(s.instances._?.carriedTasks?.map((c) => c.taskId)).toEqual(["t1", "t2"]);
      });
    });
  });

  it("puts a failed instance's dirty refs back for the next tick", async () => {
    await create();
    await engine.tick(NOW);
    tasks.set("t1", { id: "t1", status: "dispatched" });
    await setInstance({ taskIds: ["t1"] });
    await engine.tick(later(1));
    const collect = vi.spyOn(GoalFactsService.prototype, "collect");
    collect.mockRejectedValueOnce(new Error("disk"));
    engine.markDirty("t1");
    await engine.tick(later(2)); // throws inside the instance
    collect.mockRestore();
    await engine.tick(later(3));
    expect(planner.plan).toHaveBeenCalledTimes(3);
  });

  it("a cadence boundary starts a new cycle, resets taskIds and un-parks", async () => {
    // Created before 09:00 CET; the weekday boundary is 08:00Z.
    const created = await create({ cadence: { every: "day", hour: 9 }, cycleHours: 2 });
    const start = new Date("2026-11-26T07:00:00.000Z");
    await store.write({
      goalId: "g",
      cycle: { index: 0, startedAt: start.toISOString() },
      instances: { _: { status: "parked", parkedReason: "budget", taskIds: ["t1"] } },
      decisionsThisMonth: { month: "2026-11", count: 0 },
      nudges: {},
    });
    await engine.tick(new Date("2026-11-26T07:30:00.000Z"));
    expect(planner.plan).not.toHaveBeenCalled();
    await engine.tick(new Date("2026-11-26T08:05:00.000Z"));
    const s = await state();
    expect(s.cycle).toEqual({
      index: 1,
      startedAt: "2026-11-26T08:00:00.000Z",
      deadlineAt: "2026-11-26T10:00:00.000Z",
    });
    expect(s.instances._?.taskIds).toEqual([]);
    expect(s.instances._?.status).toBe("planning");
    expect(planner.plan).toHaveBeenCalledTimes(1);
    expect(created.id).toBe("g");
    // cycleHours: past the cycle's deadline and not done → parked (deadline).
    await engine.tick(new Date("2026-11-26T10:01:00.000Z"));
    expect((await state()).instances._?.parkedReason).toBe("deadline");
  });

  it("ceiling tier1 downgrades a start-task to a report; an unbuilt tier2 action reports too", async () => {
    await create({ ceiling: "tier1" });
    planner.plan.mockResolvedValueOnce({
      plan: "",
      feasibility: "ok",
      actions: [
        { type: "start-task", actionId: "a1", text: "fix it" },
        { type: "note", text: "noted" },
      ],
    });
    await engine.tick(NOW);
    const reports = recorded("goal-acted");
    expect(reports).toHaveLength(1);
    expect(reports[0]?.refs.action).toBe("report");
    expect(reports[0]?.summary).toContain("start-task");
    expect(reports[0]?.summary).toContain("tier1");
    const timeline = await store.timeline("g");
    expect(timeline.map((e) => e.kind)).toEqual(
      expect.arrayContaining(["report", "note", "instance-started"]),
    );

    await goals.update("g", { ceiling: "tier2" });
    await store.wake("g", NOW.toISOString());
    planner.plan.mockResolvedValueOnce({
      plan: "",
      feasibility: "ok",
      actions: [{ type: "start-task", actionId: "a1", text: "fix it" }],
    });
    await engine.tick(later(1));
    expect(recorded("goal-acted")[1]?.summary).toContain("not available yet");
  });

  it("planner errors retry next tick and park (failed) after 3 in a row", async () => {
    await create();
    planner.plan.mockRejectedValue(new Error("model down"));
    await engine.tick(NOW);
    expect((await state()).instances._?.planFailures).toBe(1);
    planner.plan.mockResolvedValueOnce({ nope: true });
    await engine.tick(later(1));
    await engine.tick(later(2));
    const s = await state();
    expect(planner.plan).toHaveBeenCalledTimes(3);
    expect(s.instances._?.status).toBe("parked");
    expect(s.instances._?.parkedReason).toBe("failed");
  });

  it("a throwing instance does not stop the next one", async () => {
    projectList = [{ id: "alpha", companyId: "c" }, { id: "beta", companyId: "c" }, { id: "x" }];
    await create({ scope: { kind: "company", companyId: "c" } });
    planner.plan.mockImplementation(async (ctx: GoalPlannerContext) => {
      if (ctx.instanceKey === "alpha") throw new Error("boom");
      return { plan: "", feasibility: "ok", actions: [{ type: "done", summary: "ok" }] };
    });
    await engine.tick(NOW);
    const s = await state();
    expect(Object.keys(s.instances).sort()).toEqual(["alpha", "beta"]);
    expect(s.instances.beta?.status).toBe("done");
    expect(recorded("goal-done")[0]?.refs).toMatchObject({ goalId: "g", projectId: "beta" });
  });

  it("a project that left the scope is closed as done, not dropped", async () => {
    projectList = [{ id: "alpha" }, { id: "beta" }];
    await create({ scope: { kind: "all" } });
    await engine.tick(NOW);
    projectList = [{ id: "alpha" }];
    await engine.tick(later(1));
    const s = await state();
    expect(s.instances.beta?.status).toBe("done");
    expect(s.instances.beta?.summary).toBe("Left the goal's scope.");
  });

  it("a secondary instance never arms the timer", async () => {
    vi.useFakeTimers();
    const tick = vi.spyOn(engine, "tick").mockResolvedValue();
    systemConfig = fakeSystemConfigStore({ goalEngineTickMs: 1000 });
    Object.assign(engine, { systemConfig });
    primary.value = false;
    engine.onModuleInit();
    await vi.advanceTimersByTimeAsync(5000);
    expect(tick).not.toHaveBeenCalled();
    engine.onModuleDestroy();
    primary.value = true;
    engine.onModuleInit();
    await vi.advanceTimersByTimeAsync(1500);
    expect(tick).toHaveBeenCalled();
  });

  describe("findings", () => {
    const findings = async () => (await store.timeline("g")).filter((e) => e.kind === "finding");
    const finish = (id: string, status: "done" | "error" = "done", summary = `did ${id}`) =>
      tasks.set(id, {
        id,
        status: "dispatched",
        outcome: { status, summary, finishedAt: NOW.toISOString() },
      });
    /** An instance that already planned and holds these tasks. */
    const holding = async (...ids: string[]) => {
      await create();
      for (const id of ids) tasks.set(id, { id, status: "dispatched" });
      await engine.tick(NOW);
      await setInstance({ taskIds: ids });
      await engine.tick(later(1));
      planner.plan.mockClear();
    };

    it("records one finding per finished task, once across ticks and engines", async () => {
      await holding("t1", "t2");
      runs = [{ taskId: "t1", runId: "r1", status: "done", startedAt: NOW.toISOString() }];
      getArtifact.mockResolvedValue({
        name: "summary.md",
        content: "## Summary\n\nx\n\n**Learned:**\n- the\n**Open:**\n- the rest\n",
      });
      finish("t1");
      finish("t2", "error", "it broke");
      await engine.tick(later(2));
      expect(getArtifact).toHaveBeenCalledWith("r1", "summary.md");
      expect((await findings()).map((e) => e.refs)).toEqual([
        { taskId: "t1", runId: "r1" },
        { taskId: "t2" },
      ]);
      expect((await findings())[0]?.text).toBe("Done: did t1\nLearned: the\nOpen: the rest");
      expect((await findings())[1]?.text).toBe("Failed: it broke");
      await engine.tick(later(3));
      await engine.tick(later(4));
      engine = makeEngine();
      await engine.tick(later(5));
      expect(await findings()).toHaveLength(2);
      // A finding is not a fact: only the tasks' own change planned again.
      expect(planner.plan).toHaveBeenCalledTimes(1);
    });

    it("records it on a tick that does not call the planner", async () => {
      await holding("t1");
      finish("t1");
      await setInstance({ limitedUntil: later(60).toISOString() });
      await engine.tick(later(2));
      expect(planner.plan).not.toHaveBeenCalled();
      expect(await findings()).toHaveLength(1);
    });

    it("is not lost behind a task announced as waiting in the same tick", async () => {
      await holding("t1", "t2");
      finish("t1");
      tasks.set("t2", { id: "t2", status: "awaiting-output" });
      await engine.tick(later(2));
      expect(await findings()).toHaveLength(1);
    });

    it("still records when the artifact cannot be read", async () => {
      await holding("t1");
      runs = [{ taskId: "t1", runId: "r1", status: "done", startedAt: NOW.toISOString() }];
      getArtifact.mockRejectedValue(new Error("gone"));
      finish("t1");
      await engine.tick(later(2));
      expect((await findings()).map((e) => e.text)).toEqual(["Done: did t1"]);
    });

    it("a parked instance records none; resumed, it records it once", async () => {
      await holding("t1");
      await setInstance({ status: "parked", parkedReason: "failed" });
      finish("t1");
      await engine.tick(later(2));
      expect(await findings()).toEqual([]);
      await store.resume("g", "_", NOW.toISOString());
      await engine.tick(later(3));
      await engine.tick(later(4));
      expect(await findings()).toHaveLength(1);
    });

    it.each(["dispatched", "queued"] as const)("records none for a %s task", async (status) => {
      await holding("t1");
      tasks.set("t1", { id: "t1", status });
      await engine.tick(later(2));
      expect(await findings()).toEqual([]);
    });

    it("reads a long multi-line finding back and does not write it again", async () => {
      await holding("t1");
      runs = [{ taskId: "t1", runId: "r1", status: "done", startedAt: NOW.toISOString() }];
      getArtifact.mockResolvedValue({
        name: "summary.md",
        content: `## Summary\n\n**Decided:**\n- ${"d".repeat(2000)}\n`,
      });
      finish("t1", "done", "s".repeat(2000));
      await engine.tick(later(2));
      await setInstance({ fingerprint: "stale" });
      await engine.tick(later(3));
      const all = await findings();
      expect(all).toHaveLength(1);
      expect(all[0]?.text).toHaveLength(1000);
      expect(all[0]?.text).toContain("\nDecided: ");
    });
  });

  describe("work handlers (start-task, run-loop, pr-action)", () => {
    type Prs = {
      projectId: string;
      repo: string;
      number: number;
      bucket: string;
      headSha?: string;
      title: string;
      draft?: boolean;
      unresolvedThreads?: number;
      awaitingThreads?: number;
    }[];
    const prRow = (over: Partial<Prs[number]> = {}): Prs[number] => ({
      projectId: "web",
      repo: "o/web",
      number: 7,
      bucket: "to-review",
      headSha: "a".repeat(40),
      title: "T",
      draft: false,
      unresolvedThreads: 0,
      ...over,
    });
    let scheduled: unknown[];
    let createTask: ReturnType<typeof vi.fn>;
    let save: ReturnType<typeof vi.fn>;
    let review: ReturnType<typeof vi.fn>;
    let addressComments: ReturnType<typeof vi.fn>;
    let fixCi: ReturnType<typeof vi.fn>;
    let toggles: Record<string, boolean>;
    let prs: Prs;
    let atSeen: unknown[];

    beforeEach(() => {
      let n = 0;
      createTask = vi.fn(async () => ({
        outcome: "dispatched",
        task: { id: `t-${++n}`, title: "T" },
      }));
      save = vi.fn(async () => ({ attachmentSetId: "set_1", files: [] }));
      review = vi.fn(async () => ({ taskId: "rev-1" }));
      addressComments = vi.fn(async () => ({ taskId: "ac-1" }));
      fixCi = vi.fn(async () => ({ taskId: "ci-1" }));
      toggles = { autoReview: true, autoAddressComments: false, autoFixCi: false };
      prs = [];
      atSeen = [];
      scheduled = [];
      new GoalWorkHandlers(
        executor,
        { createTask } as never,
        {
          get: async (id: string) =>
            id === "coder" ? { id, name: "Coder" } : Promise.reject(new Error("no")),
        } as never,
        { get: async () => Promise.reject(new Error("no")) } as never,
        { current: async () => prs } as never,
        { start: review } as never,
        { start: addressComments } as never,
        { start: fixCi } as never,
        {
          automationFor: (at: unknown) => {
            atSeen.push(at);
            return toggles;
          },
        } as never,
        { get: async (id: string) => ({ id }) } as never,
        { resolveCompany: async () => ({ id: "acme" }) } as never,
        { list: async () => [] } as never,
        { list: async () => scheduled } as never,
        { save } as never,
        store,
      ).onModuleInit();
    });

    const plan = (...actions: unknown[]) =>
      planner.plan.mockResolvedValue({ plan: "", feasibility: "ok", actions });
    const acted = () => recorded("goal-acted").map((e) => e.summary);

    it("start-task is idempotent across two ticks and stamps source + goalId", async () => {
      await create();
      plan({ type: "start-task", actionId: "fix-1", text: "Fix the build", targetId: "coder" });
      await engine.tick(NOW);
      expect(createTask).toHaveBeenCalledTimes(1);
      expect(createTask.mock.calls[0]?.slice(0, 5)).toEqual([
        { text: "Fix the build", source: "goal", goalId: "g", attachmentSetId: "set_1" },
        expect.any(Number),
        null, // a `_` instance's task has explicitly no project (no text match)
        { kind: "agent", id: "coder", name: "Coder" },
        false,
      ]);
      let inst = (await state()).instances._;
      expect(inst?.taskIds).toEqual(["t-1"]);
      expect(inst?.appliedActionIds).toEqual(["fix-1"]);
      // The task ends; the planner re-plans and restates the same work.
      tasks.set("t-1", {
        id: "t-1",
        status: "dispatched",
        outcome: { status: "error", summary: "x", finishedAt: later(1).toISOString() },
      });
      await engine.tick(later(2));
      expect(planner.plan).toHaveBeenCalledTimes(2);
      expect(createTask).toHaveBeenCalledTimes(1);
      inst = (await state()).instances._;
      expect(inst?.taskIds).toEqual(["t-1"]);
      const lines = await store.timeline("g");
      expect(lines.map((l) => l.text)).toContain(
        "Skipped start-task fix-1: already applied this cycle.",
      );
    });

    it("start-task and run-loop attach the goal brief; text and title stay", async () => {
      await create({ loop: { loopId: "polish" } });
      plan(
        { type: "start-task", actionId: "a", text: "Do it", title: "Title" },
        { type: "run-loop", actionId: "b", text: "Polish it" },
      );
      await engine.tick(NOW);
      expect(createTask.mock.calls.map((c) => c[0])).toEqual([
        { text: "Do it", title: "Title", source: "goal", goalId: "g", attachmentSetId: "set_1" },
        { text: "Polish it", source: "goal", goalId: "g", attachmentSetId: "set_1" },
      ]);
      expect(save).toHaveBeenCalledTimes(2);
      const files = save.mock.calls[0]?.[0] as { originalname: string; buffer: Buffer }[];
      expect(files.map((f) => f.originalname)).toEqual(["goal-brief.md"]);
      expect(files[0]?.buffer.toString("utf8")).toContain("It is done.");
    });

    it.each(["save", "store"])(
      "a failing %s still starts the task, without a brief",
      async (at) => {
        await create();
        plan({ type: "start-task", actionId: "a", text: "Do it" });
        const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        if (at === "save") save.mockRejectedValue(new Error("disk full"));
        else vi.spyOn(store, "timeline").mockRejectedValue(new Error("unreadable"));
        await engine.tick(NOW);
        expect(createTask.mock.calls[0]?.[0]).toEqual({
          text: "Do it",
          source: "goal",
          goalId: "g",
        });
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("goal brief not attached"));
        warn.mockRestore();
      },
    );

    it("an unknown target is routed by the classifier, the task still starts in the instance's project", async () => {
      await create({ scope: { kind: "projects", projectIds: ["web"] } });
      plan({ type: "start-task", actionId: "a", text: "x", targetId: "nope" });
      await engine.tick(NOW);
      expect(createTask.mock.calls[0]?.[2]).toBe("web");
      expect(createTask.mock.calls[0]?.[3]).toBeUndefined();
    });

    it("run-loop starts the goal's loop; without a loop it is a report", async () => {
      await create({ loop: { loopId: "polish" } });
      plan({ type: "run-loop", actionId: "l1", text: "polish it" });
      await engine.tick(NOW);
      expect(createTask.mock.calls[0]?.[3]).toEqual({ kind: "loop", id: "polish", name: "polish" });
      await goals.update("g", { loop: null });
      await setInstance({ fingerprint: "stale" });
      plan({ type: "run-loop", actionId: "l2", text: "again" });
      await engine.tick(later(1));
      expect(createTask).toHaveBeenCalledTimes(1);
      expect(acted()).toContainEqual(expect.stringContaining("the goal has no loop"));
    });

    it("pr-action calls the right service with auto: true at the PR's place", async () => {
      await create({ scope: { kind: "projects", projectIds: ["web"] } });
      prs = [prRow()];
      plan({
        type: "pr-action",
        actionId: "r7",
        op: "review",
        projectId: "web",
        repo: "o/web",
        number: 7,
      });
      await engine.tick(NOW);
      expect(review).toHaveBeenCalledWith(
        { projectId: "web", repo: "o/web", number: 7, title: "T" },
        {
          auto: true,
          headSha: "a".repeat(40),
          autonomyAt: [{ companyId: "acme", projectId: "web" }],
        },
      );
      expect((await state()).instances.web?.taskIds).toEqual(["rev-1"]);
      expect(addressComments).not.toHaveBeenCalled();
    });

    it("pr-action where Autonomy does not start that op is reported as prepared, never forced", async () => {
      await create({ scope: { kind: "projects", projectIds: ["web"] } });
      prs = [prRow({ bucket: "mine", unresolvedThreads: 2, awaitingThreads: 2 })];
      plan({
        type: "pr-action",
        actionId: "c7",
        op: "address-comments",
        projectId: "web",
        repo: "o/web",
        number: 7,
      });
      await engine.tick(NOW);
      expect(addressComments).not.toHaveBeenCalled();
      expect(acted()).toContainEqual(expect.stringContaining("připraveno, čeká na tebe"));
      expect((await state()).instances.web?.taskIds).toEqual([]);
    });

    it("pr-action outside the instance's scope is refused (the planner cannot widen it)", async () => {
      await create({ scope: { kind: "projects", projectIds: ["web"] } });
      plan({
        type: "pr-action",
        actionId: "x",
        op: "review",
        projectId: "api",
        repo: "o/api",
        number: 1,
      });
      prs = [prRow({ projectId: "api", repo: "o/api", number: 1 })];
      await engine.tick(NOW);
      // A `_` instance acts only on my own PRs.
      await goals.update("g", { scope: { kind: "none" } });
      prs = [{ projectId: "api", repo: "o/api", number: 2, bucket: "to-review", title: "T" }];
      plan({
        type: "pr-action",
        actionId: "y",
        op: "review",
        projectId: "api",
        repo: "o/api",
        number: 2,
      });
      await engine.tick(later(1));
      expect(review).not.toHaveBeenCalled();
      expect(acted().filter((t) => t.includes("outside the goal's scope"))).toHaveLength(2);
    });

    it("a throwing service becomes a report, not a plan failure", async () => {
      await create({ scope: { kind: "projects", projectIds: ["web"] } });
      prs = [prRow()];
      review.mockRejectedValueOnce(new Error("review of o/web#7 is out of my teams' scope"));
      plan({
        type: "pr-action",
        actionId: "r7",
        op: "review",
        projectId: "web",
        repo: "o/web",
        number: 7,
      });
      await engine.tick(NOW);
      const inst = (await state()).instances.web;
      expect(inst?.planFailures).toBeUndefined();
      expect(inst?.fingerprint).toBeDefined();
      expect(acted()).toContainEqual(
        expect.stringContaining("Not done: pr-action — review of o/web#7"),
      );
    });

    it("a held PR action is reported once per reason, again only after it started", async () => {
      await create({ scope: { kind: "projects", projectIds: ["web"] } });
      prs = [prRow()];
      const held = (why: string) => new PrRefusedError(`held: ${why}`);
      review
        .mockRejectedValueOnce(held("cost cap"))
        .mockRejectedValueOnce(held("cost cap"))
        .mockRejectedValueOnce(held("attempts cap"))
        .mockResolvedValueOnce({ taskId: "rev-1" })
        .mockRejectedValueOnce(held("attempts cap"));
      plan(
        ...["a", "b", "c", "d", "e"].map((actionId) => ({
          type: "pr-action",
          actionId,
          op: "review",
          projectId: "web",
          repo: "o/web",
          number: 7,
        })),
      );
      await engine.tick(NOW);
      const reports = acted().filter((t) => t.includes("held:"));
      expect(reports.map((t) => t.split("held: ")[1])).toEqual([
        "cost cap",
        "attempts cap",
        "attempts cap",
      ]);
      expect((await store.timeline("g")).map((l) => l.text)).toContain(
        "Still not done: pr-action review — held: cost cap",
      );
    });

    const prAction = (op: string, actionId: string) =>
      plan({ type: "pr-action", actionId, op, projectId: "web", repo: "o/web", number: 7 });

    it("pr-action only on the PRs the toggle covers: no address-comments on a PR I review, none on an unknown PR", async () => {
      await create({ scope: { kind: "projects", projectIds: ["web"] } });
      toggles = { autoReview: true, autoAddressComments: true, autoFixCi: true };
      prs = [prRow({ bucket: "to-review", unresolvedThreads: 3 })];
      const on = (op: string, actionId: string, number = 7) => ({
        type: "pr-action",
        actionId,
        op,
        projectId: "web",
        repo: "o/web",
        number,
      });
      plan(on("address-comments", "c7"), on("fix-ci", "f7"), on("review", "r9", 9));
      await engine.tick(NOW);
      expect(addressComments).not.toHaveBeenCalled();
      expect(review).not.toHaveBeenCalled();
      expect(fixCi).not.toHaveBeenCalled();
      expect(acted()).toContainEqual(expect.stringContaining("not one Autonomy does that for"));
      expect(acted()).toContainEqual(expect.stringContaining("not in the PR inbox"));
      expect(acted()).toContainEqual(expect.stringContaining("operator's own PRs"));
    });

    it("pr-action review of a head that already has a review run is skipped", async () => {
      await create({ scope: { kind: "projects", projectIds: ["web"] } });
      prs = [prRow()];
      scheduled = [
        {
          id: "old",
          status: "dispatched",
          prReview: { repo: "o/web", number: 7, headSha: "a".repeat(40), state: "done" },
        },
      ];
      prAction("review", "r7-again");
      await engine.tick(NOW);
      expect(review).not.toHaveBeenCalled();
      expect(acted()).toContainEqual(expect.stringContaining("already done or running"));
    });

    it("pr-action address-comments and fix-ci on my own PR start with auto: true", async () => {
      await create({ scope: { kind: "projects", projectIds: ["web"] } });
      toggles = { autoReview: false, autoAddressComments: true, autoFixCi: true };
      prs = [prRow({ bucket: "mine", unresolvedThreads: 1, awaitingThreads: 1 })];
      plan(
        {
          type: "pr-action",
          actionId: "c7",
          op: "address-comments",
          projectId: "web",
          repo: "o/web",
          number: 7,
        },
        {
          type: "pr-action",
          actionId: "f7",
          op: "fix-ci",
          projectId: "web",
          repo: "o/web",
          number: 7,
        },
      );
      await engine.tick(NOW);
      const input = { projectId: "web", repo: "o/web", number: 7, title: "T" };
      expect(addressComments).toHaveBeenCalledWith(input, {
        auto: true,
        autonomyAt: [{ companyId: "acme", projectId: "web" }],
      });
      expect(fixCi).toHaveBeenCalledWith(input, { auto: true });
      expect((await state()).instances.web?.taskIds).toEqual(["ac-1", "ci-1"]);
    });
  });

  describe("verification of a planner done", () => {
    const done = () =>
      planner.plan.mockResolvedValue({
        plan: "p",
        feasibility: "ok",
        actions: [{ type: "done", summary: "hotovo" }],
      });

    it("marks done only when the verifier passes the predicate", async () => {
      await create({ predicate: "The book is published." });
      done();
      await engine.tick(NOW);
      expect(verifier.verify).toHaveBeenCalledTimes(1);
      expect(verifier.verify.mock.calls[0]?.[0]).toMatchObject({
        criteria: [{ id: "predicate", text: "The book is published." }],
      });
      expect((await state()).instances._?.status).toBe("done");
    });

    it("stamps verifiedAt when the verification passes", async () => {
      await create({ predicate: "The book is published." });
      done();
      await engine.tick(NOW);
      expect((await state()).instances._?.verifiedAt).toBe(NOW.toISOString());
    });

    it("parks the instance failed when the verifier fails, and does not re-plan", async () => {
      await create({ predicate: "The book is published." });
      tasks.set("t1", { id: "t1", status: "queued" });
      await store.write({
        goalId: "g",
        cycle: { index: 0, startedAt: NOW.toISOString() },
        instances: { _: { status: "planning", taskIds: ["t1"] } },
        decisionsThisMonth: { month: "2026-11", count: 0 },
        nudges: {},
      });
      done();
      verifier.verify.mockResolvedValue([
        { id: "predicate", passes: false, evidence: "chybí odkaz." },
      ]);
      await engine.tick(NOW);
      const inst = (await state()).instances._;
      expect(inst?.status).toBe("parked");
      expect(inst?.parkedReason).toBe("failed");
      expect(inst?.summary).toBe("Ověření selhalo: chybí odkaz. Cíl tento cyklus znovu neplánuji.");
      expect(inst?.verifiedAt).toBe(NOW.toISOString());
      expect(verifier.verify).toHaveBeenCalledTimes(1);
      const plans = planner.plan.mock.calls.length;
      tasks.set("t1", { id: "t1", status: "failed" });
      await engine.tick(new Date(NOW.getTime() + 3_600_000));
      expect(planner.plan).toHaveBeenCalledTimes(plans);
      expect(verifier.verify).toHaveBeenCalledTimes(1);
    });

    it("parks the instance failed when the verifier throws", async () => {
      await create({ predicate: "The book is published." });
      done();
      verifier.verify.mockRejectedValue(new Error("boom"));
      await engine.tick(NOW);
      const inst = (await state()).instances._;
      expect(inst?.status).toBe("parked");
      expect(inst?.parkedReason).toBe("failed");
      expect(inst?.summary).toBe("Ověření selhalo: boom. Cíl tento cyklus znovu neplánuji.");
    });

    it("says bez důkazu when the verifier fails with empty evidence", async () => {
      await create({ predicate: "The book is published." });
      done();
      verifier.verify.mockResolvedValue([{ id: "predicate", passes: false, evidence: "  " }]);
      await engine.tick(NOW);
      expect((await state()).instances._?.summary).toBe(
        "Ověření selhalo: bez důkazu. Cíl tento cyklus znovu neplánuji.",
      );
    });

    it("never verifies twice in a cycle: a resumed instance's next done parks without the verifier", async () => {
      await create({ predicate: "The book is published." });
      done();
      verifier.verify.mockResolvedValue([
        { id: "predicate", passes: false, evidence: "chybí odkaz" },
      ]);
      await engine.tick(NOW);
      await store.resume("g", "_", NOW.toISOString());
      await engine.tick(new Date(NOW.getTime() + 3_600_000));
      expect(verifier.verify).toHaveBeenCalledTimes(1);
      const inst = (await state()).instances._;
      expect(inst?.status).toBe("parked");
      expect(inst?.parkedReason).toBe("failed");
      expect(inst?.summary).toBe("Ověření selhalo: chybí odkaz. Cíl tento cyklus znovu neplánuji.");
    });

    it("never verifies twice in a cycle even after a plan without done cleared the summary", async () => {
      await create({ predicate: "The book is published." });
      done();
      verifier.verify.mockResolvedValue([
        { id: "predicate", passes: false, evidence: "chybí odkaz" },
      ]);
      await engine.tick(NOW);
      await store.resume("g", "_", NOW.toISOString());
      planner.plan.mockResolvedValueOnce({
        plan: "p",
        actions: [{ type: "wait", wakeAt: new Date(NOW.getTime() + 90 * 60_000).toISOString() }],
      });
      await engine.tick(new Date(NOW.getTime() + 3_600_000));
      expect((await state()).instances._?.status).not.toBe("parked");
      await engine.tick(new Date(NOW.getTime() + 2 * 3_600_000));
      expect(verifier.verify).toHaveBeenCalledTimes(1);
      const inst = (await state()).instances._;
      expect(inst?.status).toBe("parked");
      expect(inst?.parkedReason).toBe("failed");
      expect(inst?.summary).toMatch(/^Ověření selhalo: .*Cíl tento cyklus znovu neplánuji\.$/);
    });

    it("verifies again in the next cycle", async () => {
      await create({ predicate: "The book is published.", cadence: { every: "day", hour: 9 } });
      await store.write({
        goalId: "g",
        cycle: { index: 0, startedAt: "2026-11-26T07:00:00.000Z" },
        instances: {
          _: {
            status: "parked",
            parkedReason: "failed",
            taskIds: [],
            verifiedAt: "2026-11-26T07:30:00.000Z",
          },
        },
        decisionsThisMonth: { month: "2026-11", count: 0 },
        nudges: {},
      });
      done();
      await engine.tick(new Date("2026-11-26T08:05:00.000Z"));
      expect(verifier.verify).toHaveBeenCalledTimes(1);
      expect((await state()).instances._?.status).toBe("done");
    });

    it("trusts done when the goal has no predicate", async () => {
      await create();
      done();
      await engine.tick(NOW);
      expect(verifier.verify).not.toHaveBeenCalled();
      expect((await state()).instances._?.status).toBe("done");
    });

    describe("an unusable task summary", () => {
      const UNUSABLE =
        "Ověření selhalo: úloha nevrátila použitelné shrnutí (Dep scan). Cíl tento cyklus znovu neplánuji.";
      const finished = (id: string, summary: string, title = "Dep scan") =>
        tasks.set(id, {
          id,
          title,
          text: title,
          status: "dispatched",
          outcome: { status: "done", summary, finishedAt: NOW.toISOString() },
        });
      const seed = (taskIds: string[]) =>
        store.write({
          goalId: "g",
          cycle: { index: 0, startedAt: NOW.toISOString() },
          instances: { _: { status: "planning", taskIds } },
          decisionsThisMonth: { month: "2026-11", count: 0 },
          nudges: {},
        });

      it("fails the verification of a done: parks with the report, no verifier call", async () => {
        await create({ predicate: "The scan is reported." });
        finished("t1", "2 stages, done");
        await seed(["t1"]);
        done();
        await engine.tick(NOW);
        const inst = (await state()).instances._;
        expect(inst?.status).toBe("parked");
        expect(inst?.parkedReason).toBe("failed");
        expect(inst?.summary).toBe(UNUSABLE);
        expect(verifier.verify).not.toHaveBeenCalled();
      });

      it("parks a re-plan when every task since the last plan finished unusable", async () => {
        await create({ predicate: "The scan is reported." });
        finished("t1", "");
        await seed(["goal-planner_1", "t1"]);
        await engine.tick(NOW);
        const inst = (await state()).instances._;
        expect(inst?.status).toBe("parked");
        expect(inst?.parkedReason).toBe("failed");
        expect(inst?.summary).toBe(UNUSABLE);
        expect(planner.plan).toHaveBeenCalledTimes(1);
        finished("t1", "2 stages, done");
        await engine.tick(new Date(NOW.getTime() + 3_600_000));
        expect(planner.plan).toHaveBeenCalledTimes(1);
        expect(verifier.verify).not.toHaveBeenCalled();
      });

      it("keeps re-planning when a task since the last plan reported something usable", async () => {
        await create({ predicate: "The scan is reported." });
        finished("t1", "2 stages, done");
        finished("t2", "Scan done: 3 outdated packages, PR https://x/pr/12 opened.", "Other");
        await seed(["goal-planner_1", "t1", "t2"]);
        await engine.tick(NOW);
        expect((await state()).instances._?.status).not.toBe("parked");
      });

      it("lets a done through to the verifier when a task since the last plan is usable", async () => {
        await create({ predicate: "The scan is reported." });
        finished("t1", "2 stages, done");
        finished("t2", "Triáž CI shoptet/cms4#49244: flaky", "Other");
        await seed(["goal-planner_1", "t1", "t2"]);
        done();
        await engine.tick(NOW);
        expect(verifier.verify).toHaveBeenCalledTimes(1);
        expect((await state()).instances._?.status).toBe("done");
      });

      it("ignores unusable tasks the last plan already saw", async () => {
        await create({ predicate: "The scan is reported." });
        finished("t1", "2 stages, done");
        await seed(["t1", "goal-planner_2"]);
        await engine.tick(NOW);
        expect((await state()).instances._?.status).not.toBe("parked");
      });

      it("leaves a goal without a predicate alone", async () => {
        await create();
        finished("t1", "2 stages, done");
        await seed(["goal-planner_1", "t1"]);
        done();
        await engine.tick(NOW);
        expect((await state()).instances._?.status).toBe("done");
      });
    });
  });
  describe("director entry points (zibby-run tools)", () => {
    const start = async (over: Partial<CreateGoalInput> = {}) => {
      await create({ ceiling: "tier2", ...over });
      await engine.tick(NOW);
    };

    it("applyDirectorAction runs the action through the executor and stores the instance", async () => {
      await start();
      executor.register("start-task", async (a, ctx) => {
        await ctx.recordTask("t-new", a.actionId);
        ctx.timeline("note", "task started");
      });
      const result = await engine.applyDirectorAction("g", "_", {
        type: "start-task",
        actionId: "dir-1-1",
        text: "go",
      });
      expect(result).toEqual({ applied: true, text: "task started" });
      const inst = (await state()).instances._;
      expect(inst?.taskIds).toContain("t-new");
      expect(inst?.appliedActionIds).toContain("dir-1-1");
      // The same id again is idempotent: skipped, reported as not applied.
      const again = await engine.applyDirectorAction("g", "_", {
        type: "start-task",
        actionId: "dir-1-1",
        text: "go",
      });
      expect(again.applied).toBe(false);
      expect(again.text).toContain("already applied");
    });

    it("applyDirectorAction reports what the executor refused (ceiling)", async () => {
      await start({ ceiling: "tier1" });
      const handler = vi.fn();
      executor.register("start-task", handler);
      const result = await engine.applyDirectorAction("g", "_", {
        type: "start-task",
        actionId: "dir-1-1",
        text: "go",
      });
      expect(result.applied).toBe(false);
      expect(result.text).toContain("does not allow it");
      expect(handler).not.toHaveBeenCalled();
    });

    it("applyDirectorAction refuses up front when held, paused, parked or unknown", async () => {
      await start();
      const note = { type: "note", text: "x" } as const;
      startLevel = async () => "manual";
      expect((await engine.applyDirectorAction("g", "_", note)).text).toContain("Manual");
      startLevel = async () => "auto";
      paused = true;
      expect((await engine.applyDirectorAction("g", "_", note)).text).toContain("paused");
      paused = false;
      expect((await engine.applyDirectorAction("g", "other", note)).applied).toBe(false);
      expect((await engine.applyDirectorAction("nope", "_", note)).applied).toBe(false);
      await setInstance({ status: "parked" });
      expect((await engine.applyDirectorAction("g", "_", note)).text).toContain("parked");
    });

    it("markDirectorDone finishes the instance once, with timeline and activity", async () => {
      await start();
      expect(await engine.markDirectorDone("g", "_", "All 2 criteria verified.")).toBe(true);
      const inst = (await state()).instances._;
      expect(inst).toMatchObject({ status: "done", summary: "All 2 criteria verified." });
      expect(recorded("goal-done")).toHaveLength(1);
      expect((await store.timeline("g")).some((e) => e.kind === "done")).toBe(true);
      expect(await engine.markDirectorDone("g", "_", "again")).toBe(false);
      expect(await engine.markDirectorDone("nope", "_", "x")).toBe(false);
    });

    it("directorState gives goal, instance and the budget left", async () => {
      await start({ budget: { maxRunsPerCycle: 4 } });
      const st = await engine.directorState("g", "_");
      expect(st?.goal.id).toBe("g");
      expect(st?.budgetLeft.runs).toBe(4 - (st?.instance.taskIds.length ?? 0));
      expect(await engine.directorState("g", "x")).toBeNull();
    });
  });
});
