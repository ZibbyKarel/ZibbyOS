import type { GoalInstance, ScheduledTask } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import {
  type GoalTaskFact,
  TaskFactsSource,
  goalFingerprint,
  isTaskInFlight,
  isUsableSummary,
} from "./goal-facts";

const NOW = new Date("2026-11-26T10:00:00.000Z");
const FINISHED = "2026-11-26T09:00:00.000Z";

function source(tasks: Record<string, Partial<ScheduledTask>>, runs: unknown[] = []) {
  const store = {
    get: async (id: string) => {
      const t = tasks[id];
      if (!t) throw new Error("not found");
      return t;
    },
  };
  return new TaskFactsSource(store as never, { listTaskRuns: async () => runs } as never);
}

async function collect(
  src: TaskFactsSource,
  instance: Partial<GoalInstance>,
): Promise<GoalTaskFact[]> {
  const out = await src.collect({
    goal: {} as never,
    instanceKey: "_",
    instance: { status: "planning", taskIds: [], ...instance },
    now: NOW,
  });
  return out.tasks;
}

describe("TaskFactsSource task states", () => {
  it("tells queued, running, waiting-on-operator, failed and done apart", async () => {
    const src = source({
      q: { id: "q", status: "queued" },
      r: { id: "r", status: "dispatched" },
      w: { id: "w", status: "awaiting-output" },
      f: {
        id: "f",
        status: "dispatched",
        outcome: { status: "error", summary: "boom", finishedAt: FINISHED },
      },
      c: { id: "c", status: "cancelled" },
      d: {
        id: "d",
        status: "dispatched",
        outcome: { status: "done", summary: "published: https://x/1", finishedAt: FINISHED },
      },
    });
    const tasks = await collect(src, { taskIds: ["q", "r", "w", "f", "c", "d", "gone"] });
    expect(Object.fromEntries(tasks.map((t) => [t.id, t.state]))).toEqual({
      q: "queued",
      r: "running",
      w: "waiting-operator",
      f: "failed",
      c: "failed",
      d: "done",
      gone: "failed",
    });
  });

  it("carries the finished task's outcome summary (truncated) for a done task", async () => {
    const long = "x".repeat(2500);
    const src = source({
      d: {
        id: "d",
        status: "dispatched",
        outcome: { status: "done", summary: long, finishedAt: FINISHED },
      },
    });
    const [t] = await collect(src, { taskIds: ["d"] });
    expect(t?.summary).toHaveLength(2000);
  });

  it("cuts an error at 800 and names the finished run", async () => {
    const src = source(
      {
        e: {
          id: "e",
          status: "dispatched",
          outcome: { status: "error", summary: "y".repeat(1000), finishedAt: FINISHED },
        },
      },
      [{ runId: "run-e", taskId: "e", status: "error", startedAt: "2026-11-26T09:00:00.000Z" }],
    );
    const [t] = await collect(src, { taskIds: ["e"] });
    expect(t?.error).toHaveLength(800);
    expect(t?.runId).toBe("run-e");
  });

  it("a parked run makes its task wait on the operator, with the run's reason", async () => {
    const src = source({ p: { id: "p", status: "dispatched" } }, [
      {
        runId: "run-1",
        taskId: "p",
        status: "parked",
        startedAt: "2026-11-26T09:00:00Z",
        parked: { phaseId: "build", attempts: 3, failureFile: "/f", note: "tests keep failing" },
      },
    ]);
    const [t] = await collect(src, { taskIds: ["p"] });
    expect(t).toMatchObject({ state: "waiting-operator" });
    expect(t?.reason).toContain("tests keep failing");
  });

  it("an interrupted run ends its dispatched task as failed instead of running forever", async () => {
    const src = source({ i: { id: "i", status: "dispatched" } }, [
      { runId: "run-i", taskId: "i", status: "interrupted", startedAt: "2026-11-27T07:00:00Z" },
    ]);
    const [t] = await collect(src, { taskIds: ["i"] });
    expect(t).toMatchObject({ state: "failed", error: "run interrupted" });
    expect(isTaskInFlight(t as GoalTaskFact)).toBe(false);
  });

  it("a run waiting for approval waits on the operator; a limit-paused run is still running", async () => {
    const src = source(
      { a: { id: "a", status: "dispatched" }, l: { id: "l", status: "dispatched" } },
      [
        {
          runId: "r1",
          taskId: "a",
          status: "awaiting-approval",
          startedAt: "2026-11-26T09:00:00Z",
        },
        { runId: "r2", taskId: "l", status: "paused-limit", startedAt: "2026-11-26T09:00:00Z" },
      ],
    );
    const tasks = await collect(src, { taskIds: ["a", "l"] });
    expect(tasks.map((t) => t.state)).toEqual(["waiting-operator", "running"]);
  });

  it("a run lookup failure degrades to running, never throws", async () => {
    const src = new TaskFactsSource(
      { get: async () => ({ id: "x", status: "dispatched" }) } as never,
      {
        listTaskRuns: async () => {
          throw new Error("disk");
        },
      } as never,
    );
    const [t] = await collect(src, { taskIds: ["x"] });
    expect(t?.state).toBe("running");
  });

  it("lists a carried task only while it is live, marked carried with its step", async () => {
    const src = source({
      live: { id: "live", status: "queued" },
      ended: {
        id: "ended",
        status: "dispatched",
        outcome: { status: "done", summary: "ok", finishedAt: FINISHED },
      },
    });
    const tasks = await collect(src, {
      carriedTasks: [
        { taskId: "live", stepId: "book-1" },
        { taskId: "ended", stepId: "book-2" },
        { taskId: "gone" },
      ],
    });
    expect(tasks).toEqual([
      expect.objectContaining({ id: "live", state: "queued", carried: true, stepId: "book-1" }),
    ]);
  });
});

