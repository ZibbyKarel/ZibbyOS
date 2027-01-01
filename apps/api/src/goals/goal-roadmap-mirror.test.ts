import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  type Goal,
  type GoalInstance,
  type GoalStep,
  ROADMAP_ITEM_ID_REGEX,
  type RoadmapItem,
  RoadmapItemSchema,
} from "@zibby/contracts";
import { describe, expect, it, vi } from "vitest";
import { RoadmapStore } from "../roadmap/roadmap.store";
import { GoalRoadmapMirrorService, goalStepItemId, mirrorGoalSteps } from "./goal-roadmap-mirror";

const NOW = "2027-01-01T10:00:00.000Z";
const LATER = "2027-01-01T11:00:00.000Z";
const goal = { id: "g1", name: "Ship it" };
const step = (id: string, over: Partial<GoalStep> = {}): GoalStep => ({
  id,
  title: `Step ${id}`,
  status: "pending",
  ...over,
});

const mirror = (steps: GoalStep[], existing: RoadmapItem[] = [], now = NOW) =>
  mirrorGoalSteps({ goal, projectId: "acme", steps, existing, now });

/** Apply the returned writes over the existing items. */
const apply = (existing: RoadmapItem[], writes: RoadmapItem[]) => [
  ...existing.filter((i) => !writes.some((w) => w.id === i.id)),
  ...writes,
];
const byId = (items: RoadmapItem[], id: string) => items.find((i) => i.id === id)!;

describe("mirrorGoalSteps", () => {
  it("creates one epic and one task per step with goalId, parentId and mapped dependsOn", () => {
    const items = mirror([step("a", { status: "done" }), step("b", { dependsOn: ["a"] })]);
    expect(items).toHaveLength(3);
    for (const item of items) {
      expect(() => RoadmapItemSchema.parse(item)).not.toThrow();
      expect(item).toMatchObject({ goalId: "g1", source: { kind: "manual" } });
    }
    expect(byId(items, "goal-g1")).toMatchObject({ level: "epic", name: "Ship it" });
    expect(byId(items, "goal-g1-b")).toMatchObject({
      parentId: "goal-g1",
      dependsOn: ["goal-g1-a"],
      lifecycle: "todo",
    });
  });

  it.each([
    ["pending", "todo"],
    ["blocked", "todo"],
    ["running", "running"],
    ["done", "done"],
    ["failed", "failed"],
    ["skipped", "archived"],
  ] as const)("maps status %s to %s", (status, lifecycle) => {
    const item = byId(mirror([step("a", { status })]), "goal-g1-a");
    expect(item.lifecycle).toBe(lifecycle);
    expect(item.resolution).toBe(status === "skipped" ? "wont-do" : undefined);
  });

  it("records the step's task as a run and updates its outcome", () => {
    const first = mirror([step("a", { status: "running", taskId: "t1" })]);
    expect(byId(first, "goal-g1-a").runs).toEqual([
      { taskId: "t1", startedAt: NOW, outcome: "running" },
    ]);
    const second = mirror([step("a", { status: "done", taskId: "t1" })], first, LATER);
    expect(byId(second, "goal-g1-a").runs).toEqual([
      { taskId: "t1", startedAt: NOW, finishedAt: LATER, outcome: "done" },
    ]);
  });

  it("archives an item whose step left the plan, but leaves a finished one done", () => {
    const first = mirror([step("x"), step("y", { status: "done" })]);
    const second = mirror([], first, LATER);
    expect(second).toEqual([
      expect.objectContaining({ id: "goal-g1-x", lifecycle: "archived", resolution: "wont-do" }),
    ]);
  });

  it("derives a valid stable id from any step id", () => {
    const id = goalStepItemId("g1", "krok 1/á");
    expect(id).toMatch(ROADMAP_ITEM_ID_REGEX);
    expect(goalStepItemId("g1", "krok 1/á")).toBe(id);
    expect(goalStepItemId("g1", "krok-1-a")).not.toBe(id);
    const long = goalStepItemId("g".repeat(128), "s".repeat(64));
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long).toMatch(ROADMAP_ITEM_ID_REGEX);
  });

  it("returns nothing when nothing changed", () => {
    const steps = [step("a", { status: "running", taskId: "t1", note: "n" })];
    const first = mirror(steps);
    expect(mirror(steps, first, LATER)).toEqual([]);
    const renamed = mirror([{ ...steps[0]!, title: "Other" }], first, LATER);
    expect(apply(first, renamed)).toHaveLength(2);
    expect(renamed.map((i) => i.name)).toEqual(["Other"]);
  });

  it("drops dependsOn on unknown step ids", () => {
    const items = mirror([step("a", { dependsOn: ["ghost"] })]);
    expect(byId(items, "goal-g1-a").dependsOn).toEqual([]);
  });
});

describe("GoalRoadmapMirrorService", () => {
  const warn = vi.fn();
  const logger = { child: () => ({ warn, info: vi.fn(), debug: vi.fn() }) } as never;
  const instance = { status: "acting", taskIds: [], steps: [step("a")] } as GoalInstance;

  it("writes new items and updates them on the next sync", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "goal-mirror-"));
    const store = new RoadmapStore(dir);
    const service = new GoalRoadmapMirrorService(store, logger);
    await service.sync(goal as Goal, "acme", instance);
    await service.sync(goal as Goal, "acme", {
      ...instance,
      steps: [step("a", { status: "done" })],
    });
    expect((await store.get("acme", "goal-g1-a")).lifecycle).toBe("done");
    expect(await store.list("acme")).toHaveLength(2);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("skips the _ instance and an instance without steps", async () => {
    const list = vi.fn();
    const service = new GoalRoadmapMirrorService({ list } as never, logger);
    await service.sync(goal as Goal, "_", instance);
    await service.sync(goal as Goal, "acme", { status: "planning", taskIds: [] });
    await service.sync(goal as Goal, "acme", undefined);
    expect(list).not.toHaveBeenCalled();
  });

  it("swallows a store error", async () => {
    const service = new GoalRoadmapMirrorService(
      { list: vi.fn().mockRejectedValue(new Error("disk")) } as never,
      logger,
    );
    await expect(service.sync(goal as Goal, "acme", instance)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });
});
