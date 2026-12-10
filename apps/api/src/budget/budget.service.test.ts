import type { AgentRun, Limits, Project, WorkflowRun } from "@zibby/contracts";
import { describe, expect, it, vi } from "vitest";
import { ProjectNotFoundError } from "../projects/projects.errors";
import { BudgetService } from "./budget.service";

const fakeLogger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};

const limits = (over: Partial<Limits> = {}): Limits => ({
  rolling: { usedPct: 10, resetsAt: null },
  weekly: { usedPct: 10, resetsAt: null },
  capturedAt: null,
  stale: false,
  ...over,
});

const zeroCostStats = async () => ({ sum: 0, count: 0 });

interface Deps {
  ledger?: Partial<{
    countDaily: () => Promise<number>;
    countWeekly: () => Promise<number>;
    countMonthly: () => Promise<number>;
    sumCostDaily: () => Promise<{ sum: number; count: number }>;
    sumCostWeekly: () => Promise<{ sum: number; count: number }>;
    sumCostMonthly: () => Promise<{ sum: number; count: number }>;
    record: () => Promise<void>;
    recordCost: () => Promise<void>;
  }>;
  config?: { read: () => Promise<Record<string, number>> };
  project?: Project | null;
  limitsSnapshot?: () => Promise<Limits>;
  agentRuns?: AgentRun[];
  workflowRuns?: WorkflowRun[];
  /** Phase 70: override the effective budget the resolver returns (default: echoes `project.budget`). */
  resolveBudget?: (project: Project) => Promise<Project["budget"]>;
  /** O-08: capture `activity.record` calls; defaults to a no-op spy. */
  activityRecord?: ReturnType<typeof vi.fn>;
}

function build(deps: Deps = {}): BudgetService {
  const ledger = {
    countDaily: deps.ledger?.countDaily ?? (async () => 0),
    countWeekly: deps.ledger?.countWeekly ?? (async () => 0),
    countMonthly: deps.ledger?.countMonthly ?? (async () => 0),
    sumCostDaily: deps.ledger?.sumCostDaily ?? zeroCostStats,
    sumCostWeekly: deps.ledger?.sumCostWeekly ?? zeroCostStats,
    sumCostMonthly: deps.ledger?.sumCostMonthly ?? zeroCostStats,
    record: deps.ledger?.record ?? (async () => {}),
    recordCost: deps.ledger?.recordCost ?? (async () => {}),
  };
  const config = deps.config ?? { read: async () => ({}) };
  const projects = {
    get: async (id: string) => {
      if (deps.project && deps.project.id === id) return deps.project;
      throw new ProjectNotFoundError(id);
    },
    list: async () => (deps.project ? [deps.project] : []),
  };
  const limitsService = { snapshot: deps.limitsSnapshot ?? (async () => limits()) };
  const agentRunner = { listRunning: () => deps.agentRuns ?? [] };
  const workflowRunner = { list: () => deps.workflowRuns ?? [] };
  const tasks = { list: async () => [] };
  // Phase 70: with no `resolveBudget` override, the fake just echoes `project.budget`
  // through (no company in play), matching BudgetService's pre-Phase-70 direct-access
  // behavior exactly. The resolver's own merge rules are unit-tested in
  // resolved-project.helpers.test.ts; `resolveBudget` below covers BudgetService
  // actually routing through the resolver rather than reading `project.budget` itself.
  const resolved = { resolveBudget: deps.resolveBudget ?? (async (p: Project) => p.budget) };
  const activity = { record: deps.activityRecord ?? vi.fn(async () => {}) };
  return new BudgetService(
    ledger as never,
    config as never,
    projects as never,
    resolved as never,
    limitsService as never,
    agentRunner as never,
    workflowRunner as never,
    tasks as never,
    activity as never,
    fakeLogger as never,
  );
}

const project = (budget: Project["budget"]): Project => ({
  id: "alpha",
  name: "Alpha",
  path: "/work/alpha",
  budget,
});

