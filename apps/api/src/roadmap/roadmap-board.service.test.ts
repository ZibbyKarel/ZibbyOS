import type { Project, RoadmapItem, TaskRun, Workflow } from "@zibby/contracts";
import { describe, expect, it, vi } from "vitest";
import { RoadmapBoardService } from "./roadmap-board.service";

const RECENT = new Date().toISOString();
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

function item(id: string, over: Partial<RoadmapItem> = {}): RoadmapItem {
  return {
    id,
    projectId: "acme",
    level: "task",
    name: id,
    description: "",
    source: { kind: "manual" },
    attachments: [],
    dependsOn: [],
    dependsOnFromSource: [],
    lifecycle: "todo",
    runs: [],
    syncNotes: [],
    createdAt: RECENT,
    updatedAt: RECENT,
    ...over,
  };
}

const jira = { kind: "jira" as const, integrationId: "j", externalId: "A-1" };
const released = (taskId: string) => ({ taskId, startedAt: RECENT, outcome: "running" as const });

function run(over: Partial<TaskRun>): TaskRun {
  return { runId: "run-1", owner: "delivery", status: "running", ...over } as TaskRun;
}

const delivery = {
  id: "delivery",
  phases: [{ id: "koder" }, { id: "review", qualify: true }],
} as unknown as Workflow;

interface Opts {
  items?: Record<string, RoadmapItem[] | Error>;
  runs?: TaskRun[] | Error;
  parked?: string[];
}

function build({ items = {}, runs = [], parked = [] }: Opts) {
  const roadmap = {
    projectIds: vi.fn(async () => Object.keys(items)),
    list: vi.fn(async (projectId: string) => {
      const own = items[projectId] ?? [];
      if (own instanceof Error) throw own;
      return own;
    }),
  };
  const projects = {
    list: vi.fn(async () => [
      { id: "acme", name: "Acme" } as Project,
      { id: "beta", name: "Beta" } as Project,
    ]),
  };
  const taskRuns = {
    listTaskRuns: vi.fn(async () => {
      if (runs instanceof Error) throw runs;
      return runs;
    }),
  };
  const workflows = { list: vi.fn(async () => [delivery]) };
  const gate = { pendingRoutingItemIds: vi.fn(async () => new Set(parked)) };
  const warn = vi.fn();
  const service = new RoadmapBoardService(
    roadmap as never,
    projects as never,
    taskRuns as never,
    workflows as never,
    gate as never,
    { child: () => ({ warn }) } as never,
  );
  return { service, taskRuns, workflows, gate, warn };
}

const ids = async (opts: Opts) => (await build(opts).service.list()).map((card) => card.id);

