import type { RunSpec } from "../runner/runner-core.types";
import { GOAL_DIRECTOR_ID } from "./goal-director.agent";
import { promises as fs, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AutonomyActions,
  NO_ACTION_OVERRIDES,
  ORCHESTRATOR_ID,
  type Project,
} from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, IntendedAction } from "@zibby/contracts";
import type { AgentsStorageService } from "./agents.storage.service";
import type { HooksStorageService } from "../hooks/hooks.storage.service";
import { AutonomyService } from "../autonomy/autonomy.service";
import { GateEvaluatorService } from "../gates/gate-evaluator.service";
import { PolicyStorageService } from "../gates/policy.storage.service";
import { GateRulesStorageService } from "../gate-rules/gate-rules.storage.service";
import type { McpCredentialsStore } from "../mcp/mcp-credentials.store";
import type { McpServersStorageService } from "../mcp/mcp.storage.service";
import type { SkillsStorageService } from "../skills/skills.storage.service";
import { ClaudeRunCommandService } from "../runner/claude-run-command.service";
import { RunnerCore } from "../runner/runner-core";
import { type AgentRunRecord, agentStrategy } from "./agent-run.record";
import { WorkspaceSetupError } from "../workspace/workspace.service";
import { AgentRunnerService, intersectToolGrants } from "./agent-runner.service";

/**
 * `buildCommand` is private and only ever touches `this.claude`. We construct the
 * runner without its 14-dep DI graph: a bare prototype with `claude` set to a real
 * {@link ClaudeRunCommandService} backed by empty `.list()` stores (its mcp/hooks/
 * skills lookups all fail-open to `[]`, and `mcpCredentials` is never read with zero
 * mcp servers). This exercises the true task/`--add-dir` assembly.
 */
function makeRunner(): AgentRunnerService {
  // Phase 4c: the agents store also needs `listActive` (the delegation-catalog
  // seam `ClaudeRunCommandService.buildCatalog` reads) — harmless no-op extra
  // property on the other (skills/hooks/mcp) stores sharing this fixture.
  const emptyStore = { list: async () => [], listActive: async () => [] };
  const claude = new ClaudeRunCommandService(
    emptyStore as unknown as AgentsStorageService,
    emptyStore as unknown as SkillsStorageService,
    emptyStore as unknown as HooksStorageService,
    emptyStore as unknown as McpServersStorageService,
    {} as unknown as McpCredentialsStore,
  );
  const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
  (runner as unknown as { claude: ClaudeRunCommandService }).claude = claude;
  return runner;
}

const agentFixture = {
  instructions: "sys",
  tools: [],
  model: "claude-x",
  thinking: undefined,
} as unknown as Agent;

type BuildCommand = (
  agent: Agent,
  prompt: string,
  grantDirs: string[],
  grounding?: string,
  sandboxCwd?: string,
  attachments?: { dir: string; names: string[] },
  resumeSessionId?: string,
  toolGrants?: string[],
  runId?: string,
  extraPluginDirs?: readonly string[],
  contextDir?: string,
) => Promise<{ command: string; args: string[] }>;

describe("AgentRunnerService.buildCommand plugins", () => {
  it("emits --plugin-dir for the agent's plugins, then the extras, and --add-dir for the context dir", async () => {
    const runner = makeRunner();
    const sandbox = mkdtempSync(join(tmpdir(), "zibby-agent-runner-"));
    const built = await (runner as unknown as { buildCommand: BuildCommand }).buildCommand(
      { ...agentFixture, plugins: ["/p/agent"] },
      "do the thing",
      [],
      "",
      sandbox,
      undefined,
      undefined,
      undefined,
      undefined,
      ["/p/project", "/sandbox/zibby-commands"],
      "/work/tree",
    );
    const joined = built.args.join(" ");
    expect(joined).toContain(
      "--plugin-dir /p/agent --plugin-dir /p/project --plugin-dir /sandbox/zibby-commands",
    );
    expect(joined).toContain("--add-dir /work/tree");
  });
});

describe("AgentRunnerService run summary", () => {
  it("appends the run-summary instruction (sandbox path) to every writable agent run", async () => {
    const runner = makeRunner();
    const sandbox = mkdtempSync(join(tmpdir(), "zibby-agent-runner-"));
    const built = await (runner as unknown as { buildCommand: BuildCommand }).buildCommand(
      agentFixture,
      "do it",
      [],
      "",
      sandbox,
    );
    const file = built.args[built.args.indexOf("--append-system-prompt-file") + 1] ?? "";
    const prompt = await fs.readFile(file, "utf8");
    expect(prompt).toContain(`write the run summary to "${join(sandbox, "run-summary.md")}"`);
    expect(prompt.indexOf("sys")).toBeLessThan(prompt.indexOf("run summary"));
  });

  it("ensureSummary composes output/summary.md from the agent's prose, with a log fallback", async () => {
    const root = mkdtempSync(join(tmpdir(), "zibby-agent-summary-"));
    const cwd = join(root, "a_1");
    await fs.mkdir(cwd);
    const rec = {
      runId: "a_1",
      agentId: "a",
      status: "error",
      cwd,
      pct: 0,
      prompt: "",
      project: "",
      startedAt: "2026-12-08T10:00:00.000Z",
      pid: 1,
      logFile: "a_1.log",
    };
    const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
    (runner as unknown as { dir: string }).dir = root;
    const log = "Nothing worked.\nZIBBY_STATUS: blocked no access\n⛨ gate shell ls → allowed";
    (runner as unknown as { core: unknown }).core = {
      get: () => rec,
      readLog: async () => ({ content: log }),
    };
    // The terminal hook and the task outcome compose at once: both get the summary.
    const [md, raced] = await Promise.all([
      runner.ensureSummary("a_1"),
      runner.ensureSummary("a_1"),
    ]);
    expect(raced).toBe(md);
    expect(md).toContain("outcome: needs-decision");
    expect(md).toContain("**Blocked:** no access");
    await fs.writeFile(join(cwd, "run-summary.md"), "Own prose.");
    await runner.ensureSummary("a_1");
    const written = await fs.readFile(join(cwd, "output", "summary.md"), "utf8");
    expect(written).toContain("## Summary\n\nOwn prose.");
    expect(await runner.readSummary("a_1")).toBe(written);
    // a symlinked summary is refused
    await fs.rm(join(cwd, "output", "summary.md"));
    await fs.symlink(join(cwd, "run-summary.md"), join(cwd, "output", "summary.md"));
    expect(await runner.readSummary("a_1")).toBeNull();
  });
});

