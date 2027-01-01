import type {
  AutomationLevel,
  Goal,
  GoalAction,
  GoalInstance,
  RoadmapItem,
} from "@zibby/contracts";
import { RoadmapItemSchema } from "@zibby/contracts";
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
  verbs: ["triage-ticket"],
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
  const recommend = vi.fn();
  let stored: RoadmapItem[] = [];
  const get = vi.fn(async (_projectId: string, id: string) => {
    const found = stored.find((i) => i.id === id);
    if (!found) throw new Error("not found");
    return found;
  });
  let storedTasks: { id: string; roadmapItemId?: string }[] = [];
  const taskGet = vi.fn(async (id: string) => {
    const found = storedTasks.find((t) => t.id === id);
    if (!found) throw new Error("not found");
    return found;
  });
  let paused = false;

  beforeEach(() => {
    storedTasks = [{ id: "task-1" }];
    accept.mockReset().mockResolvedValue({});
    close.mockReset().mockResolvedValue({});
    recommend.mockReset().mockResolvedValue({});
    paused = false;
    stored = [ticket("roadmap_1")];
  });

  const run = async (
    decision: "accept" | "reject",
    over: {
      goal?: Partial<Goal>;
      key?: string;
      autonomy?: AutomationLevel;
      reportOnly?: boolean;
      budgetExhausted?: boolean;
      reason?: string;
    } = {},
  ) => {
    const executor = new GoalActionExecutor();
    new GoalTicketTriage(
      executor,
      { accept, close, recommend } as never,
      { isPaused: () => paused } as never,
      { get } as never,
      { get: taskGet } as never,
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
    if (over.budgetExhausted) vi.spyOn(ctx, "budgetExhausted", "get").mockReturnValue(true);
    const action: GoalAction = {
      type: "triage-ticket",
      itemId: "roadmap_1",
      decision,
      reason: over.reason ?? "Serves the goal",
    };
    await executor.execute([action], ctx);
    return ctx.effects.flatMap((e) => (e.type === "timeline" ? [`${e.kind}: ${e.text}`] : []));
  };

  it("only records a recommendation at semi: the ticket stays for the operator", async () => {
    for (const decision of ["accept", "reject"] as const) {
      const [line] = await run(decision, { autonomy: "semi" });
      expect(line).toMatch(new RegExp(`^note: Ticket roadmap_1: recommended ${decision} `));
      expect(recommend).toHaveBeenLastCalledWith("web", "roadmap_1", {
        decision,
        reason: "Serves the goal",
        goalId: "g",
        at: NOW,
      });
    }
    expect(accept).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("stores a record the item schema accepts when the planner's reason is blank", async () => {
    await run("accept", { autonomy: "semi", reason: "  " });
    const triageRecommendation = recommend.mock.calls[0]?.[2];
    expect(() =>
      RoadmapItemSchema.parse(ticket("roadmap_1", { triageRecommendation })),
    ).not.toThrow();
  });

  it.each(["auto"] as const)("accepts and rejects at %s", async (autonomy) => {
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
    ["no verbs list", { goal: { verbs: undefined } }],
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
    expect(recommend).not.toHaveBeenCalled();
  });

  const expectLeftToOperator = async (
    why: RegExp,
    heldBy: string,
    over: { budgetExhausted?: boolean } = {},
  ) => {
    const [line] = await run("accept", { autonomy: "auto", ...over });
    expect(line).toMatch(why);
    expect(accept).not.toHaveBeenCalled();
    expect(recommend).toHaveBeenCalledWith(
      "web",
      "roadmap_1",
      expect.objectContaining({ decision: "accept", heldBy }),
    );
  };

  it("accepts a first-generation ticket filed from an ordinary ticket", async () => {
    stored = [
      ticket("roadmap_1", {
        discoveredFrom: { runId: "run-2", taskId: "task-2", itemId: "parent" },
      }),
      ticket("parent", { discoveredFrom: undefined, lifecycle: "running" }),
    ];
    await run("accept", { autonomy: "auto" });
    expect(accept).toHaveBeenCalledWith("web", "roadmap_1");
  });

  it.each([
    ["the origin ticket was itself filed by an agent", [ticket("parent")]],
    ["the origin ticket is gone", []],
  ])("leaves a ticket to the operator when %s", async (_label, parents) => {
    stored = [
      ticket("roadmap_1", {
        discoveredFrom: { runId: "run-2", taskId: "task-2", itemId: "parent" },
      }),
      ...parents,
    ];
    await expectLeftToOperator(/filed by the work on a ticket an agent filed/, "chain");
  });

  const filedByTask2 = () =>
    ticket("roadmap_1", { discoveredFrom: { runId: "run-2", taskId: "task-2" } });

  it("follows the filing task's ticket when the ticket names none", async () => {
    stored = [filedByTask2(), ticket("parent")];
    storedTasks = [{ id: "task-2", roadmapItemId: "parent" }];
    await expectLeftToOperator(/filed by the work on a ticket an agent filed/, "chain");
  });

  it("accepts a ticket filed by a task that works on no ticket", async () => {
    await run("accept", { autonomy: "auto" });
    expect(accept).toHaveBeenCalledWith("web", "roadmap_1");
  });

  it("holds a ticket whose filing task is gone", async () => {
    storedTasks = [];
    await expectLeftToOperator(/filed by the work on a ticket an agent filed/, "chain");
  });

  const underEpic = (epic: Partial<RoadmapItem>) => [
    ticket("roadmap_1", {
      discoveredFrom: { runId: "run-2", taskId: "task-2", itemId: "parent" },
    }),
    ticket("parent", { discoveredFrom: undefined, lifecycle: "running", parentId: "epic" }),
    ticket("epic", { level: "epic", ...epic }),
  ];

  it("holds a ticket whose origin belongs to an epic an agent filed", async () => {
    stored = underEpic({});
    await expectLeftToOperator(/filed by the work on a ticket an agent filed/, "chain");
  });

  it("accepts a ticket whose origin's epic the operator made", async () => {
    stored = underEpic({ discoveredFrom: undefined });
    await run("accept", { autonomy: "auto" });
    expect(accept).toHaveBeenCalledWith("web", "roadmap_1");
  });

  it("accepts nothing when the cycle's budget is used up", async () => {
    await expectLeftToOperator(/budget/, "budget", { budgetExhausted: true });
  });

  it("names what is wrong with the ticket even when the budget is used up too", async () => {
    stored = [ticket("roadmap_1", { description: "d".repeat(301) })];
    await expectLeftToOperator(/truncated/, "truncated", { budgetExhausted: true });
  });

  it("accepts no ticket whose text it saw only in part", async () => {
    stored = [ticket("roadmap_1", { description: "d".repeat(301) })];
    await expectLeftToOperator(/truncated/, "truncated");
  });

  it("says at semi too that the goal could not have accepted the ticket", async () => {
    stored = [ticket("roadmap_1", { description: "d".repeat(301) })];
    await run("accept", { autonomy: "semi" });
    expect(recommend).toHaveBeenCalledWith(
      "web",
      "roadmap_1",
      expect.objectContaining({ heldBy: "truncated" }),
    );
  });

  it("may still reject a truncated ticket at auto", async () => {
    stored = [ticket("roadmap_1", { description: "d".repeat(301) })];
    await run("reject", { autonomy: "auto" });
    expect(close).toHaveBeenCalled();
  });

  it("only reports while Autonomy is paused", async () => {
    paused = true;
    expect((await run("accept", { autonomy: "auto" }))[0]).toMatch(/^report: Not done.*paused/);
    expect(accept).not.toHaveBeenCalled();
  });

  it("reports what the gate refuses: another project's item, or one not in triage", async () => {
    accept.mockRejectedValue(new Error("not found"));
    close.mockRejectedValue(new Error('lifecycle "todo"'));
    expect(await run("accept", { autonomy: "auto" })).toEqual([
      "report: Not done: triage-ticket — not found",
    ]);
    expect(await run("reject", { autonomy: "auto" })).toEqual([
      'report: Not done: triage-ticket — lifecycle "todo"',
    ]);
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
      {
        itemId: "new",
        name: "Ticket new",
        description: `${"d".repeat(300)} […truncated]`,
        truncated: true,
        fromTaskId: "task-1",
      },
    ]);
    expect(list).toHaveBeenCalledWith("web");
  });

  it("leaves out a ticket that already has a recommendation: it waits for the operator", async () => {
    list.mockResolvedValue([
      ticket("a", {
        triageRecommendation: { decision: "accept", reason: "r", goalId: "g", at: NOW },
      }),
    ]);
    expect(await collect()).toBeUndefined();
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
    expect(await collect({ verbs: undefined })).toBeUndefined();
    expect(await collect({ verbs: ["triage-ticket"] })).toHaveLength(1);
  });
});