describe("BudgetService.check — caps arithmetic", () => {
  it("ok when the project has no budget", async () => {
    const svc = build({ project: project(undefined) });
    expect(await svc.check("alpha")).toEqual({ ok: true });
  });

  it("Phase 70: enforces the resolver's EFFECTIVE budget, not the project's own raw `budget`", async () => {
    // The project itself has NO budget set at all — a company-inherited daily cap
    // (surfaced only via the resolver) must still be enforced. Proves `check()`
    // routes through ResolvedProjectService.resolveBudget rather than `project.budget`.
    const svc = build({
      project: project(undefined),
      resolveBudget: async () => ({ dailyRuns: 2 }),
      ledger: { countDaily: async () => 2 },
    });
    const result = await svc.check("alpha");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("project-daily");
  });

  it("ok when under the daily cap", async () => {
    const svc = build({
      project: project({ dailyRuns: 2 }),
      ledger: { countDaily: async () => 1 },
    });
    expect(await svc.check("alpha")).toEqual({ ok: true });
  });

  it("over when the daily cap is reached", async () => {
    const svc = build({
      project: project({ dailyRuns: 2 }),
      ledger: { countDaily: async () => 2 },
    });
    const result = await svc.check("alpha");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("project-daily");
  });

  it("over when the weekly cap is reached", async () => {
    const svc = build({
      project: project({ weeklyRuns: 5 }),
      ledger: { countWeekly: async () => 5 },
    });
    const result = await svc.check("alpha");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("project-weekly");
  });

  it("over when the monthly cap is reached", async () => {
    const svc = build({
      project: project({ monthlyRuns: 20 }),
      ledger: { countMonthly: async () => 20 },
    });
    const result = await svc.check("alpha");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("project-monthly");
  });

  it("ok when under the monthly cap", async () => {
    const svc = build({
      project: project({ monthlyRuns: 20 }),
      ledger: { countMonthly: async () => 5 },
    });
    expect(await svc.check("alpha")).toEqual({ ok: true });
  });

  it("ok for an unattributed dispatch (no projectId, no global pause)", async () => {
    const svc = build();
    expect(await svc.check(undefined)).toEqual({ ok: true });
  });
});

describe("BudgetService.check — global ceiling", () => {
  it("holds when a non-stale window is at the pause threshold", async () => {
    const svc = build({
      config: { read: async () => ({ pauseAtRollingPct: 80 }) },
      limitsSnapshot: async () => limits({ rolling: { usedPct: 85, resetsAt: null } }),
    });
    const result = await svc.check(undefined);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("global");
  });

  it("never holds a dispatch that runs off the Claude subscription (A16/A18)", async () => {
    const svc = build({
      config: { read: async () => ({ pauseAtRollingPct: 80, pauseAtWeeklyPct: 80 }) },
      limitsSnapshot: async () =>
        limits({
          rolling: { usedPct: 100, resetsAt: null },
          weekly: { usedPct: 100, resetsAt: null },
        }),
    });
    expect(await svc.check(undefined, new Date(), { offClaude: true })).toEqual({ ok: true });
    expect((await svc.check(undefined, new Date(), { offClaude: false })).ok).toBe(false);
  });

  it("still enforces the project's own run caps off Claude", async () => {
    const svc = build({
      project: project({ dailyRuns: 1 }),
      ledger: { countDaily: async () => 1 },
    });
    const result = await svc.check("alpha", new Date(), { offClaude: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("project-daily");
  });

  it("ignores the threshold when the reading is stale", async () => {
    const svc = build({
      config: { read: async () => ({ pauseAtRollingPct: 80 }) },
      limitsSnapshot: async () => limits({ rolling: { usedPct: 95, resetsAt: null }, stale: true }),
    });
    expect(await svc.check(undefined)).toEqual({ ok: true });
  });
});

describe("BudgetService.check — fail-closed", () => {
  it("holds (over global) when the limits snapshot throws", async () => {
    const svc = build({
      limitsSnapshot: async () => {
        throw new Error("network down");
      },
    });
    const result = await svc.check("alpha");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("global");
  });

  it("a project that does not exist has no project caps", async () => {
    expect((await build().check("ghost")).ok).toBe(true);
  });

  it("holds (over global) when the project's budget can't be read (not a missing project)", async () => {
    const svc = build({
      project: project({ dailyRuns: 1 }),
      resolveBudget: async () => {
        throw new Error("EACCES");
      },
    });
    const result = await svc.check("alpha");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("global");
  });

  it("holds (over global) when the ledger is unreadable", async () => {
    const svc = build({
      project: project({ dailyRuns: 1 }),
      ledger: {
        countDaily: async () => {
          throw new Error("EACCES");
        },
      },
    });
    const result = await svc.check("alpha");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("global");
  });
});

describe("BudgetService.check — dollar caps (Phase 12)", () => {
  it("ok when under the daily cost cap", async () => {
    const svc = build({
      project: project({ dailyCostCapUsd: 10 }),
      ledger: { sumCostDaily: async () => ({ sum: 4, count: 2 }) }, // avg 2 → estimate 6
    });
    expect(await svc.check("alpha")).toEqual({ ok: true });
  });

  it("over when spent + average run cost would cross the daily cost cap, and carries metrics", async () => {
    const svc = build({
      project: project({ dailyCostCapUsd: 10 }),
      ledger: { sumCostDaily: async () => ({ sum: 9, count: 3 }) }, // avg 3 → estimate 12
    });
    const result = await svc.check("alpha");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.over).toBe("project-daily-cost");
    expect(result.metrics).toEqual({ costUsd: 12, capUsd: 10 });
  });

  it("over when the weekly cost cap is crossed", async () => {
    const svc = build({
      project: project({ weeklyCostCapUsd: 5 }),
      ledger: { sumCostWeekly: async () => ({ sum: 6, count: 1 }) }, // avg 6 → estimate 12
    });
    const result = await svc.check("alpha");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("project-weekly-cost");
  });

  it("over when the monthly cost cap is crossed", async () => {
    const svc = build({
      project: project({ monthlyCostCapUsd: 20 }),
      ledger: { sumCostMonthly: async () => ({ sum: 21, count: 1 }) },
    });
    const result = await svc.check("alpha");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("project-monthly-cost");
  });

  it("with no cost line yet, the estimate is spent-only (avg 0) and stays under the cap", async () => {
    const svc = build({
      project: project({ dailyCostCapUsd: 1 }),
      ledger: { sumCostDaily: async () => ({ sum: 0, count: 0 }) },
    });
    expect(await svc.check("alpha")).toEqual({ ok: true });
  });

  it("does not run the cost check at all when no dollar cap is set", async () => {
    const sumCostDaily = vi.fn(async () => ({ sum: 0, count: 0 }));
    const svc = build({
      project: project({ dailyRuns: 5 }),
      ledger: { countDaily: async () => 0, sumCostDaily },
    });
    expect(await svc.check("alpha")).toEqual({ ok: true });
    expect(sumCostDaily).not.toHaveBeenCalled();
  });

  it("holds (over global) when the cost ledger is unreadable (fail-closed)", async () => {
    const svc = build({
      project: project({ dailyCostCapUsd: 10 }),
      ledger: {
        sumCostDaily: async () => {
          throw new Error("EACCES");
        },
      },
    });
    const result = await svc.check("alpha");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.over).toBe("global");
  });
});