describe("isUsableSummary", () => {
  it("rejects a missing, empty or placeholder summary", () => {
    expect(isUsableSummary(undefined)).toBe(false);
    expect(isUsableSummary("")).toBe(false);
    expect(isUsableSummary("   ")).toBe(false);
    expect(isUsableSummary("2 stages, done")).toBe(false);
    expect(isUsableSummary(" 1 stage, failed ")).toBe(false);
    expect(isUsableSummary("3 stages, parked")).toBe(false);
    expect(isUsableSummary("4 iterations, done")).toBe(false);
    expect(isUsableSummary("1 iteration, stopped (max reached)")).toBe(false);
    expect(isUsableSummary("─── done in 2m 14s")).toBe(false);
  });

  it("accepts a real summary, however short", () => {
    expect(isUsableSummary("Triáž CI shoptet/cms4#49244: flaky")).toBe(true);
    expect(isUsableSummary("ok")).toBe(true);
    const real =
      "Dependency scan finished: 3 outdated packages, PR opened at https://x/pr/12 for review.";
    expect(real.length).toBeGreaterThanOrEqual(80);
    expect(isUsableSummary(real)).toBe(true);
  });

  it("marks only a done task with an unusable summary, naming it by title or text", async () => {
    const real = "Published the book, listing live at https://shop.example/kniha-1 today.";
    const src = source({
      a: {
        id: "a",
        title: "Dep scan",
        text: "Scan the deps",
        status: "dispatched",
        outcome: { status: "done", summary: "2 stages, done", finishedAt: FINISHED },
      },
      b: {
        id: "b",
        title: "",
        text: "Scan the deps again",
        status: "dispatched",
        outcome: { status: "done", summary: "", finishedAt: FINISHED },
      },
      c: {
        id: "c",
        status: "dispatched",
        outcome: { status: "done", summary: real, finishedAt: FINISHED },
      },
      e: {
        id: "e",
        status: "dispatched",
        outcome: { status: "error", summary: "boom", finishedAt: FINISHED },
      },
    });
    const byId = Object.fromEntries(
      (await collect(src, { taskIds: ["a", "b", "c", "e"] })).map((t) => [t.id, t]),
    );
    expect(byId.a).toMatchObject({ summaryUsable: false, title: "Dep scan" });
    expect(byId.b).toMatchObject({ summaryUsable: false, title: "Scan the deps again" });
    expect(byId.c?.summaryUsable).toBeUndefined();
    expect(byId.c?.title).toBeUndefined();
    expect(byId.e?.summaryUsable).toBeUndefined();
  });
});

describe("goalFingerprint", () => {
  const facts = (status: string, state: string) => ({
    tasks: { tasks: [{ id: "t", status, state, outcome: null }], wakeAt: null },
  });
  it("does not change when a task only moves from queued to running", () => {
    expect(goalFingerprint(facts("queued", "queued"))).toBe(
      goalFingerprint(facts("dispatched", "running")),
    );
  });
  it("changes when a task starts waiting on the operator", () => {
    expect(goalFingerprint(facts("dispatched", "running"))).not.toBe(
      goalFingerprint(facts("dispatched", "waiting-operator")),
    );
  });
});
