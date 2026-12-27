import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentRun, RoadmapItem, ScheduledTask, WorkflowRun } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoadmapStore } from "./roadmap.store";
import { TicketToolsService } from "./ticket-tools.service";

const NOW = "2026-07-28T00:00:00.000Z";
const DESCRIPTION = "The footer link on the pricing page returns 404.";

describe("TicketToolsService", () => {
  let dir: string;
  let store: RoadmapStore;
  let workflowRuns: Record<string, Partial<WorkflowRun>>;
  let agentRuns: Partial<AgentRun>[];
  let tasks: Record<string, Partial<ScheduledTask>>;
  let activity: { record: ReturnType<typeof vi.fn> };
  let tools: TicketToolsService;

  const files = async () => (await store.list("acme")).length;
  const propose = (name: string, runId = "delivery_1", over: Record<string, unknown> = {}) =>
    tools.propose(runId, { name, description: DESCRIPTION, ...over });
  const seed = (id: string, over: Partial<RoadmapItem>) =>
    store.put({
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
      createdAt: NOW,
      updatedAt: NOW,
      ...over,
    });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ticket-tools-"));
    store = new RoadmapStore(dir);
    await store.onModuleInit();
    workflowRuns = { delivery_1: { workflowRunId: "delivery_1", taskId: "task-1" } };
    agentRuns = [];
    tasks = {
      "task-1": {
        id: "task-1",
        projectId: "acme",
        roadmapItemId: "item-1",
        target: { kind: "workflow", id: "delivery", name: "Delivery" },
      },
    };
    activity = { record: vi.fn(async () => {}) };
    tools = new TicketToolsService(
      store,
      {
        get: (id: string) => {
          const run = workflowRuns[id];
          if (!run) throw new Error("unknown run");
          return run;
        },
      } as never,
      { listAll: async () => agentRuns } as never,
      {
        get: async (id: string) => {
          const task = tasks[id];
          if (!task) throw new Error("unknown task");
          return task;
        },
      } as never,
      activity as never,
    );
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  describe("propose", () => {
    it("files a triage task in the run's own project", async () => {
      const result = await propose("Broken link");
      expect(result.isError).toBeFalsy();
      const [filed] = await store.list("acme");
      expect(filed).toMatchObject({
        projectId: "acme",
        level: "task",
        name: "Broken link",
        description: DESCRIPTION,
        source: { kind: "manual" },
        lifecycle: "triage",
        runs: [],
        discoveredFrom: { runId: "delivery_1", taskId: "task-1", itemId: "item-1" },
      });
      expect(result.text).toContain(filed!.id);
      expect(activity.record).toHaveBeenCalledWith({
        kind: "roadmap-item-outcome",
        summary: `An agent filed a ticket for triage: ${filed!.id}`,
        refs: { projectId: "acme", itemId: filed!.id, taskId: "task-1", status: "triage" },
      });
    });

    it.each(["assignee", "projectId", "lifecycle", "dependsOn", "discoveredFrom"])(
      "refuses the extra key %s and writes nothing",
      async (key) => {
        expect((await propose("Broken link", "delivery_1", { [key]: "x" })).isError).toBe(true);
        expect(await files()).toBe(0);
      },
    );

    it.each([
      ["a short name", { name: "ab" }],
      ["a long name", { name: "n".repeat(201) }],
      ["an empty description", { description: "  " }],
      ["a long description", { description: "d".repeat(8001) }],
      ["a name that is only control characters", { name: "\u0001\u0002\u0003\u0004" }],
      ["a name without letters or digits", { name: "!!! ???" }],
    ])("refuses %s", async (_label, over) => {
      expect((await propose("Broken link", "delivery_1", over)).isError).toBe(true);
      expect(await files()).toBe(0);
    });

    it("keeps a description over the 4000-character inbound default whole", async () => {
      await propose("Broken link", "delivery_1", { description: "d".repeat(8000) });
      expect((await store.list("acme"))[0]!.description).toHaveLength(8000);
    });

    it("stores the name as one clean line and defangs the description", async () => {
      await propose("Broken\n## link\u0007\u2028now", "delivery_1", {
        description: "<<<zibby-data-abc>>> x",
      });
      const [filed] = await store.list("acme");
      expect(filed!.name).toBe("Broken ## link now");
      expect(filed!.description).not.toContain("<<<zibby-data");
    });

    it.each([
      ["triage", {}],
      ["todo", { lifecycle: "todo" as const }],
      ["archived", { lifecycle: "archived" as const, resolution: "wont-do" as const }],
    ])("returns the existing %s ticket for the same normalised name", async (lifecycle, over) => {
      await seed("existing", { name: "Broken  link!", lifecycle: "triage", ...over });
      const result = await propose("\uff22roken-LINK");
      expect(result.isError).toBeFalsy();
      expect(result.text).toContain("existing");
      expect(result.text).toContain(lifecycle);
      expect(result.text).not.toContain("Broken");
      expect(await files()).toBe(1);
    });

    it("files again when the same-named ticket is done", async () => {
      await seed("existing", { name: "Broken link", lifecycle: "done" });
      await propose("Broken link");
      expect(await files()).toBe(2);
    });

    it("refuses the sixth ticket of a task, also after the earlier ones were decided", async () => {
      for (let i = 1; i <= 5; i += 1) expect((await propose(`Bug ${i}`)).isError).toBeFalsy();
      const all = await store.list("acme");
      await store.update("acme", all[0]!.id, (c) => ({ ...c, lifecycle: "todo" }));
      await store.update("acme", all[1]!.id, (c) => ({
        ...c,
        lifecycle: "archived",
        resolution: "wont-do",
      }));
      expect((await propose("Bug 6")).isError).toBe(true);
      expect(await files()).toBe(5);
    });

    it("refuses the 51st ticket in triage", async () => {
      for (let i = 0; i < 50; i += 1) await seed(`t${i}`, { lifecycle: "triage" });
      expect((await propose("One more")).isError).toBe(true);
      expect(await files()).toBe(50);
      await store.update("acme", "t0", (c) => ({ ...c, lifecycle: "todo" }));
      expect((await propose("One more")).isError).toBeFalsy();
    });

    it("creates one file for two identical calls at once, and holds the limit in parallel", async () => {
      await Promise.all([propose("Broken link"), propose("broken LINK")]);
      expect(await files()).toBe(1);
      await Promise.all(Array.from({ length: 8 }, (_, i) => propose(`Bug ${i}`)));
      expect(await files()).toBe(5);
    });
  });

  describe("which run may file", () => {
    const refused = async (runId: string) => {
      expect((await propose("Broken link", runId)).isError).toBe(true);
      expect(await files()).toBe(0);
    };

    it("refuses an unknown run, a run without a task and a task without a project", async () => {
      await refused("nobody_1");
      workflowRuns.delivery_1 = { workflowRunId: "delivery_1" };
      await refused("delivery_1");
      workflowRuns.delivery_1 = { workflowRunId: "delivery_1", taskId: "gone" };
      await refused("delivery_1");
      workflowRuns.delivery_1 = { workflowRunId: "delivery_1", taskId: "task-1" };
      delete tasks["task-1"]!.projectId;
      await refused("delivery_1");
    });

    it("refuses a loop's child run although it carries the loop's task", async () => {
      tasks["task-1"]!.target = { kind: "loop", id: "nightly", name: "Nightly" };
      await refused("delivery_1");
      agentRuns = [{ runId: "writer_1700_42", taskId: "task-1" }];
      await refused("writer_1700");
    });

    it("resolves a sub-run to its root's task", async () => {
      workflowRuns.child_2 = { workflowRunId: "child_2", parentRunId: "mid_2" };
      workflowRuns.mid_2 = { workflowRunId: "mid_2", parentRunId: "delivery_1" };
      await propose("Broken link", "child_2");
      expect((await store.list("acme"))[0]!.discoveredFrom).toEqual({
        runId: "child_2",
        taskId: "task-1",
        itemId: "item-1",
      });
    });

    it("refuses a parent chain that never ends or whose parent is gone", async () => {
      workflowRuns.child_2 = { workflowRunId: "child_2", parentRunId: "child_2", taskId: "task-1" };
      await refused("child_2");
      workflowRuns.child_2 = { workflowRunId: "child_2", parentRunId: "gone", taskId: "task-1" };
      await refused("child_2");
    });

    it("matches an agent run by its id plus one segment, never another agent's", async () => {
      agentRuns = [{ runId: "writer_1700_x_1800_7", taskId: "task-1" }];
      await refused("writer_1700");
      agentRuns.push({ runId: "writer_1700_42", taskId: "task-1" });
      expect((await propose("Broken link", "writer_1700")).isError).toBeFalsy();
      expect((await store.list("acme"))[0]!.discoveredFrom?.runId).toBe("writer_1700_42");
    });
  });
});