function lazyRec(cwd: string, status: string) {
  return {
    runId: "p_1",
    agentId: "goal-planner",
    status,
    cwd,
    pct: 100,
    prompt: "",
    project: "",
    startedAt: "2026-12-08T10:00:00.000Z",
    pid: 1,
    logFile: "p_1.log",
  };
}

function lazyRunner(root: string, recs: unknown[], log: string): AgentRunnerService {
  const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
  (runner as unknown as { dir: string }).dir = root;
  (runner as unknown as { core: unknown }).core = {
    get: () => {
      throw new Error("not in memory");
    },
    listAll: async () => recs,
    readLog: async () => ({ content: log }),
  };
  return runner;
}

describe("AgentRunnerService.readSummary lazy fallback", () => {
  it("composes summary.md for a finished run that predates summaries, even when evicted from memory", async () => {
    const root = mkdtempSync(join(tmpdir(), "zibby-agent-lazy-"));
    const cwd = join(root, "p_1");
    await fs.mkdir(cwd);
    const rec = {
      runId: "p_1",
      agentId: "goal-planner",
      status: "done",
      cwd,
      pct: 100,
      prompt: "",
      project: "",
      startedAt: "2026-12-08T10:00:00.000Z",
      pid: 1,
      logFile: "p_1.log",
    };
    const runner = lazyRunner(root, [rec], "Plan text\n<goal-plan>\n{}\n</goal-plan>");
    const md = await runner.readSummary("p_1");
    expect(md).toContain("<goal-plan>");
    expect(await fs.readFile(join(cwd, "output", "summary.md"), "utf8")).toBe(md);
  });

  it("refuses a symlinked output dir and writes nothing outside", async () => {
    const root = mkdtempSync(join(tmpdir(), "zibby-agent-lazy-"));
    const outside = mkdtempSync(join(tmpdir(), "zibby-agent-outside-"));
    const cwd = join(root, "p_1");
    await fs.mkdir(cwd);
    await fs.symlink(outside, join(cwd, "output"));
    const runner = lazyRunner(root, [lazyRec(cwd, "done")], "Plan text");
    expect(await runner.readSummary("p_1")).toBeNull();
    expect(await runner.ensureSummary("p_1")).toBeNull();
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("returns null and writes nothing for a live or unknown run", async () => {
    const root = mkdtempSync(join(tmpdir(), "zibby-agent-lazy-"));
    const cwd = join(root, "p_1");
    await fs.mkdir(cwd);
    const runner = lazyRunner(root, [lazyRec(cwd, "running")], "Plan text");
    expect(await runner.readSummary("p_1")).toBeNull();
    expect(await runner.readSummary("nope")).toBeNull();
    expect(await fs.readdir(cwd)).toEqual([]);
  });

  it("serves an existing summary.md without rewriting it", async () => {
    const root = mkdtempSync(join(tmpdir(), "zibby-agent-lazy-"));
    const cwd = join(root, "p_1");
    await fs.mkdir(join(cwd, "output"), { recursive: true });
    await fs.writeFile(join(cwd, "output", "summary.md"), "KEEP");
    const runner = lazyRunner(root, [lazyRec(cwd, "done")], "Plan text");
    expect(await runner.readSummary("p_1")).toBe("KEEP");
    expect(await fs.readFile(join(cwd, "output", "summary.md"), "utf8")).toBe("KEEP");
  });

  it("does not persist the placeholder on a lazy read of a run without output", async () => {
    const root = mkdtempSync(join(tmpdir(), "zibby-agent-lazy-"));
    const cwd = join(root, "p_1");
    await fs.mkdir(cwd);
    const runner = lazyRunner(root, [lazyRec(cwd, "done")], "");
    expect(await runner.readSummary("p_1")).toBeNull();
    expect(await fs.readdir(cwd)).toEqual([]);
  });
});

describe("AgentRunnerService.buildCommand attachments", () => {
  it("grants the attachments dir and lists filenames without making it the operate target", async () => {
    const runner = makeRunner();
    const sandbox = mkdtempSync(join(tmpdir(), "zibby-agent-runner-"));
    const built = await (runner as unknown as { buildCommand: BuildCommand }).buildCommand(
      agentFixture,
      "do the thing",
      ["/work/proj"],
      "",
      sandbox,
      { dir: "/data/tasks/attachments/set_1", names: ["spec.pdf", "data.csv"] },
    );
    const joined = built.args.join(" ");
    expect(joined).toContain("--add-dir");
    expect(joined).toContain("/data/tasks/attachments/set_1");

    const taskArg = built.args[built.args.indexOf("-p") + 1] ?? built.args.join("\n");
    expect(taskArg).toContain("Operate on this directory: /work/proj");
    expect(taskArg).toContain(
      "Reference files (data) in /data/tasks/attachments/set_1: spec.pdf, data.csv",
    );
  });

  it("drops a relative attachments dir (no grant, no manifest line)", async () => {
    const runner = makeRunner();
    const sandbox = mkdtempSync(join(tmpdir(), "zibby-agent-runner-"));
    const built = await (runner as unknown as { buildCommand: BuildCommand }).buildCommand(
      agentFixture,
      "do the thing",
      ["/work/proj"],
      "",
      sandbox,
      { dir: "relative/attachments", names: ["spec.pdf"] },
    );
    const joined = built.args.join(" ");
    expect(joined).not.toContain("relative/attachments");
    const taskArg = built.args[built.args.indexOf("-p") + 1] ?? built.args.join("\n");
    expect(taskArg).not.toContain("Reference files (data)");
    expect(taskArg).toContain("Operate on this directory: /work/proj");
  });
});

describe("intersectToolGrants (Phase 108 ceiling enforcement)", () => {
  const agentWithCeiling = {
    optionalTools: ["recall_memory", "list_entities"],
  } as unknown as Agent;

  it("keeps a grant that's inside the agent's optionalTools ceiling", () => {
    expect(intersectToolGrants(["recall_memory"], agentWithCeiling)).toEqual(["recall_memory"]);
  });

  it("silently drops an ungranted id — never throws", () => {
    expect(intersectToolGrants(["recall_memory", "delete_everything"], agentWithCeiling)).toEqual([
      "recall_memory",
    ]);
  });

  it("returns [] when the operator confirmed nothing", () => {
    expect(intersectToolGrants(undefined, agentWithCeiling)).toEqual([]);
    expect(intersectToolGrants([], agentWithCeiling)).toEqual([]);
  });

  it("returns [] when the agent has no optionalTools ceiling at all (today's memory-blind default)", () => {
    const bare = {} as unknown as Agent;
    expect(intersectToolGrants(["recall_memory"], bare)).toEqual([]);
  });
});

describe("AgentRunnerService.buildCommand toolGrants → allowedTools (Phase 108)", () => {
  it("unions a granted MCP tool id into --allowedTools, qualified against the entity-directory server", async () => {
    const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
    const claude = new ClaudeRunCommandService(
      { list: async () => [], listActive: async () => [] } as unknown as AgentsStorageService,
      { list: async () => [] } as unknown as SkillsStorageService,
      { list: async () => [] } as unknown as HooksStorageService,
      // The enabled zibby-entities row — buildCatalog reconciles the bare grant id
      // "recall_memory" against it (mcp__zibby-entities__recall_memory).
      {
        list: async () => [{ id: "zibby-entities", enabled: true, type: "http", url: "http://x" }],
      } as unknown as McpServersStorageService,
      { read: async () => null } as unknown as McpCredentialsStore,
    );
    (runner as unknown as { claude: ClaudeRunCommandService }).claude = claude;
    const sandbox = mkdtempSync(join(tmpdir(), "zibby-agent-runner-"));
    const built = await (runner as unknown as { buildCommand: BuildCommand }).buildCommand(
      agentFixture,
      "recall what we know",
      [],
      "",
      sandbox,
      undefined,
      undefined,
      ["recall_memory"],
    );
    const joined = built.args.join(" ");
    expect(joined).toContain("mcp__zibby-entities__recall_memory");
  });

  it("an already-dropped (ungranted) id never reaches buildCommand — the ceiling was enforced upstream in launch()", async () => {
    const runner = makeRunner();
    const sandbox = mkdtempSync(join(tmpdir(), "zibby-agent-runner-"));
    // No zibby-entities server enabled here — a bare grant id has nothing to
    // qualify against, so it's dropped fail-open (never thrown, never a bare
    // "delete_everything" landing verbatim in --allowedTools).
    const built = await (runner as unknown as { buildCommand: BuildCommand }).buildCommand(
      agentFixture,
      "do the thing",
      [],
      "",
      sandbox,
      undefined,
      undefined,
      ["delete_everything"],
    );
    const joined = built.args.join(" ");
    expect(joined).not.toContain("delete_everything");
  });
});

/**
 * `evaluateIntent` is private and only ever touches `this.core` / `this.agents` /
 * `this.gates` / `this.approvals` / `this.log` — a bare prototype instance with
 * those four wired (plus a no-op logger) exercises the real gate composition
 * without the full 14-dep DI graph. `gates` is a REAL {@link GateEvaluatorService}
 * over a temp-dir {@link PolicyStorageService} (seeded with the default floor), so
 * these tests exercise the actual strictest-union math, not a stub.
 */
const noopLog = { debug() {}, info() {}, warn() {}, error() {} };

type EvaluateIntent = (runId: string, action: IntendedAction) => Promise<void>;

interface IntentHarness {
  runner: AgentRunnerService;
  core: {
    get: (id: string) => AgentRunRecord;
    denyIntent: ReturnType<typeof vi.fn>;
    holdForApproval: ReturnType<typeof vi.fn>;
    allowIntent: ReturnType<typeof vi.fn>;
  };
  approvals: { requestApproval: ReturnType<typeof vi.fn> };
}

function makeIntentHarness(rec: AgentRunRecord, storedAgents: Agent[] = []): IntentHarness {
  const core = {
    get: (id: string) => {
      if (id !== rec.runId) throw new Error(`unknown run ${id}`);
      return rec;
    },
    denyIntent: vi.fn(async () => {}),
    holdForApproval: vi.fn(async () => {}),
    allowIntent: vi.fn(async () => {}),
  };
  const agentsById = new Map(storedAgents.map((a) => [a.id, a]));
  const agents = {
    get: async (id: string) => {
      const found = agentsById.get(id);
      if (!found) throw new Error(`agent ${id} not found`);
      return found;
    },
  };
  const approvals = { requestApproval: vi.fn(async () => {}) };
  const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
  Object.assign(runner as unknown as Record<string, unknown>, {
    core,
    agents,
    approvals,
    log: noopLog,
  });
  return { runner, core, approvals };
}

const baseRec = (over: Partial<AgentRunRecord> = {}): AgentRunRecord =>
  ({
    runId: "run-1",
    kind: "agent",
    status: "running",
    pct: 10,
    cwd: "/tmp/run-1",
    startedAt: new Date().toISOString(),
    pid: 1,
    logFile: "/tmp/run-1.log",
    agentId: "coder",
    prompt: "do the thing",
    project: "",
    files: [],
    title: "",
    ...over,
  }) as AgentRunRecord;

const delegateAction: IntendedAction = { action: "agent.delegate", scope: "cleaner" };

describe("AgentRunnerService.evaluateIntent — the floor alone decides (agents carry no rules)", () => {
  let gates: GateEvaluatorService;

  beforeEach(() => {
    gates = new GateEvaluatorService(new PolicyStorageService(new GateRulesStorageService()));
  });

  const evaluate = async (agentId: string, agents: Agent[], action: IntendedAction) => {
    const rec = baseRec({ agentId });
    const harness = makeIntentHarness(rec, agents);
    Object.assign(harness.runner as unknown as Record<string, unknown>, { gates });
    await (harness.runner as unknown as { evaluateIntent: EvaluateIntent }).evaluateIntent(
      rec.runId,
      action,
    );
    return { ...harness, rec };
  };

  it("a named agent's run is allowed on an allowed floor action (delegate)", async () => {
    const { core, rec } = await evaluate(
      "coder",
      [{ id: "coder", instructions: "x" }],
      delegateAction,
    );
    expect(core.allowIntent).toHaveBeenCalledWith(rec.runId);
  });

  it("an orchestrator run evaluates on the floor alone: delegate is allowed", async () => {
    const { core, rec } = await evaluate(ORCHESTRATOR_ID, [], delegateAction);
    expect(core.allowIntent).toHaveBeenCalledWith(rec.runId);
  });

  it("a floor ask still pauses an orchestrator run (delete)", async () => {
    const { core, rec, approvals } = await evaluate(ORCHESTRATOR_ID, [], { action: "delete" });
    expect(core.holdForApproval).toHaveBeenCalledWith(rec.runId);
    expect(approvals.requestApproval).toHaveBeenCalledTimes(1);
    expect(core.allowIntent).not.toHaveBeenCalled();
  });

  it("a legacy requires_approval / gates key on a stored agent changes nothing", async () => {
    const legacy = {
      id: "coder",
      instructions: "x",
      requires_approval: true,
      gates: [{ match: [{ type: "action", action: "agent.delegate" }], decision: "deny" }],
    } as Agent;
    const { core, rec } = await evaluate("coder", [legacy], delegateAction);
    expect(core.allowIntent).toHaveBeenCalledWith(rec.runId);
    expect(core.denyIntent).not.toHaveBeenCalled();
  });
});

/**
 * Fáze 2c fixation: a run dispatched through the task-classifier's orchestrator
 * fallback (`ORCHESTRATOR_TARGET` → `startOrchestrator` → `agentId: ORCHESTRATOR_ID`,
 * see `task-scheduler.service.ts`) must go through the exact same `evaluateIntent`
 * gate path as any explicitly-named agent run — not a workflow-only or bypassed
 * path. This is exactly the orchestrator branch above; asserted once more here,
 * directly against `ORCHESTRATOR_ID`, as the named regression for that routing.
 */
describe("AgentRunnerService.evaluateIntent — classifier-fallback orchestrator run is gated identically", () => {
  it("gates a run whose agentId is the reserved ORCHESTRATOR_ID exactly like a named-agent run", async () => {
    const policyDir = mkdtempSync(join(tmpdir(), "zibby-policy-"));
    const policy = new PolicyStorageService(new GateRulesStorageService());

    const gates = new GateEvaluatorService(policy);
    try {
      const rec = baseRec({ agentId: ORCHESTRATOR_ID });
      const { runner, core } = makeIntentHarness(rec, []);
      Object.assign(runner as unknown as Record<string, unknown>, { gates });
      // A floor action (delete) still pauses for approval even with an empty catalog —
      // bounded execution is preserved for the fallback path, same as any named agent.
      await (runner as unknown as { evaluateIntent: EvaluateIntent }).evaluateIntent(rec.runId, {
        action: "delete",
      });
      expect(core.holdForApproval).toHaveBeenCalledWith(rec.runId);
    } finally {
      await fs.rm(policyDir, { recursive: true, force: true });
    }
  });
});

/** todo-32 — a run's intent is evaluated at its project's place in the autonomy tree. */
describe("AgentRunnerService.evaluateIntent — the run's place (todo-32)", () => {
  let dir: string;
  let gates: GateEvaluatorService;
  let autonomy: AutonomyService;

  const setup = async (
    actions: Partial<AutonomyActions>,
    teams?: { get: (id: string) => Promise<{ id: string; companyId?: string }> },
  ) => {
    dir = mkdtempSync(join(tmpdir(), "zibby-place-"));
    await fs.writeFile(
      join(dir, "autonomy-actions.json"),
      JSON.stringify({ ...NO_ACTION_OVERRIDES, ...actions }),
    );
    autonomy = new AutonomyService(dir, undefined, undefined, undefined, teams as never);
    await autonomy.onModuleInit();
    gates = new GateEvaluatorService(
      new PolicyStorageService(new GateRulesStorageService(autonomy)),
    );
  };
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const run = async (project: string, found: Project | null, action: IntendedAction) => {
    const rec = baseRec({ agentId: "coder", project });
    const { runner, core } = makeIntentHarness(rec, [{ id: "coder", instructions: "x" }]);
    const projects = {
      get: async (id: string) => {
        if (found && id === found.id) return found;
        throw new Error(`no project ${id}`);
      },
      list: async () => (found ? [found] : []),
    };
    Object.assign(runner as unknown as Record<string, unknown>, { gates, autonomy, projects });
    await (runner as unknown as { evaluateIntent: EvaluateIntent }).evaluateIntent(
      rec.runId,
      action,
    );
    return core;
  };

  it("a project ref that doesn't resolve takes the strictest of every node, never the root", async () => {
    await setup({ companies: { c: { push: "manual" } } });
    const core = await run("gone", null, { action: "git.push", branch: "x" });
    expect(core.denyIntent).toHaveBeenCalledWith("run-1");
  });

  it("no project ref is the root", async () => {
    await setup({ companies: { c: { push: "manual" } } });
    const core = await run("", null, { action: "git.push", branch: "x" });
    expect(core.holdForApproval).toHaveBeenCalledWith("run-1");
    expect(core.denyIntent).not.toHaveBeenCalled();
  });

  it("a project whose company comes only through its team resolves at that company", async () => {
    const teams = {
      get: async (id: string) => {
        if (id !== "t") throw new Error(`no team ${id}`);
        return { id: "t", companyId: "c" };
      },
    };
    await setup({ companies: { c: { push: "manual" } } }, teams);
    const project: Project = { id: "p", name: "P", path: "/p", teamId: "t" };
    const core = await run("p", project, { action: "git.push", branch: "x" });
    expect(core.denyIntent).toHaveBeenCalledWith("run-1");
  });

  it("a failed team lookup takes the strictest of every node, never the root", async () => {
    await setup(
      { companies: { c: { push: "manual" } } },
      {
        get: async () => {
          throw new Error("teams unreadable");
        },
      },
    );
    const project: Project = { id: "p", name: "P", path: "/p", teamId: "t" };
    const core = await run("p", project, { action: "git.push", branch: "x" });
    expect(core.denyIntent).toHaveBeenCalledWith("run-1");
  });

  it("a multi-department agent is gated by the autonomy table alone: overwrite resolves to floor-overwrite (allow)", async () => {
    // Regression: builder sits in dev, rel, ops, inc, sec and `inc` had a tier default of ask,
    // so every overwrite asked although floor-overwrite resolves to allow.
    await setup({});
    const project: Project = { id: "p", name: "P", path: "/p", companyId: "c" };
    const rec = baseRec({ agentId: "builder", project: "p" });
    const { runner, core } = makeIntentHarness(rec, [
      {
        id: "builder",
        instructions: "x",
        departments: ["dev", "rel", "ops", "inc", "sec"],
      },
    ]);
    const spy = vi.spyOn(gates, "evaluateAt");
    const projects = {
      get: async () => project,
      list: async () => [project],
    };
    Object.assign(runner as unknown as Record<string, unknown>, { gates, autonomy, projects });
    await (runner as unknown as { evaluateIntent: EvaluateIntent }).evaluateIntent(rec.runId, {
      action: "overwrite",
    });
    expect(core.allowIntent).toHaveBeenCalledWith("run-1");
    expect(core.holdForApproval).not.toHaveBeenCalled();
    expect(await spy.mock.results[0]?.value).toMatchObject({
      decision: "allow",
      ruleId: "floor-overwrite",
    });
    expect(spy).toHaveBeenCalledWith({ action: "overwrite" }, { companyId: "c", projectId: "p" });
  });

  it("a run whose project has a merge override is evaluated at that place", async () => {
    await setup({ projects: { p: { merge: "auto" } } });
    const spy = vi.spyOn(gates, "evaluateAt");
    const project: Project = { id: "p", name: "P", path: "/p", companyId: "c", teamId: "t" };
    const core = await run("p", project, { action: "pr.merge" });
    expect(spy).toHaveBeenCalledWith(
      { action: "pr.merge" },
      { companyId: "c", teamId: "t", projectId: "p" },
    );
    expect(core.allowIntent).toHaveBeenCalledWith("run-1");
  });
});

describe("AgentRunnerService.start — automation engine override", () => {
  function startHarness() {
    const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
    const launch = vi.fn(async () => ({}));
    const stored = { ...agentFixture, engine: "claude" as const, engineModel: "x/stored" };
    Object.assign(runner, { agents: { get: async () => stored }, launch });
    return { runner, launch };
  }
  const launched = (l: ReturnType<typeof vi.fn>) => l.mock.calls[0]?.[0];

  it("wins over the agent's own engine and engineModel (automation ?? agent)", async () => {
    const { runner, launch } = startHarness();
    await runner.start(
      "koder",
      "p",
      "",
      [],
      "t",
      undefined,
      undefined,
      undefined,
      undefined,
      [],
      undefined,
      {
        engine: "opencode",
        engineModel: "opencode/big-pickle",
      },
    );
    expect(launched(launch)).toMatchObject({
      engine: "opencode",
      engineModel: "opencode/big-pickle",
    });
  });

  it("without an override the agent keeps its own engine", async () => {
    const { runner, launch } = startHarness();
    await runner.start("koder", "p", "", [], "t");
    expect(launched(launch)).toMatchObject({ engine: "claude", engineModel: "x/stored" });
  });
});

describe("AgentRunnerService.rerun — note and fresh (D-RESUME)", () => {
  function rerunHarness(sessionId?: string) {
    const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
    const launch = vi.fn(async () => ({}));
    Object.assign(runner, {
      log: { info: () => {} },
      agents: { get: async () => agentFixture },
      claude: { resolveEngine: () => ({ engine: "claude" }) },
      core: {
        get: () => ({ runId: "a_1", agentId: "koder", prompt: "build X", files: [], sessionId }),
      },
      launch,
    });
    return { runner, launch };
  }
  // launch(agent, prompt, project, files, title, taskId, …, resumeSessionId = arg 9, …)
  const promptOf = (l: ReturnType<typeof vi.fn>) => l.mock.calls[0]?.[1];
  const sessionOf = (l: ReturnType<typeof vi.fn>) => l.mock.calls[0]?.[9];

  it("rerun with a session passes the note as the prompt of the --resume turn", async () => {
    const { runner, launch } = rerunHarness("sid-1");
    await runner.rerun("a_1", { note: " use pnpm " });
    expect(promptOf(launch)).toBe("use pnpm");
    expect(sessionOf(launch)).toBe("sid-1");
  });

  it("without a note keeps the original prompt and session", async () => {
    const { runner, launch } = rerunHarness("sid-1");
    await runner.rerun("a_1");
    expect(promptOf(launch)).toBe("build X");
    expect(sessionOf(launch)).toBe("sid-1");
  });

  it("fresh drops the session and appends the note to the original prompt", async () => {
    const { runner, launch } = rerunHarness("sid-1");
    await runner.rerun("a_1", { note: "use pnpm", fresh: true });
    expect(promptOf(launch)).toBe("build X\n\nOperator note: use pnpm");
    expect(sessionOf(launch)).toBeUndefined();
  });

  it("a session from another engine is not resumed — the re-run starts fresh", async () => {
    const { runner, launch } = rerunHarness("claude-sid");
    Object.assign(runner, {
      claude: { resolveEngine: () => ({ engine: "opencode", model: "m" }) },
    });
    await runner.rerun("a_1", { note: "again" });
    expect(sessionOf(launch)).toBeUndefined();
    expect(promptOf(launch)).toBe("build X\n\nOperator note: again");
  });
});

describe("AgentRunnerService opencode preflight", () => {
  it("refuses an opencode run without a model before anything is created — no Claude fallback", async () => {
    const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
    const assertAvailable = vi.fn();
    Object.assign(runner, {
      claude: {
        resolveEngine: () => ({ engine: "opencode", model: "" }),
        resolveRunEngine: async () => ({ engine: "opencode", model: "" }),
      },
      preflight: { assertAvailable },
    });
    const launch = (
      runner as unknown as {
        launch(a: Agent, p: string, pr: string, f: string[], t: string): Promise<unknown>;
      }
    ).launch.bind(runner);
    await expect(launch({ ...agentFixture, id: "oc" }, "x", "", [], "")).rejects.toThrow(
      /opencode unavailable: no model chosen/,
    );
    expect(assertAvailable).not.toHaveBeenCalled();
  });
});

describe("AgentRunnerService limit reclassification is Claude-only", () => {
  it("an errored opencode run is never relabelled paused-limit; a claude run is", async () => {
    const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
    let onStatus: ((rec: Partial<AgentRunRecord>) => void) | undefined;
    const reclassify = vi.fn(async () => {});
    const windowExhausted = vi.fn(async () => ({ exhausted: true, resumeAt: 1 }));
    Object.assign(runner, {
      log: { debug: () => {} },
      approvals: { register: () => {}, cancelPendingForRun: async () => {} },
      limits: { windowExhausted },
      core: {
        onStatus: (l: typeof onStatus) => (onStatus = l),
        init: async () => {},
        reclassifyErrorAsPausedLimit: reclassify,
      },
    });
    await runner.onModuleInit();

    onStatus?.({ runId: "oc", status: "error", engine: "opencode" });
    await new Promise((r) => setTimeout(r, 0));
    expect(windowExhausted).not.toHaveBeenCalled();
    expect(reclassify).not.toHaveBeenCalled();

    onStatus?.({ runId: "cl", status: "error" });
    await vi.waitFor(() => expect(reclassify).toHaveBeenCalledWith("cl", 1));

    // opencode's claude-agent provider spends the Claude subscription.
    onStatus?.({
      runId: "ca",
      status: "error",
      engine: "opencode",
      engineModel: "claude-agent/haiku",
    });
    await vi.waitFor(() => expect(reclassify).toHaveBeenCalledWith("ca", 1));
  });
});

describe("AgentRunnerService.startSynthetic", () => {
  it("builds the synthetic agent's command readOnly (no tools, no plugins, no directive)", async () => {
    const runner = makeRunner();
    const agent = { ...agentFixture, tools: ["read"] } as unknown as Agent;
    // startSynthetic marks the agent it launches (a copy), then launches; the launch itself is not under test.
    let launched: Agent | undefined;
    (runner as unknown as { launch: (a: Agent) => Promise<unknown> }).launch = async (a) => {
      launched = a;
      return {};
    };
    await runner.startSynthetic(agent, "plan", "", "t", undefined, {
      model: "opus",
      thinking: "high",
    });
    expect(launched).toMatchObject({ model: "opus", thinking: "high" });
    expect(agent.model).toBe("claude-x");
    const built = await (runner as unknown as { buildCommand: BuildCommand }).buildCommand(
      launched as Agent,
      "plan",
      [],
      "",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ["/sandbox/zibby-commands"],
      "/work/tree",
    );
    expect(built.args[built.args.indexOf("--tools") + 1]).toBe("");
    expect(built.args).not.toContain("--plugin-dir");
    expect(built.args[built.args.indexOf("-p") + 1]).toBe("plan");
    expect(built.args[built.args.indexOf("--model") + 1]).toBe("opus");
  });
});

describe("AgentRunnerService.startDirector", () => {
  it("launches the non-read-only goal director with model, effort, resume session and the run-id hook", async () => {
    const runner = makeRunner();
    const launch = vi.fn(async () => ({}));
    Object.assign(runner, { launch });
    const onRunId = vi.fn();
    await runner.startDirector("brief", "proj", "turn 1", {
      model: "opus",
      thinking: "high",
      resumeSessionId: "sid-9",
      onRunId,
    });
    const args = launch.mock.calls[0] as unknown as unknown[];
    expect(args[0]).toMatchObject({ id: GOAL_DIRECTOR_ID, model: "opus", thinking: "high" });
    expect(args[1]).toBe("brief");
    expect(args[2]).toBe("proj");
    expect(args[4]).toBe("turn 1");
    expect(args[9]).toBe("sid-9");
    expect(args[12]).toBe(onRunId);
    // Not read-only: the synthetic constant is never marked (the copy launched is not either).
    const built = await (runner as unknown as { buildCommand: BuildCommand }).buildCommand(
      args[0] as Agent,
      "brief",
      [],
    );
    expect(built.args).not.toContain("--tools");
    expect(built.args).toContain("--agents");
    // The director may not edit files or run a shell itself.
    const at = built.args.indexOf("--disallowedTools");
    expect(built.args.slice(at + 1, at + 6)).toEqual([
      "Write",
      "Edit",
      "MultiEdit",
      "NotebookEdit",
      "Bash",
    ]);
  });

  it("evaluates the director's mid-run intents like the orchestrator (no stored agent needed)", async () => {
    const policyDir = mkdtempSync(join(tmpdir(), "zibby-policy-"));
    const gates = new GateEvaluatorService(new PolicyStorageService(new GateRulesStorageService()));
    try {
      const rec = baseRec({ agentId: GOAL_DIRECTOR_ID });
      const { runner, core } = makeIntentHarness(rec, []);
      Object.assign(runner as unknown as Record<string, unknown>, { gates });
      await (runner as unknown as { evaluateIntent: EvaluateIntent }).evaluateIntent(rec.runId, {
        action: "delete",
      });
      expect(core.holdForApproval).toHaveBeenCalledWith(rec.runId);
    } finally {
      await fs.rm(policyDir, { recursive: true, force: true });
    }
  });
});

describe("AgentRunnerService boot over runs that outlived the API", () => {
  let dir: string;
  const pids: number[] = [];
  const NODE = process.execPath;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  async function until(cond: () => Promise<boolean> | boolean, ms = 8000): Promise<void> {
    const t0 = Date.now();
    while (!(await cond())) {
      if (Date.now() - t0 > ms) throw new Error("until: timed out");
      await sleep(25);
    }
  }
  const spec = (owner: string, body: string) => ({
    kind: "agent" as const,
    ownerId: owner,
    command: NODE,
    args: ["-e", body],
    cwd: join(dir, `${owner}_sandbox`),
    extra: { agentId: "writer", title: "t", prompt: "p", project: "" },
  });

  /** The service's boot wiring over a runs dir, with the approvals queue stubbed. */
  function bootRunner() {
    const approvals = {
      register: vi.fn(),
      cancelPendingForRun: vi.fn(async () => {}),
    };
    const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
    const onIntent = vi.fn();
    const core = new RunnerCore(dir, agentStrategy, undefined, onIntent);
    Object.assign(runner, {
      approvals,
      core,
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    });
    return { runner, approvals, core, onIntent };
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "zibby-agent-boot-"));
  });
  afterEach(async () => {
    for (const pid of pids.splice(0)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* gone */
      }
    }
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("keeps a reattached awaiting-approval run (and its pending approval) answerable", async () => {
    const intent = `console.log("PROGRESS 10");console.log('INTENT {"action":"payment"}');setInterval(()=>{},1000)`;
    const ref: { core?: RunnerCore<AgentRunRecord> } = {};
    const core1 = new RunnerCore(dir, agentStrategy, undefined, (runId) => {
      void ref.core?.holdForApproval(runId);
    });
    ref.core = core1;
    await core1.init();
    const run = await core1.start(spec("held", intent));
    pids.push(run.pid);
    await until(() => core1.get(run.runId).status === "awaiting-approval");
    await until(async () =>
      fs.access(join(dir, `${run.runId}.tail.json`)).then(
        () => true,
        () => false,
      ),
    );
    await core1.shutdown(); // the API quits

    const { runner, approvals, core, onIntent } = bootRunner();
    await runner.onModuleInit();
    expect(core.get(run.runId).status).toBe("awaiting-approval");
    expect(alive(run.pid)).toBe(true);
    await sleep(300);
    // Nothing cancelled the queue's pending approval, and the already-handled INTENT
    // line was not replayed into the gate.
    expect(approvals.cancelPendingForRun).not.toHaveBeenCalled();
    expect(onIntent).not.toHaveBeenCalled();
    // The registered resume callback still reaches the live child.
    const cb = approvals.register.mock.calls[0]?.[1] as { cancel(runId: string): void };
    cb.cancel(run.runId);
    await until(() => core.get(run.runId).status === "interrupted");
    await until(() => !alive(run.pid));
  });

  it("a run that settled while down cancels its pending approvals once at boot", async () => {
    const ok = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "ok",
    });
    const core1 = new RunnerCore(dir, agentStrategy);
    await core1.init();
    const run = await core1.start(
      spec("gone", `console.log(${JSON.stringify(ok)});setTimeout(()=>{},500)`),
    );
    await until(async () =>
      fs.access(join(dir, `${run.runId}.tail.json`)).then(
        () => true,
        () => false,
      ),
    );
    await core1.shutdown();
    await until(() => !alive(run.pid));

    const { runner, approvals, core } = bootRunner();
    await runner.onModuleInit();
    expect(core.get(run.runId).status).toBe("done");
    await sleep(100);
    expect(approvals.cancelPendingForRun).toHaveBeenCalledTimes(1);
    expect(approvals.cancelPendingForRun).toHaveBeenCalledWith(run.runId);
    // The settled record is already on disk when the status event went out.
    const sidecar = JSON.parse(await fs.readFile(join(dir, `${run.runId}.json`), "utf8"));
    expect(sidecar.status).toBe("done");
  });
});

