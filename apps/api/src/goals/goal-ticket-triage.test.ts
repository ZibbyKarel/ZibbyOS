import type {
  AutomationLevel,
  Goal,
  GoalAction,
  GoalInstance,
  RoadmapItem,
} from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GoalActionContext, GoalActionExecutor } from "./goal-action-executor";
import type { GoalFactsContext } from "./goal-facts";
import { GoalTicketTriage, TicketFactsSource } from "./goal-ticket-triage";

const NOW = "2026-12-10T12:00:00.000Z";
const GOAL: Goal = {
  id: "g",
  name: "Goal",
  outcome: "Done",
  scope: { kind: "projects", projectIds: ["web"] },
  ceiling: "tier2",
  enabled: true,
  createdAt: NOW,
  updatedAt: NOW,
};

const ticket = (id: string, over: Partial<RoadmapItem> = {}): RoadmapItem => ({
  id,
  projectId: "web",
  level: "task",
  name: `Ticket ${id}`,
  description: "Something is broken.",
  source: { kind: "manual" },
  attachments: [],
  dependsOn: [],
  dependsOnFromSource: [],
  lifecycle: "triage",
  discoveredFrom: { runId: "run-1", taskId: "task-1" },
  runs: [],
  syncNotes: [],
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

describe("GoalTicketTriage", () => {
  const accept = vi.fn();
  const close = vi.fn();
  let paused = false;

  beforeEach(() => {
    accept.mockReset().mockResolvedValue({});
    close.mockReset().mockResolvedValue({});
    paused = false;
  });

  const run = async (
    decision: "accept" | "reject",
    over: {
      goal?: Partial<Goal>;
      key?: string;
      autonomy?: AutomationLevel;
      reportOnly?: boolean;
    } = {},
  ) => {
    const executor = new GoalActionExecutor();
    new GoalTicketTriage(
      executor,
      { accept, close } as never,
      { isPaused: () => paused } as never,
    ).onModuleInit();
    const instance: GoalInstance = { status: "planning", taskIds: [] };
    const ctx = new GoalActionContext(
      { ...GOAL, ...over.goal },
      over.key ?? "web",
      instance,
      {},
      new Date(NOW),
    );
    ctx.autonomy = over.autonomy ?? "semi";
    ctx.reportOnly = over.reportOnly ?? false;
    const action: GoalAction = {
      type: "triage-ticket",
      itemId: "roadmap_1",
      decision,
      reason: "Serves the goal",
    };
    await executor.execute([action], ctx);
    return ctx.effects.flatMap((e) => (e.type === "timeline" ? [`${e.kind}: ${e.text}`] : []));
  };

  it.each(["semi", "auto"] as const)("accepts and rejects at %s", async (autonomy) => {
    expect(await run("accept", { autonomy })).toEqual([
      "note: Ticket roadmap_1 accepted: Serves the goal",
    ]);
    expect(accept).toHaveBeenCalledWith("web", "roadmap_1");
    expect(close).not.toHaveBeenCalled();

    expect(await run("reject", { autonomy })).toEqual([
      "note: Ticket roadmap_1 rejected: Serves the goal",
    ]);
    // `triage` pins what may be closed: a ticket the operator accepted meanwhile is not.
    expect(close).toHaveBeenCalledWith("web", "roadmap_1", { resolution: "wont-do" }, "triage");
  });

  it.each([
    ["autonomy manual", { autonomy: "manual" }],
    ["a report-only pass", { reportOnly: true }],
    ["ceiling tier1", { goal: { ceiling: "tier1" } }],
    ["verbs without the action", { goal: { verbs: ["start-task"] } }],
    ["an expired mandate", { goal: { expiresAt: "2026-12-01T00:00:00.000Z" } }],
    ["an instance without a project", { key: "_" }],
  ] as const)("only reports with %s", async (_label, over) => {
    for (const decision of ["accept", "reject"] as const) {
      const lines = await run(decision, over as Parameters<typeof run>[1]);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^report: Not (done|started)/);
    }
    expect(accept).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("only reports while Autonomy is paused", async () => {
    paused = true;
    expect((await run("accept"))[0]).toMatch(/^report: Not done.*paused/);
    expect(accept).not.toHaveBeenCalled();
  });

  it("reports what the gate refuses: another project's item, or one not in triage", async () => {
    accept.mockRejectedValue(new Error("not found"));
    close.mockRejectedValue(new Error('lifecycle "todo"'));
    expect(await run("accept")).toEqual(["report: Not done: triage-ticket — not found"]);
    expect(await run("reject")).toEqual(['report: Not done: triage-ticket — lifecycle "todo"']);
  });
});

describe("TicketFactsSource", () => {
  const list = vi.fn<(projectId: string) => Promise<RoadmapItem[]>>();
  const collect = (goal: Partial<Goal> = {}, instanceKey = "web") =>
    new TicketFactsSource({ list } as never).collect({
      goal: { ...GOAL, ...goal },
      instanceKey,
      instance: { status: "planning", taskIds: [] },
      now: new Date(NOW),
    } satisfies GoalFactsContext);

  it("lists the project's triage tickets, oldest first, cut short", async () => {
    list.mockResolvedValue([
      ticket("new", { createdAt: "2026-12-09T00:00:00.000Z", description: "d".repeat(400) }),
      ticket("old", { createdAt: "2026-12-01T00:00:00.000Z" }),
      ticket("open", { lifecycle: "todo" }),
    ]);
    expect(await collect()).toEqual([
      {
        itemId: "old",
        name: "Ticket old",
        description: "Something is broken.",
        fromTaskId: "task-1",
      },
      { itemId: "new", name: "Ticket new", description: "d".repeat(300), fromTaskId: "task-1" },
    ]);
    expect(list).toHaveBeenCalledWith("web");
  });

  it("lists at most 20", async () => {
    list.mockResolvedValue(Array.from({ length: 25 }, (_, i) => ticket(`t${i}`)));
    expect(await collect()).toHaveLength(20);
  });

  it("says nothing without a project, with none waiting, or when the goal may not triage", async () => {
    list.mockResolvedValue([ticket("a", { lifecycle: "todo" })]);
    expect(await collect()).toBeUndefined();
    list.mockResolvedValue([ticket("a")]);
    expect(await collect({}, "_")).toBeUndefined();
    expect(await collect({ ceiling: "tier1" })).toBeUndefined();
    expect(await collect({ verbs: ["start-task"] })).toBeUndefined();
    expect(await collect({ verbs: ["triage-ticket"] })).toHaveLength(1);
  });
});
