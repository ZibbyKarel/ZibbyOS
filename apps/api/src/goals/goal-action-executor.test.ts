import type { Goal, GoalInstance } from "@zibby/contracts";
import { describe, expect, it, vi } from "vitest";
import { GoalActionContext, GoalActionExecutor } from "./goal-action-executor";

const goal: Goal = {
  id: "g",
  name: "Goal",
  outcome: "Done",
  scope: { kind: "none" },
  ceiling: "tier3",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const now = new Date("2026-12-10T12:00:00.000Z");

function run(g: Goal) {
  const executor = new GoalActionExecutor();
  const started = vi.fn();
  executor.register("start-task", () => started());
  const instance: GoalInstance = { status: "planning", taskIds: [] };
  const ctx = new GoalActionContext(g, "_", instance, {}, now);
  ctx.autonomy = "auto";
  return { executor, ctx, started };
}

const startTask = { type: "start-task", actionId: "a1", text: "do it" } as const;
const texts = (ctx: GoalActionContext) =>
  ctx.effects.flatMap((e) => (e.type === "timeline" ? [e.text] : []));

describe("GoalActionExecutor mandate", () => {
  it("absent verbs: a start-task the ceiling allows runs", async () => {
    const { executor, ctx, started } = run(goal);
    await executor.execute([startTask], ctx);
    expect(started).toHaveBeenCalledTimes(1);
  });

  it("a kind outside the mandate's verbs is refused like a ceiling refusal", async () => {
    const { executor, ctx, started } = run({ ...goal, verbs: ["message"] });
    await executor.execute([startTask, { type: "note", text: "bookkeeping" }], ctx);
    expect(started).not.toHaveBeenCalled();
    expect(texts(ctx)).toEqual([
      "Not done: start-task — the goal's mandate allows only message.",
      "bookkeeping",
    ]);
  });

  it("an expired mandate starts nothing; bookkeeping still runs", async () => {
    const { executor, ctx, started } = run({ ...goal, expiresAt: "2026-12-10T11:00:00.000Z" });
    await executor.execute([startTask, { type: "note", text: "bookkeeping" }], ctx);
    expect(started).not.toHaveBeenCalled();
    expect(texts(ctx)[0]).toBe(
      "Not done: start-task — the goal's mandate expired at 2026-12-10T11:00:00.000Z.",
    );
    expect(texts(ctx)[1]).toBe("bookkeeping");
  });

  it("an unparseable expiresAt counts as expired (fail closed)", async () => {
    const { executor, ctx, started } = run({ ...goal, expiresAt: "garbage" });
    await executor.execute([startTask], ctx);
    expect(started).not.toHaveBeenCalled();
  });
});