describe("AgentRunnerService grounding brief", () => {
  it("claims recall_memory for a normal run, never for a read-only one", async () => {
    const stop = new Error("grounded");
    const compose = vi.fn<(input: { recall?: boolean }) => Promise<string>>();
    compose.mockRejectedValue(stop);
    const runner = makeRunner() as unknown as {
      launch(a: Agent, p: string, pr: string, f: string[], t: string): Promise<unknown>;
      startSynthetic(a: Agent, p: string, pr: string, t: string): Promise<unknown>;
    };
    Object.assign(runner, {
      dir: join(tmpdir(), "never-written"),
      log: { info: () => undefined },
      preflight: { assertAvailable: async () => undefined },
      claude: {
        resolveRunEngine: async () => ({ engine: "claude" }),
        memoryTools: async () => ({ recall: true, teamKb: false }),
      },
      resolveGrantDirs: async () => [],
      resolveProject: async () => null,
      grounding: { compose },
    });
    const agent = { ...agentFixture, id: "a" } as Agent;
    await expect(runner.launch(agent, "task", "", [], "")).rejects.toThrow(stop);
    await expect(runner.startSynthetic(agent, "task", "", "")).rejects.toThrow(stop);
    expect(compose.mock.calls.map(([input]) => input.recall)).toEqual([true, undefined]);
  });
});