describe("RoadmapBoardService.list", () => {
  it("carries items of every existing project, with the project on the card", async () => {
    const cards = await build({
      items: { acme: [item("a")], beta: [item("b", { projectId: "beta" })] },
    }).service.list();

    expect(cards.map((c) => [c.id, c.project.name, c.column])).toEqual([
      ["a", "Acme", "todo"],
      ["b", "Beta", "todo"],
    ]);
  });

  it("leaves out untouched tracker copies and epics, keeps what ZIBBY has worked on", async () => {
    const found = await ids({
      items: {
        acme: [
          item("manual"),
          item("copy-todo", { source: jira }),
          item("copy-external", { source: jira, lifecycle: "external" }),
          item("copy-done", { source: jira, lifecycle: "done" }),
          item("copy-run", { source: jira, runs: [released("t")] }),
          item("copy-queued", { source: jira, lifecycle: "enqueued" }),
          item("copy-closed", { source: jira, lifecycle: "archived", resolution: "wont-do" }),
          item("epic", { level: "epic" }),
        ],
      },
    });
    expect(found.sort()).toEqual(["copy-closed", "copy-queued", "copy-run", "manual"]);
  });

  it("skips a deleted project and a project that cannot be listed", async () => {
    const { service, warn } = build({
      items: {
        gone: [item("x", { projectId: "gone" })],
        acme: new Error("broken dir"),
        beta: [item("b", { projectId: "beta" })],
      },
    });
    expect((await service.list()).map((c) => c.id)).toEqual(["b"]);
    expect(warn).toHaveBeenCalled();
  });

  it("names only the blockers that still block, and the epic", async () => {
    const [card] = await build({
      items: {
        acme: [
          item("a", { dependsOn: ["open", "shipped", "ghost"], parentId: "epic" }),
          item("open", { source: jira }),
          item("shipped", { source: jira, lifecycle: "done" }),
          item("epic", { level: "epic", name: "Big" }),
        ],
      },
    }).service.list();
    expect(card!.blockedBy).toEqual([{ id: "open", name: "open", lifecycle: "todo" }]);
    expect(card!.epic).toEqual({ id: "epic", name: "Big" });
  });

  it("derives the column from the newest run of the item's last release", async () => {
    const [card] = await build({
      items: {
        acme: [item("a", { lifecycle: "running", runs: [released("old"), released("new")] })],
      },
      // newest first, as `listTaskRuns` returns them
      runs: [
        run({ runId: "run-new", taskId: "new", currentStage: "review" }),
        run({ runId: "run-older", taskId: "new", status: "error" }),
        run({ runId: "run-old", taskId: "old", status: "parked" }),
      ],
    }).service.list();

    expect(card).toMatchObject({
      column: "review",
      run: { runId: "run-new", status: "running", phaseId: "review" },
    });
  });

  it.each([
    ["a sub-workflow", { pendingChild: { phaseId: "review", childRunId: "c" } }],
    ["parallel branches", { pendingBranches: { phaseId: "review", branches: [] } }],
  ])("shows a phase waiting on %s as in progress", async (_label, pending) => {
    const [card] = await build({
      items: { acme: [item("a", { lifecycle: "running", runs: [released("t")] })] },
      runs: [run({ taskId: "t", currentStage: "review", ...pending })],
    }).service.list();
    expect(card!.column).toBe("in-progress");
  });

  it("asks for routing questions only where something is enqueued", async () => {
    const { service, gate } = build({
      items: {
        acme: [item("a", { lifecycle: "enqueued" })],
        beta: [item("b", { projectId: "beta" })],
      },
      parked: ["a"],
    });
    const cards = await service.list();
    expect(cards.find((c) => c.id === "a")).toMatchObject({ needsYou: "routing" });
    expect(gate.pendingRoutingItemIds.mock.calls).toEqual([["acme"]]);
  });

  it("keeps done to 30 days and 50 cards, newest first", async () => {
    const done = (id: string, updatedAt: string) => item(id, { lifecycle: "done", updatedAt });
    const many = Array.from({ length: 55 }, (_, i) => done(`d${i}`, daysAgo(i / 10)));
    const found = await ids({ items: { acme: [done("stale", daysAgo(31)), ...many.reverse()] } });

    expect(found).toHaveLength(50);
    expect(found.slice(0, 2)).toEqual(["d0", "d1"]);
    expect(found).not.toContain("stale");
  });

  it("sends the card's preview and last run only, not the whole ticket", async () => {
    const [card] = await build({
      items: {
        acme: [
          item("a", { description: "d".repeat(8000), runs: [released("old"), released("new")] }),
        ],
      },
    }).service.list();

    expect(card!.description).toHaveLength(300);
    expect(card!.runs.map((r) => r.taskId)).toEqual(["new"]);
  });

  it("reads runs and workflows once, however many cards there are", async () => {
    const { service, taskRuns, workflows } = build({
      items: {
        acme: [item("a", { runs: [released("t")] }), item("c", { runs: [released("u")] })],
        beta: [item("b", { projectId: "beta" })],
      },
    });
    await service.list();
    expect(taskRuns.listTaskRuns).toHaveBeenCalledTimes(1);
    expect(workflows.list).toHaveBeenCalledTimes(1);
  });

  it("still answers when the runs cannot be read", async () => {
    const { service, warn } = build({
      items: { acme: [item("a", { lifecycle: "running", runs: [released("t")] })] },
      runs: new Error("disk"),
    });
    expect((await service.list())[0]).toMatchObject({ column: "in-progress" });
    expect(warn).toHaveBeenCalled();
  });
});
