import type {
  Agent,
  AgentRun,
  Approval,
  Loop,
  LoopRun,
  Project,
  ScheduledTask,
  TaskRunChanges,
  Workflow,
  WorkflowRun,
} from "@zibby/contracts";
import { NO_DEPARTMENT } from "@zibby/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AgentRunnerService } from "../agents/agent-runner.service";
import type { AgentsStorageService } from "../agents/agents.storage.service";
import type { ApprovalsService } from "../approvals/approvals.service";
import type { LoopRunnerService } from "../loops/loop-runner.service";
import { LoopRunNotStoppableError } from "../loops/loops.errors";
import type { LoopsStorageService } from "../loops/loops.storage.service";
import {
  WorkflowRunNotMessageableError,
  WorkflowRunNotPausableError,
  WorkflowRunNotStoppableError,
} from "../workflows/workflow-runner.service";
import type { WorkflowRunnerService } from "../workflows/workflow-runner.service";
import type { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import type { WorkspaceService } from "../workspace/workspace.service";
import type { ProjectsStorageService } from "../projects/projects.storage.service";
import {
  ScheduledTaskNotFoundError,
  type ScheduledTasksStorageService,
} from "./scheduled-tasks.storage.service";
import type { TaskSchedulerService } from "./task-scheduler.service";
import {
  TaskRunNotFoundError,
  TaskRunNotHandoverableError,
  TaskRunNotMessageableError,
  TaskRunNotPausableError,
  TaskRunNotResumableError,
  TaskRunNotStoppableError,
  TaskRunsService,
} from "./task-runs.service";

const AT = "2026-06-16T00:00:00.000Z";

const acmeProject = { id: "acme", name: "Acme Corp", path: "/repos/acme" } as Project;

const agentA: AgentRun = {
  runId: "researcher_1",
  agentId: "researcher",
  status: "running",
  taskId: "task1",
  pct: 42,
  title: "",
  prompt: "dig into X",
  project: "acme",
  files: [],
  cwd: "/tmp/acme",
  startedAt: AT,
  pid: 100,
  logFile: "/tmp/researcher_1.log",
};

// A loop's maker child run — same store as standalone agent runs, but folded out of the feed.
const makerChild: AgentRun = {
  ...agentA,
  runId: "koder_2",
  agentId: "koder",
  taskId: undefined,
  startedAt: "2026-06-16T00:01:00.000Z",
};

const pipeP: WorkflowRun = {
  workflowRunId: "delivery_3",
  workflowId: "delivery",
  status: "running",
  taskId: undefined,
  currentStage: "kodér",
  stageRuns: [],
  startedAt: "2026-06-16T00:02:00.000Z",
  // `cwd` is the run's own per-phase sandbox root (named `${workflowId}_${startedMs}`,
  // mirroring production) — never the display project. `projectPath` is the resolved
  // target project's path, which the display label must be derived from instead.
  cwd: "/tmp/delivery_3",
  projectPath: acmeProject.path,
};

const loopG: LoopRun = {
  loopRunId: "ship-it_4",
  loopId: "ship-it",
  status: "running",
  currentIteration: 0,
  iterations: [
    {
      index: 0,
      makerKind: "agent",
      makerRunRef: "koder_2",
      verifier: { kind: "claude", satisfied: false, output: "" },
      startedAt: "2026-06-16T00:01:00.000Z",
      status: "running",
    },
  ],
  startedAt: "2026-06-16T00:03:00.000Z",
  cwd: "/tmp/acme",
};

const scheduledS: ScheduledTask = {
  id: "task9",
  title: "later",
  text: "do it later",
  paths: [],
  toolGrants: [],
  attachments: [],
  scheduledAt: Date.parse("2026-06-17T00:00:00.000Z"),
  status: "scheduled",
  createdAt: AT,
  target: { kind: "agent", id: "researcher", name: "Researcher" },
};

const agentDef = { id: "researcher", name: "Researcher" } as Agent;
const workflowDef = { id: "delivery", name: "Delivery Workflow" } as Workflow;
// loop definition intentionally absent → processor.name must fall back to the id

function build() {
  const agentRunner = {
    listAll: vi.fn(async () => [agentA, makerChild]),
    get: vi.fn((id: string) => {
      const run = [agentA, makerChild].find((r) => r.runId === id);
      if (!run) throw new Error("not found");
      return run;
    }),
    readLog: vi.fn(async () => ({ content: "log", nextOffset: 3, done: false })),
    stop: vi.fn((id: string) => ({ ...agentA, runId: id, status: "interrupted" })),
    rerun: vi.fn(async () => agentA),
    delete: vi.fn(async () => {}),
  };
  const workflowRunner = {
    listAll: vi.fn(async () => [pipeP]),
    get: vi.fn((id: string) => {
      if (id !== pipeP.workflowRunId) throw new Error("not found");
      return pipeP;
    }),
    readStageLog: vi.fn(async () => ({ content: "stage", nextOffset: 5, done: false })),
    onStageLogAppend: vi.fn(() => () => {}),
    readArtifact: vi.fn(async () => ({ name: "pr-draft.md", content: "PR" })),
    listRunFiles: vi.fn(async () => ({ entries: [], truncated: false })),
    runFilePath: vi.fn(async (_id: string, rel: string) =>
      rel === "ok.pdf" ? "/run/ok.pdf" : null,
    ),
    runFolder: vi.fn(async (): Promise<string | null> => "/runs/p"),
    artifactPath: vi.fn(async (): Promise<string | null> => "/runs/p/02_plan/plan.md"),
    operatorTodos: vi.fn(async () => null),
    stop: vi.fn(async () => {}),
    resumeParked: vi.fn(async () => pipeP),
    skipParked: vi.fn(async () => pipeP),
    requestPause: vi.fn(async () => pipeP),
    addOperatorMessage: vi.fn(async () => pipeP),
    cancelPause: vi.fn(async () => pipeP),
    continueFailed: vi.fn(async (): Promise<WorkflowRun | null> => null),
    delete: vi.fn(async () => {}),
  };
  const loopRunner = {
    listAll: vi.fn(async () => [loopG]),
    get: vi.fn((id: string) => {
      if (id !== loopG.loopRunId) throw new Error("not found");
      return loopG;
    }),
    readArtifact: vi.fn(async () => ({ name: "verdict.txt", content: "ok" })),
    stop: vi.fn(async () => {}),
    resumeParked: vi.fn(async () => loopG),
    continueFailed: vi.fn(async (): Promise<LoopRun | null> => null),
    delete: vi.fn(async () => {}),
  };
  const agentsStore = { list: vi.fn(async () => [agentDef]) };
  const workflowsStore = { list: vi.fn(async () => [workflowDef]) };
  const loopsStore = { list: vi.fn(async () => [] as Loop[]) };
  const projectsStore = { list: vi.fn(async () => [acmeProject]) };
  const scheduled = {
    list: vi.fn(async () => [scheduledS]),
    get: vi.fn(async () => scheduledS),
  };
  const scheduler = {
    createTask: vi.fn(async () => ({ outcome: "pending", task: scheduledS })),
    queueContinue: vi.fn(async () => {}),
    holdsRunSlot: vi.fn((): boolean => true),
  };

  const approvals = { list: vi.fn(async (): Promise<Approval[]> => []) };

  const workspace = {
    runChanges: vi.fn(
      async (): Promise<TaskRunChanges | null> => ({ diff: "d", truncated: false }),
    ),
    branchExists: vi.fn(async () => true),
  };
  const opener = vi.fn(async () => {});
  const service = new TaskRunsService(
    agentRunner as unknown as AgentRunnerService,
    workflowRunner as unknown as WorkflowRunnerService,
    loopRunner as unknown as LoopRunnerService,
    agentsStore as unknown as AgentsStorageService,
    workflowsStore as unknown as WorkflowsStorageService,
    loopsStore as unknown as LoopsStorageService,
    projectsStore as unknown as ProjectsStorageService,
    scheduled as unknown as ScheduledTasksStorageService,
    scheduler as unknown as TaskSchedulerService,
    approvals as unknown as ApprovalsService,
    workspace as unknown as WorkspaceService,
    opener,
  );
  return {
    service,
    opener,
    approvals,
    agentRunner,
    workflowRunner,
    loopRunner,
    workflowsStore,
    projectsStore,
    scheduled,
    scheduler,
    workspace,
  };
}

describe("TaskRunsService", () => {
  describe("goal synthetic agent runs are hidden", () => {
    const planner: AgentRun = {
      ...agentA,
      runId: "goal-planner_3",
      agentId: "goal-planner",
      status: "done",
      startedAt: "2026-06-10T00:00:00.000Z",
    };
    const done: AgentRun = {
      ...agentA,
      runId: "a_done_1",
      status: "done",
      startedAt: "2026-06-10T00:00:00.000Z",
    };

    it("drops them from the feed, the archive and the archive counts", async () => {
      const { service, agentRunner } = build();
      agentRunner.listAll.mockResolvedValue([planner, done]);
      const feed = (await service.listTaskRuns()).map((r) => r.runId);
      expect(feed).toContain("a_done_1");
      expect(feed).not.toContain("goal-planner_3");
      const page = await service.listArchivedTaskRuns({ limit: 10 });
      const ids = page.items.map((r) => r.runId);
      expect(ids).toContain("a_done_1");
      expect(ids).not.toContain("goal-planner_3");
      const counts = await service.getArchiveCounts({});
      agentRunner.listAll.mockResolvedValue([done]);
      expect((await service.getArchiveCounts({})).total).toBe(counts.total);
      agentRunner.listAll.mockResolvedValue([planner, done]);
      expect((await service.getTaskRun("goal-planner_3")).runId).toBe("goal-planner_3");
    });
  });

  describe("listTaskRuns — loop child folding", () => {
    it("hides a pending task row once its run exists, but keeps a run-less pending task", async () => {
      const { service, scheduled } = build();
      const shadow = { ...scheduledS, id: "task1", status: "pending" as const };
      const waiting = { ...scheduledS, id: "task10", status: "pending" as const };
      scheduled.list.mockResolvedValue([shadow, waiting]);
      const feed = await service.listTaskRuns();
      expect(feed.filter((r) => r.taskId === "task1" || r.runId === "task1")).toHaveLength(1);
      expect(feed.map((r) => r.runId)).not.toContain("task1");
      expect(feed.map((r) => r.runId)).toContain("task10");
    });

    it("keeps a queued task row even when a run references it", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([{ ...scheduledS, id: "task1", status: "queued" as const }]);
      const feed = await service.listTaskRuns();
      expect(feed.filter((r) => r.kind === "scheduled").map((r) => r.runId)).toEqual(["task1"]);
    });

    it("folds a loop's maker child run out of the feed", async () => {
      const { service } = build();
      const feed = await service.listTaskRuns();
      const ids = feed.map((r) => r.runId);
      expect(ids).toContain("researcher_1");
      expect(ids).toContain("delivery_3");
      expect(ids).toContain("ship-it_4");
      expect(ids).toContain("task9");
      // The maker child must NOT appear as a peer row (Phase-26 one-card-per-task).
      expect(ids).not.toContain("koder_2");
    });

    it("keeps the folded child reachable by id (loop detail fetches it)", async () => {
      const { service } = build();
      const child = await service.getTaskRun("koder_2");
      expect(child.kind).toBe("agent");
      expect(child.runId).toBe("koder_2");
    });

    it("resolves a dispatched task's id to the run it spawned", async () => {
      const { service } = build();
      const run = await service.getTaskRun("task1");
      expect(run.runId).toBe("researcher_1");
    });

    it("sorts newest-first", async () => {
      const { service } = build();
      const feed = await service.listTaskRuns();
      // task9 (scheduled tomorrow) sorts to the top by startedAt.
      expect(feed[0]?.runId).toBe("task9");
    });
  });

  describe("PR review passes fold into the run that opened the PR", () => {
    const run = (runId: string, taskId: string, day: number): AgentRun => ({
      ...agentA,
      runId,
      taskId,
      status: "done",
      startedAt: `2026-06-0${day}T00:00:00.000Z`,
    });
    const passTask = (id: string): ScheduledTask => ({
      ...scheduledS,
      id,
      status: "dispatched",
      reworkOfTaskId: "task_o",
      prAddressComments: {
        state: "awaiting-approval",
      } as ScheduledTask["prAddressComments"],
    });
    const origin: ScheduledTask = { ...scheduledS, id: "task_o", status: "dispatched" };
    const arrange = (runs: AgentRun[]) => {
      const ctx = build();
      ctx.agentRunner.listAll.mockResolvedValue(runs);
      ctx.scheduled.list.mockResolvedValue([origin, passTask("task_p1"), passTask("task_p2")]);
      return ctx.service;
    };
    const all = [run("wr_o", "task_o", 1), run("wr_p2", "task_p2", 3), run("wr_p1", "task_p1", 2)];

    it("lists passes oldest first on the origin and hides them from feed and archive", async () => {
      const service = arrange(all);
      const feed = await service.listTaskRuns();
      expect(feed.map((r) => r.runId)).not.toContain("wr_p1");
      expect(feed.find((r) => r.runId === "wr_o")?.reviewPasses).toEqual([
        expect.objectContaining({ runId: "wr_p1", taskId: "task_p1", state: "awaiting-approval" }),
        expect.objectContaining({ runId: "wr_p2" }),
      ]);
      const archive = await service.listArchivedTaskRuns({});
      expect(archive.items.map((r) => r.runId)).not.toContain("wr_p1");
    });

    it("serves a folded pass by id with a link back to the origin run", async () => {
      expect((await arrange(all).getTaskRun("wr_p1")).reworkOf).toEqual({
        taskId: "task_o",
        runId: "wr_o",
      });
    });

    it("keeps a pass in the feed when its origin run is gone", async () => {
      const feed = await arrange([run("wr_p1", "task_p1", 2)]).listTaskRuns();
      expect(feed.find((r) => r.runId === "wr_p1")?.reworkOf).toEqual({ taskId: "task_o" });
    });
  });

  describe("workflowRunToView — outputArtifactName (P2-T1)", () => {
    it("appears when outputsOverride contains a file output, carrying its `from`", async () => {
      const { service, workflowRunner } = build();
      workflowRunner.listAll.mockResolvedValue([
        {
          ...pipeP,
          outputsOverride: [
            { type: "file", from: "custom-report.md", dest: "project", to: "docs/report.md" },
          ],
        },
      ]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.outputArtifactName).toBe("custom-report.md");
      // the single-run read carries the exact paths `openFolder` resolves
      expect(run.folderPath).toBe("/runs/p");
      expect(run.outputFilePath).toBe("/runs/p/02_plan/plan.md");
      expect(workflowRunner.artifactPath).toHaveBeenCalledWith(
        pipeP.workflowRunId,
        "custom-report.md",
      );
    });

    it("is absent when outputsOverride has no file output", async () => {
      const { service, workflowRunner } = build();
      workflowRunner.listAll.mockResolvedValue([
        { ...pipeP, outputsOverride: [{ type: "pr", from: "pr-draft.md" }] },
      ]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.outputArtifactName).toBeUndefined();
    });

    it("is absent when outputsOverride is undefined and the workflow definition has no file output", async () => {
      const { service } = build();
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.outputArtifactName).toBeUndefined();
    });

    it("falls back to the workflow definition's own `outputs:` when the run has no outputsOverride", async () => {
      const { service, workflowsStore } = build();
      workflowsStore.list.mockResolvedValue([
        {
          ...workflowDef,
          outputs: [{ type: "file", from: "audit-report.md", dest: "vault", to: "report" }],
        },
      ]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.outputArtifactName).toBe("audit-report.md");
    });
  });

  it("workflowRunToView passes currentStageStartedAt through", async () => {
    const { service, workflowRunner } = build();
    workflowRunner.listAll.mockResolvedValue([
      { ...pipeP, currentStageStartedAt: "2026-06-16T00:03:00.000Z" },
    ]);
    const run = await service.getTaskRun(pipeP.workflowRunId);
    expect(run.currentStageStartedAt).toBe("2026-06-16T00:03:00.000Z");
  });

  describe("costUsd projection (Phase 03)", () => {
    it("sums the stage costs of a workflow run", async () => {
      const { service, workflowRunner } = build();
      workflowRunner.listAll.mockResolvedValue([
        {
          ...pipeP,
          stageRuns: [
            { phaseId: "a", runId: "a_1", attempt: 1, status: "done", costUsd: 0.1 },
            { phaseId: "b", runId: "b_1", attempt: 1, status: "done", costUsd: 0.25 },
          ],
        },
      ]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.costUsd).toBeCloseTo(0.35, 10);
    });

    it("sums only stages that carry a cost (no NaN from a costless stage)", async () => {
      const { service, workflowRunner } = build();
      workflowRunner.listAll.mockResolvedValue([
        {
          ...pipeP,
          stageRuns: [
            { phaseId: "a", runId: "a_1", attempt: 1, status: "done", costUsd: 0.2 },
            { phaseId: "b", runId: "b_1", attempt: 1, status: "done" },
          ],
        },
      ]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.costUsd).toBeCloseTo(0.2, 10);
    });

    it("is absent when no stage carries a cost (old run — not $0.00)", async () => {
      const { service, workflowRunner } = build();
      workflowRunner.listAll.mockResolvedValue([
        {
          ...pipeP,
          stageRuns: [{ phaseId: "a", runId: "a_1", attempt: 1, status: "done" }],
        },
      ]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.costUsd).toBeUndefined();
    });

    it("carries an agent run's own costUsd through", async () => {
      const { service, agentRunner } = build();
      agentRunner.listAll.mockResolvedValue([{ ...agentA, costUsd: 0.5 }, makerChild]);
      const run = await service.getTaskRun(agentA.runId);
      expect(run.costUsd).toBeCloseTo(0.5, 10);
    });
  });

  describe("engine projection", () => {
    it("carries an agent run's engine and a workflow run's latest stage engine", async () => {
      const { service, agentRunner, workflowRunner } = build();
      agentRunner.listAll.mockResolvedValue([
        { ...agentA, engine: "opencode", engineModel: "opencode/big-pickle" },
        makerChild,
      ]);
      workflowRunner.listAll.mockResolvedValue([
        {
          ...pipeP,
          stageRuns: [
            {
              phaseId: "a",
              runId: "a_1",
              attempt: 1,
              status: "done",
              engine: "opencode",
              engineModel: "opencode/x",
            },
            { phaseId: "b", runId: "b_1", attempt: 1, status: "done" },
          ],
        },
      ]);
      expect(await service.getTaskRun(agentA.runId)).toMatchObject({
        engine: "opencode",
        engineModel: "opencode/big-pickle",
      });
      expect(await service.getTaskRun(pipeP.workflowRunId)).toMatchObject({
        engine: "opencode",
        engineModel: "opencode/x",
      });
    });
  });

  describe("processor resolution", () => {
    it("resolves the human name from the definition store", async () => {
      const { service } = build();
      const feed = await service.listTaskRuns();
      const agent = feed.find((r) => r.runId === "researcher_1");
      const workflow = feed.find((r) => r.runId === "delivery_3");
      expect(agent?.processor).toEqual({ kind: "agent", id: "researcher", name: "Researcher" });
      expect(workflow?.processor).toEqual({
        kind: "workflow",
        id: "delivery",
        name: "Delivery Workflow",
      });
    });

    it("falls back to the id when the definition is gone", async () => {
      const { service } = build();
      const feed = await service.listTaskRuns();
      const loop = feed.find((r) => r.runId === "ship-it_4");
      // loop definition absent → name === id
      expect(loop?.processor).toEqual({ kind: "loop", id: "ship-it", name: "ship-it" });
    });

    it("carries the processor on a scheduled task from its chosen target", async () => {
      const { service } = build();
      const feed = await service.listTaskRuns();
      const task = feed.find((r) => r.runId === "task9");
      expect(task?.kind).toBe("scheduled");
      expect(task?.processor).toEqual({ kind: "agent", id: "researcher", name: "Researcher" });
    });
  });

  describe("projectId join from the owning task (project filter / summary)", () => {
    it("attaches the owning task's projectId onto its agent run in the feed", async () => {
      const { service, scheduled } = build();
      // The dispatched task that spawned researcher_1 (taskId "task1") carries the
      // engagement id; a dispatched task is folded out of the feed itself but still
      // enriches its run. This is what makes the project-scoped deep-link (`/archiv?
      // project=`, F8d — was `/runs?project=`) and the project summary attributable
      // across all run kinds.
      scheduled.list.mockResolvedValue([
        { ...scheduledS, id: "task1", status: "dispatched", projectId: "acme" },
      ]);
      const feed = await service.listTaskRuns();
      expect(feed.find((r) => r.runId === "researcher_1")?.projectId).toBe("acme");
    });

    it("leaves projectId unset when the owning task has none (falls outside every project filter)", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([{ ...scheduledS, id: "task1", status: "dispatched" }]);
      const feed = await service.listTaskRuns();
      expect(feed.find((r) => r.runId === "researcher_1")?.projectId).toBeUndefined();
    });
  });

  describe("classification enrichment (F2c)", () => {
    it("joins the owning task's classification trace onto its run", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([
        {
          ...scheduledS,
          id: "task1",
          status: "dispatched",
          classification: {
            stage1: { kind: "department", id: "dev", name: "Dev" },
            confidence: 0.8,
            reason: "matches dev's mandate",
            matchedTerms: ["ship"],
            department: "dev",
          },
        },
      ]);
      const feed = await service.listTaskRuns();
      const run = feed.find((r) => r.runId === "researcher_1");
      expect(run?.classification?.department).toBe("dev");
      expect(run?.classification?.stage1).toEqual({
        kind: "department",
        id: "dev",
        name: "Dev",
      });
    });

    it("leaves classification unset when the owning task carries none", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([{ ...scheduledS, id: "task1", status: "dispatched" }]);
      const feed = await service.listTaskRuns();
      expect(feed.find((r) => r.runId === "researcher_1")?.classification).toBeUndefined();
    });
  });

  describe("roadmap back-ref enrichment (issue <-> run link)", () => {
    it("joins the owning task's roadmap item id + label onto its run", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([
        {
          ...scheduledS,
          id: "task1",
          status: "dispatched",
          roadmapItemId: "acme-jira-cz3tdr1-524",
          roadmapItemLabel: "CZ3TDR1-524",
        },
      ]);
      const feed = await service.listTaskRuns();
      const run = feed.find((r) => r.runId === "researcher_1");
      expect(run?.roadmapItemId).toBe("acme-jira-cz3tdr1-524");
      expect(run?.roadmapItemLabel).toBe("CZ3TDR1-524");
    });

    it("leaves both unset for a run whose task didn't come from a roadmap", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([{ ...scheduledS, id: "task1", status: "dispatched" }]);
      const run = (await service.listTaskRuns()).find((r) => r.runId === "researcher_1");
      expect(run?.roadmapItemId).toBeUndefined();
      expect(run?.roadmapItemLabel).toBeUndefined();
    });

    it("carries the back-ref on a still-QUEUED release too (the link must not blink out)", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([
        {
          ...scheduledS,
          id: "queued-task",
          status: "queued",
          roadmapItemId: "acme-jira-cz3tdr1-524",
          roadmapItemLabel: "CZ3TDR1-524",
        },
      ]);
      const run = (await service.listTaskRuns()).find((r) => r.runId === "queued-task");
      expect(run?.roadmapItemId).toBe("acme-jira-cz3tdr1-524");
      expect(run?.roadmapItemLabel).toBe("CZ3TDR1-524");
    });
  });

  describe("source PR enrichment", () => {
    const pr = { repo: "acme/api", number: 7, url: "https://github.com/acme/api/pull/7" };
    const git = { head: "feat", base: "main", headSha: "abc123" };
    const review = { ...pr, state: "posted" as const };
    const rebase = { ...pr, ...git, conflictAtStart: false, state: "pushed" as const };
    const fixCi = { ...pr, ...git, state: "pushed" as const };

    it("joins a PR-action task's source PR onto its run", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([
        { ...scheduledS, id: "task1", status: "dispatched", prRebase: rebase },
      ]);
      const run = (await service.listTaskRuns()).find((r) => r.runId === "researcher_1");
      expect(run?.sourcePr).toEqual({ kind: "rebase", ...pr });
    });

    it("joins the firing automation's id onto its run (todo-11)", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([
        { ...scheduledS, id: "task1", status: "dispatched", automationId: "nightly" },
      ]);
      const run = (await service.listTaskRuns()).find((r) => r.runId === "researcher_1");
      expect(run?.automationId).toBe("nightly");
    });

    it("leaves sourcePr unset when the task has no PR stamp", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([{ ...scheduledS, id: "task1", status: "dispatched" }]);
      const run = (await service.listTaskRuns()).find((r) => r.runId === "researcher_1");
      expect(run?.sourcePr).toBeUndefined();
    });

    it("carries sourcePr on a still-QUEUED PR-action task", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([
        { ...scheduledS, id: "queued-task", status: "queued", prReview: review },
      ]);
      const run = (await service.listTaskRuns()).find((r) => r.runId === "queued-task");
      expect(run?.sourcePr?.kind).toBe("review");
    });

    it("prefers review over fix-ci when both stamps are present", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([
        {
          ...scheduledS,
          id: "task1",
          status: "dispatched",
          prReview: review,
          prFixCi: fixCi,
        },
      ]);
      const run = (await service.listTaskRuns()).find((r) => r.runId === "researcher_1");
      expect(run?.sourcePr?.kind).toBe("review");
    });
  });

  describe("project display label (regression: was showing the run's own sandbox id)", () => {
    it("resolves a workflow run's project from its resolved projectPath, not its sandbox cwd", async () => {
      const { service } = build();
      const run = await service.getTaskRun(pipeP.workflowRunId);
      // `cwd` is "/tmp/delivery_3" (the sandbox root, named after the run itself) —
      // the display label must never equal that; it resolves via `projectPath` instead.
      expect(run.project).toBe("Acme Corp");
      expect(run.project).not.toBe("delivery_3");
    });

    it("falls back to the resolved path's basename when the project isn't registered", async () => {
      const { service, projectsStore } = build();
      projectsStore.list.mockResolvedValue([]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.project).toBe("acme");
    });

    it("shows no project for a workflow/loop run with no resolved projectPath", async () => {
      const { service } = build();
      const run = await service.getTaskRun(loopG.loopRunId);
      expect(run.project).toBe("");
    });

    it("resolves an agent run's raw project reference (an id) to its registered name", async () => {
      const { service, agentRunner } = build();
      agentRunner.listAll.mockResolvedValue([{ ...agentA, project: "acme" }, makerChild]);
      const run = await service.getTaskRun(agentA.runId);
      expect(run.project).toBe("Acme Corp");
    });

    it("the owning task's projectId wins over the kind-specific project label when both resolve", async () => {
      const { service, scheduled, workflowRunner } = build();
      // A workflow run resolved to a *different*, unregistered filesystem path than
      // the task's own engagement — the path-based fallback would read "other", but
      // the task's projectId is the authoritative display source and must win.
      workflowRunner.listAll.mockResolvedValue([
        { ...pipeP, taskId: "task-pipe", projectPath: "/repos/other" },
      ]);
      scheduled.list.mockResolvedValue([
        { ...scheduledS, id: "task-pipe", status: "dispatched", projectId: "acme" },
      ]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.project).toBe("Acme Corp");
    });

    // BUG: a roadmap release that hit the concurrency cap persists `queued` with
    // `projectId` correctly set (`TaskSchedulerService.createTask` → `storage.createQueued`
    // does thread it through), but `scheduledTaskToView` — unlike the agent/workflow/loop
    // view builders — is never passed through `resolveProjectDisplay`, so its `project`
    // display label stays the hardcoded `""` even though `projectId` resolves to a real,
    // registered project. The web reads `run.project` (not `projectId`) for the card
    // footer (`TaskCard.tsx`) and the run-detail meta cell's *value* (`RunDetail.tsx`),
    // so the operator sees a project-less card/chip for exactly a parked roadmap pickup —
    // "pickupnutý task z roadmapy nemá přiřazený projekt".
    it("resolves a QUEUED scheduled task's project display label from its projectId", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([
        { ...scheduledS, id: "queued-task", status: "queued", projectId: "acme" },
      ]);
      const run = (await service.listTaskRuns()).find((r) => r.runId === "queued-task");
      expect(run?.projectId).toBe("acme");
      expect(run?.project).toBe("Acme Corp");
    });

    it("resolves a HELD scheduled task's project display label from its projectId", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([
        { ...scheduledS, id: "held-task", status: "held", projectId: "acme" },
      ]);
      const run = (await service.listTaskRuns()).find((r) => r.runId === "held-task");
      expect(run?.projectId).toBe("acme");
      expect(run?.project).toBe("Acme Corp");
    });
  });

  describe("taskOutcomeFinishedAt (total run duration)", () => {
    it("joins the task's written-back outcome finish time onto its run", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([
        {
          ...scheduledS,
          id: "task1",
          status: "dispatched",
          outcome: { status: "done", summary: "ok", finishedAt: "2026-06-16T00:05:00.000Z" },
        },
      ]);
      const feed = await service.listTaskRuns();
      expect(feed.find((r) => r.runId === "researcher_1")?.taskOutcomeFinishedAt).toBe(
        "2026-06-16T00:05:00.000Z",
      );
    });

    it("is absent when the owning task has no written-back outcome yet", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([{ ...scheduledS, id: "task1", status: "dispatched" }]);
      const run = await service.getTaskRun(agentA.runId);
      expect(run.taskOutcomeFinishedAt).toBeUndefined();
    });
  });

  describe("PR-inbox gate after the run finished", () => {
    const addressComments = (state: "awaiting-approval" | "pushed") => ({
      repo: "acme/web",
      number: 7,
      url: "https://github.com/acme/web/pull/7",
      head: "feat",
      base: "main",
      headSha: "abc",
      state,
    });

    it("reads a done run as awaiting-approval while the task's push gate is open", async () => {
      const { service, workflowRunner, scheduled } = build();
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, status: "done", taskId: "task1" }]);
      scheduled.list.mockResolvedValue([
        {
          ...scheduledS,
          id: "task1",
          status: "dispatched",
          prAddressComments: addressComments("awaiting-approval"),
        },
      ]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.status).toBe("awaiting-approval");
    });

    it("a done run whose prFixCi awaits approval reads awaiting-approval", async () => {
      const { service, workflowRunner, scheduled } = build();
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, status: "done", taskId: "task1" }]);
      scheduled.list.mockResolvedValue([
        {
          ...scheduledS,
          id: "task1",
          status: "dispatched",
          prFixCi: addressComments("awaiting-approval"),
        },
      ]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.status).toBe("awaiting-approval");
    });

    it("stays done once the gate is decided", async () => {
      const { service, workflowRunner, scheduled } = build();
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, status: "done", taskId: "task1" }]);
      scheduled.list.mockResolvedValue([
        {
          ...scheduledS,
          id: "task1",
          status: "dispatched",
          prAddressComments: addressComments("pushed"),
        },
      ]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.status).toBe("done");
    });

    // The gate stamp is written only after the approval exists, so the approval itself
    // is the earliest signal a refetch can see.
    const approval = (runId: string, status: Approval["status"]): Approval => ({
      id: `pr-review-${runId}-${status}`,
      runId,
      kind: "pr-review",
      skill: "code-reviewer",
      action: "github.pr.review",
      detail: "post review",
      risk: "medium",
      status,
      requestedAt: "2026-06-16T00:00:00.000Z",
    });
    const dispatchedTask1 = { ...scheduledS, id: "task1", status: "dispatched" as const };

    it("a done run whose task has a pending approval reads as awaiting-approval", async () => {
      const { service, workflowRunner, scheduled, approvals } = build();
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, status: "done", taskId: "task1" }]);
      scheduled.list.mockResolvedValue([dispatchedTask1]);
      approvals.list.mockResolvedValue([approval("task1", "pending")]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.status).toBe("awaiting-approval");
    });

    it("a decided approval does not gate the run", async () => {
      const { service, workflowRunner, scheduled, approvals } = build();
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, status: "done", taskId: "task1" }]);
      scheduled.list.mockResolvedValue([dispatchedTask1]);
      approvals.list.mockResolvedValue([
        approval("task1", "approved"),
        approval("task1", "rejected"),
        approval("task1", "revised"),
      ]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.status).toBe("done");
    });

    it("a running run with a pending approval keeps running", async () => {
      const { service, workflowRunner, scheduled, approvals } = build();
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, status: "running", taskId: "task1" }]);
      scheduled.list.mockResolvedValue([dispatchedTask1]);
      approvals.list.mockResolvedValue([approval("task1", "pending")]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.status).toBe("running");
    });

    it("a parent parked on a sub-run surfaces the sub-run's gate and retries park", async () => {
      const { service, workflowRunner, approvals } = build();
      const parent = (childRunId: string): WorkflowRun => ({
        ...pipeP,
        status: "parked",
        parkedReason: "child",
        pendingChild: {
          phaseId: "generate",
          childRunId,
          attempt: 1,
          stageDir: "01_generate",
          handoffSource: "/x",
        },
      });
      const gated: WorkflowRun = {
        ...pipeP,
        workflowRunId: "child_gate",
        parentRunId: pipeP.workflowRunId,
        status: "parked",
        parkedReason: "gate",
      };
      workflowRunner.listAll.mockResolvedValue([parent("child_gate"), gated]);
      approvals.list.mockResolvedValue([{ ...approval("child_gate", "pending"), id: "gate_1" }]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run).toMatchObject({ status: "awaiting-approval", approvalId: "gate_1" });

      const failed: WorkflowRun = {
        ...gated,
        workflowRunId: "child_retries",
        parkedReason: "retries",
        parked: { phaseId: "cast", attempts: 2, failureFile: "/f" },
      };
      workflowRunner.listAll.mockResolvedValue([parent("child_retries"), failed]);
      const parked = await service.getTaskRun(pipeP.workflowRunId);
      expect(parked).toMatchObject({ status: "parked", parked: { phaseId: "cast" } });
      expect(parked.approvalId).toBeUndefined();
    });

    describe("blockedBy — the parked sub-runs of a run", () => {
      const waiting = (childRunId: string): WorkflowRun["pendingChild"] => ({
        phaseId: "generate",
        childRunId,
        attempt: 1,
        stageDir: "01_generate",
        handoffSource: null,
      });
      const child = (id: string, patch: Partial<WorkflowRun> = {}): WorkflowRun => ({
        ...pipeP,
        workflowRunId: id,
        parentRunId: "parent",
        status: "parked",
        parkedReason: "retries",
        parked: { phaseId: "cast", attempts: 2, failureFile: "/f" },
        ...patch,
      });
      const onChild = (id: string, childId: string): WorkflowRun => ({
        ...pipeP,
        workflowRunId: id,
        status: "parked",
        parkedReason: "child",
        pendingChild: waiting(childId),
      });
      const branches = (status: WorkflowRun["status"], ...ids: string[]): Partial<WorkflowRun> => ({
        status,
        ...(status === "parked" ? { parkedReason: "child" as const } : {}),
        pendingBranches: {
          phaseId: "fan",
          attempt: 1,
          stageDir: "01_fan",
          handoffSource: null,
          startedAt: pipeP.startedAt,
          branches: ids.map((id) => ({
            id: `b-${id}`,
            workflow: "w",
            childRunId: id,
            produces: `${id}.md`,
          })),
        },
      });
      const read = async (...runs: WorkflowRun[]) => {
        const { service, workflowRunner } = build();
        workflowRunner.listAll.mockResolvedValue(runs);
        return service.getTaskRun("parent");
      };

      it("names a single parked child and its phase", async () => {
        const run = await read(onChild("parent", "c1"), child("c1"));
        expect(run.blockedBy).toEqual([
          { runId: "c1", workflowId: pipeP.workflowId, name: expect.any(String), phaseId: "cast" },
        ]);
      });

      it("reports only the leaf of a nested chain", async () => {
        const run = await read(onChild("parent", "c1"), onChild("c1", "c2"), child("c2"));
        expect(run.blockedBy?.map((b) => b.runId)).toEqual(["c2"]);
      });

      it("lists every parked branch, also while a sibling still runs", async () => {
        const run = await read(
          { ...pipeP, workflowRunId: "parent", ...branches("running", "c1", "c2", "c3") },
          child("c1"),
          child("c2", { parkedReason: "gate", parked: undefined }),
          child("c3", { status: "running", parkedReason: undefined, parked: undefined }),
        );
        expect(run.blockedBy?.map((b) => b.runId)).toEqual(["c1", "c2"]);
      });

      it("skips a missing child", async () => {
        const run = await read(
          {
            ...pipeP,
            workflowRunId: "parent",
            ...branches("parked", "gone", "c1"),
          },
          child("c1"),
        );
        expect(run.blockedBy?.map((b) => b.runId)).toEqual(["c1"]);
        expect((await read(onChild("parent", "gone"))).blockedBy).toBeUndefined();
      });
    });

    it("a pending approval keyed by a raw run id does not gate another task's run", async () => {
      const { service, workflowRunner, scheduled, approvals } = build();
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, status: "done", taskId: "task1" }]);
      scheduled.list.mockResolvedValue([dispatchedTask1]);
      approvals.list.mockResolvedValue([approval(pipeP.workflowRunId, "pending")]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.status).toBe("done");
    });
  });

  describe("openFolder", () => {
    it("opens the run folder, or the named artifact instead", async () => {
      const { service, workflowRunner, opener } = build();
      await expect(service.openFolder(pipeP.workflowRunId)).resolves.toEqual({ path: "/runs/p" });
      await expect(service.openFolder(pipeP.workflowRunId, "plan.md")).resolves.toEqual({
        path: "/runs/p/02_plan/plan.md",
      });
      expect(workflowRunner.artifactPath).toHaveBeenCalledWith(pipeP.workflowRunId, "plan.md");
      expect(opener.mock.calls).toEqual([["/runs/p"], ["/runs/p/02_plan/plan.md"]]);
    });

    it("is not found for a missing artifact or a non-workflow run", async () => {
      const { service, workflowRunner, opener } = build();
      workflowRunner.artifactPath.mockResolvedValue(null);
      await expect(service.openFolder(pipeP.workflowRunId, "nope.md")).rejects.toThrow(
        TaskRunNotFoundError,
      );
      await expect(service.openFolder(agentA.runId)).rejects.toThrow(TaskRunNotFoundError);
      workflowRunner.artifactPath.mockResolvedValue("/runs/p/x.command");
      await expect(service.openFolder(pipeP.workflowRunId, "x.command")).rejects.toThrow(
        TaskRunNotFoundError,
      );
      expect(opener).not.toHaveBeenCalled();
    });
  });

  describe("filePath", () => {
    it("resolves a workflow run file via the runner", async () => {
      const { service } = build();
      await expect(service.filePath(pipeP.workflowRunId, "ok.pdf")).resolves.toBe("/run/ok.pdf");
    });

    it("is not found for a rejected path or a non-workflow run", async () => {
      const { service } = build();
      await expect(service.filePath(pipeP.workflowRunId, "../x.pdf")).rejects.toThrow(
        TaskRunNotFoundError,
      );
      await expect(service.filePath(agentA.runId, "ok.pdf")).rejects.toThrow(TaskRunNotFoundError);
    });
  });

  describe("listFiles", () => {
    it("delegates a workflow run to the runner", async () => {
      const { service, workflowRunner } = build();
      await expect(service.listFiles(pipeP.workflowRunId)).resolves.toEqual({
        entries: [],
        truncated: false,
      });
      expect(workflowRunner.listRunFiles).toHaveBeenCalledWith(pipeP.workflowRunId);
    });

    it("is not found for a non-workflow run", async () => {
      const { service } = build();
      await expect(service.listFiles(agentA.runId)).rejects.toThrow(TaskRunNotFoundError);
    });
  });

  describe("diffstat", () => {
    const files = [{ path: "a.ts", additions: 3, deletions: 1 }];

    it("maps a published PR's per-file rows onto the run", async () => {
      const { service, scheduled } = build();
      scheduled.list.mockResolvedValue([
        {
          ...scheduledS,
          id: "task1",
          status: "dispatched",
          outcome: {
            status: "done",
            summary: "ok",
            finishedAt: "2026-06-16T00:05:00.000Z",
            pr: { url: "https://example/pr/1", additions: 3, deletions: 1, files },
          },
        },
      ]);
      const run = await service.getTaskRun(agentA.runId);
      expect(run.diffstat).toEqual({ files, additions: 3, deletions: 1 });
    });

    it("exposes a workflow run's pending (PR-gate) diffstat", async () => {
      const { service, workflowRunner } = build();
      const pendingDiffstat = { files, additions: 3, deletions: 1 };
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, pendingDiffstat }]);
      const run = await service.getTaskRun(pipeP.workflowRunId);
      expect(run.diffstat).toEqual(pendingDiffstat);
    });
  });

  describe("resolveOwner — lifecycle dispatch by kind", () => {
    it("routes logs to the agent runner", async () => {
      const { service, agentRunner } = build();
      await service.getLogs("researcher_1", 0);
      expect(agentRunner.readLog).toHaveBeenCalledWith("researcher_1", 0);
    });

    it("routes stage logs to the workflow runner", async () => {
      const { service, workflowRunner } = build();
      await service.getStageLog("delivery_3", "kodér", 0);
      expect(workflowRunner.readStageLog).toHaveBeenCalledWith("delivery_3", "kodér", 0, undefined);
    });

    it("passes a stageRunId through to the workflow runner", async () => {
      const { service, workflowRunner } = build();
      await service.getStageLog("delivery_3", "kodér", 0, "delivery_3.kodér_a");
      expect(workflowRunner.readStageLog).toHaveBeenCalledWith(
        "delivery_3",
        "kodér",
        0,
        "delivery_3.kodér_a",
      );
    });

    it("routes stage-log append subscriptions to the workflow runner (SSE tail wake signal)", () => {
      const { service, workflowRunner } = build();
      const listener = () => {};
      const unsub = () => {};
      workflowRunner.onStageLogAppend.mockReturnValue(unsub);
      expect(service.onStageLogAppend("delivery_3", "kodér", listener)).toBe(unsub);
      expect(workflowRunner.onStageLogAppend).toHaveBeenCalledWith("delivery_3", "kodér", listener);
    });

    it("routes artifacts to the loop runner for a loop run", async () => {
      const { service, loopRunner } = build();
      const artifact = await service.getArtifact("ship-it_4", "verdict.txt");
      expect(loopRunner.readArtifact).toHaveBeenCalledWith("ship-it_4", "verdict.txt");
      expect(artifact).toEqual({ name: "verdict.txt", content: "ok" });
    });

    it("stops an agent, workflow, or loop run via its own runner", async () => {
      const { service, agentRunner, workflowRunner, loopRunner } = build();
      await service.stop("researcher_1");
      expect(agentRunner.stop).toHaveBeenCalledWith("researcher_1");
      await service.stop("delivery_3");
      expect(workflowRunner.stop).toHaveBeenCalledWith("delivery_3");
      await service.stop("ship-it_4");
      expect(loopRunner.stop).toHaveBeenCalledWith("ship-it_4");
    });

    it("normalizes a workflow/loop runner's own 'not stoppable' error to the unified one", async () => {
      const { service, workflowRunner, loopRunner } = build();
      workflowRunner.stop.mockRejectedValueOnce(new WorkflowRunNotStoppableError("delivery_3"));
      await expect(service.stop("delivery_3")).rejects.toBeInstanceOf(TaskRunNotStoppableError);
      loopRunner.stop.mockRejectedValueOnce(new LoopRunNotStoppableError("ship-it_4"));
      await expect(service.stop("ship-it_4")).rejects.toBeInstanceOf(TaskRunNotStoppableError);
    });

    it("resumes workflow/loop runs, refuses to resume an agent run", async () => {
      const { service, workflowRunner, loopRunner } = build();
      await service.resume("delivery_3", { note: "go" });
      expect(workflowRunner.resumeParked).toHaveBeenCalledWith("delivery_3", "go");
      await service.resume("ship-it_4", { note: "again" });
      expect(loopRunner.resumeParked).toHaveBeenCalledWith("ship-it_4", "again");
      await expect(service.resume("researcher_1")).rejects.toBeInstanceOf(TaskRunNotResumableError);
    });

    it("skipParked skips a workflow run's parked phase, 409s for other kinds", async () => {
      const { service, workflowRunner, scheduler } = build();
      workflowRunner.listAll.mockResolvedValue([
        { ...pipeP, status: "parked", parkedReason: "retries" } as WorkflowRun,
      ]);
      scheduler.holdsRunSlot.mockReturnValue(true);
      await service.skipParked("delivery_3");
      expect(workflowRunner.skipParked).toHaveBeenCalledWith("delivery_3");
      expect(scheduler.queueContinue).not.toHaveBeenCalled();
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, status: "running" } as WorkflowRun]);
      await expect(service.skipParked("delivery_3")).rejects.toBeInstanceOf(
        TaskRunNotResumableError,
      );
      await expect(service.skipParked("ship-it_4")).rejects.toBeInstanceOf(
        TaskRunNotResumableError,
      );
      await expect(service.skipParked("researcher_1")).rejects.toBeInstanceOf(
        TaskRunNotResumableError,
      );
    });

    it("queues a parked task-backed run that lost its run slot instead of resuming it uncounted", async () => {
      const { service, workflowRunner, scheduler } = build();
      const parked: WorkflowRun = { ...pipeP, status: "parked", taskId: "task9" };
      workflowRunner.listAll.mockResolvedValue([parked]);
      scheduler.holdsRunSlot.mockReturnValue(false);
      await service.resume("delivery_3", { note: "go" });
      expect(scheduler.queueContinue).toHaveBeenCalledWith("task9", {
        kind: "workflow",
        runRef: "delivery_3",
        note: "go",
        parked: true,
      });
      expect(workflowRunner.resumeParked).not.toHaveBeenCalled();
    });

    it("queues a skip for a task-backed parked run that holds no run slot", async () => {
      const { service, workflowRunner, scheduler } = build();
      workflowRunner.listAll.mockResolvedValue([
        { ...pipeP, status: "parked", parkedReason: "retries", taskId: "task9" } as WorkflowRun,
      ]);
      scheduler.holdsRunSlot.mockReturnValue(false);
      await service.skipParked("delivery_3");
      expect(scheduler.queueContinue).toHaveBeenCalledWith("task9", {
        kind: "workflow",
        runRef: "delivery_3",
        parked: true,
        skip: true,
      });
      expect(workflowRunner.skipParked).not.toHaveBeenCalled();
    });

    it("does not queue a run parked on an approval: the approval is the way in (runner's own 409)", async () => {
      const { service, workflowRunner, scheduler } = build();
      const parked: WorkflowRun = {
        ...pipeP,
        status: "parked",
        parkedReason: "approval",
        taskId: "task9",
      };
      workflowRunner.listAll.mockResolvedValue([parked]);
      workflowRunner.get.mockReturnValue(parked);
      scheduler.holdsRunSlot.mockReturnValue(false);
      await service.resume("delivery_3", { note: "go" });
      expect(scheduler.queueContinue).not.toHaveBeenCalled();
      expect(workflowRunner.resumeParked).toHaveBeenCalledWith("delivery_3", "go");
    });

    it("queues a continue of a failed task-backed workflow run instead of continuing directly", async () => {
      const { service, workflowRunner, scheduler } = build();
      const failed: WorkflowRun = { ...pipeP, status: "failed", taskId: "task9" };
      workflowRunner.listAll.mockResolvedValue([failed]);
      workflowRunner.get.mockReturnValue(failed);
      const res = await service.resume("delivery_3");
      expect(scheduler.queueContinue).toHaveBeenCalledWith("task9", {
        kind: "workflow",
        runRef: "delivery_3",
        note: undefined,
      });
      expect(workflowRunner.continueFailed).not.toHaveBeenCalled();
      expect(scheduler.createTask).not.toHaveBeenCalled();
      expect(res.runId).toBe("delivery_3");
    });

    it("continues a task-less failed workflow run directly; nothing to continue is 409", async () => {
      const { service, workflowRunner, scheduler } = build();
      const failed: WorkflowRun = { ...pipeP, status: "failed", taskId: undefined };
      workflowRunner.listAll.mockResolvedValue([failed]);
      workflowRunner.get.mockReturnValue(failed);
      workflowRunner.continueFailed.mockResolvedValueOnce(failed);
      const res = await service.resume("delivery_3");
      expect(workflowRunner.continueFailed).toHaveBeenCalledWith("delivery_3", undefined);
      expect(scheduler.queueContinue).not.toHaveBeenCalled();
      expect(res.runId).toBe("delivery_3");
      await expect(service.resume("delivery_3")).rejects.toBeInstanceOf(TaskRunNotResumableError);
    });

    it("lists a failed run once, as queued, while its task waits to continue it", async () => {
      const { service, workflowRunner, scheduled } = build();
      const failed: WorkflowRun = { ...pipeP, status: "failed", taskId: "task9" };
      workflowRunner.listAll.mockResolvedValue([failed]);
      const queued = {
        ...scheduledS,
        id: "task9",
        status: "queued" as const,
        continueRun: { kind: "workflow" as const, runRef: "delivery_3" },
      };
      scheduled.list.mockResolvedValue([queued]);
      const feed = await service.listTaskRuns();
      expect(feed.filter((r) => r.runId === "delivery_3" || r.runId === "task9")).toEqual([
        expect.objectContaining({ runId: "delivery_3", status: "queued" }),
      ]);
    });

    describe("resume modes (D-RESUME)", () => {
      const reran = (text: string) => [
        expect.objectContaining({ text, target: scheduledS.target }),
        undefined,
        undefined,
        undefined,
        true,
      ];

      it("continue on a done run is 409; fresh re-runs it as a new task with the note", async () => {
        const { service, workflowRunner, scheduler } = build();
        workflowRunner.listAll.mockResolvedValue([{ ...pipeP, status: "done", taskId: "task9" }]);
        await expect(service.resume("delivery_3")).rejects.toBeInstanceOf(TaskRunNotResumableError);
        const res = await service.resume("delivery_3", { mode: "fresh", note: "use v2" });
        expect(scheduler.createTask).toHaveBeenCalledWith(
          ...reran("do it later\n\nOperator note: use v2"),
        );
        expect(res.runId).toBe("task9");
      });

      it("fresh on a done run without a backing task is 409", async () => {
        const { service, workflowRunner } = build();
        workflowRunner.listAll.mockResolvedValue([{ ...pipeP, status: "done" }]);
        await expect(service.resume("delivery_3", { mode: "fresh" })).rejects.toBeInstanceOf(
          TaskRunNotResumableError,
        );
      });

      it("continue on an errored agent run queues a session-resuming re-run with the note", async () => {
        const { service, agentRunner, scheduler } = build();
        agentRunner.listAll.mockResolvedValue([
          { ...agentA, status: "error", taskId: "task9" },
          makerChild,
        ]);
        await service.resume("researcher_1", { note: "try again" });
        expect(scheduler.queueContinue).toHaveBeenCalledWith("task9", {
          kind: "agent",
          runRef: "researcher_1",
          note: "try again",
        });
        expect(agentRunner.rerun).not.toHaveBeenCalled();
      });

      it("fresh on an errored agent run re-runs its task, else a session-less agent re-run", async () => {
        const { service, agentRunner, scheduler } = build();
        agentRunner.listAll.mockResolvedValue([
          { ...agentA, status: "error", taskId: "task9" },
          makerChild,
        ]);
        await service.resume("researcher_1", { mode: "fresh", note: "n" });
        expect(scheduler.createTask).toHaveBeenCalledWith(
          ...reran("do it later\n\nOperator note: n"),
        );
        expect(agentRunner.rerun).not.toHaveBeenCalled();
        const fresh = build();
        fresh.agentRunner.listAll.mockResolvedValue([
          { ...agentA, status: "error", taskId: undefined },
          makerChild,
        ]);
        await fresh.service.resume("researcher_1", { mode: "fresh", note: "n" });
        expect(fresh.agentRunner.rerun).toHaveBeenCalledWith("researcher_1", {
          note: "n",
          fresh: true,
        });
      });

      it("continue on a failed workflow passes the note to the queued continue", async () => {
        const { service, workflowRunner, scheduler } = build();
        const failed: WorkflowRun = { ...pipeP, status: "failed", taskId: "task9" };
        workflowRunner.listAll.mockResolvedValue([failed]);
        await service.resume("delivery_3", { note: "fix lint" });
        expect(scheduler.queueContinue).toHaveBeenCalledWith("task9", {
          kind: "workflow",
          runRef: "delivery_3",
          note: "fix lint",
        });
      });

      it("fresh on a failed workflow skips continueFailed and re-runs the task", async () => {
        const { service, workflowRunner, scheduler } = build();
        workflowRunner.listAll.mockResolvedValue([{ ...pipeP, status: "failed", taskId: "task9" }]);
        await service.resume("delivery_3", { mode: "fresh" });
        expect(workflowRunner.continueFailed).not.toHaveBeenCalled();
        expect(scheduler.createTask).toHaveBeenCalledWith(...reran("do it later"));
      });

      it("fresh on a parked/paused workflow stops it, then re-runs the task", async () => {
        const { service, workflowRunner, scheduler } = build();
        workflowRunner.listAll.mockResolvedValue([
          { ...pipeP, status: "parked", parkedReason: "paused", taskId: "task9" },
        ]);
        await service.resume("delivery_3", { mode: "fresh", note: "restart" });
        expect(workflowRunner.stop).toHaveBeenCalledWith("delivery_3");
        expect(workflowRunner.resumeParked).not.toHaveBeenCalled();
        expect(scheduler.createTask).toHaveBeenCalledWith(
          ...reran("do it later\n\nOperator note: restart"),
        );
      });

      it("fresh on a parked workflow with no backing task is refused before stopping it", async () => {
        const { service, workflowRunner } = build();
        workflowRunner.listAll.mockResolvedValue([
          { ...pipeP, status: "parked", parkedReason: "retries" },
        ]);
        await expect(service.resume("delivery_3", { mode: "fresh" })).rejects.toBeInstanceOf(
          TaskRunNotResumableError,
        );
        expect(workflowRunner.stop).not.toHaveBeenCalled();
      });

      it("fresh on a parked loop or while pausing is 409", async () => {
        const { service, loopRunner, workflowRunner } = build();
        loopRunner.listAll.mockResolvedValue([{ ...loopG, status: "parked" }]);
        await expect(service.resume("ship-it_4", { mode: "fresh" })).rejects.toBeInstanceOf(
          TaskRunNotResumableError,
        );
        workflowRunner.listAll.mockResolvedValue([{ ...pipeP, pauseRequested: true }]);
        await expect(service.resume("delivery_3", { mode: "fresh" })).rejects.toBeInstanceOf(
          TaskRunNotResumableError,
        );
        expect(workflowRunner.cancelPause).not.toHaveBeenCalled();
      });
    });

    it("pauses a workflow run; agent/loop runs and refused pauses are not pausable", async () => {
      const { service, workflowRunner } = build();
      await service.pause("delivery_3");
      expect(workflowRunner.requestPause).toHaveBeenCalledWith("delivery_3");
      await expect(service.pause("researcher_1")).rejects.toBeInstanceOf(TaskRunNotPausableError);
      await expect(service.pause("ship-it_4")).rejects.toBeInstanceOf(TaskRunNotPausableError);
      workflowRunner.requestPause.mockRejectedValueOnce(
        new WorkflowRunNotPausableError("delivery_3"),
      );
      await expect(service.pause("delivery_3")).rejects.toBeInstanceOf(TaskRunNotPausableError);
    });

    it("maps a paused park to status paused and carries pauseRequested", async () => {
      const { service, workflowRunner } = build();
      workflowRunner.listAll.mockResolvedValue([
        { ...pipeP, status: "parked", parkedReason: "paused" },
      ]);
      expect((await service.getTaskRun("delivery_3")).status).toBe("paused");
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, pauseRequested: true }]);
      const pausing = await service.getTaskRun("delivery_3");
      expect(pausing.status).toBe("running");
      expect(pausing.pauseRequested).toBe(true);
    });

    it("resume while pausing withdraws the pause; a paused run resumes in place", async () => {
      const { service, workflowRunner } = build();
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, pauseRequested: true }]);
      await service.resume("delivery_3");
      expect(workflowRunner.cancelPause).toHaveBeenCalledWith("delivery_3");
      expect(workflowRunner.resumeParked).not.toHaveBeenCalled();
      workflowRunner.listAll.mockResolvedValue([
        { ...pipeP, status: "parked", parkedReason: "paused" },
      ]);
      await service.resume("delivery_3", { note: "carry on" });
      expect(workflowRunner.resumeParked).toHaveBeenCalledWith("delivery_3", "carry on");
    });

    it("queues a message on a workflow run; other kinds and refusals are 409 material", async () => {
      const { service, workflowRunner } = build();
      await service.sendMessage("delivery_3", { text: "use pnpm", to: "all" });
      expect(workflowRunner.addOperatorMessage).toHaveBeenCalledWith("delivery_3", {
        text: "use pnpm",
        to: "all",
      });
      await expect(
        service.sendMessage("researcher_1", { text: "hi", to: "all" }),
      ).rejects.toBeInstanceOf(TaskRunNotMessageableError);
      workflowRunner.addOperatorMessage.mockRejectedValueOnce(
        new WorkflowRunNotMessageableError("delivery_3"),
      );
      await expect(
        service.sendMessage("delivery_3", { text: "hi", to: "all" }),
      ).rejects.toBeInstanceOf(TaskRunNotMessageableError);
    });

    it("maps the run's operator messages onto the view", async () => {
      const { service, workflowRunner } = build();
      const operatorMessages = [{ id: "m1", text: "hi", to: "all", at: AT }];
      workflowRunner.listAll.mockResolvedValue([{ ...pipeP, operatorMessages }]);
      expect((await service.getTaskRun("delivery_3")).messages).toEqual(operatorMessages);
    });

    it("deletes via the owning runner", async () => {
      const { service, workflowRunner } = build();
      await service.delete("delivery_3");
      expect(workflowRunner.delete).toHaveBeenCalledWith("delivery_3");
    });
  });

  describe("listArchivedTaskRuns / getArchiveCounts (the /archiv page's server-side feed)", () => {
    const doneA: AgentRun = {
      ...agentA,
      runId: "a_done_1",
      status: "done",
      startedAt: "2026-06-10T00:00:00.000Z",
      title: "Ship the release",
      project: "billing-svc",
    };
    const errorA: AgentRun = {
      ...agentA,
      runId: "a_error_2",
      status: "error",
      startedAt: "2026-06-11T00:00:00.000Z",
      title: "Rotate secrets",
      project: "auth-svc",
    };
    const interruptedA: AgentRun = {
      ...agentA,
      runId: "a_interrupted_3",
      status: "interrupted",
      startedAt: "2026-06-12T00:00:00.000Z",
      title: "Cancelled task",
      project: "checkout-svc",
    };
    // A mid-run pause, not an archived state (D9) — must never surface here.
    const pausedA: AgentRun = {
      ...agentA,
      runId: "a_paused_4",
      status: "paused-limit",
      startedAt: "2026-06-13T00:00:00.000Z",
    };
    const runningA: AgentRun = {
      ...agentA,
      runId: "a_running_5",
      status: "running",
      startedAt: "2026-06-14T00:00:00.000Z",
    };

    const devWorkflowDef = {
      id: "dev-deploy",
      name: "Dev Deploy",
      department: "dev",
    } as Workflow;
    const devRun: WorkflowRun = {
      ...pipeP,
      workflowRunId: "dev_1",
      workflowId: "dev-deploy",
      status: "done",
      startedAt: "2026-06-15T00:00:00.000Z",
    };

    it("returns only archived statuses, newest-first (excludes paused-limit and running)", async () => {
      const { service, agentRunner } = build();
      agentRunner.listAll.mockResolvedValue([doneA, errorA, interruptedA, pausedA, runningA]);
      const page = await service.listArchivedTaskRuns({});
      expect(page.items.map((r) => r.runId)).toEqual(["a_interrupted_3", "a_error_2", "a_done_1"]);
    });

    it("paginates with a cursor, one item at a time, until exhausted", async () => {
      const { service, agentRunner } = build();
      agentRunner.listAll.mockResolvedValue([doneA, errorA, interruptedA]);

      const page1 = await service.listArchivedTaskRuns({ limit: 1 });
      expect(page1.items.map((r) => r.runId)).toEqual(["a_interrupted_3"]);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = await service.listArchivedTaskRuns({ limit: 1, before: page1.nextCursor! });
      expect(page2.items.map((r) => r.runId)).toEqual(["a_error_2"]);
      expect(page2.nextCursor).not.toBeNull();

      const page3 = await service.listArchivedTaskRuns({ limit: 1, before: page2.nextCursor! });
      expect(page3.items.map((r) => r.runId)).toEqual(["a_done_1"]);
      expect(page3.nextCursor).toBeNull();
    });

    it("searches every archived run's title, not just an already-loaded page", async () => {
      const { service, agentRunner } = build();
      agentRunner.listAll.mockResolvedValue([doneA, errorA, interruptedA]);
      const page = await service.listArchivedTaskRuns({ search: "rotate" });
      expect(page.items.map((r) => r.runId)).toEqual(["a_error_2"]);
    });

    it("searches the run's project too", async () => {
      const { service, agentRunner } = build();
      agentRunner.listAll.mockResolvedValue([doneA, errorA, interruptedA]);
      const page = await service.listArchivedTaskRuns({ search: "billing" });
      expect(page.items.map((r) => r.runId)).toEqual(["a_done_1"]);
    });

    it("filters by department — a workflow run's department, or the explicit 'none' bucket", async () => {
      const { service, agentRunner, workflowRunner, workflowsStore } = build();
      agentRunner.listAll.mockResolvedValue([doneA]);
      workflowRunner.listAll.mockResolvedValue([devRun]);
      workflowsStore.list.mockResolvedValue([devWorkflowDef]);

      const devOnly = await service.listArchivedTaskRuns({ departments: ["dev"] });
      expect(devOnly.items.map((r) => r.runId)).toEqual(["dev_1"]);

      const noneOnly = await service.listArchivedTaskRuns({ departments: [NO_DEPARTMENT] });
      expect(noneOnly.items.map((r) => r.runId)).toEqual(["a_done_1"]);

      const both = await service.listArchivedTaskRuns({});
      expect(both.items.map((r) => r.runId).sort()).toEqual(["a_done_1", "dev_1"]);
    });

    it("todo-14: `statuses` widens the feed past the archived set", async () => {
      const { service, agentRunner } = build();
      agentRunner.listAll.mockResolvedValue([doneA, runningA, pausedA]);
      const page = await service.listArchivedTaskRuns({
        statuses: ["running", "done"],
        kind: "agent",
      });
      expect(page.items.map((r) => r.runId)).toEqual(["a_running_5", "a_done_1"]);
      const counts = await service.getArchiveCounts({ statuses: ["paused-limit"] });
      expect(counts.total).toBe(1);
    });

    it("todo-14: filters by projectId and kind", async () => {
      const { service, agentRunner, workflowRunner } = build();
      agentRunner.listAll.mockResolvedValue([doneA]);
      workflowRunner.listAll.mockResolvedValue([devRun]);
      const wf = await service.listArchivedTaskRuns({ kind: "workflow" });
      expect(wf.items.map((r) => r.runId)).toEqual(["dev_1"]);
      const none = await service.listArchivedTaskRuns({ project: "no-such-project" });
      expect(none.items).toEqual([]);
    });

    it("todo-14: filters by company through the run's project", async () => {
      const { service, agentRunner, projectsStore, scheduled } = build();
      projectsStore.list.mockResolvedValue([{ ...acmeProject, companyId: "c1" }]);
      scheduled.list.mockResolvedValue([
        { ...scheduledS, id: "task1", status: "dispatched", projectId: "acme" },
      ]);
      agentRunner.listAll.mockResolvedValue([
        { ...doneA, taskId: "task1" },
        { ...errorA, taskId: undefined },
      ]);
      const c1 = await service.listArchivedTaskRuns({ company: "c1" });
      expect(c1.items.map((r) => r.runId)).toEqual(["a_done_1"]);
      const other = await service.listArchivedTaskRuns({ company: "c2" });
      expect(other.items).toEqual([]);
    });

    it("todo-12: `excludeAutomations` drops automation-fired runs", async () => {
      const { service, agentRunner, scheduled } = build();
      scheduled.list.mockResolvedValue([
        { ...scheduledS, id: "task1", status: "dispatched", automationId: "nightly" },
      ]);
      agentRunner.listAll.mockResolvedValue([
        { ...doneA, taskId: "task1" },
        { ...errorA, taskId: undefined },
      ]);
      const manual = await service.listArchivedTaskRuns({ excludeAutomations: true });
      expect(manual.items.map((r) => r.runId)).toEqual(["a_error_2"]);
      const all = await service.listArchivedTaskRuns({});
      expect(all.items).toHaveLength(2);
    });

    it("todo-14: `sort` orders the whole set and pages with an offset cursor", async () => {
      const { service, agentRunner } = build();
      agentRunner.listAll.mockResolvedValue([
        { ...doneA, costUsd: 2 },
        { ...errorA, costUsd: 5 },
        { ...interruptedA, costUsd: 1 },
      ]);
      const p1 = await service.listArchivedTaskRuns({ sort: "cost", dir: "desc", limit: 2 });
      expect(p1.items.map((r) => r.runId)).toEqual(["a_error_2", "a_done_1"]);
      expect(p1.nextCursor).toBe("@2");
      const p2 = await service.listArchivedTaskRuns({
        sort: "cost",
        dir: "desc",
        limit: 2,
        before: p1.nextCursor!,
      });
      expect(p2.items.map((r) => r.runId)).toEqual(["a_interrupted_3"]);
      expect(p2.nextCursor).toBeNull();
      const byTitle = await service.listArchivedTaskRuns({ sort: "title", dir: "asc" });
      expect(byTitle.items.map((r) => r.runId)).toEqual([
        "a_interrupted_3",
        "a_error_2",
        "a_done_1",
      ]);
      // A garbage offset cursor starts from the top rather than throwing.
      const bad = await service.listArchivedTaskRuns({ sort: "title", before: "@nope" });
      expect(bad.items).toHaveLength(3);
    });

    it("counts archived runs per department (search-scoped) plus the unsearched total", async () => {
      const { service, agentRunner, workflowRunner, workflowsStore } = build();
      agentRunner.listAll.mockResolvedValue([doneA, runningA]);
      workflowRunner.listAll.mockResolvedValue([devRun]);
      workflowsStore.list.mockResolvedValue([devWorkflowDef]);

      const counts = await service.getArchiveCounts({});
      expect(counts.total).toBe(2);
      expect(counts.counts).toEqual({ dev: 1, [NO_DEPARTMENT]: 1 });
    });

    it("counts stay search-scoped while total ignores search entirely", async () => {
      const { service, agentRunner, workflowRunner, workflowsStore } = build();
      agentRunner.listAll.mockResolvedValue([doneA]);
      workflowRunner.listAll.mockResolvedValue([devRun]);
      workflowsStore.list.mockResolvedValue([devWorkflowDef]);

      const counts = await service.getArchiveCounts({ search: "nothing-matches-this" });
      expect(counts.counts).toEqual({});
      expect(counts.total).toBe(2);
    });
  });

  describe("getChanges — the run's own diff", () => {
    const withWorkspace = { branch: "zibby/x", path: "/wt/x", baseRef: "base1" };
    const wfRun = { ...pipeP, taskId: "task9", workspace: withWorkspace };

    it("diffs from the PR gate head sha when the task has one", async () => {
      const { service, workflowRunner, scheduled, workspace } = build();
      workflowRunner.listAll.mockResolvedValue([wfRun]);
      scheduled.get.mockResolvedValue({ ...scheduledS, prFixCi: { headSha: "head9" } } as never);
      await expect(service.getChanges("delivery_3")).resolves.toEqual({
        diff: "d",
        truncated: false,
      });
      expect(workspace.runChanges).toHaveBeenCalledWith({
        worktreePath: "/wt/x",
        repoPath: acmeProject.path,
        branch: "zibby/x",
        from: "head9",
        baseRef: "base1",
      });
    });

    it("falls back to the workspace baseRef without a PR gate", async () => {
      const { service, workflowRunner, workspace } = build();
      workflowRunner.listAll.mockResolvedValue([wfRun]);
      await service.getChanges("delivery_3");
      expect(workspace.runChanges).toHaveBeenCalledWith(expect.objectContaining({ from: "base1" }));
    });

    it("resolves a historic run from disk when the in-memory get() throws", async () => {
      const { service, workflowRunner, workspace } = build();
      workflowRunner.get.mockImplementation(() => {
        throw new Error("WorkflowRunNotFoundError");
      });
      workflowRunner.listAll.mockResolvedValue([wfRun]);
      await expect(service.getChanges("delivery_3")).resolves.toEqual({
        diff: "d",
        truncated: false,
      });
      expect(workspace.runChanges).toHaveBeenCalled();
    });

    it("is null for a workflow run driven by a loop (the loop shows the cumulative diff)", async () => {
      const { service, workflowRunner, loopRunner, workspace } = build();
      workflowRunner.listAll.mockResolvedValue([wfRun]);
      loopRunner.listAll.mockResolvedValue([
        {
          ...loopG,
          iterations: [
            { ...loopG.iterations[0]!, makerKind: "workflow", makerRunRef: "delivery_3" },
          ],
        },
      ]);
      await expect(service.getChanges("delivery_3")).resolves.toBeNull();
      expect(workspace.runChanges).not.toHaveBeenCalled();
    });

    it("is null when the task lookup fails for a reason other than not-found", async () => {
      const { service, workflowRunner, scheduled, workspace } = build();
      workflowRunner.listAll.mockResolvedValue([wfRun]);
      scheduled.get.mockRejectedValue(new Error("disk on fire"));
      await expect(service.getChanges("delivery_3")).resolves.toBeNull();
      expect(workspace.runChanges).not.toHaveBeenCalled();
    });

    it("uses baseRef when the task is gone (not-found)", async () => {
      const { service, workflowRunner, scheduled, workspace } = build();
      workflowRunner.listAll.mockResolvedValue([wfRun]);
      scheduled.get.mockRejectedValue(new ScheduledTaskNotFoundError("task9"));
      await service.getChanges("delivery_3");
      expect(workspace.runChanges).toHaveBeenCalledWith(expect.objectContaining({ from: "base1" }));
    });

    it("is null without a workspace, and for an unknown run", async () => {
      const { service, workspace } = build();
      await expect(service.getChanges("delivery_3")).resolves.toBeNull();
      await expect(service.getChanges("nope")).resolves.toBeNull();
      expect(workspace.runChanges).not.toHaveBeenCalled();
    });
  });

  describe("handover", () => {
    const target = { kind: "workflow" as const, id: "delivery", name: "Delivery" };
    const doneTask: ScheduledTask = {
      ...scheduledS,
      id: "task9",
      status: "dispatched",
      text: "implement login",
      paths: ["/repos/acme"],
      projectId: "acme",
      output: { type: "pr" },
      outcome: {
        status: "error",
        summary: "ran out of retries",
        finishedAt: AT,
        pr: { url: "https://github.com/acme/api/pull/7", additions: 3, deletions: 1 },
      },
    };

    function failedWorkflow() {
      const h = build();
      h.workflowRunner.listAll.mockResolvedValue([
        {
          ...pipeP,
          status: "failed",
          taskId: "task9",
          workspace: { branch: "zibby/delivery_3", path: "/wt/delivery_3", baseRef: "abc" },
        },
      ]);
      h.scheduled.list.mockResolvedValue([doneTask]);
      h.scheduled.get.mockResolvedValue(doneTask);
      return h;
    }

    it("creates a task for the explicit target with loop, run folder, artifacts and note", async () => {
      const { service, scheduler } = failedWorkflow();
      const res = await service.handover("delivery_3", { target, note: "finish it in delivery" });
      expect(scheduler.createTask).toHaveBeenCalledOnce();
      const [input, , projectId, , interactive] = scheduler.createTask.mock.calls[0] as unknown as [
        { text: string; target: unknown; paths: string[]; output: unknown },
        unknown,
        string,
        unknown,
        boolean,
      ];
      expect(input.target).toEqual(target);
      expect(input.paths).toEqual(["/repos/acme"]);
      expect(input.output).toEqual({ type: "pr" });
      expect(projectId).toBe("acme");
      expect(interactive).toBe(true);
      expect(input.text).toMatch(/^implement login/);
      expect(input.text).toContain("delivery_3");
      expect(input.text).toContain("/runs/p");
      expect(input.text).toContain("https://github.com/acme/api/pull/7");
      expect(input.text).toContain("zibby/delivery_3");
      expect(input.text).toContain("ran out of retries");
      expect(input.text).toContain("finish it in delivery");
      // The mock's created task (task9) is the original's task, so it resolves to that run.
      expect(res.runId).toBe("delivery_3");
    });

    it("starts the new worktree from the original branch server-side, never a reset in the text", async () => {
      const { service, scheduler, workspace } = failedWorkflow();
      await service.handover("delivery_3", { target });
      expect(workspace.branchExists).toHaveBeenCalledWith("/wt/delivery_3", "zibby/delivery_3");
      const [input] = scheduler.createTask.mock.calls[0] as unknown as [
        { text: string; baseBranch?: string },
      ];
      expect(input.baseBranch).toBe("zibby/delivery_3");
      expect(input.text).not.toContain("reset");
      expect(input.text).toContain("already starts from zibby/delivery_3");
    });

    it("an unresolvable original branch starts normally and says so", async () => {
      const { service, scheduler, workspace } = failedWorkflow();
      workspace.branchExists.mockResolvedValue(false);
      await service.handover("delivery_3", { target });
      const [input] = scheduler.createTask.mock.calls[0] as unknown as [
        { text: string; baseBranch?: string },
      ];
      expect(input.baseBranch).toBeUndefined();
      expect(input.text).toContain("could not be resolved");
    });

    it("stops a run that would resume on its own before handing it over", async () => {
      const h = failedWorkflow();
      h.workflowRunner.listAll.mockResolvedValue([
        { ...pipeP, status: "paused-limit", taskId: "task9" },
      ]);
      const order: string[] = [];
      h.workflowRunner.stop.mockImplementation(async () => {
        order.push("stop");
      });
      h.scheduler.createTask.mockImplementation(async () => {
        order.push("create");
        return { outcome: "dispatched", runRef: "delivery_3" } as never;
      });
      await h.service.handover("delivery_3", { target });
      expect(order).toEqual(["stop", "create"]);
    });

    it("refuses when the self-resuming run cannot be stopped (409)", async () => {
      const h = failedWorkflow();
      h.workflowRunner.listAll.mockResolvedValue([
        { ...pipeP, status: "paused-limit", taskId: "task9" },
      ]);
      h.workflowRunner.stop.mockRejectedValue(new WorkflowRunNotStoppableError("delivery_3"));
      await expect(h.service.handover("delivery_3", { target })).rejects.toBeInstanceOf(
        TaskRunNotHandoverableError,
      );
      expect(h.scheduler.createTask).not.toHaveBeenCalled();
    });

    it("keeps the composed text within the 8000-char task cap", async () => {
      const h = failedWorkflow();
      h.scheduled.get.mockResolvedValue({ ...doneTask, text: "x".repeat(8000) });
      await h.service.handover("delivery_3", { target });
      const [input] = h.scheduler.createTask.mock.calls[0] as unknown as [{ text: string }];
      expect(input.text.length).toBeLessThanOrEqual(8000);
      expect(input.text).toContain("delivery_3");
    });

    it("falls back to the run prompt when the run has no backing task", async () => {
      const { service, agentRunner, scheduler } = build();
      agentRunner.listAll.mockResolvedValue([
        { ...agentA, status: "error", taskId: undefined },
        makerChild,
      ]);
      await service.handover("researcher_1", { target });
      const [input] = scheduler.createTask.mock.calls[0] as unknown as [{ text: string }];
      expect(input.text).toMatch(/^dig into X/);
      expect(input.text).toContain("/tmp/acme");
    });

    it("refuses a run that is still running (409)", async () => {
      const { service, scheduler } = build();
      await expect(service.handover("delivery_3", { target })).rejects.toBeInstanceOf(
        TaskRunNotHandoverableError,
      );
      expect(scheduler.createTask).not.toHaveBeenCalled();
    });
  });
});