describe("AgentRunnerService grounding domain", () => {
  it("is personal only for the Personal Office without a project", async () => {
    const stop = new Error("grounded");
    const compose = vi.fn<(input: { projectId?: string; domain?: string }) => Promise<string>>();
    compose.mockRejectedValue(stop);
    const runner = makeRunner() as unknown as {
      launch(
        agent: Agent,
        prompt: string,
        project: string,
        files: string[],
        title: string,
      ): unknown;
    };
    Object.assign(runner, {
      dir: join(tmpdir(), "never-written"),
      log: { info: () => undefined },
      preflight: { assertAvailable: async () => undefined },
      claude: {
        resolveRunEngine: async () => ({ engine: "claude" }),
        memoryTools: async () => ({ recall: true, teamKb: false }),
      },
      resolveGrantDirs: async () => [],
      resolveProject: async (id: string) => (id === "acme" ? { id } : null),
      grounding: { compose },
    });
    for (const [department, project] of [
      ["per", ""],
      ["per", "acme"],
      ["per", "a name nobody registered"],
      ["dev", ""],
    ] as const) {
      const agent = { ...agentFixture, id: "a", departments: [department] } as Agent;
      await expect(runner.launch(agent, "task", project, [], "")).rejects.toThrow(stop);
    }
    expect(compose.mock.calls.map(([input]) => input.domain)).toEqual([
      "personal",
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("AgentRunnerService.start — the resolved projectId on the record", () => {
  async function record(project: string, rerunOf?: { projectId: string }) {
    const dir = mkdtempSync(join(tmpdir(), "zibby-project-id-"));
    const runner = makeRunner();
    const specs: RunSpec[] = [];
    const base = {
      runId: "koder_1",
      status: "running",
      pct: 0,
      cwd: dir,
      startedAt: new Date().toISOString(),
      pid: 1,
      logFile: "x.log",
    } as never;
    Object.assign(runner, {
      dir,
      log: { info: () => undefined, warn: () => undefined },
      trace: { getTraceId: () => undefined },
      preflight: { assertAvailable: async () => undefined },
      claude: {
        resolveRunEngine: async () => ({ engine: "claude" }),
        resolveEngine: () => ({ engine: "claude" }),
        memoryTools: async () => ({ recall: true, teamKb: false }),
      },
      agents: { get: async () => ({ ...agentFixture, id: "koder" }) },
      // "acme" is a registered id; every other id is gone.
      projects: {
        get: async (id: string) =>
          id === "acme" ? { id } : Promise.reject(new Error("no such project")),
      },
      resolveRunRecord: async () => ({
        agentId: "koder",
        prompt: "p",
        project,
        files: [],
        title: "t",
        ...rerunOf,
      }),
      resolveGrantDirs: async () => [],
      resolveProject: async (ref: string) => (ref === "Acme" ? { id: "acme" } : null),
      resolveProjectEnv: async () => undefined,
      projectLocal: { resolveForRun: async () => ({ isGitRepo: false }) },
      grounding: { compose: async () => "" },
      commandMaterializer: { materialize: async () => null },
      buildCommand: async () => ({ command: "true", args: [] }),
      core: {
        start: async (spec: RunSpec) => {
          specs.push(spec);
          return agentStrategy.assemble(base, spec);
        },
      },
    });
    try {
      if (rerunOf) await runner.rerun("koder_0");
      else await runner.start("koder", "p", project, [], "t");
      return agentStrategy.assemble(base, specs[0] as RunSpec);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  it("stores the resolved project's id, and none for a label that did not resolve", async () => {
    expect((await record("Acme")).projectId).toBe("acme");
    expect((await record("nobody")).projectId).toBeUndefined();
  });

  it("a rerun goes by the stored id, not by what the label names today", async () => {
    // "Acme" resolves by name; the stored id says the run belonged elsewhere and is gone.
    expect(await record("Acme", { projectId: "old" })).toMatchObject({
      project: "Acme",
      projectId: "old",
    });
    expect((await record("renamed away", { projectId: "acme" })).projectId).toBe("acme");
  });
});

describe("AgentRunnerService.delete — which repo the worktree is removed from", () => {
  async function removedFrom(rec: { projectId?: string }): Promise<string | undefined> {
    const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
    const removeWorktree = vi.fn<(opts: { projectPath: string }) => Promise<void>>(async () => {});
    Object.assign(runner, {
      core: {
        get: () => ({ project: "Shop", workspace: { path: "/wt" }, ...rec }),
        delete: async () => {},
      },
      projects: {
        get: async (id: string) =>
          id === "acme" ? { id, path: "/repos/acme" } : Promise.reject(new Error("none")),
      },
      // The label now names another project.
      resolveProject: async () => ({ id: "beta", path: "/repos/beta" }),
      projectLocal: { resolve: async (p: { path: string }) => ({ resolvedPath: p.path }) },
      workspace: { removeWorktree },
      approvals: { cancelPendingForRun: async () => {} },
    });
    await runner.delete("koder_1");
    return removeWorktree.mock.calls[0]?.[0].projectPath;
  }

  it("takes the stored projectId's, and the label's only without one that resolves", async () => {
    expect(await removedFrom({ projectId: "acme" })).toBe("/repos/acme");
    expect(await removedFrom({})).toBe("/repos/beta");
    expect(await removedFrom({ projectId: "deleted" })).toBe("/repos/beta");
  });
});

describe("AgentRunnerService — a task target's run options", () => {
  const options = { model: "sonnet", thinking: "low", report: "zibby-report.md" } as const;

  it("re-run re-applies the stored skills, model, thinking and report", async () => {
    const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
    const launch = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({}));
    Object.assign(runner, {
      log: { info: () => {} },
      agents: { get: async () => agentFixture },
      claude: { resolveEngine: () => ({ engine: "claude" }) },
      core: {
        get: () => ({
          runId: "a_1",
          agentId: "koder",
          prompt: "p",
          files: [],
          runOptions: { ...options, skills: ["s1"] },
        }),
      },
      resolveRunSkills: async (ids: string[]) => ids.map((id) => ({ id })),
      launch,
    });
    await runner.rerun("a_1");
    expect(launch.mock.calls[0]?.[13]).toEqual([{ id: "s1" }]);
    expect(launch.mock.calls[0]?.[15]).toMatchObject(options);
  });

  it("names the report's sandbox path, grants the sandbox and allows Write", async () => {
    const runner = Object.create(AgentRunnerService.prototype) as AgentRunnerService;
    const buildClaudeCommand = vi.fn<(opts: Record<string, unknown>) => Promise<unknown>>(
      async () => ({
        command: "c",
        args: [],
      }),
    );
    Object.assign(runner, { claude: { buildClaudeCommand } });
    const build = (runner as unknown as { buildCommand: (...a: unknown[]) => Promise<unknown> })
      .buildCommand;
    await build.call(
      runner,
      { ...agentFixture, tools: ["Read"] },
      "do it",
      [],
      "",
      "/sandbox",
      undefined,
      undefined,
      [],
      "koder_1",
      [],
      "/worktree",
      { engine: "claude" },
      [],
      "zibby-report.md",
    );
    const opts = buildClaudeCommand.mock.calls[0]?.[0];
    expect(opts?.task).toContain("/sandbox/zibby-report.md");
    expect(opts?.grantDirs).toContain("/sandbox");
    expect(opts?.tools).toEqual(["Read", "Write"]);
  });

  it("a report run fails instead of running without its worktree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zibby-report-wt-"));
    const runner = makeRunner();
    const start = vi.fn();
    Object.assign(runner, {
      dir,
      log: { info: () => undefined, warn: () => undefined },
      preflight: { assertAvailable: async () => undefined },
      claude: {
        resolveRunEngine: async () => ({ engine: "claude" }),
        memoryTools: async () => ({ recall: true, teamKb: false }),
      },
      agents: { get: async () => agentFixture },
      projects: { get: async (id: string) => ({ id }) },
      projectLocal: { resolveForRun: async () => ({ isGitRepo: true, path: dir }) },
      grounding: { compose: async () => "" },
      workspace: {
        createWorktree: async () => {
          throw new WorkspaceSetupError("no worktree");
        },
      },
      core: { start },
    });
    try {
      await expect(
        runner.start(
          "koder",
          "p",
          "acme",
          [],
          "t",
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          options,
        ),
      ).rejects.toThrow("no worktree");
      expect(start).not.toHaveBeenCalled();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