describe("BudgetService.status — monthly", () => {
  it("includes a month-to-date window with its cap", async () => {
    const svc = build({
      project: project({ monthlyRuns: 30 }),
      ledger: { countMonthly: async () => 7 },
    });
    const status = await svc.status();
    expect(status.projects[0]?.monthly).toEqual({ used: 7, cap: 30 });
  });
});

describe("BudgetService.status — cost windows (Phase 12)", () => {
  it("reports spentUsd + capUsd for a project with a dollar cap set", async () => {
    const svc = build({
      project: project({ dailyCostCapUsd: 10 }),
      ledger: { sumCostDaily: async () => ({ sum: 3.5, count: 2 }) },
    });
    const status = await svc.status();
    expect(status.projects[0]?.dailyCost).toEqual({ spentUsd: 3.5, capUsd: 10 });
  });

  it("still reports spentUsd with no capUsd when the project has no dollar cap", async () => {
    const svc = build({
      project: project({ dailyRuns: 5 }),
      ledger: { sumCostDaily: async () => ({ sum: 1.2, count: 1 }) },
    });
    const status = await svc.status();
    expect(status.projects[0]?.dailyCost).toEqual({ spentUsd: 1.2 });
  });
});

describe("BudgetService.recordCost", () => {
  it("appends a cost line via the ledger", async () => {
    const recordCost = vi.fn(async () => {});
    const svc = build({ ledger: { recordCost } });
    await svc.recordCost({
      projectId: "alpha",
      taskId: "t1",
      runRef: "r1",
      kind: "agent",
      costUsd: 0.4,
    });
    expect(recordCost).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "alpha", runRef: "r1", costUsd: 0.4 }),
      expect.any(Date),
    );
  });

  it("swallows a ledger write failure — best-effort, never throws", async () => {
    const svc = build({
      ledger: {
        recordCost: async () => {
          throw new Error("disk full");
        },
      },
    });
    await expect(
      svc.recordCost({ projectId: "alpha", runRef: "r1", kind: "agent", costUsd: 1 }),
    ).resolves.toBeUndefined();
  });
});

