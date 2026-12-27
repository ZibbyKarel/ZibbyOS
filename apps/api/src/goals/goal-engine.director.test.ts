import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CreateGoalInput } from "@zibby/contracts";
import { Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityEventsService } from "../activity/activity-events.service";
import { BudgetLedgerStore } from "../budget/ledger.store";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import { GoalActionExecutor } from "./goal-action-executor";
import type { DirectorTurnContext, DirectorTurnOutcome } from "./goal-director.port";
import { GoalEngineService, MAX_PLAN_FAILURES } from "./goal-engine.service";
import { GoalFactsService, TaskFactsSource } from "./goal-facts";
import { PlannerLimitError } from "./goal-planner";
import { GoalStateStore } from "./goal-state.store";
import { GoalsStorageService } from "./goals.storage.service";

vi.mock("../shared/instance-role", () => ({ isPrimaryInstance: () => true }));

const fakeLogger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};
const NOW = new Date("2026-11-26T10:00:00.000Z");
const iso = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();
const START = NOW.toISOString();

describe("GoalEngineService with engine: director", () => {
  let dir: string;
  let goals: GoalsStorageService;
  let store: GoalStateStore;
  let planner: { plan: ReturnType<typeof vi.fn> };
  let director: { runTurn: ReturnType<typeof vi.fn>; resetCycle: ReturnType<typeof vi.fn> };
  let activity: { record: ReturnType<typeof vi.fn> };
  let engine: GoalEngineService;
  let finished: Map<string, unknown>;

  const outcome = (over: Partial<DirectorTurnOutcome> = {}): DirectorTurnOutcome => ({
    summary: "did x",
    progress: true,
    fallbackWakeAt: iso(15),
    ...over,
  });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "goal-engine-director-"));
    goals = new GoalsStorageService(dir);
    store = new GoalStateStore(dir);
    finished = new Map();
    planner = { plan: vi.fn(async () => ({ plan: "", feasibility: "ok", actions: [] })) };
    director = {
      runTurn: vi.fn(async () => outcome()),
      resetCycle: vi.fn(async () => undefined),
    };
    activity = { record: vi.fn(async () => undefined) };
    const autonomy = { isPaused: () => false };
    engine = new GoalEngineService(
      goals,
      store,
      { list: async () => [] } as never,
      new GoalFactsService([
        new TaskFactsSource({
          get: async (id: string) => {
            const task = finished.get(id);
            if (!task) throw new Error("not found");
            return task;
          },
        } as never),
      ]),
      planner as never,
      new GoalActionExecutor(autonomy as never),
      new BudgetLedgerStore(path.join(dir, "ledger")),
      activity as never,
      new ActivityEventsService(),
      { settled: () => new Subject() } as never,
      fakeSystemConfigStore(),
      { register: vi.fn() } as never,
      fakeLogger as never,
      {
        goalStartLevel: async () => "auto",
        communicationLevel: async () => "manual",
        rejectStale: async () => undefined,
      } as never,
      undefined,
      autonomy as never,
      undefined,
      undefined,
      director as never,
    );
  });
  afterEach(async () => {
    engine.onModuleDestroy();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const create = (over: Partial<CreateGoalInput> = {}) =>
    goals.create({
      id: "g",
      name: "Goal",
      outcome: "It is done.",
      scope: { kind: "none" },
      enabled: true,
      engine: "director",
      ...over,
    });
  const inst = async () => (await store.read("g", START)).instances._;
  const patchInstance = (fn: (i: NonNullable<Awaited<ReturnType<typeof inst>>>) => void) =>
    store.update("g", START, (s) => {
      const i = s.instances._;
      if (i) fn(i);
    });

  it("records a finished task's finding for a director goal", async () => {
    await create();
    await engine.tick(NOW);
    finished.set("t1", {
      id: "t1",
      status: "dispatched",
      outcome: { status: "done", summary: "built", finishedAt: START },
    });
    await patchInstance((i) => {
      i.taskIds = ["t1"];
    });
    await engine.tick(new Date(NOW.getTime() + 60_000));
    const lines = await store.timeline("g", { kind: "finding" });
    expect(lines.map((l) => l.text)).toEqual(["Done: built"]);
  });

  it("runs a director turn instead of the planner and stores the wake the director asked for", async () => {
    await create();
    director.runTurn.mockResolvedValue(outcome({ nextWakeAt: iso(60) }));
    await engine.tick(NOW);
    expect(planner.plan).not.toHaveBeenCalled();
    expect(director.runTurn).toHaveBeenCalledTimes(1);
    const [goal, key, project, ctx] = director.runTurn.mock.calls[0] as [
      { id: string },
      string,
      string,
      DirectorTurnContext,
    ];
    expect([goal.id, key, project]).toEqual(["g", "_", ""]);
    expect(ctx.autonomy).toBe("auto");
    const i = await inst();
    expect(i?.status).toBe("waiting");
    expect(i?.wakeAt).toBe(iso(60));
    expect(i?.fingerprint).toBeDefined();
    // Nothing changed and the wake is not due: no second turn.
    await engine.tick(new Date(NOW.getTime() + 60_000));
    expect(director.runTurn).toHaveBeenCalledTimes(1);
    // Due: the next turn runs.
    await engine.tick(new Date(NOW.getTime() + 61 * 60_000));
    expect(director.runTurn).toHaveBeenCalledTimes(2);
  });

  it("keeps a fallback wake so a director that named none still ticks (stall turns need it)", async () => {
    await create();
    await engine.tick(NOW);
    expect((await inst())?.wakeAt).toBe(iso(15));
  });

  it("a goal without engine runs the planner and never the director", async () => {
    await create({ engine: undefined });
    await engine.tick(NOW);
    expect(planner.plan).toHaveBeenCalledTimes(1);
    expect(director.runTurn).not.toHaveBeenCalled();
  });

  it("a tool action applied mid-turn survives the tick's write-back", async () => {
    await create();
    director.runTurn.mockImplementation(async () => {
      // What goal_act / the executor do while the turn runs.
      await patchInstance((i) => {
        i.taskIds.push("t-mid");
        i.appliedActionIds = ["dir-1-1"];
        i.waitingOn = [{ kind: "task", ref: "t-mid" }];
        i.summary = "mid-turn";
      });
      return outcome();
    });
    await engine.tick(NOW);
    const i = await inst();
    expect(i?.taskIds).toContain("t-mid");
    expect(i?.appliedActionIds).toEqual(["dir-1-1"]);
    expect(i?.waitingOn).toEqual([{ kind: "task", ref: "t-mid" }]);
    expect(i?.status).toBe("waiting");
  });

  it("an instance marked done mid-turn stays done", async () => {
    await create();
    director.runTurn.mockImplementation(async () => {
      await engine.markDirectorDone("g", "_", "All criteria verified.");
      return outcome();
    });
    await engine.tick(NOW);
    const i = await inst();
    expect(i?.status).toBe("done");
    expect(i?.summary).toBe("All criteria verified.");
  });

  it("an operator wake mid-turn is not overwritten by the tick's fingerprint", async () => {
    await create();
    director.runTurn.mockImplementation(async () => {
      await engine.wakeDirector("g", "_");
      return outcome();
    });
    await engine.tick(NOW);
    expect((await inst())?.fingerprint).toBeUndefined();
    await engine.tick(new Date(NOW.getTime() + 60_000));
    expect(director.runTurn).toHaveBeenCalledTimes(2);
  });

  it("parks the instance with the director's reason and text", async () => {
    await create();
    director.runTurn.mockResolvedValue(
      outcome({ park: { reason: "needs-operator", text: "Which account?" } }),
    );
    await engine.tick(NOW);
    const i = await inst();
    expect(i?.status).toBe("parked");
    expect(i?.parkedReason).toBe("needs-operator");
    expect(i?.summary).toBe("Which account?");
    expect(i?.wakeAt).toBeUndefined();
    const timeline = await store.timeline("g");
    expect(timeline.some((e) => e.kind === "parked" && e.text === "Which account?")).toBe(true);
    expect(activity.record.mock.calls.some(([e]) => e.kind === "goal-parked")).toBe(true);
  });

  it("a failing turn counts like a planner failure: retry, then park failed", async () => {
    await create();
    director.runTurn.mockRejectedValue(new Error("claude is not available"));
    await engine.tick(NOW);
    let i = await inst();
    expect(i?.planFailures).toBe(1);
    expect(i?.fingerprint).toBeUndefined();
    for (let n = 2; n <= MAX_PLAN_FAILURES; n++) await engine.tick(new Date(iso(n)));
    i = await inst();
    expect(i?.status).toBe("parked");
    expect(i?.parkedReason).toBe("failed");
    expect(director.runTurn).toHaveBeenCalledTimes(MAX_PLAN_FAILURES);
  });

  it("a usage limit waits until the reset without counting a failure", async () => {
    await create();
    const resumeAt = NOW.getTime() + 3_600_000;
    director.runTurn.mockRejectedValue(new PlannerLimitError("r", resumeAt));
    await engine.tick(NOW);
    const i = await inst();
    expect(i?.limitedUntil).toBe(new Date(resumeAt).toISOString());
    expect(i?.planFailures).toBeUndefined();
    await engine.tick(new Date(iso(10)));
    expect(director.runTurn).toHaveBeenCalledTimes(1);
  });

  it("reports a question the director has for the operator", async () => {
    await create();
    director.runTurn.mockResolvedValue(outcome({ question: "Use staging?" }));
    await engine.tick(NOW);
    const timeline = await store.timeline("g");
    expect(timeline.some((e) => e.kind === "report" && e.text.includes("Use staging?"))).toBe(true);
  });
});
