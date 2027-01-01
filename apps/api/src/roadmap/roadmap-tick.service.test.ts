import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type {
  AutomationToggles,
  Company,
  Project,
  RoadmapItem,
  ScheduledTask,
} from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import { RoadmapGateService } from "./roadmap-gate.service";
import { RoadmapTickService } from "./roadmap-tick.service";
import { RoadmapStore } from "./roadmap.store";

const fakeLogger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};

describe("RoadmapTickService", () => {
  let dir: string;
  let store: RoadmapStore;
  let gate: {
    reconcileRunning: ReturnType<typeof vi.fn>;
    reconcileAwaitingMerge: ReturnType<typeof vi.fn>;
    autoPickup: ReturnType<typeof vi.fn>;
    drainProject: ReturnType<typeof vi.fn>;
  };
  let activity: { record: ReturnType<typeof vi.fn> };
  let company: Company | undefined;
  let autonomyOn: boolean;
  let paused: boolean;
  let globalToggles: Partial<AutomationToggles>;
  let companyToggles: Record<string, Partial<AutomationToggles>>;
  let teamToggles: Record<string, Partial<AutomationToggles>>;
  let projectToggles: Record<string, Partial<AutomationToggles>>;
  const projects = {
    get: async (id: string) => ({ id, name: id, path: `/repos/${id}`, teamId: "team-1" }),
  };
  const resolvedProjects = { resolveCompany: async () => company };
  const autonomy = {
    isPaused: () => paused,
    automationFor: ({
      companyId,
      teamId,
      projectId,
    }: {
      companyId?: string;
      teamId?: string;
      projectId?: string;
    }) => {
      const off = { autoImplement: false, autoReview: false, autoAddressComments: false };
      if (!autonomyOn) return off;
      return {
        ...off,
        ...globalToggles,
        ...(companyId ? companyToggles[companyId] : {}),
        ...(teamId ? teamToggles[teamId] : {}),
        ...(projectId ? projectToggles[projectId] : {}),
      };
    },
  };

  const makeTick = () =>
    new RoadmapTickService(
      store,
      gate as never,
      fakeSystemConfigStore(),
      { register: () => {} } as never,
      projects as never,
      resolvedProjects as never,
      autonomy as never,
      { whenRecovered: async () => {} } as never,
      fakeLogger as never,
    );

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "roadmap-tick-"));
    store = new RoadmapStore(dir);
    await store.onModuleInit();
    company = undefined;
    autonomyOn = true;
    globalToggles = {};
    companyToggles = {};
    teamToggles = {};
    projectToggles = {};
    gate = {
      reconcileRunning: vi.fn(async () => {}),
      reconcileAwaitingMerge: vi.fn(async () => {}),
      autoPickup: vi.fn(async () => {}),
      drainProject: vi.fn(async () => {}),
    };
    paused = false;
    activity = { record: vi.fn(async () => {}) };
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("calls drainProject for every project on boot and on each tick", async () => {
    await store.writeConfig("acme", {});
    await store.writeConfig("globex", {});
    const tick = makeTick();

    tick.onApplicationBootstrap();
    await vi.waitFor(() => expect(gate.drainProject).toHaveBeenCalledTimes(2));

    await tick.tick();
    expect(gate.drainProject.mock.calls.map((c) => c[0]).sort()).toEqual([
      "acme",
      "acme",
      "globex",
      "globex",
    ]);
  });

  it("does not drain while ZIBBY is paused", async () => {
    await store.writeConfig("acme", {});
    paused = true;

    await makeTick().tick();

    expect(gate.drainProject).not.toHaveBeenCalled();
  });

  it("polls the gate for a project, with every toggle off", async () => {
    await store.writeConfig("acme", {});
    const tick = makeTick();

    await tick.tick();

    expect(gate.reconcileRunning).toHaveBeenCalledWith("acme");
    expect(gate.reconcileAwaitingMerge).toHaveBeenCalledWith("acme");
    expect(gate.autoPickup).not.toHaveBeenCalled();
  });

  it("picks up work when autonomy is on and the global autoImplement is true", async () => {
    await store.writeConfig("acme", {});
    globalToggles = { autoImplement: true };

    await makeTick().tick();

    expect(gate.autoPickup).toHaveBeenCalledWith("acme");
  });

  it("does NOT pick up while autonomy is off, even with the tree saying true", async () => {
    await store.writeConfig("acme", {});
    globalToggles = { autoImplement: true };
    autonomyOn = false;

    await makeTick().tick();

    expect(gate.reconcileRunning).toHaveBeenCalledWith("acme");
    expect(gate.autoPickup).not.toHaveBeenCalled();
  });

  it("resolves at the project (with its company): a project cell beats the company", async () => {
    await store.writeConfig("acme", {});
    company = { id: "co", name: "Co" } as Company;
    companyToggles = { co: { autoImplement: true } };
    projectToggles = { acme: { autoImplement: false } };
    await makeTick().tick();
    expect(gate.autoPickup).not.toHaveBeenCalled();

    companyToggles = {};
    projectToggles = { acme: { autoImplement: true } };
    await makeTick().tick();
    expect(gate.autoPickup).toHaveBeenCalledWith("acme");
  });

  it("the project's own team toggle applies (project > team > company)", async () => {
    await store.writeConfig("acme", {});
    teamToggles = { "team-1": { autoImplement: true } };

    await makeTick().tick();

    expect(gate.autoPickup).toHaveBeenCalledWith("acme");
  });

  it("a company override applies to its project", async () => {
    await store.writeConfig("acme", {});
    company = { id: "co", name: "Co" };
    companyToggles = { co: { autoImplement: true } };

    await makeTick().tick();

    expect(gate.autoPickup).toHaveBeenCalledWith("acme");
  });

  it("the legacy _config.json autoPlay:true alone no longer triggers pickup", async () => {
    await store.writeConfig("acme", { autoPlay: true });

    await makeTick().tick();

    expect(gate.autoPickup).not.toHaveBeenCalled();
  });

  it("picks up LAST — after both reconcile passes have run", async () => {
    await store.writeConfig("acme", {});
    globalToggles = { autoImplement: true };
    const order: string[] = [];
    gate.reconcileRunning.mockImplementation(async () => void order.push("reconcileRunning"));
    gate.reconcileAwaitingMerge.mockImplementation(
      async () => void order.push("reconcileAwaitingMerge"),
    );
    gate.autoPickup.mockImplementation(async () => void order.push("autoPickup"));
    const tick = makeTick();

    await tick.tick();

    // Pickup must see the slots the reconcile passes just freed.
    expect(order).toEqual(["reconcileRunning", "reconcileAwaitingMerge", "autoPickup"]);
  });

  it("one project's auto-pickup failure never blocks another project's tick", async () => {
    await store.writeConfig("broken", {});
    await store.writeConfig("fine", {});
    globalToggles = { autoImplement: true };
    gate.autoPickup.mockImplementation(async (projectId: string) => {
      if (projectId === "broken") throw new Error("boom");
    });
    const tick = makeTick();

    await tick.tick();

    expect(gate.autoPickup).toHaveBeenCalledWith("broken");
    expect(gate.autoPickup).toHaveBeenCalledWith("fine");
  });

  it("one project's reconcile failure never blocks another project's tick", async () => {
    await store.writeConfig("broken", {});
    await store.writeConfig("fine", {});
    gate.reconcileRunning.mockImplementation(async (projectId: string) => {
      if (projectId === "broken") throw new Error("boom");
    });
    const tick = makeTick();

    await tick.tick();

    expect(gate.reconcileAwaitingMerge).toHaveBeenCalledWith("broken");
    expect(gate.reconcileAwaitingMerge).toHaveBeenCalledWith("fine");
  });

  it("a project whose toggle resolution throws never blocks another project's tick", async () => {
    await store.writeConfig("broken", {});
    await store.writeConfig("fine", {});
    const spy = vi.spyOn(autonomy, "automationFor");
    spy.mockImplementationOnce(() => {
      throw new Error("unreadable");
    });
    await makeTick().tick();

    expect(gate.reconcileRunning).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  describe("poll path — a PR merged directly on GitHub (real RoadmapGateService)", () => {
    const PROJECT: Project = { id: "acme", name: "acme", path: "/repos/acme" };
    const NOW = "2026-07-28T00:00:00.000Z";

    function realItem(over: Partial<RoadmapItem> & Pick<RoadmapItem, "id">): RoadmapItem {
      return {
        projectId: "acme",
        level: "task",
        name: over.id,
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
      };
    }

    function task(over: Partial<ScheduledTask> = {}): ScheduledTask {
      return {
        id: "task-1",
        text: "x",
        status: "dispatched",
        createdAt: NOW,
        ...over,
      } as ScheduledTask;
    }

    it("releases a dependent whose blocker's PR was merged directly on GitHub, with no toggles on", async () => {
      await store.writeConfig("acme", {});
      await store.put(
        realItem({
          id: "blocker",
          lifecycle: "awaiting-merge",
          runs: [
            { taskId: "blocker-task", startedAt: NOW, outcome: "awaiting-merge", prNumber: 42 },
          ],
        }),
      );
      await store.put(
        realItem({
          id: "dependent",
          dependsOn: ["blocker"],
          lifecycle: "enqueued",
          enqueuedAt: NOW,
        }),
      );

      const projects = { get: vi.fn(async () => PROJECT) };
      const projectLocal = {
        resolveForRun: vi.fn(async () => ({ path: PROJECT.path, isGitRepo: true })),
      };
      const taskScheduler = {
        createTask: vi.fn(async () => ({
          outcome: "dispatched",
          runRef: "run-1",
          target: { kind: "agent", id: "orchestrator" },
          task: task(),
        })),
      };
      const scheduledTasks = {
        get: vi.fn(async () => task()),
        setRoadmapRef: vi.fn(async () => task()),
        setClassification: vi.fn(async () => task()),
      };
      const taskRuns = { resume: vi.fn(), getArtifact: vi.fn(async () => null) };
      const attachments = {
        list: vi.fn(async () => []),
        dir: vi.fn(),
        save: vi.fn(async () => ({ attachmentSetId: "set_context", files: [] })),
      };
      // The release's stage-1 "whose domain is this?" call. `null` = no seated
      // department, so the release stays undirected — this test is about the merge
      // poll releasing a dependent, not about routing.
      const classifier = { classifyDepartment: vi.fn(async () => null) };
      // The operator merged straight on GitHub — the poll (not the eager
      // recordMerge hook) is what has to discover this.
      const projectPr = { isMerged: vi.fn(async () => true), getPr: vi.fn() };
      const realGate = new RoadmapGateService(
        store,
        projects as never,
        projectLocal as never,
        taskScheduler as never,
        classifier as never,
        scheduledTasks as never,
        taskRuns as never,
        projectPr as never,
        activity as never,
        // 125g's decomposition service — unused by this poll-path test.
        {} as never,
        // NS2 F10's routing-proposal store + approvals gate. Nothing ever PARKS here
        // (this test's `classifyDepartment` returns null, so there is no verdict to be
        // ambiguous about), but `drain` still scans the store for already-parked items
        // before releasing — so the store needs a real `list`, not a bare `{}`.
        { list: async () => [] } as never,
        {} as never,
        // Attachment storage: the blocker has a run, so the release saves a ticket context.
        attachments as never,
        { resolveBudgetStrict: async () => undefined } as never,
        {} as never,
        fakeLogger as never,
      );

      const tick = new RoadmapTickService(
        store,
        realGate,
        fakeSystemConfigStore(),
        { register: () => {} } as never,
        projects as never,
        resolvedProjects as never,
        { automationFor: () => ({ autoImplement: false }), isPaused: () => false } as never,
        { whenRecovered: async () => {} } as never,
        fakeLogger as never,
      );

      await tick.tick();

      expect(projectPr.isMerged).toHaveBeenCalledWith("acme", 42);
      expect(attachments.save).toHaveBeenCalledTimes(1);
      const blocker = await store.get("acme", "blocker");
      expect(blocker.lifecycle).toBe("done");
      const dependent = await store.get("acme", "dependent");
      expect(dependent.lifecycle).toBe("running");
    });
  });
});