describe("BudgetService.countRunning", () => {
  const agent = (over: Partial<AgentRun>): AgentRun => ({
    runId: "a1",
    agentId: "x",
    status: "running",
    pct: 0,
    title: "",
    prompt: "",
    project: "alpha",
    files: [],
    cwd: "/t",
    startedAt: new Date().toISOString(),
    pid: 1,
    logFile: "/t.log",
    ...over,
  });
  const workflow = (over: Partial<WorkflowRun>): WorkflowRun => ({
    workflowRunId: "p1",
    workflowId: "rel",
    status: "running",
    currentStage: null,
    stageRuns: [],
    startedAt: new Date().toISOString(),
    cwd: "/p",
    projectPath: "/work/alpha",
    ...over,
  });

  it("counts running agent runs + running workflow runs for the project", async () => {
    const svc = build({
      project: project({}),
      agentRuns: [agent({ runId: "a1" }), agent({ runId: "a2", status: "done" })],
      workflowRuns: [workflow({ workflowRunId: "p1" })],
    });
    expect(await svc.countRunning("alpha")).toBe(2); // a1 (running) + p1; a2 done excluded
  });

  it("excludes runs labelled with a different project", async () => {
    const svc = build({
      project: project({}),
      agentRuns: [agent({ project: "beta" })],
      workflowRuns: [workflow({ projectPath: "/work/beta" })],
    });
    expect(await svc.countRunning("alpha")).toBe(0);
  });

  it("counts an awaiting-approval agent run as occupying a slot", async () => {
    const svc = build({
      project: project({}),
      agentRuns: [agent({ status: "awaiting-approval" })],
    });
    expect(await svc.countRunning("alpha")).toBe(1);
  });

  it("counts a paused-limit run as still occupying a slot", async () => {
    const svc = build({
      project: project({}),
      agentRuns: [agent({ status: "paused-limit" })],
    });
    expect(await svc.countRunning("alpha")).toBe(1);
  });
});

describe("BudgetService.check — O-08 warn-crossing notice", () => {
  it("writes a budget-warn activity entry the first time rolling usage crosses warnAtRollingPct", async () => {
    const activityRecord = vi.fn(async () => {});
    const svc = build({
      activityRecord,
      config: { read: async () => ({ warnAtRollingPct: 70 }) },
      limitsSnapshot: async () => limits({ rolling: { usedPct: 75, resetsAt: null } }),
    });
    await svc.check(undefined);
    expect(activityRecord).toHaveBeenCalledTimes(1);
    expect(activityRecord).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "budget-warn", summary: expect.stringContaining("75%") }),
    );
  });

  it("writes a budget-warn entry once weekly usage crosses warnAtWeeklyPct", async () => {
    const activityRecord = vi.fn(async () => {});
    const svc = build({
      activityRecord,
      config: { read: async () => ({ warnAtWeeklyPct: 60 }) },
      limitsSnapshot: async () => limits({ weekly: { usedPct: 61, resetsAt: null } }),
    });
    await svc.check(undefined);
    expect(activityRecord).toHaveBeenCalledTimes(1);
    expect(activityRecord).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "budget-warn", summary: expect.stringContaining("weekly") }),
    );
  });

  it("does not re-notify on a second dispatch while still over warn (edge-triggered)", async () => {
    const activityRecord = vi.fn(async () => {});
    const svc = build({
      activityRecord,
      config: { read: async () => ({ warnAtRollingPct: 70 }) },
      limitsSnapshot: async () => limits({ rolling: { usedPct: 75, resetsAt: null } }),
    });
    await svc.check(undefined);
    await svc.check(undefined);
    expect(activityRecord).toHaveBeenCalledTimes(1);
  });

  it("re-notifies after dropping back under warn and crossing again", async () => {
    const activityRecord = vi.fn(async () => {});
    let usedPct = 75;
    const svc = build({
      activityRecord,
      config: { read: async () => ({ warnAtRollingPct: 70 }) },
      limitsSnapshot: async () => limits({ rolling: { usedPct, resetsAt: null } }),
    });
    await svc.check(undefined);
    usedPct = 50;
    await svc.check(undefined);
    usedPct = 80;
    await svc.check(undefined);
    expect(activityRecord).toHaveBeenCalledTimes(2);
  });

  it("does not notify when no warn threshold is configured", async () => {
    const activityRecord = vi.fn(async () => {});
    const svc = build({
      activityRecord,
      config: { read: async () => ({}) },
      limitsSnapshot: async () => limits({ rolling: { usedPct: 99, resetsAt: null } }),
    });
    await svc.check(undefined);
    expect(activityRecord).not.toHaveBeenCalled();
  });

  it("does not notify while the limits snapshot is stale", async () => {
    const activityRecord = vi.fn(async () => {});
    const svc = build({
      activityRecord,
      config: { read: async () => ({ warnAtRollingPct: 10 }) },
      limitsSnapshot: async () => limits({ rolling: { usedPct: 99, resetsAt: null }, stale: true }),
    });
    await svc.check(undefined);
    expect(activityRecord).not.toHaveBeenCalled();
  });
});
