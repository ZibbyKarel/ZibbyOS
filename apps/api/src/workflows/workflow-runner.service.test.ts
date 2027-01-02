import { existsSync } from "node:fs";
import { resolveWorktreeRoot } from "../shared/worktree-root";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  type IntendedAction,
  type Project,
  type WorkflowPhase,
  type WorkflowRun,
  WorkflowRunSchema,
} from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResumableRunner } from "../approvals/approvals.service";
import { AutonomyService } from "../autonomy/autonomy.service";
import { ProjectLocalUnresolvedError } from "../projects/projects.errors";
import { clearOpencodeCache } from "../runner/ai-engine";
import { RunNotFoundError } from "../runner/runner-core";
import { SkillNotFoundError } from "../skills/skills.errors";
import {
  StageBuildError,
  WorkflowRunNotFoundError,
  WorkflowRunnerService,
  opencodeThinkingNote,
  withProducesWrite,
} from "./workflow-runner.service";

/** A fake ClaudeRunCommandService whose async run lookup follows its (swappable) `resolveEngine`. */
function withRunEngine(claude: { resolveEngine: (t: never) => unknown; [k: string]: unknown }) {
  return Object.assign(claude, { resolveRunEngine: async (t: never) => claude.resolveEngine(t) });
}

/** Minimal logger double matching the LoggerService surface the service uses. */
const fakeLogger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};

const fakeTrace = {
  getTraceId: () => undefined,
  run: (_ctx: unknown, fn: () => unknown) => fn(),
};

interface FakeCore {
  init: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  holdForApproval: ReturnType<typeof vi.fn>;
  allowIntent: ReturnType<typeof vi.fn>;
  denyIntent: ReturnType<typeof vi.fn>;
  readLog: ReturnType<typeof vi.fn>;
  onLogAny: ReturnType<typeof vi.fn>;
  shutdown: ReturnType<typeof vi.fn>;
}

interface Harness {
  service: WorkflowRunnerService;
  core: FakeCore;
  approvals: {
    register: ReturnType<typeof vi.fn>;
    requestApproval: ReturnType<typeof vi.fn>;
    cancelPendingForRun: ReturnType<typeof vi.fn>;
  };
  gates: {
    evaluateAt: ReturnType<typeof vi.fn>;
  };
  runs: Map<string, WorkflowRun>;
  registered: Map<string, ResumableRunner>;
  /** Fire the fake core's "bytes appended" signal for one child run id. */
  emitLog: (runId: string) => void;
  dir: string;
}

const STAGE_RUN_ID = "release_100.build_200_42";
const WORKFLOW_RUN_ID = "release_100";

async function makeHarness(dir: string): Promise<Harness> {
  const registered = new Map<string, ResumableRunner>();
  const approvals = {
    register: vi.fn((kind: string, runner: ResumableRunner) => registered.set(kind, runner)),
    requestApproval: vi.fn(async () => ({})),
    cancelPendingForRun: vi.fn(async () => {}),
  };
  const gates = {
    // Stage intents evaluate on the floor at the run's place: `evaluateAt(action, at)`.
    evaluateAt: vi.fn(async () => ({ decision: "ask", ruleId: "rule-1" })),
  };
  const workflows = {
    get: vi.fn(async () => ({
      id: "release",
      phases: [
        {
          id: "build",
          agent: "writer",
          consumes: "in.md",
          produces: "out.md",
          model: "sonnet",
          thinking: "medium",
        },
      ],
      instructions: "ship",
    })),
  };
  const agents = {
    get: vi.fn(async () => ({
      id: "writer",
      name: "Writer",
      instructions: "writes",
      risk: "high",
    })),
  };

  const service = new WorkflowRunnerService(
    dir,
    workflows as never,
    agents as never,
    withRunEngine({
      buildClaudeCommand: vi.fn(),
      resolveEngine: () => ({ engine: "claude" }),
    }) as never,
    { materialize: vi.fn(async () => {}) } as never,
    { assertAvailable: vi.fn(), probe: vi.fn() } as never,
    approvals as never,
    gates as never,
    { get: vi.fn(async () => null), list: vi.fn(async () => []) } as never,
    // Workspace double: non-git by default, so the test path keeps the Phase 2
    // direct-checkout behavior (no worktree). Phase 3.1 worktree wiring is covered
    // by workspace.service.test.ts + the git-fixture e2e.
    {
      isGitRepo: vi.fn(async () => false),
      createWorktree: vi.fn(),
      removeWorktree: vi.fn(async () => {}),
      // Phase 77 dispatch tests give this a real `run.workspace`, so `drive()`'s
      // post-phase checkpoint step needs a stub too (no-op: no sha to report).
      checkpoint: vi.fn(async () => null),
      diffstat: vi.fn(async () => ""),
      diffStats: vi.fn(async () => ({ additions: 0, deletions: 0, files: [] })),
    } as never,
    { compose: vi.fn(async () => "") } as never,
    // Vault double: this workflow declares no `outputs`, so the delivery sinks never
    // touch it; present only to keep the positional constructor aligned.
    { createNote: vi.fn(async () => ({})), updateNote: vi.fn(async () => ({})) } as never,
    // Limits double (Phase 9): headroom by default so the boundary/mid-stage limit
    // guards stay out of the way of the gate/resume tests; windowExhausted → false.
    {
      noteLimitHit: vi.fn(),
      resolveResumeAt: vi.fn(async () => Date.now() + 1_000),
      windowExhausted: vi.fn(async () => ({ exhausted: false, resumeAt: null })),
    } as never,
    fakeLogger as never,
    fakeTrace as never,
    { read: vi.fn(async () => null), has: vi.fn(async () => false) } as never,
    // Activity log double (Phase 45): record() is fire-and-forget and never throws.
    { record: vi.fn(async () => {}) } as never,
    // Artifact registry double (N2a): delivery sinks write provenance records.
    {
      record: vi.fn(async () => {}),
      list: vi.fn(async () => [
        { kind: "pr", locator: "https://example.test/pr/1", producedBy: { runRef: "research_1" } },
      ]),
    } as never,
    // ProjectLocalService double (Phase 77): unused here since `projects.get` always
    // resolves null, so the git-worktree/clone-if-missing branch never runs — see
    // workflow-runner.project-local.test.ts for its dedicated dispatch coverage.
    { resolveForRun: vi.fn() } as never,
    // fake ModuleRef — HandoffService is resolved lazily (not constructor-
    // injected, see workflow-runner.service.ts's doc comment), so the double here
    // is a ModuleRef whose `.get()` hands back a fake HandoffService. This
    // harness's fixture workflow carries no department, so recordArtifact
    // never calls `.get()` at all; see workflow-runner.outputs.test.ts for the
    // Research-owned dispatch coverage.
    { get: vi.fn(() => ({ evaluate: vi.fn(async () => ({ action: "none" })) })) } as never,
    // SkillsStorageService double: a phase `/skill` is resolved per stage.
    { get: vi.fn(), externalFolder: vi.fn() } as never,
  );

  // Swap the real core (which spawns processes) for a scriptable double.
  const logListeners = new Set<(runId: string) => void>();
  const core: FakeCore = {
    init: vi.fn(async () => {}),
    start: vi.fn(async () => ({ runId: STAGE_RUN_ID })),
    get: vi.fn(() => ({
      runId: STAGE_RUN_ID,
      workflowRunId: WORKFLOW_RUN_ID,
      phaseId: "build",
      status: "running",
    })),
    resume: vi.fn(async () => ({})),
    cancel: vi.fn(),
    holdForApproval: vi.fn(async () => {}),
    allowIntent: vi.fn(async () => {}),
    denyIntent: vi.fn(async () => {}),
    readLog: vi.fn(async () => ({ content: "tail of the failure", nextOffset: 0, done: true })),
    onLogAny: vi.fn((l: (runId: string) => void) => {
      logListeners.add(l);
      return () => logListeners.delete(l);
    }),
    shutdown: vi.fn(),
  };
  (service as unknown as { core: FakeCore }).core = core;

  // Seed the in-memory aggregate the intent path mutates.
  const run: WorkflowRun = {
    workflowRunId: WORKFLOW_RUN_ID,
    workflowId: "release",
    status: "running",
    currentStage: "build",
    stageRuns: [],
    startedAt: new Date().toISOString(),
    cwd: path.join(dir, WORKFLOW_RUN_ID),
  };
  await fs.mkdir(run.cwd, { recursive: true });
  const runs = (service as unknown as { runs: Map<string, WorkflowRun> }).runs;
  runs.set(WORKFLOW_RUN_ID, run);

  return {
    service,
    core,
    approvals,
    gates,
    runs,
    registered,
    emitLog: (runId: string) => {
      for (const l of logListeners) l(runId);
    },
    dir,
  };
}

const intent: IntendedAction = { action: "delete" };

async function fireIntent(h: Harness): Promise<void> {
  await (
    h.service as unknown as {
      onStageIntent(id: string, action: IntendedAction): Promise<void>;
    }
  ).onStageIntent(STAGE_RUN_ID, intent);
}

/** todo-32 — the stage gate evaluates the autonomy actions at the run's place. */
describe("WorkflowRunnerService — stage intent place (todo-32)", () => {
  let dir: string;
  let h: Harness;
  const STRICTEST = [{}, { companyId: "c" }];

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-place-"));
    h = await makeHarness(dir);
    await fs.writeFile(
      path.join(dir, "autonomy-actions.json"),
      JSON.stringify({ companies: { c: { push: "manual" } } }),
    );
    const autonomy = new AutonomyService(dir);
    await autonomy.onModuleInit();
    Object.assign(h.service as unknown as Record<string, unknown>, { autonomy });
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  const placeOf = async () => {
    await fireIntent(h);
    return h.gates.evaluateAt.mock.calls.at(-1)?.[1 as never];
  };

  it("no project ref by design is the root", async () => {
    expect(await placeOf()).toEqual({});
  });

  it("a named ref that failed to resolve at start is the strictest place, never the root", async () => {
    h.runs.get(WORKFLOW_RUN_ID)!.unresolvedProject = "gone";
    expect(await placeOf()).toEqual(STRICTEST);
  });

  it("a projectPath the registry no longer knows (unregistered) is the strictest place", async () => {
    h.runs.get(WORKFLOW_RUN_ID)!.projectPath = "/nowhere";
    expect(await placeOf()).toEqual(STRICTEST);
  });

  it("refuses to start when the workflow's own project is not registered here", async () => {
    const workflows = (h.service as unknown as { workflows: { get: (id: string) => unknown } })
      .workflows;
    const definition = (await workflows.get("release")) as Record<string, unknown>;
    vi.spyOn(workflows, "get").mockResolvedValue({ ...definition, project: "publishing" });
    const drive = vi.fn(async () => {});
    (h.service as unknown as { drive: unknown }).drive = drive;
    const run = await h.service.start("release");
    expect(run.status).toBe("failed");
    expect(run.failedReason).toContain('project "publishing"');
    expect(drive).not.toHaveBeenCalled();
  });

  it("start keeps a ref that did not resolve", async () => {
    // start() fires drive() without awaiting it; with the fake core the driver keeps
    // writing under `dir` while afterEach removes it (ENOTEMPTY). This test only reads
    // what start() returns, so the driver is stubbed.
    const drive = vi.fn(async () => {});
    (h.service as unknown as { drive: unknown }).drive = drive;
    const run = await h.service.start("release", undefined, "gone");
    expect(run.unresolvedProject).toBe("gone");
    expect(run.projectPath).toBeUndefined();
    expect(drive).toHaveBeenCalledWith(run, expect.anything(), null);
  });
});

describe("WorkflowRunnerService — stored projectId", () => {
  let dir: string;
  let h: Harness;
  const acme = { id: "acme", name: "Acme", path: "/repos/acme" };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-project-"));
    h = await makeHarness(dir);
    Object.assign(h.service as unknown as Record<string, unknown>, {
      projects: {
        get: async (id: string) =>
          id === acme.id ? acme : Promise.reject(new Error("no such project")),
        list: async () => [acme, { id: "beta", name: "Beta", path: "/repos/beta" }],
      },
      projectLocal: { resolveForRun: async () => ({ isGitRepo: false }) },
      drive: async () => {},
    });
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  const projectForRun = (run: WorkflowRun) =>
    (
      h.service as unknown as { projectForRun(r: WorkflowRun): Promise<{ id: string } | null> }
    ).projectForRun(run);

  it("start stores the resolved project's id", async () => {
    const run = await h.service.start("release", undefined, "Acme");
    expect(run.projectId).toBe("acme");
  });

  it("the stored id wins over the path, and a run without it parses and goes by path", async () => {
    const older = WorkflowRunSchema.parse({
      ...h.runs.get(WORKFLOW_RUN_ID),
      projectPath: "/repos/beta",
    });
    expect(older.projectId).toBeUndefined();
    expect((await projectForRun(older))?.id).toBe("beta");
    expect((await projectForRun({ ...older, projectId: "acme" }))?.id).toBe("acme");
    expect((await projectForRun({ ...older, projectId: "deleted" }))?.id).toBe("beta");
  });
});

describe("WorkflowRunnerService — listRunFiles", () => {
  let dir: string;
  let h: Harness;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-files-"));
    h = await makeHarness(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("lists the run tree: symlinks inside the root, no dotfiles, no escapes, dirs first", async () => {
    const root = path.join(dir, "files_run");
    await fs.mkdir(path.join(root, "context"), { recursive: true });
    await fs.mkdir(path.join(root, "01_plan"), { recursive: true });
    await fs.mkdir(path.join(root, "output"), { recursive: true });
    await fs.writeFile(path.join(root, "context/input.md"), "in");
    await fs.writeFile(path.join(root, "01_plan/plan.md"), "plan");
    await fs.writeFile(path.join(root, ".zibby-system-prompt.md"), "secret");
    await fs.symlink("../01_plan/plan.md", path.join(root, "output/plan.md"));
    await fs.symlink("/etc", path.join(root, "output/evil"));

    const out = await h.service.listRunFiles("files_run");
    const paths = out?.entries.map((e) => e.path) ?? [];

    expect(paths).toEqual([
      "01_plan",
      "01_plan/plan.md",
      "context",
      "context/input.md",
      "output",
      "output/plan.md",
    ]);
    expect(out?.entries.find((e) => e.path === "output/plan.md")).toMatchObject({
      kind: "file",
      size: 4,
    });
    expect(out?.truncated).toBe(false);
  });

  it("caps at 500 entries and flags truncated", async () => {
    const root = path.join(dir, "big_run");
    await fs.mkdir(root, { recursive: true });
    await Promise.all(
      Array.from({ length: 600 }, (_, i) => fs.writeFile(path.join(root, `f${i}.txt`), "x")),
    );
    const out = await h.service.listRunFiles("big_run");
    expect(out?.entries.length).toBe(500);
    expect(out?.truncated).toBe(true);
  });

  it("is null for an unknown run", async () => {
    expect(await h.service.listRunFiles("nope")).toBeNull();
  });
});

describe("WorkflowRunnerService — runFilePath", () => {
  let dir: string;
  let h: Harness;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-file-"));
    h = await makeHarness(dir);
    await fs.mkdir(path.join(dir, "r1/book"), { recursive: true });
    await fs.writeFile(path.join(dir, "r1/book/a.pdf"), "pdf");
    await fs.writeFile(path.join(dir, "r1/.secret.png"), "x");
    await fs.writeFile(path.join(dir, "outside.png"), "x");
    await fs.symlink("../../outside.png", path.join(dir, "r1/book/link.png"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("resolves a file inside the run folder", async () => {
    const real = await fs.realpath(path.join(dir, "r1/book/a.pdf"));
    expect(await h.service.runFilePath("r1", "book/a.pdf")).toBe(real);
  });

  it("rejects traversal, symlink escapes, dotfiles, directories and unknown runs", async () => {
    expect(await h.service.runFilePath("r1", "../outside.png")).toBeNull();
    expect(await h.service.runFilePath("r1", "book/../../outside.png")).toBeNull();
    expect(await h.service.runFilePath("r1", "book/link.png")).toBeNull();
    expect(await h.service.runFilePath("r1", ".secret.png")).toBeNull();
    expect(await h.service.runFilePath("r1", "book")).toBeNull();
    expect(await h.service.runFilePath("r1", "/etc/passwd")).toBeNull();
    expect(await h.service.runFilePath("..", "outside.png")).toBeNull();
    expect(await h.service.runFilePath("nope", "book/a.pdf")).toBeNull();
  });
});

describe("WorkflowRunnerService — autonomy pr-review gate (Phase 4)", () => {
  let dir: string;
  let h: Harness;
  let approve: ReturnType<typeof vi.fn>;
  let autoApproves: ReturnType<typeof vi.fn>;
  const tasks: Record<string, { id: string; prReview?: object }> = {
    t_review: { id: "t_review", prReview: { repo: "o/r", number: 7, state: "running" } },
    t_plain: { id: "t_plain" },
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-autonomy-"));
    h = await makeHarness(dir);
    approve = vi.fn(async () => undefined);
    autoApproves = vi.fn(async () => true);
    h.approvals.requestApproval.mockImplementation(async (input: object) => ({
      id: "g1",
      kind: "workflow-gate",
      ...input,
    }));
    Object.assign(h.approvals, { approve });
    Object.assign(h.gates, { autoApproves });
    Object.assign(h.service as object, {
      tasks: {
        get: async (id: string) => {
          const t = tasks[id];
          if (!t) throw new Error(`task ${id} not found`);
          return t;
        },
      },
    });
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  /** Park the seeded run at its final gate as a pr-review sign-off (`suggestedReviewEvent` set). */
  const parkReviewGate = async (taskId?: string) => {
    const run = h.runs.get(WORKFLOW_RUN_ID);
    if (!run) throw new Error("no run");
    if (taskId) run.taskId = taskId;
    await (
      h.service as unknown as {
        parkAtGate(r: WorkflowRun, reason: "gate", at: object): Promise<void>;
      }
    ).parkAtGate(run, "gate", {
      phaseId: "build",
      cursor: null,
      handoffSource: null,
      retries: new Map(),
      phaseIds: ["build"],
      approval: {
        skills: ["release"],
        action: "stage-approval",
        detail: "review",
        risk: "low",
        suggestedReviewEvent: "COMMENT",
      },
    });
    await new Promise((r) => setTimeout(r, 0));
  };

  it("signs off the gate of a real pr-review task when ZIBBY auto-approves it", async () => {
    await parkReviewGate("t_review");
    expect(autoApproves).toHaveBeenCalledWith("reviews", {}, { action: "gh.pr_comment" });
    expect(approve).toHaveBeenCalledWith("g1", { decidedBy: "autopilot" });
  });

  it("leaves the gate pending for a run with no task or a task without prReview", async () => {
    await parkReviewGate();
    await parkReviewGate("t_plain");
    expect(approve).not.toHaveBeenCalled();
  });

  it("leaves the gate pending when the rule says no (cell not auto, table asks, paused)", async () => {
    autoApproves.mockResolvedValue(false);
    await parkReviewGate("t_review");
    expect(approve).not.toHaveBeenCalled();
  });
});

describe("WorkflowRunnerService — stage gates & resume", () => {
  let dir: string;
  let h: Harness;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-unit-"));
    h = await makeHarness(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("ask: holds the stage, parks the aggregate, and raises a workflow-stage approval", async () => {
    h.gates.evaluateAt.mockResolvedValue({ decision: "ask", ruleId: "rule-1" });
    await fireIntent(h);

    expect(h.core.holdForApproval).toHaveBeenCalledWith(STAGE_RUN_ID);
    expect(h.runs.get(WORKFLOW_RUN_ID)?.status).toBe("parked");
    expect(h.approvals.requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "workflow-stage", runId: STAGE_RUN_ID, risk: "high" }),
    );
    // The parked transition was persisted for restart fidelity.
    const sidecar = JSON.parse(
      await fs.readFile(path.join(dir, WORKFLOW_RUN_ID, "run.json"), "utf8"),
    ) as WorkflowRun;
    expect(sidecar.status).toBe("parked");
  });

  it("parking on a pr.open gate records the structured diffstat; resume clears it", async () => {
    await h.service.onModuleInit();
    const run = h.runs.get(WORKFLOW_RUN_ID);
    if (!run) throw new Error("missing run");
    run.workspace = { path: "/wt/x", baseRef: "main", branch: "zibby/x" } as never;
    const stats = {
      additions: 3,
      deletions: 0,
      files: [{ path: "a.txt", additions: 3, deletions: 0 }],
    };
    (
      h.service as unknown as { workspace: { diffStats: ReturnType<typeof vi.fn> } }
    ).workspace.diffStats.mockResolvedValue(stats);
    h.gates.evaluateAt.mockResolvedValue({ decision: "ask", ruleId: "rule-1" });
    await (
      h.service as unknown as { onStageIntent(id: string, a: IntendedAction): Promise<void> }
    ).onStageIntent(STAGE_RUN_ID, { action: "pr.open" });

    expect(run.pendingDiffstat?.files.length).toBeGreaterThan(0);

    await h.registered.get("workflow-stage")?.resume(STAGE_RUN_ID);
    expect(run.pendingDiffstat).toBeUndefined();
  });

  it("deny: refuses the intent without parking", async () => {
    h.gates.evaluateAt.mockResolvedValue({ decision: "deny", ruleId: "rule-d" });
    await fireIntent(h);
    expect(h.core.denyIntent).toHaveBeenCalledWith(STAGE_RUN_ID);
    expect(h.runs.get(WORKFLOW_RUN_ID)?.status).toBe("running");
    expect(h.approvals.requestApproval).not.toHaveBeenCalled();
  });

  it("allow: releases the intent immediately", async () => {
    h.gates.evaluateAt.mockResolvedValue({ decision: "allow" });
    await fireIntent(h);
    expect(h.core.allowIntent).toHaveBeenCalledWith(STAGE_RUN_ID);
  });

  it("fails safe to deny when the evaluation blows up", async () => {
    h.gates.evaluateAt.mockRejectedValue(new Error("boom"));
    await fireIntent(h);
    expect(h.core.denyIntent).toHaveBeenCalledWith(STAGE_RUN_ID);
  });

  it("registers for workflow-stage approvals; resume un-parks the aggregate", async () => {
    await h.service.onModuleInit();
    const runner = h.registered.get("workflow-stage");
    expect(runner).toBeDefined();

    const run = h.runs.get(WORKFLOW_RUN_ID);
    if (run) run.status = "parked";
    await runner?.resume(STAGE_RUN_ID);
    expect(h.core.resume).toHaveBeenCalledWith(STAGE_RUN_ID);
    expect(h.runs.get(WORKFLOW_RUN_ID)?.status).toBe("running");
  });

  it("resume/cancel tolerate an unknown run (log + no-op)", async () => {
    await h.service.onModuleInit();
    const runner = h.registered.get("workflow-stage");
    h.core.resume.mockRejectedValue(new RunNotFoundError("gone"));
    await expect(runner?.resume("gone")).resolves.toBeUndefined();
    h.core.cancel.mockImplementation(() => {
      throw new RunNotFoundError("gone");
    });
    expect(() => runner?.cancel("gone")).not.toThrow();
  });

  it("waitForStage rides through awaiting-approval and returns only on terminal", async () => {
    const statuses = ["running", "awaiting-approval", "awaiting-approval", "done"];
    let i = 0;
    h.core.get.mockImplementation(() => ({
      runId: STAGE_RUN_ID,
      status: statuses[Math.min(i++, statuses.length - 1)],
    }));
    const status = await (
      h.service as unknown as { waitForStage(id: string): Promise<string> }
    ).waitForStage(STAGE_RUN_ID);
    expect(status).toBe("done");
    expect(i).toBeGreaterThanOrEqual(4);
  });

  describe("readStageLog (live in-flight stage)", () => {
    it("tails the running phase by its live currentStageRunId (not yet in stageRuns)", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID)!;
      // The build phase is executing — recorded only as `currentStage` +
      // `currentStageRunId`, with nothing in `stageRuns` yet.
      run.currentStage = "build";
      run.currentStageRunId = "release_100.build_live";
      run.stageRuns = [];
      await h.service.readStageLog(WORKFLOW_RUN_ID, "build", 0);
      expect(h.core.readLog).toHaveBeenCalledWith("release_100.build_live", 0);
    });

    it("prefers the live attempt over an earlier terminal attempt of the same phase", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID)!;
      run.currentStage = "build";
      run.currentStageRunId = "release_100.build_2";
      run.stageRuns = [
        { phaseId: "build", runId: "release_100.build_1", attempt: 1, status: "error" },
      ];
      await h.service.readStageLog(WORKFLOW_RUN_ID, "build", 0);
      expect(h.core.readLog).toHaveBeenCalledWith("release_100.build_2", 0);
    });

    it("reads a terminal phase from its recorded stageRuns entry", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID)!;
      run.currentStage = "publish";
      run.currentStageRunId = "release_100.publish_1";
      run.stageRuns = [
        { phaseId: "build", runId: "release_100.build_1", attempt: 1, status: "done" },
      ];
      await h.service.readStageLog(WORKFLOW_RUN_ID, "build", 5);
      expect(h.core.readLog).toHaveBeenCalledWith("release_100.build_1", 5);
    });

    it("falls back to the on-disk aggregate for a run evicted from memory", async () => {
      // A finished run aged past RETENTION_MS is dropped from the in-memory registry,
      // but its aggregate + stage logs persist on disk — the detail view must still
      // tail them instead of 404ing (WorkflowRunNotFoundError).
      const goneId = "evicted_1780000000099";
      const root = path.join(dir, goneId);
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(
        path.join(root, "run.json"),
        JSON.stringify({
          workflowRunId: goneId,
          workflowId: "release",
          status: "done",
          currentStage: null,
          stageRuns: [{ phaseId: "build", runId: `${goneId}.build_1`, attempt: 1, status: "done" }],
          startedAt: new Date().toISOString(),
          cwd: root,
        }),
        "utf8",
      );
      // Not in memory — the registry only has WORKFLOW_RUN_ID.
      expect(h.runs.has(goneId)).toBe(false);
      await h.service.readStageLog(goneId, "build", 0);
      expect(h.core.readLog).toHaveBeenCalledWith(`${goneId}.build_1`, 0);
    });
  });

  describe("readStageLog (explicit stageRunId)", () => {
    it("reads an earlier round by its stageRunId", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID)!;
      run.currentStage = null;
      run.currentStageRunId = undefined;
      run.stageRuns = [
        { phaseId: "build", runId: "release_100.build_a", attempt: 1, status: "done" },
        { phaseId: "build", runId: "release_100.build_b", attempt: 1, status: "done" },
      ];
      await h.service.readStageLog(WORKFLOW_RUN_ID, "build", 0, "release_100.build_a");
      expect(h.core.readLog).toHaveBeenCalledWith("release_100.build_a", 0);
    });

    it("skips the live shortcut when a stageRunId is given", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID)!;
      run.currentStage = "build";
      run.currentStageRunId = "release_100.build_live";
      run.stageRuns = [
        { phaseId: "build", runId: "release_100.build_a", attempt: 1, status: "done" },
      ];
      await h.service.readStageLog(WORKFLOW_RUN_ID, "build", 0, "release_100.build_a");
      expect(h.core.readLog).toHaveBeenCalledWith("release_100.build_a", 0);
    });

    it("rejects a stageRunId of another phase, an unknown one, or a traversal attempt", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID)!;
      run.currentStage = null;
      run.currentStageRunId = undefined;
      run.stageRuns = [
        { phaseId: "build", runId: "release_100.build_a", attempt: 1, status: "done" },
        { phaseId: "test", runId: "release_100.test_a", attempt: 1, status: "done" },
      ];
      for (const id of ["release_100.test_a", "nope", "../../etc/passwd"]) {
        await expect(
          h.service.readStageLog(WORKFLOW_RUN_ID, "build", 0, id),
        ).rejects.toBeInstanceOf(WorkflowRunNotFoundError);
      }
      expect(h.core.readLog).not.toHaveBeenCalled();
    });

    it("reads an earlier round of an evicted run from the aggregate", async () => {
      const goneId = "evicted_1780000000098";
      const root = path.join(dir, goneId);
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(
        path.join(root, "run.json"),
        JSON.stringify({
          workflowRunId: goneId,
          workflowId: "release",
          status: "done",
          currentStage: null,
          stageRuns: [
            { phaseId: "build", runId: `${goneId}.build_1`, attempt: 1, status: "done" },
            { phaseId: "build", runId: `${goneId}.build_2`, attempt: 1, status: "done" },
          ],
          startedAt: new Date().toISOString(),
          cwd: root,
        }),
        "utf8",
      );
      await h.service.readStageLog(goneId, "build", 0, `${goneId}.build_1`);
      expect(h.core.readLog).toHaveBeenCalledWith(`${goneId}.build_1`, 0);
    });
  });

  describe("onStageLogAppend (the SSE stage tail's wake signal)", () => {
    it("fires for the phase's resolved attempt, follows a retry swap, ignores everything else", () => {
      const run = h.runs.get(WORKFLOW_RUN_ID)!;
      run.currentStage = "build";
      run.currentStageRunId = "release_100.build_1";
      run.stageRuns = [];
      const listener = vi.fn();
      const unsub = h.service.onStageLogAppend(WORKFLOW_RUN_ID, "build", listener);

      // The live attempt appends → signal.
      h.emitLog("release_100.build_1");
      expect(listener).toHaveBeenCalledTimes(1);

      // An unrelated run's append is filtered out.
      h.emitLog("other_run.x_1");
      expect(listener).toHaveBeenCalledTimes(1);

      // A retry swaps the attempt mid-stream — the same subscription keeps
      // signalling (the reader re-resolves the attempt per chunk).
      run.stageRuns = [
        { phaseId: "build", runId: "release_100.build_1", attempt: 1, status: "error" },
      ];
      run.currentStageRunId = "release_100.build_2";
      h.emitLog("release_100.build_2");
      expect(listener).toHaveBeenCalledTimes(2);

      // A recorded (terminal) attempt of the phase still counts.
      h.emitLog("release_100.build_1");
      expect(listener).toHaveBeenCalledTimes(3);

      unsub();
      h.emitLog("release_100.build_2");
      expect(listener).toHaveBeenCalledTimes(3);
    });

    it("an unknown workflow run never fires (no aggregate fallback needed for appends)", () => {
      const listener = vi.fn();
      h.service.onStageLogAppend("nope_1", "build", listener);
      h.emitLog("release_100.build_1");
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe("buildStageCommand", () => {
    const PROJECT: Project = {
      id: "demo-proj",
      name: "Demo project",
      path: "/srv/checkouts/demo",
    };

    const build = (phase: WorkflowPhase, project: Project | null) =>
      (
        h.service as unknown as {
          buildStageCommand(
            phase: WorkflowPhase,
            cwd: string,
            project: Project | null,
          ): Promise<{ command: string; args: string[]; spawnCwd?: string }>;
        }
      ).buildStageCommand(phase, "/sandbox/stage", project);

    const agentPhase = (over: Partial<WorkflowPhase> = {}): WorkflowPhase => ({
      id: "build",
      type: "agent",
      agent: "writer",
      consumes: "in.md",
      produces: "out.md",
      model: "sonnet",
      thinking: "medium",
      ...over,
    });

    afterEach(() => {
      process.env.TEST_AGENT_RUNNER_MODE = "demo";
    });

    it("tool: runs its commands in the stage sandbox, even with a project checkout (P1-01)", async () => {
      process.env.TEST_AGENT_RUNNER_MODE = "claude";
      const cmd = await build(
        { id: "render", type: "tool", commands: ["product-factory render"], produces: "r.md" },
        PROJECT,
      );
      expect(cmd).toEqual({
        command: "/bin/sh",
        args: ["-c", "product-factory render"],
        spawnCwd: "/sandbox/stage",
      });
    });

    it("opencode: an agent on opencode builds an opencode stage (config + engine), refuses an unknown model", async () => {
      process.env.TEST_AGENT_RUNNER_MODE = "claude";
      const bin = path.join(dir, "fake-opencode.sh");
      await fs.writeFile(bin, "#!/bin/sh\necho opencode/big-pickle\n", { mode: 0o755 });
      process.env.OPENCODE_BIN = bin;
      clearOpencodeCache();
      const buildOpencode = vi.fn(async () => ({
        command: "opencode",
        args: ["run"],
        env: { ZIBBY_DENY_TOOLS: "question,execute" },
        opencodeConfig: '{"cfg":1}',
      }));
      const buildClaude = vi.fn();
      let model = "opencode/big-pickle";
      (h.service as unknown as { claude: unknown }).claude = withRunEngine({
        buildClaudeCommand: buildClaude,
        buildOpencodeCommand: buildOpencode,
        resolveEngine: () => ({ engine: "opencode", model }),
      });
      try {
        const cmd = await build(agentPhase(), PROJECT);
        expect(cmd).toMatchObject({
          command: "opencode",
          opencodeConfig: '{"cfg":1}',
          engine: { engine: "opencode", model: "opencode/big-pickle" },
          spawnCwd: PROJECT.path,
        });
        expect(buildOpencode).toHaveBeenCalledWith(expect.anything(), "opencode/big-pickle");
        expect(buildClaude).not.toHaveBeenCalled();
        // never falls back to claude.
        model = "opencode/gone";
        clearOpencodeCache();
        await expect(build(agentPhase(), PROJECT)).rejects.toThrow(/opencode unavailable/);
        expect(buildClaude).not.toHaveBeenCalled();
      } finally {
        delete process.env.OPENCODE_BIN;
        clearOpencodeCache();
      }
    });

    it("opencode: the stage target carries the phase engine/model and the escalation tier", async () => {
      process.env.TEST_AGENT_RUNNER_MODE = "claude";
      const bin = path.join(dir, "fake-opencode.sh");
      await fs.writeFile(bin, "#!/bin/sh\necho opencode/big-pickle\n", { mode: 0o755 });
      process.env.OPENCODE_BIN = bin;
      clearOpencodeCache();
      const resolveEngine = vi.fn(() => ({ engine: "opencode", model: "opencode/big-pickle" }));
      (h.service as unknown as { claude: unknown }).claude = withRunEngine({
        buildClaudeCommand: vi.fn(),
        buildOpencodeCommand: vi.fn(async () => ({ command: "opencode", args: ["run"] })),
        resolveEngine,
      });
      try {
        const cmd = await (
          h.service as unknown as {
            buildStageCommand(
              phase: WorkflowPhase,
              cwd: string,
              project: Project | null,
              escalation: { model?: string } | null,
            ): Promise<{ tier?: string }>;
          }
        ).buildStageCommand(
          agentPhase({ engine: "opencode", engineModel: "opencode/big-pickle", model: "haiku" }),
          dir,
          null,
          { model: "opus" },
        );
        expect(resolveEngine).toHaveBeenCalledWith(
          expect.objectContaining({
            engine: "opencode",
            engineModel: "opencode/big-pickle",
            model: "opus",
          }),
        );
        expect(cmd.tier).toBe("opus");
      } finally {
        delete process.env.OPENCODE_BIN;
        clearOpencodeCache();
      }
    });

    it("opencode: the thinking level runs as the model's matching variant", async () => {
      process.env.TEST_AGENT_RUNNER_MODE = "claude";
      const bin = path.join(dir, "fake-opencode.sh");
      const catalog = JSON.stringify({
        data: [{ providerID: "claude-agent", id: "haiku", variants: [{ id: "high" }] }],
      });
      await fs.writeFile(
        bin,
        `#!/bin/sh\nif [ "$1" = api ]; then echo '${catalog}'; else echo claude-agent/haiku; fi\n`,
        { mode: 0o755 },
      );
      process.env.OPENCODE_BIN = bin;
      clearOpencodeCache();
      const buildOpencode = vi.fn(async () => ({ command: "opencode", args: ["run"] }));
      (h.service as unknown as { claude: unknown }).claude = withRunEngine({
        buildClaudeCommand: vi.fn(),
        buildOpencodeCommand: buildOpencode,
        resolveEngine: () => ({ engine: "opencode", model: "claude-agent/haiku" }),
      });
      try {
        const cmd = await build(agentPhase({ thinking: "high" }), PROJECT);
        expect(buildOpencode).toHaveBeenCalledWith(expect.anything(), "claude-agent/haiku#high");
        expect(cmd).toMatchObject({
          engine: { engine: "opencode", model: "claude-agent/haiku#high" },
          thinking: "high",
        });
      } finally {
        delete process.env.OPENCODE_BIN;
        clearOpencodeCache();
      }
    });

    it("opencodeThinkingNote says when thinking did not apply", () => {
      expect(opencodeThinkingNote("claude-agent/haiku#high", "high")).toBe("");
      expect(opencodeThinkingNote("opencode/big-pickle", undefined)).toBe("");
      expect(opencodeThinkingNote("opencode/big-pickle", "high")).toMatch(
        /not supported by this model/,
      );
      expect(opencodeThinkingNote("claude-agent/haiku#low", "high")).toMatch(
        /explicit variant "low"/,
      );
    });

    it("tool: joins several commands with && under one shell", async () => {
      const cmd = await build(
        { id: "render", type: "tool", commands: ["a --x", "b"], produces: "r.md" },
        null,
      );
      expect(cmd.args).toEqual(["-c", "a --x && b"]);
    });

    it("claude: a project-targeted stage with a consumes handoff grants the whole run root (P1-T2)", async () => {
      process.env.TEST_AGENT_RUNNER_MODE = "claude";
      const buildClaude = vi.fn(async (opts: { task: string; grantDirs?: readonly string[] }) => ({
        command: "claude",
        args: ["-p", opts.task],
      }));
      (h.service as unknown as { claude: unknown }).claude = withRunEngine({
        buildClaudeCommand: buildClaude,
        resolveEngine: () => ({ engine: "claude" }),
      });
      (h.service as unknown as { agents: unknown }).agents = {
        get: vi.fn(async () => ({ id: "writer", instructions: "write", model: "opus" })),
      };

      const cmd = await build(agentPhase(), PROJECT);
      expect(cmd.spawnCwd).toBe("/srv/checkouts/demo");
      const opts = buildClaude.mock.calls[0]?.[0] as {
        task: string;
        grantDirs?: readonly string[];
        model?: string;
        streamTranscript?: boolean;
      };
      // The `consumes` handoff is now a symlink that may target a PREVIOUS phase's
      // sibling sandbox folder (a sibling of "/sandbox/stage" under the run root
      // "/sandbox") — granting only the current stage's own folder would leave that
      // read outside the sandbox/`--add-dir` grant, so the whole run root is granted.
      expect(opts.grantDirs).toEqual(["/sandbox"]);
      // Handoff paths are absolute — sandbox-relative would resolve in the repo.
      expect(opts.task).toContain(path.join("/sandbox/stage", "in.md"));
      expect(opts.task).toContain(path.join("/sandbox/stage", "out.md"));
      // The phase-level model wins over the agent's default.
      expect(opts.model).toBe("sonnet");
      // Stream-json so the stage log captures the agent's whole run, not just the
      // final message (the per-phase "complete log" fix).
      expect(opts.streamTranscript).toBe(true);
    });

    describe("openaiModel", () => {
      let root: string;
      beforeEach(async () => {
        root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "openai-build-")));
        await fs.mkdir(path.join(root, "stage"));
        await fs.mkdir(path.join(root, "book"));
        await fs.writeFile(path.join(root, "stage", "in.md"), "CONSUMED-BODY");
        await fs.writeFile(path.join(root, "book", "plan.json"), "INCLUDED-BODY");
        await fs.writeFile(path.join(root, "secret.txt"), "SECRET");
        process.env.TEST_AGENT_RUNNER_MODE = "claude";
        (h.service as unknown as { agents: unknown }).agents = {
          get: vi.fn(async () => ({ id: "writer", instructions: "AGENT-INSTR", thinking: "high" })),
        };
      });
      afterEach(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

      const buildAt = (phase: WorkflowPhase) =>
        (
          h.service as unknown as {
            buildStageCommand(
              phase: WorkflowPhase,
              cwd: string,
              project: Project | null,
            ): Promise<{ command: string; args: string[]; spawnCwd?: string }>;
          }
        ).buildStageCommand(phase, path.join(root, "stage"), null);

      it("writes a request with consumes + include inlined and runs openai-stage.mjs", async () => {
        const cmd = await buildAt(
          agentPhase({ openaiModel: "gpt-6-luna", include: ["book/plan.json"], prompt: "BRIEF" }),
        );
        expect(cmd.command).toBe(process.execPath);
        expect(cmd.args[0]).toMatch(/openai-stage\.mjs$/);
        expect(cmd.args[2]).toBe(path.join(root, "stage", "out.md"));
        expect(cmd.spawnCwd).toBeUndefined();
        const req = JSON.parse(await fs.readFile(cmd.args[1] as string, "utf8"));
        expect(req).toMatchObject({
          model: "gpt-6-luna",
          effort: "medium",
          instructions: "AGENT-INSTR",
          price: { inputUsd: 0.1, cachedUsd: 0.01, outputUsd: 0.5 },
        });
        expect(req.input).toContain("CONSUMED-BODY");
        expect(req.input).toContain("## Soubor: book/plan.json");
        expect(req.input).toContain("INCLUDED-BODY");
        expect(req.input).toContain("## Zadání kroku\nBRIEF");
      });

      it("rejects an include that escapes the run root", async () => {
        await fs.symlink(path.join(root, "secret.txt"), path.join(root, "book", "link.txt"));
        await expect(
          buildAt(agentPhase({ openaiModel: "gpt-6-luna", include: ["book/link.txt"] })),
        ).resolves.toBeDefined();
        const outside = await fs.mkdtemp(path.join(os.tmpdir(), "openai-outside-"));
        await fs.writeFile(path.join(outside, "x.txt"), "NOPE");
        await fs.symlink(path.join(outside, "x.txt"), path.join(root, "book", "esc.txt"));
        await expect(
          buildAt(agentPhase({ openaiModel: "gpt-6-luna", include: ["book/esc.txt"] })),
        ).rejects.toThrow(/escapes the run folder/);
        await fs.rm(outside, { recursive: true, force: true });
      });
    });

    describe("reviewPacks", () => {
      let root: string;
      const buildClaude = vi.fn(async (opts: { task: string }) => ({
        command: "claude",
        args: ["-p", opts.task],
      }));
      beforeEach(async () => {
        root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "packs-build-")));
        await fs.mkdir(path.join(root, "vault", "knowledge", "review-packs"), { recursive: true });
        await fs.mkdir(path.join(root, "run", "stage"), { recursive: true });
        await fs.writeFile(
          path.join(root, "vault", "knowledge", "review-packs", "acme-test.md"),
          "---\ntype: review-pack\ncompany: acme\nlane: TEST\n---\n- **TEST-01** · x\n",
        );
        process.env.TEST_AGENT_RUNNER_MODE = "claude";
        buildClaude.mockClear();
        const svc = h.service as unknown as { claude: unknown; agents: unknown; vault: unknown };
        svc.claude = withRunEngine({
          buildClaudeCommand: buildClaude,
          resolveEngine: () => ({ engine: "claude" }),
        });
        svc.agents = { get: vi.fn(async () => ({ id: "writer", instructions: "AGENT-INSTR" })) };
        svc.vault = { root: path.join(root, "vault") };
      });
      afterEach(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

      const stage = () => path.join(root, "run", "stage");
      const buildIn = (phase: WorkflowPhase) =>
        (
          h.service as unknown as {
            buildStageCommand(
              p: WorkflowPhase,
              cwd: string,
              project: Project | null,
            ): Promise<unknown>;
          }
        ).buildStageCommand(phase, stage(), { ...PROJECT, companyId: "acme" });

      it("stages the matching packs into the sandbox and adds the rider to the task", async () => {
        const compose = vi.fn<(input: { task: string }) => Promise<string>>(async () => "");
        (h.service as unknown as { grounding: unknown }).grounding = { compose };
        await buildIn(agentPhase({ reviewPacks: true }));
        // Grounding term-matches the task without the rider (its "INDEX" would hit MOCs).
        expect(compose.mock.calls[0]?.[0].task).not.toContain("Review rule packs");
        const task = (buildClaude.mock.calls[0]?.[0] as { task: string }).task;
        expect(task).toContain(`staged in "${path.join(stage(), "review-rules")}"`);
        expect(await fs.readFile(path.join(stage(), "review-rules", "test.md"), "utf8")).toContain(
          "TEST-01",
        );
      });

      it("never stages vault packs for an openaiModel step", async () => {
        await buildIn(agentPhase({ reviewPacks: true, openaiModel: "gpt-6-luna" })).catch(() => {});
        expect(await fs.readdir(stage())).not.toContain("review-rules");
      });
    });

    it("claude: without a project a consumes handoff still grants the run root (P1-T2)", async () => {
      process.env.TEST_AGENT_RUNNER_MODE = "claude";
      const buildClaude = vi.fn(async (opts: { task: string; grantDirs?: readonly string[] }) => ({
        command: "claude",
        args: ["-p", opts.task],
      }));
      (h.service as unknown as { claude: unknown }).claude = withRunEngine({
        buildClaudeCommand: buildClaude,
        resolveEngine: () => ({ engine: "claude" }),
      });
      (h.service as unknown as { agents: unknown }).agents = {
        get: vi.fn(async () => ({ id: "writer", instructions: "write" })),
      };

      const cmd = await build(agentPhase(), null);
      expect(cmd.spawnCwd).toBeUndefined();
      const opts = buildClaude.mock.calls[0]?.[0] as { grantDirs?: readonly string[] };
      // Even without a project the process's own cwd IS the stage sandbox, but a
      // symlinked `consumes` can still point at a sibling stage folder — so the run
      // root ("/sandbox", the parent of "/sandbox/stage") is still granted.
      expect(opts.grantDirs).toEqual(["/sandbox"]);
    });

    it("claude: plugin dirs are agent, project, then ZIBBY's commands plugin; the checkout is the context dir", async () => {
      process.env.TEST_AGENT_RUNNER_MODE = "claude";
      const buildClaude = vi.fn(async () => ({ command: "claude", args: [] as string[] }));
      (h.service as unknown as { claude: unknown }).claude = withRunEngine({
        buildClaudeCommand: buildClaude,
        resolveEngine: () => ({ engine: "claude" }),
      });
      (h.service as unknown as { agents: unknown }).agents = {
        get: vi.fn(async () => ({ id: "writer", instructions: "write", plugins: ["/p/agent"] })),
      };
      // buildStageCommand's 11th parameter is the materialized plugin dir.
      await (
        h.service as unknown as {
          buildStageCommand(...a: unknown[]): Promise<unknown>;
        }
      ).buildStageCommand(
        agentPhase(),
        "/sandbox/stage",
        { ...PROJECT, plugins: ["/p/project"] },
        null,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "/sandbox/zibby-commands",
      );
      const opts = buildClaude.mock.calls[0] as unknown as [
        { pluginDirs: string[]; contextDir?: string },
      ];
      expect(opts[0].pluginDirs).toEqual(["/p/agent", "/p/project", "/sandbox/zibby-commands"]);
      expect(opts[0].contextDir).toBe("/srv/checkouts/demo");
    });

    it("claude: a first phase with no consumes keeps the narrow own-sandbox grant (project) / no grant (sandbox-only)", async () => {
      process.env.TEST_AGENT_RUNNER_MODE = "claude";
      const buildClaude = vi.fn(async (opts: { task: string; grantDirs?: readonly string[] }) => ({
        command: "claude",
        args: ["-p", opts.task],
      }));
      (h.service as unknown as { claude: unknown }).claude = withRunEngine({
        buildClaudeCommand: buildClaude,
        resolveEngine: () => ({ engine: "claude" }),
      });
      (h.service as unknown as { agents: unknown }).agents = {
        get: vi.fn(async () => ({ id: "writer", instructions: "write" })),
      };

      const firstPhase = agentPhase({ consumes: undefined });

      const projectCmd = await build(firstPhase, PROJECT);
      expect(projectCmd.spawnCwd).toBe("/srv/checkouts/demo");
      const projectOpts = buildClaude.mock.calls[0]?.[0] as { grantDirs?: readonly string[] };
      // Nothing to read cross-folder — just the reverse grant so the session can
      // still write `produces` back into its own sandbox.
      expect(projectOpts.grantDirs).toEqual(["/sandbox/stage"]);

      buildClaude.mockClear();
      const sandboxCmd = await build(firstPhase, null);
      expect(sandboxCmd.spawnCwd).toBeUndefined();
      const sandboxOpts = buildClaude.mock.calls[0]?.[0] as { grantDirs?: readonly string[] };
      // The process's own cwd already IS the sandbox — nothing extra to grant.
      expect(sandboxOpts.grantDirs).toBeUndefined();
    });

    it.each([
      ["a project", PROJECT],
      ["no project", null],
    ])(
      "claude: with context/input.md a phase without consumes is pointed at it and granted the run root (%s)",
      async (_label, project) => {
        process.env.TEST_AGENT_RUNNER_MODE = "claude";
        const buildClaude =
          vi.fn<(opts: { task: string; grantDirs?: readonly string[] }) => Promise<unknown>>();
        buildClaude.mockResolvedValue({ command: "claude", args: [] });
        (h.service as unknown as { claude: unknown }).claude = withRunEngine({
          buildClaudeCommand: buildClaude,
          resolveEngine: () => ({ engine: "claude" }),
        });
        const root = path.join(dir, "with-input");
        const inputFile = path.join(root, "context", "input.md");
        await fs.mkdir(path.dirname(inputFile), { recursive: true });
        await fs.writeFile(inputFile, "request", "utf8");

        await (
          h.service as unknown as { buildStageCommand(...a: unknown[]): Promise<unknown> }
        ).buildStageCommand(
          agentPhase({ consumes: undefined }),
          path.join(root, "01_build"),
          project,
        );

        const opts = buildClaude.mock.calls[0]?.[0];
        expect(opts?.grantDirs).toEqual([root]);
        expect(opts?.task).toContain(`"${inputFile}"`);
      },
    );

    it("claude: a blank context/input.md is not named to the phase", async () => {
      process.env.TEST_AGENT_RUNNER_MODE = "claude";
      const buildClaude =
        vi.fn<(opts: { task: string; grantDirs?: readonly string[] }) => Promise<unknown>>();
      buildClaude.mockResolvedValue({ command: "claude", args: [] });
      (h.service as unknown as { claude: unknown }).claude = withRunEngine({
        buildClaudeCommand: buildClaude,
        resolveEngine: () => ({ engine: "claude" }),
      });
      const root = path.join(dir, "blank-input");
      const inputFile = path.join(root, "context", "input.md");
      await fs.mkdir(path.dirname(inputFile), { recursive: true });
      await fs.writeFile(inputFile, "  \n", "utf8");

      await (
        h.service as unknown as { buildStageCommand(...a: unknown[]): Promise<unknown> }
      ).buildStageCommand(agentPhase({ consumes: undefined }), path.join(root, "01_build"), null);

      const opts = buildClaude.mock.calls[0]?.[0];
      expect(opts?.task).not.toContain(inputFile);
      expect(opts?.grantDirs).toBeUndefined();
    });

    describe("phase prompt + /skill", () => {
      const stub = (skill: unknown) => {
        process.env.TEST_AGENT_RUNNER_MODE = "claude";
        const buildClaude = vi.fn(async (opts: { task: string }) => ({
          command: "claude",
          args: ["-p", opts.task],
        }));
        const svc = h.service as unknown as Record<string, unknown>;
        svc.claude = withRunEngine({
          buildClaudeCommand: buildClaude,
          resolveEngine: () => ({ engine: "claude" }),
        });
        svc.agents = { get: vi.fn(async () => ({ id: "writer", instructions: "write" })) };
        svc.skills = {
          get: vi.fn(async (id: string) => {
            if (skill instanceof Error) throw skill;
            if (!skill) throw new SkillNotFoundError(id);
            return skill;
          }),
          externalFolder: vi.fn((id: string) => `/ext/${id}`),
        };
        return () => buildClaude.mock.calls[0]?.[0] as { task: string; grantDirs?: string[] };
      };

      it("an external skill adds its folder to grantDirs and its prompt to the task", async () => {
        const opts = stub({
          id: "security-audit",
          name: "Security audit",
          instructions: "AUDIT BODY",
          source: { repo: "https://github.com/o/r" },
        });
        await build(agentPhase({ prompt: "Check auth.", skills: ["security-audit"] }), null);
        const { task, grantDirs } = opts();
        expect(grantDirs).toEqual(["/sandbox", "/ext/security-audit"]);
        expect(task).toContain("## Zadání kroku\nCheck auth.");
        expect(task).toContain("## Skill /Security audit\n");
        expect(task).toContain("ve složce /ext/security-audit");
        expect(task).toContain("AUDIT BODY");
      });

      it("an own skill passes its instructions with no extra grant", async () => {
        const opts = stub({ id: "mine", instructions: "OWN BODY" });
        await build(agentPhase({ skills: ["mine"] }), null);
        const { task, grantDirs } = opts();
        expect(grantDirs).toEqual(["/sandbox"]);
        expect(task).toContain("## Skill /mine\nOWN BODY");
        expect(task).not.toContain("## Zadání kroku");
      });

      it("an unknown skill fails the stage instead of running without it", async () => {
        stub(null);
        await expect(build(agentPhase({ skills: ["nope"] }), null)).rejects.toThrow(
          'Skill "nope" not found',
        );
        const run = { workflowRunId: "r_1", workflowId: "w" } as Record<string, unknown>;
        const staged = (
          h.service as unknown as { runStage(...a: unknown[]): Promise<unknown> }
        ).runStage(run, agentPhase({ skills: ["nope"] }), "/sandbox/stage", 1, null);
        await expect(staged).rejects.toBeInstanceOf(StageBuildError);
        await expect(staged).rejects.toMatchObject({
          message: 'Skill "nope" not found',
          stage: { phaseId: "build", attempt: 1, status: "error", dir: "stage" },
        });
        expect(h.core.start).not.toHaveBeenCalled();
      });

      it("a skill lookup error other than not-found keeps its own message", async () => {
        stub(new Error("EACCES: skills dir"));
        await expect(build(agentPhase({ skills: ["mine"] }), null)).rejects.toThrow(
          "EACCES: skills dir",
        );
      });
    });
  });

  it("reconstruct reconciles an approval-parked aggregate to failed", async () => {
    const ghostId = "ghost_1780000000000";
    const root = path.join(dir, ghostId);
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(
      path.join(root, "run.json"),
      JSON.stringify({
        workflowRunId: ghostId,
        workflowId: "release",
        status: "parked",
        parkedReason: "approval",
        currentStage: "build",
        stageRuns: [],
        startedAt: new Date().toISOString(),
        cwd: root,
      }),
      "utf8",
    );
    await (h.service as unknown as { reconstruct(): Promise<void> }).reconstruct();
    const run = h.service.get(ghostId);
    expect(run.status).toBe("failed");
    expect(run.currentStage).toBeNull();
    expect(run.parkedReason).toBeUndefined();
  });

  describe("reconstruct and the stage that was in flight", () => {
    const ghostId = "ghost_1780000000042";
    const stageRunId = `${ghostId}.build_2`;
    const settled = [
      { phaseId: "build", runId: "b1", attempt: 1, dir: "01_build", status: "done" },
      {
        phaseId: "review",
        runId: "r1",
        attempt: 1,
        dir: "02_review",
        status: "done",
        verdict: "gap",
      },
    ];

    async function reconstructGhost(stageRuns: unknown[] = settled): Promise<WorkflowRun> {
      const root = path.join(dir, ghostId);
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(
        path.join(root, "run.json"),
        JSON.stringify({
          workflowRunId: ghostId,
          workflowId: "release",
          status: "running",
          currentStage: "build",
          currentStageRunId: stageRunId,
          stageRuns,
          startedAt: new Date().toISOString(),
          cwd: root,
        }),
        "utf8",
      );
      await (h.service as unknown as { reconstruct(): Promise<void> }).reconstruct();
      return h.service.get(ghostId);
    }

    const recordGone = () =>
      h.core.get.mockImplementation((id: string) => {
        throw new RunNotFoundError(id);
      });

    it("reconstruct records the dead in-flight stage as interrupted", async () => {
      h.core.get.mockImplementation((id: string) => {
        if (id === stageRunId) return { status: "interrupted", phaseId: "build", attempt: 2 };
        throw new RunNotFoundError(id);
      });
      const run = await reconstructGhost();
      expect(run.status).toBe("failed");
      expect(run.stageRuns.at(-1)).toEqual({
        phaseId: "build",
        runId: stageRunId,
        attempt: 2,
        dir: "03_build",
        status: "interrupted",
      });
      expect(run.currentStageRunId).toBeUndefined();
    });

    it("reconstruct falls back to currentStage when the stage record is gone", async () => {
      recordGone();
      expect((await reconstructGhost()).stageRuns.at(-1)).toMatchObject({
        phaseId: "build",
        attempt: 1,
        status: "interrupted",
      });
    });

    it("reconstruct does not duplicate a stage the shutdown already recorded", async () => {
      recordGone();
      const run = await reconstructGhost([
        ...settled,
        {
          phaseId: "build",
          runId: stageRunId,
          attempt: 1,
          dir: "03_build",
          status: "interrupted",
        },
      ]);
      expect(run.stageRuns.filter((s) => s.runId === stageRunId)).toHaveLength(1);
    });
  });

  it("reconstruct keeps a retries-parked aggregate parked (durable, no child)", async () => {
    const ghostId = "ghost_1780000000001";
    const root = path.join(dir, ghostId);
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(
      path.join(root, "run.json"),
      JSON.stringify({
        workflowRunId: ghostId,
        workflowId: "release",
        status: "parked",
        parkedReason: "retries",
        parked: {
          phaseId: "build",
          attempts: 3,
          failureFile: path.join(root, "build.failure.txt"),
        },
        retries: { build: 2 },
        currentStage: "build",
        stageRuns: [],
        startedAt: new Date().toISOString(),
        cwd: root,
      }),
      "utf8",
    );
    await (h.service as unknown as { reconstruct(): Promise<void> }).reconstruct();
    const run = h.service.get(ghostId);
    expect(run.status).toBe("parked");
    expect(run.parkedReason).toBe("retries");
    expect(run.retries).toEqual({ build: 2 });
  });

  describe("reconstruct adopts a surviving stage (durable runs)", () => {
    const twoPhases = {
      id: "release",
      phases: [
        { id: "build", agent: "writer", produces: "out.md", model: "sonnet", thinking: "medium" },
        { id: "ship", agent: "writer", consumes: "out.md", model: "sonnet", thinking: "medium" },
      ],
      instructions: "ship",
    };
    type Svc = {
      reconstruct(): Promise<void>;
      waitForStage(runId: string): Promise<string>;
      runStage: unknown;
      prepareStageDir: unknown;
      shuttingDown: boolean;
      workflows: { get: ReturnType<typeof vi.fn> };
      events: { on(e: string, l: (run: WorkflowRun) => void): void };
    };
    const svc = () => h.service as unknown as Svc;

    async function seedGhost(
      ghostId: string,
      extra: Record<string, unknown> = {},
    ): Promise<{ root: string; stageRunId: string }> {
      const root = path.join(dir, ghostId);
      const stageRunId = `${ghostId}.build_1`;
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(
        path.join(root, "run.json"),
        JSON.stringify({
          workflowRunId: ghostId,
          workflowId: "release",
          status: "running",
          currentStage: "build",
          currentStageRunId: stageRunId,
          stageRuns: [],
          startedAt: new Date().toISOString(),
          cwd: root,
          ...extra,
        }),
        "utf8",
      );
      return { root, stageRunId };
    }

    /** A mutable stage record the fake core serves for `stageRunId`. */
    function stageRecord(ghostId: string, root: string, over: Record<string, unknown> = {}) {
      const rec: Record<string, unknown> = {
        runId: `${ghostId}.build_1`,
        workflowRunId: ghostId,
        phaseId: "build",
        status: "running",
        attempt: 2,
        startedAt: "2026-12-05T10:00:00.000Z",
        costUsd: 0.42,
        cwd: path.join(root, "01_build"),
        ...over,
      };
      h.core.get.mockImplementation((id: string) => {
        if (id === rec.runId) return rec;
        throw new RunNotFoundError(id);
      });
      return rec;
    }

    function scriptRunStage(): { phases: string[] } {
      const calls = { phases: [] as string[] };
      svc().runStage = vi.fn(
        async (_r: unknown, phase: { id: string }, cwd: string, attempt: number) => {
          calls.phases.push(phase.id);
          return {
            phaseId: phase.id,
            runId: `x.${phase.id}`,
            attempt,
            status: "done",
            dir: path.basename(cwd),
          };
        },
      );
      return calls;
    }

    it("a running aggregate whose stage survived gets a driver: it advances when the stage settles, without re-spawning", async () => {
      const ghostId = "ghost_1780000000002";
      const { root } = await seedGhost(ghostId);
      svc().workflows.get.mockResolvedValue(twoPhases);
      const rec = stageRecord(ghostId, root);
      const calls = scriptRunStage();
      const prepare = vi.fn(async () => {});
      svc().prepareStageDir = prepare;
      const emitted: string[] = [];
      svc().events.on("status", (r) => {
        if (r.workflowRunId === ghostId) emitted.push(r.status);
      });

      await svc().reconstruct();
      const run = h.service.get(ghostId);
      expect(run.status).toBe("running");
      expect(run.currentStage).toBe("build");
      // Adoption re-emits `running`. (Counting the survivor against the run slots is NOT done from
      // this event: the task scheduler re-takes the slots of dispatched, still-running runs from
      // the task records at boot, see `holdSurvivorSlots`.)
      await vi.waitFor(() => expect(emitted).toContain("running"));
      // The adopted stage is still alive: nothing dispatched yet.
      expect(run.stageRuns).toEqual([]);
      expect(calls.phases).toEqual([]);

      rec.status = "done";
      await vi.waitFor(() => expect(calls.phases).toEqual(["ship"]));
      // The adopted stage is recorded once, from the record; never re-spawned or re-prepared.
      expect(run.stageRuns.filter((s) => s.phaseId === "build")).toHaveLength(1);
      expect(run.stageRuns[0]).toMatchObject({
        runId: rec.runId,
        attempt: 2,
        status: "done",
        costUsd: 0.42,
        dir: "01_build",
        startedAt: "2026-12-05T10:00:00.000Z",
      });
      expect(prepare).toHaveBeenCalledTimes(1); // the NEXT phase only
      expect(h.core.start).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(run.status).toBe("done"));
    });

    it("seeds the phase's retries from the record's attempt before the driver continues", async () => {
      const ghostId = "ghost_1780000000010";
      const { root } = await seedGhost(ghostId, { retries: { build: 0 } });
      svc().workflows.get.mockResolvedValue({
        ...twoPhases,
        phases: [
          { ...twoPhases.phases[0], loop: { to: "build", maxRetries: 3, then: "fail" } },
          twoPhases.phases[1],
        ],
      });
      const rec = stageRecord(ghostId, root);
      const attempts: number[] = [];
      svc().runStage = vi.fn(
        async (_r: unknown, phase: { id: string }, cwd: string, attempt: number) => {
          attempts.push(attempt);
          return { phaseId: phase.id, runId: `x.${phase.id}`, attempt, status: "done", dir: cwd };
        },
      );
      svc().prepareStageDir = vi.fn(async () => {});

      await svc().reconstruct();
      rec.status = "error"; // the adopted attempt 2 then fails
      // attempt 2 failed -> retried as attempt 3 (retries seeded to attempt-1 = 1, then +1).
      await vi.waitFor(() => expect(attempts[0]).toBe(3));
      expect(rec.attempt).toBe(2);
      expect(h.service.get(ghostId).retries).toMatchObject({ build: 2 });
    });

    it("a failed adopted stage with no loop takes drive's normal fail path", async () => {
      const ghostId = "ghost_1780000000011";
      const { root } = await seedGhost(ghostId);
      svc().workflows.get.mockResolvedValue(twoPhases);
      const rec = stageRecord(ghostId, root);
      const calls = scriptRunStage();
      await svc().reconstruct();
      rec.status = "error";
      const run = h.service.get(ghostId);
      await vi.waitFor(() => expect(run.status).toBe("failed"));
      expect(calls.phases).toEqual([]);
    });

    it("a stage already terminal (died/finished while the API was down) is adopted without waiting", async () => {
      const ghostId = "ghost_1780000000012";
      const { root, stageRunId } = await seedGhost(ghostId);
      const rec = stageRecord(ghostId, root, { status: "interrupted" });
      const adopted = await (
        h.service as unknown as {
          adoptLiveStage(
            run: WorkflowRun,
            phase: WorkflowPhase,
            id: string,
            cwd: string,
          ): Promise<{ status: string; attempt: number; runId: string }>;
        }
      ).adoptLiveStage(
        { workflowRunId: ghostId, cwd: root } as WorkflowRun,
        twoPhases.phases[0] as unknown as WorkflowPhase,
        stageRunId,
        path.join(root, "01_build"),
      );
      expect(adopted).toMatchObject({ status: "interrupted", attempt: 2, runId: rec.runId });
    });

    it("an approval-parked aggregate with a live awaiting-approval stage stays parked; approving returns it to running", async () => {
      await h.service.onModuleInit(); // registers the approval handlers (before the ghost exists)
      const ghostId = "ghost_1780000000013";
      const { root, stageRunId } = await seedGhost(ghostId, {
        status: "parked",
        parkedReason: "approval",
      });
      svc().workflows.get.mockResolvedValue(twoPhases);
      const rec = stageRecord(ghostId, root, { status: "awaiting-approval" });
      const calls = scriptRunStage();
      svc().prepareStageDir = vi.fn(async () => {});
      await svc().reconstruct();
      const run = h.service.get(ghostId);
      expect(run.status).toBe("parked");
      expect(run.parkedReason).toBe("approval");
      expect(calls.phases).toEqual([]);

      // The approval's resume handler releases the held child and un-parks the aggregate.
      h.core.resume.mockImplementation(async () => {
        rec.status = "running";
      });
      await h.registered.get("workflow-stage")?.resume(stageRunId);
      expect(run.status).toBe("running");
      expect(run.parkedReason).toBeUndefined();
      rec.status = "done";
      await vi.waitFor(() => expect(calls.phases).toEqual(["ship"]));
    });

    it("an approval-parked aggregate whose stage is dead still fails", async () => {
      const ghostId = "ghost_1780000000014";
      await seedGhost(ghostId, { status: "parked", parkedReason: "approval" });
      h.core.get.mockImplementation((id: string) => {
        throw new RunNotFoundError(id);
      });
      await svc().reconstruct();
      expect(h.service.get(ghostId).status).toBe("failed");
    });

    it("drive persists run.retries before each dispatch", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      let seen: unknown;
      svc().runStage = vi.fn(
        async (r: WorkflowRun, phase: { id: string }, cwd: string, attempt: number) => {
          seen = r.retries;
          return { phaseId: phase.id, runId: "x", attempt, status: "done", dir: cwd };
        },
      );
      svc().workflows.get.mockResolvedValue({ ...twoPhases, phases: [twoPhases.phases[0]] });
      await (
        h.service as unknown as {
          drive(
            r: WorkflowRun,
            w: unknown,
            p: null,
            res: { cursor: string; handoffSource: null; retries: Map<string, number> },
          ): Promise<void>;
        }
      ).drive(run, { ...twoPhases, phases: [twoPhases.phases[0]] }, null, {
        cursor: "build",
        handoffSource: null,
        retries: new Map([["build", 2]]),
      });
      expect(seen).toEqual({ build: 2 });
    });

    it("waitForStage never resolves and writes nothing once shutting down", async () => {
      vi.useFakeTimers();
      try {
        const rec = { status: "running" };
        h.core.get.mockImplementation(() => rec);
        let settled = false;
        void svc()
          .waitForStage("s1")
          .then(() => {
            settled = true;
          });
        await vi.advanceTimersByTimeAsync(100);
        svc().shuttingDown = true;
        rec.status = "done"; // the stage "ends" as the API dies
        await vi.advanceTimersByTimeAsync(500);
        expect(settled).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("reconstruct fails a running aggregate whose stage did NOT survive (dead orphan)", async () => {
    const ghostId = "ghost_1780000000003";
    const root = path.join(dir, ghostId);
    const stageRunId = `${ghostId}.build_1`;
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(
      path.join(root, "run.json"),
      JSON.stringify({
        workflowRunId: ghostId,
        workflowId: "release",
        status: "running",
        currentStage: "build",
        currentStageRunId: stageRunId,
        // A legacy run that was waiting for staff when the API died: the key is dropped on read.
        waitingForStaff: {
          department: "engineering",
          agentId: "writer",
          since: new Date().toISOString(),
        },
        stageRuns: [],
        startedAt: new Date().toISOString(),
        cwd: root,
      }),
      "utf8",
    );
    // core.init() reconciled the dead orphan to "interrupted" (or dropped it entirely) —
    // either way `core.get` no longer reports it as running.
    h.core.get.mockImplementation((id: string) => {
      throw new RunNotFoundError(id);
    });
    await (h.service as unknown as { reconstruct(): Promise<void> }).reconstruct();
    const run = h.service.get(ghostId);
    expect(run.status).toBe("failed");
    expect(run.currentStage).toBeNull();
    expect(run).not.toHaveProperty("waitingForStaff");
  });

  it("reconstruct fails a running aggregate with no currentStageRunId (nothing to check, safe default)", async () => {
    const ghostId = "ghost_1780000000004";
    const root = path.join(dir, ghostId);
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(
      path.join(root, "run.json"),
      JSON.stringify({
        workflowRunId: ghostId,
        workflowId: "release",
        status: "running",
        currentStage: "build",
        stageRuns: [],
        startedAt: new Date().toISOString(),
        cwd: root,
      }),
      "utf8",
    );
    await (h.service as unknown as { reconstruct(): Promise<void> }).reconstruct();
    const run = h.service.get(ghostId);
    expect(run.status).toBe("failed");
    expect(run.stageRuns).toEqual([]);
  });

  it("writeAggregate persists via atomic temp+rename (no partial file survives)", async () => {
    const run = h.runs.get(WORKFLOW_RUN_ID);
    if (!run) throw new Error("seeded run missing");
    await (
      h.service as unknown as { writeAggregate(run: WorkflowRun): Promise<void> }
    ).writeAggregate({ ...run, status: "done" });
    const entries = await fs.readdir(run.cwd);
    expect(entries).toContain("run.json");
    expect(entries.some((e) => e.includes(".tmp"))).toBe(false);
    const persisted = JSON.parse(await fs.readFile(path.join(run.cwd, "run.json"), "utf8"));
    expect(persisted.status).toBe("done");
  });

  describe("escalation ladder", () => {
    const phaseWithLadder: WorkflowPhase = {
      id: "review",
      type: "agent",
      agent: "writer",
      consumes: "in.md",
      produces: "out.md",
      model: "sonnet",
      thinking: "medium",
      loop: {
        to: "build",
        maxRetries: 5,
        escalate: true,
        then: "park",
        escalation: [{ model: "opus" }, { model: "opus", thinking: "high" }],
      },
    };

    const rungFor = (attempt: number) =>
      (
        h.service as unknown as {
          escalationFor(phase: WorkflowPhase, attempt: number): unknown;
        }
      ).escalationFor(phaseWithLadder, attempt);

    it("applies no rung to the original attempt", () => {
      expect(rungFor(1)).toBeNull();
    });

    it("retry n applies rung n (1-based)", () => {
      expect(rungFor(2)).toEqual({ model: "opus" });
      expect(rungFor(3)).toEqual({ model: "opus", thinking: "high" });
    });

    it("later retries clamp to the last rung", () => {
      expect(rungFor(6)).toEqual({ model: "opus", thinking: "high" });
    });
  });

  describe("retries parking + resume", () => {
    const parkedWorkflow = {
      id: "release",
      phases: [
        {
          id: "build",
          type: "agent",
          agent: "writer",
          consumes: "in.md",
          produces: "out.md",
          model: "sonnet",
          thinking: "medium",
        },
        {
          id: "review",
          type: "agent",
          agent: "writer",
          consumes: "out.md",
          produces: "review.md",
          model: "sonnet",
          thinking: "medium",
          loop: { to: "build", maxRetries: 0, escalate: true, then: "park" },
        },
      ],
      instructions: "ship",
    };

    it("exhaustion with then:'park' parks durably — no failed status, no synthetic marker", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      // Stage results: build done, review error → retries (0) exhausted → park.
      const statuses = ["done", "error"];
      let call = 0;
      (h.service as unknown as { runStage: unknown }).runStage = vi.fn(
        async (_run: unknown, phase: { id: string }, _cwd: string, attempt: number) => ({
          phaseId: phase.id,
          runId: `${WORKFLOW_RUN_ID}.${phase.id}_${call}`,
          attempt,
          status: statuses[Math.min(call++, statuses.length - 1)],
        }),
      );

      await (
        h.service as unknown as {
          drive(run: WorkflowRun, workflow: unknown): Promise<void>;
        }
      ).drive(run, parkedWorkflow);

      expect(run.status).toBe("parked");
      expect(run.parkedReason).toBe("retries");
      expect(run.parked).toMatchObject({ phaseId: "review", attempts: 1 });
      expect(run.retries).toEqual({});
      // No synthetic ".escalated" marker on the park path.
      expect(run.stageRuns.some((s) => s.runId.endsWith(".escalated"))).toBe(false);
      // The failure context exists (the resume handoff).
      const failure = await fs.readFile(run.parked?.failureFile ?? "", "utf8");
      expect(failure).toContain('Phase "review" failed');
    });

    it("a stage killed by API shutdown takes no retry/park path", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      const svc = h.service as unknown as { runStage: unknown; shuttingDown: boolean };
      // build done; review is killed mid-flight by the shutdown.
      const runStage = vi.fn(
        async (_run: unknown, phase: { id: string }, _cwd: string, attempt: number) => {
          if (phase.id === "review") svc.shuttingDown = true;
          return {
            phaseId: phase.id,
            runId: `${WORKFLOW_RUN_ID}.${phase.id}`,
            attempt,
            status: phase.id === "review" ? "interrupted" : "done",
          };
        },
      );
      svc.runStage = runStage;

      await (
        h.service as unknown as {
          drive(run: WorkflowRun, workflow: unknown): Promise<void>;
        }
      ).drive(run, parkedWorkflow);

      expect(runStage).toHaveBeenCalledTimes(2);
      // Without the guard the exhausted review loop would park the run.
      expect(run.status).not.toBe("parked");
      expect(run.stageRuns.at(-1)?.status).toBe("interrupted");
    });

    it("resumeParked injects the note, resets the counter and re-enters at loop.to", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      const failureFile = path.join(run.cwd, "review.failure.txt");
      await fs.writeFile(failureFile, "Phase review failed.", "utf8");
      run.status = "parked";
      run.parkedReason = "retries";
      run.parked = { phaseId: "review", attempts: 3, failureFile };
      run.retries = { review: 2 };
      (
        h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
      ).workflows.get.mockResolvedValue(parkedWorkflow);

      const drive = vi.fn(async () => {});
      (h.service as unknown as { drive: unknown }).drive = drive;

      const resumed = await h.service.resumeParked(WORKFLOW_RUN_ID, "zkus to přes mock");
      expect(resumed.status).toBe("running");
      expect(resumed.parkedReason).toBeUndefined();
      expect(resumed.parked).toBeUndefined();
      expect(resumed.retries).toEqual({ review: 0 });
      expect(resumed.currentStage).toBe("build");
      // The feed's YOU bubble: an already-delivered message to the re-entered phase.
      expect(resumed.operatorMessages?.[0]).toMatchObject({
        text: "zkus to přes mock",
        deliveredPhaseId: "build",
      });

      // The note landed in its own file AND in the failure-context handoff.
      const note = await fs.readFile(path.join(run.cwd, "review.note.md"), "utf8");
      expect(note).toContain("zkus to přes mock");
      const failure = await fs.readFile(failureFile, "utf8");
      expect(failure).toContain("Operator note");
      expect(failure).toContain("zkus to přes mock");

      // The driver re-entered the machine at loop.to with the failure handoff.
      await vi.waitFor(() => expect(drive).toHaveBeenCalled());
      const resume = (drive.mock.calls[0] as unknown as unknown[])?.[3] as {
        cursor: string;
        handoffSource: string;
        retries: Map<string, number>;
      };
      expect(resume.cursor).toBe("build");
      expect(resume.handoffSource).toBe(failureFile);
      expect(resume.retries.get("review")).toBe(0);
    });

    it("continueFailed re-enters at the failed phase, keeping the finished ones", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      (
        h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
      ).workflows.get.mockResolvedValue(parkedWorkflow);
      const drive = vi.fn(async () => {});
      (h.service as unknown as { drive: unknown }).drive = drive;

      run.status = "running";
      expect(await h.service.continueFailed(WORKFLOW_RUN_ID)).toBeNull(); // not failed

      run.status = "failed";
      expect(await h.service.continueFailed(WORKFLOW_RUN_ID)).toBeNull(); // nothing ran yet

      run.stageRuns = [
        { phaseId: "build", runId: "b1", attempt: 1, status: "done" },
        { phaseId: "review", runId: "r1", attempt: 1, status: "error" },
        {
          phaseId: "review",
          runId: `${WORKFLOW_RUN_ID}.review.escalated`,
          attempt: 1,
          status: "error",
        },
      ];
      run.retries = { review: 3 };
      const resumed = await h.service.continueFailed(WORKFLOW_RUN_ID);
      expect(resumed?.status).toBe("running");
      expect(resumed?.currentStage).toBe("review");
      expect(resumed?.retries).toEqual({});
      await vi.waitFor(() => expect(drive).toHaveBeenCalled());
      const resume = (drive.mock.calls[0] as unknown as unknown[])?.[3] as { cursor: string };
      expect(resume.cursor).toBe("review");

      // Interrupted right after a finished phase → continue at the next one.
      run.status = "interrupted";
      run.stageRuns = [{ phaseId: "build", runId: "b1", attempt: 1, status: "done" }];
      expect((await h.service.continueFailed(WORKFLOW_RUN_ID))?.currentStage).toBe("review");
    });

    it("continueFailed carries the note into the resume context", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      (
        h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
      ).workflows.get.mockResolvedValue(parkedWorkflow);
      const drive = vi.fn(async () => {});
      (h.service as unknown as { drive: unknown }).drive = drive;
      run.status = "failed";
      run.stageRuns = [{ phaseId: "build", runId: "b1", attempt: 1, status: "error" }];

      const resumed = await h.service.continueFailed(WORKFLOW_RUN_ID, "  use the staging db ");
      expect(resumed?.operatorMessages?.at(-1)).toMatchObject({
        text: "use the staging db",
        deliveredPhaseId: "build",
      });
      await vi.waitFor(() => expect(drive).toHaveBeenCalled());
      const resume = (drive.mock.calls[0] as unknown as unknown[])?.[3] as {
        resumeContext: string;
      };
      expect(resume.resumeContext).toContain("use the staging db");
    });

    it("resumeParked refuses a run that is not retries-parked (409 material)", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      run.status = "parked";
      run.parkedReason = "approval";
      await expect(h.service.resumeParked(WORKFLOW_RUN_ID)).rejects.toMatchObject({
        name: "RunNotRetriesParkedError",
      });
      run.status = "running";
      delete run.parkedReason;
      await expect(h.service.resumeParked(WORKFLOW_RUN_ID)).rejects.toMatchObject({
        name: "RunNotRetriesParkedError",
      });
    });
  });

  describe("then: continue / skipParked", () => {
    const agentPhase = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      type: "agent",
      agent: "writer",
      consumes: "in.md",
      produces: `${id}.md`,
      model: "sonnet",
      thinking: "medium",
      ...extra,
    });
    const continueWorkflow = {
      id: "wf",
      phases: [
        agentPhase("build"),
        agentPhase("review", {
          loop: { to: "build", maxRetries: 0, escalate: false, then: "continue" },
        }),
        agentPhase("ship"),
      ],
      instructions: "ship",
    };

    it("exhausted retries with then:'continue' go on to the next phase and the run ends done", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      const ran: string[] = [];
      (h.service as unknown as { runStage: unknown }).runStage = vi.fn(
        async (_run: unknown, phase: { id: string }, _cwd: string, attempt: number) => {
          ran.push(phase.id);
          return {
            phaseId: phase.id,
            runId: `${WORKFLOW_RUN_ID}.${phase.id}`,
            attempt,
            status: phase.id === "review" ? "error" : "done",
          };
        },
      );

      await (
        h.service as unknown as { drive(run: WorkflowRun, workflow: unknown): Promise<void> }
      ).drive(run, continueWorkflow);

      expect(ran).toEqual(["build", "review", "ship"]);
      expect(run.status).toBe("done");
      // The failed stage stays on the record.
      expect(run.stageRuns.find((s) => s.phaseId === "review")?.status).toBe("error");
    });

    it("skipParked continues at the phase after the parked one", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      run.status = "parked";
      run.parkedReason = "retries";
      run.parked = { phaseId: "review", attempts: 3, failureFile: path.join(run.cwd, "f.txt") };
      (
        h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
      ).workflows.get.mockResolvedValue(continueWorkflow);
      const drive = vi.fn(async () => {});
      (h.service as unknown as { drive: unknown }).drive = drive;

      const skipped = await h.service.skipParked(WORKFLOW_RUN_ID);
      expect(skipped.status).toBe("running");
      expect(skipped.parked).toBeUndefined();
      expect(skipped.parkedReason).toBeUndefined();
      expect(skipped.currentStage).toBe("ship");
      await vi.waitFor(() => expect(drive).toHaveBeenCalled());
      const resume = (drive.mock.calls[0] as unknown as unknown[])?.[3] as { cursor: string };
      expect(resume.cursor).toBe("ship");
    });

    it("skipParked refuses a run that is not retries-parked (409 material)", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      run.status = "parked";
      run.parkedReason = "approval";
      await expect(h.service.skipParked(WORKFLOW_RUN_ID)).rejects.toMatchObject({
        name: "RunNotRetriesParkedError",
      });
    });
  });

  describe("stepping past a phase that saved nothing", () => {
    const phaseOf = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      type: "agent",
      agent: "writer",
      produces: `${id}.md`,
      model: "sonnet",
      thinking: "medium",
      ...extra,
    });
    const skippable = { loop: { to: "build", maxRetries: 0, escalate: false, then: "continue" } };
    const wf = (phases: unknown[], extra: Record<string, unknown> = {}) => ({
      id: "wf",
      phases,
      instructions: "x",
      ...extra,
    });
    type Internals = {
      drive(run: WorkflowRun, workflow: unknown): Promise<void>;
      runStage: unknown;
      workflows: { get: ReturnType<typeof vi.fn> };
    };
    const svc = () => h.service as unknown as Internals;
    const currentRun = () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      return run;
    };
    /** Fake stages: `files` says what each phase writes; `failing` phases end in error. */
    const fakeStages = (files: Record<string, string>, failing: string[] = ["review"]) => {
      const inputs: Record<string, string | null> = {};
      svc().runStage = vi.fn(
        async (
          _run: unknown,
          phase: { id: string; consumes?: string; produces?: string },
          cwd: string,
          attempt: number,
        ) => {
          if (phase.consumes) {
            inputs[phase.id] = await fs
              .readFile(path.join(cwd, phase.consumes), "utf8")
              .catch(() => null);
          }
          const text = files[phase.id];
          if (phase.produces && text !== undefined) {
            await fs.writeFile(path.join(cwd, phase.produces), text, "utf8");
          }
          return {
            phaseId: phase.id,
            runId: `${WORKFLOW_RUN_ID}.${phase.id}`,
            attempt,
            status: failing.includes(phase.id) ? "error" : "done",
            dir: path.basename(cwd),
          };
        },
      );
      return inputs;
    };
    const read = (...rel: string[]) => fs.readFile(path.join(currentRun().cwd, ...rel), "utf8");

    it("builds the missing produces file from the agent's last text, marked, no pass verdict", async () => {
      const inputs = fakeStages({ build: "# Built\n" });
      h.core.readLog.mockResolvedValue({
        content: "● Read a.ts\n  ⎿ code\nHalf reviewed.\n<verdict>pass</verdict>\n─── done",
        nextOffset: 0,
        done: true,
      });

      await svc().drive(
        currentRun(),
        wf([
          phaseOf("build"),
          phaseOf("review", skippable),
          phaseOf("ship", { consumes: "review.md" }),
        ]),
      );

      expect(currentRun().status).toBe("done");
      const artifact = await read("02_review", "review.md");
      expect(artifact.split("\n")[0]).toBe("Half reviewed.");
      expect(artifact).toContain("Neúplný výstup");
      expect(artifact).not.toContain("<verdict>pass</verdict>");
      expect(artifact).not.toContain("● Read");
      expect(inputs.ship).toBe(artifact);
    });

    it("keeps a file the skipped phase wrote untouched", async () => {
      const inputs = fakeStages({ build: "# Built\n", review: "findings so far" });
      await svc().drive(
        currentRun(),
        wf([
          phaseOf("build"),
          phaseOf("review", skippable),
          phaseOf("ship", { consumes: "review.md" }),
        ]),
      );
      expect(inputs.ship).toBe("findings so far");
    });

    it("prefers an earlier attempt's file", async () => {
      fakeStages({ build: "# Built\n" });
      const run = currentRun();
      await fs.mkdir(path.join(run.cwd, "01_review"), { recursive: true });
      await fs.writeFile(path.join(run.cwd, "01_review", "review.md"), "# Earlier review\n");
      run.stageRuns.push({
        phaseId: "review",
        runId: "old",
        attempt: 1,
        status: "error",
        dir: "01_review",
      });
      await svc().drive(run, wf([phaseOf("review", skippable)]));
      const artifact = await read("02_review", "review.md");
      expect(artifact).toContain("# Earlier review");
      expect(artifact).toContain("Neúplný výstup");
    });

    it("writes no prose into a structured produces and hands the previous output on", async () => {
      const inputs = fakeStages({ build: "# Built\n" });
      await svc().drive(
        currentRun(),
        wf([
          phaseOf("build"),
          phaseOf("review", { ...skippable, produces: "review.json" }),
          phaseOf("ship", { consumes: "review.json" }),
        ]),
      );
      await expect(read("02_review", "review.json")).rejects.toThrow();
      expect(inputs.ship).toBe("# Built\n");
      expect(currentRun().status).toBe("done");
    });

    it("skipParked on a last phase that never ran still delivers its output", async () => {
      const run = currentRun();
      await fs.mkdir(path.join(run.cwd, "01_build"), { recursive: true });
      await fs.writeFile(path.join(run.cwd, "01_build", "build.md"), "# Built\n");
      run.stageRuns.push({
        phaseId: "build",
        runId: "b",
        attempt: 1,
        status: "done",
        dir: "01_build",
      });
      run.status = "parked";
      run.parkedReason = "limit";
      run.parked = { phaseId: "ship", attempts: 1, failureFile: path.join(run.cwd, "f.txt") };
      svc().workflows.get.mockResolvedValue(wf([phaseOf("build"), phaseOf("ship")]));

      await h.service.skipParked(WORKFLOW_RUN_ID);

      await vi.waitFor(() => expect(run.status).toBe("done"));
      expect(await read("02_ship", "ship.md")).toContain("# Built");
      expect(run.stageRuns.at(-1)).toMatchObject({ status: "skipped", steppedPast: true });
    });

    it("continueFailed after a restart does not re-run the phase stepped past", async () => {
      const run = currentRun();
      svc().workflows.get.mockResolvedValue(
        wf([phaseOf("build"), phaseOf("review"), phaseOf("ship")]),
      );
      (h.service as unknown as { drive: unknown }).drive = vi.fn(async () => {});
      run.status = "interrupted";
      run.stageRuns = [
        { phaseId: "build", runId: "b", attempt: 1, status: "done" },
        { phaseId: "review", runId: "r", attempt: 1, status: "error", steppedPast: true },
      ];
      expect((await h.service.continueFailed(WORKFLOW_RUN_ID))?.currentStage).toBe("ship");
    });

    it("skipParked on a parent waiting on a child skips in the child", async () => {
      const run = currentRun();
      run.status = "parked";
      run.parkedReason = "child";
      run.pendingChild = {
        phaseId: "sub",
        childRunId: "child_1",
        attempt: 1,
        stageDir: "01_sub",
        handoffSource: null,
      };
      const childCwd = path.join(dir, "child_1");
      await fs.mkdir(childCwd, { recursive: true });
      h.runs.set("child_1", {
        ...run,
        workflowRunId: "child_1",
        pendingChild: undefined,
        parentRunId: undefined,
        parkedReason: "retries",
        parked: { phaseId: "review", attempts: 1, failureFile: path.join(childCwd, "f.txt") },
        cwd: childCwd,
        stageRuns: [],
      });
      svc().workflows.get.mockResolvedValue(wf([phaseOf("review")]));

      const skipped = await h.service.skipParked(WORKFLOW_RUN_ID);

      expect(skipped.workflowRunId).toBe(WORKFLOW_RUN_ID);
      await vi.waitFor(() => expect(h.runs.get("child_1")?.status).toBe("done"));
    });

    it("a sub-run with a skipped phase and no artifact settles the parent stage as done", async () => {
      const run = currentRun();
      run.pendingChild = {
        phaseId: "sub",
        childRunId: "child_1",
        attempt: 1,
        stageDir: "01_sub",
        handoffSource: null,
      };
      await fs.mkdir(path.join(run.cwd, "01_sub"), { recursive: true });
      svc().workflows.get.mockResolvedValue(
        wf([{ id: "sub", type: "workflow", workflow: "inner", produces: "sub.md" }]),
      );
      const drive = vi.fn(async () => {});
      (h.service as unknown as { drive: unknown }).drive = drive;

      await (
        h.service as unknown as { onChildStatus(child: WorkflowRun): Promise<void> }
      ).onChildStatus({
        ...run,
        workflowRunId: "child_1",
        workflowId: "inner",
        parentRunId: WORKFLOW_RUN_ID,
        pendingChild: undefined,
        status: "done",
        cwd: path.join(dir, "child_1"),
        stageRuns: [{ phaseId: "x", runId: "x", attempt: 1, status: "error", steppedPast: true }],
      });

      await vi.waitFor(() => expect(drive).toHaveBeenCalled());
      const resume = (drive.mock.calls[0] as unknown as unknown[])?.[3] as {
        child: { status: string };
      };
      expect(resume.child.status).toBe("done");
      expect(await read("01_sub", "sub.md")).toContain("Neúplný výstup");
    });
  });

  describe("qualify gate (Phase 45)", () => {
    // A plain phase literal (untyped, like `parkedWorkflow` above) so it can be cast
    // to `unknown` when passed to drive(); each phase produces `<id>.md`.
    const phase = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      type: "agent",
      agent: "writer",
      consumes: "in.md",
      produces: `${id}.md`,
      model: "sonnet",
      thinking: "medium",
      ...extra,
    });

    /**
     * Replace runStage with a scriptable double: each call records the executed phase
     * id, writes the phase's `produces` artifact with an optional `<verdict>` tag (so
     * drive()'s real grading runs against on-disk artifacts), and returns `done`.
     */
    function scriptRunStage(
      order: string[],
      verdictFor: (phaseId: string, attempt: number) => string | null,
    ): void {
      (h.service as unknown as { runStage: unknown }).runStage = vi.fn(
        async (
          _run: unknown,
          p: { id: string; produces?: string },
          cwd: string,
          attempt: number,
        ) => {
          order.push(p.id);
          const verdict = verdictFor(p.id, attempt);
          const tag = verdict ? `\n<verdict>${verdict}</verdict>\n` : "";
          if (p.produces) await fs.writeFile(path.join(cwd, p.produces), `out${tag}`, "utf8");
          return {
            phaseId: p.id,
            runId: `${WORKFLOW_RUN_ID}.${p.id}_${attempt}`,
            attempt,
            status: "done" as const,
          };
        },
      );
    }

    const drive = (run: WorkflowRun, workflow: unknown) =>
      (h.service as unknown as { drive(r: WorkflowRun, p: unknown): Promise<void> }).drive(
        run,
        workflow,
      );

    it("an unbuildable stage (unknown skill) fails the run without taking the loop back-edge", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      process.env.TEST_AGENT_RUNNER_MODE = "claude";
      try {
        const svc = h.service as unknown as Record<string, unknown>;
        svc.skills = {
          get: vi.fn(async (id: string) => Promise.reject(new SkillNotFoundError(id))),
        };
        const workflow = {
          id: "release",
          phases: [
            phase("a"),
            phase("b", {
              skills: ["nope"],
              loop: { to: "a", maxRetries: 2, escalate: true, then: "fail" },
            }),
          ],
          instructions: "ship",
        };
        const order: string[] = [];
        scriptRunStage(order, () => null);
        const scripted = svc.runStage as (...a: unknown[]) => Promise<unknown>;
        const real = WorkflowRunnerService.prototype["runStage" as keyof WorkflowRunnerService] as (
          ...a: unknown[]
        ) => Promise<unknown>;
        // Phase "a" is scripted green; phase "b" goes through the real runStage → build.
        svc.runStage = (r: unknown, p: { id: string }, ...rest: unknown[]) =>
          p.id === "b" ? real.call(h.service, r, p, ...rest) : scripted(r, p, ...rest);

        await drive(run, workflow);

        expect(order).toEqual(["a"]); // phase 1 dispatched exactly once
        expect(run.status).toBe("failed");
        expect(run.failedReason).toBe('Skill "nope" not found');
        expect(run.stageRuns.map((s) => [s.phaseId, s.status])).toEqual([
          ["a", "done"],
          ["b", "error"],
        ]);
        expect(run.currentStage).toBeNull();
        expect(h.core.start).not.toHaveBeenCalled();
      } finally {
        process.env.TEST_AGENT_RUNNER_MODE = "demo";
      }
    });

    it("gap loops the work back, then pass advances to the end", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      const workflow = {
        id: "release",
        phases: [
          phase("a"),
          phase("review", {
            qualify: true,
            loop: { to: "a", driftTo: "a", maxRetries: 1, escalate: false, then: "park" },
          }),
          phase("z"),
        ],
        instructions: "ship",
      };
      const order: string[] = [];
      scriptRunStage(order, (id, attempt) =>
        id === "review" ? (attempt === 1 ? "gap" : "pass") : null,
      );

      await drive(run, workflow);

      expect(run.status).toBe("done");
      const reviews = run.stageRuns.filter((s) => s.phaseId === "review");
      expect(reviews).toHaveLength(2);
      expect(reviews[0]?.verdict).toBe("gap");
      expect(reviews[1]?.verdict).toBe("pass");
      expect(order).toEqual(["a", "review", "a", "review", "z"]);
    });

    it("a missing verdict on a qualify phase fails closed to gap (back-edge, not advance)", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      const workflow = {
        id: "release",
        phases: [
          phase("a"),
          phase("review", {
            qualify: true,
            loop: { to: "a", maxRetries: 0, escalate: false, then: "park" },
          }),
          phase("z"),
        ],
        instructions: "ship",
      };
      const order: string[] = [];
      scriptRunStage(order, () => null); // a qualify phase that never emits a tag

      await drive(run, workflow);

      expect(run.status).toBe("parked");
      expect(run.parkedReason).toBe("retries");
      const review = run.stageRuns.find((s) => s.phaseId === "review");
      expect(review?.verdict).toBe("gap");
      expect(order).not.toContain("z"); // never advanced past the gate
    });

    it("drift routes the back-edge to loop.driftTo, not loop.to", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      const workflow = {
        id: "release",
        phases: [
          phase("architekt"),
          phase("koder"),
          phase("review", {
            qualify: true,
            loop: {
              to: "koder",
              driftTo: "architekt",
              maxRetries: 1,
              escalate: false,
              then: "park",
            },
          }),
        ],
        instructions: "ship",
      };
      const order: string[] = [];
      scriptRunStage(order, (id) => (id === "review" ? "drift" : null));

      await drive(run, workflow);

      // First review's drift re-plans via driftTo (architekt), NOT loop.to (koder).
      expect(order).toEqual(["architekt", "koder", "review", "architekt", "koder", "review"]);
      const review = run.stageRuns.find((s) => s.phaseId === "review");
      expect(review?.verdict).toBe("drift");
      expect(run.status).toBe("parked"); // exhausted at maxRetries:1
    });

    it("a non-qualify workflow behaves exactly as before (no grading)", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      const workflow = {
        id: "release",
        phases: [phase("a"), phase("b")],
        instructions: "ship",
      };
      const order: string[] = [];
      scriptRunStage(order, () => null);

      await drive(run, workflow);

      expect(run.status).toBe("done");
      expect(order).toEqual(["a", "b"]);
      expect(run.stageRuns.every((s) => s.verdict === undefined)).toBe(true);
    });
  });

  describe("sequential stage folder numbering (P1-T1)", () => {
    const loopWorkflow = {
      id: "release",
      phases: [
        {
          id: "developer",
          type: "agent",
          agent: "writer",
          consumes: "in.md",
          produces: "out.md",
          model: "sonnet",
          thinking: "medium",
        },
        {
          id: "code-review",
          type: "agent",
          agent: "writer",
          consumes: "out.md",
          produces: "review.md",
          model: "sonnet",
          thinking: "medium",
          loop: { to: "developer", maxRetries: 1, escalate: false, then: "park" },
        },
      ],
      instructions: "ship",
    };

    /**
     * Script the fake core so the REAL runStage executes (demo command path, no
     * child process): start() records each dispatch's cwd and drops a marker file
     * into it, get() reports the scripted terminal outcome for waitForStage.
     */
    function scriptCore(outcomes: readonly string[]): { cwds: string[] } {
      const cwds: string[] = [];
      const statusByRunId = new Map<string, string>();
      h.core.start.mockImplementation(async (spec: { ownerId: string; cwd: string }) => {
        const runId = `${spec.ownerId}_${cwds.length}`;
        statusByRunId.set(runId, outcomes[cwds.length] ?? "done");
        await fs.writeFile(path.join(spec.cwd, "marker.txt"), runId, "utf8");
        cwds.push(spec.cwd);
        return { runId, startedAt: new Date().toISOString() };
      });
      h.core.get.mockImplementation((runId: string) => ({
        runId,
        status: statusByRunId.get(runId) ?? "done",
      }));
      return { cwds };
    }

    const drive = (run: WorkflowRun, workflow: unknown) =>
      (h.service as unknown as { drive(r: WorkflowRun, p: unknown): Promise<void> }).drive(
        run,
        workflow,
      );

    const resolveOutputSource = (run: WorkflowRun, workflow: unknown, fromName: string) =>
      (
        h.service as unknown as {
          resolveOutputSource(r: WorkflowRun, p: unknown, f: string): Promise<string | null>;
        }
      ).resolveOutputSource(run, workflow, fromName);

    it("records start/finish per stage and a live stage clock while it runs", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      scriptCore(["done", "done"]);
      const liveClock: (string | undefined)[] = [];
      const get = h.core.get.getMockImplementation();
      h.core.get.mockImplementation((runId: string) => {
        liveClock.push(run.currentStageStartedAt); // the stage is "running" while polled
        return get?.(runId);
      });

      await drive(run, loopWorkflow);

      expect(run.status).toBe("done");
      expect(
        run.stageRuns.every((s) => s.startedAt && s.finishedAt && s.finishedAt >= s.startedAt),
      ).toBe(true);
      expect(liveClock.some((t) => t !== undefined)).toBe(true);
      expect(run.currentStageStartedAt).toBeUndefined();
    });

    it("numbers stage folders in dispatch order — a loop's second run never overwrites the first", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      // developer done → code-review error → back-edge → developer done → code-review done
      const { cwds } = scriptCore(["done", "error", "done", "done"]);

      await drive(run, loopWorkflow);

      expect(run.status).toBe("done");
      expect(run.stageRuns.map((s) => s.dir)).toEqual([
        "01_developer",
        "02_code-review",
        "03_developer",
        "04_code-review",
      ]);
      expect(cwds.map((c) => path.basename(c))).toEqual([
        "01_developer",
        "02_code-review",
        "03_developer",
        "04_code-review",
      ]);
      // Both developer sandboxes exist independently — nothing was overwritten.
      const first = await fs.readFile(path.join(run.cwd, "01_developer", "marker.txt"), "utf8");
      const second = await fs.readFile(path.join(run.cwd, "03_developer", "marker.txt"), "utf8");
      expect(first).not.toBe(second);
    });

    it("copies each finished stage's costUsd onto its StageRun (Phase 03)", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      const cwds: string[] = [];
      // Cost per dispatch order: 1st stage 0.1, 2nd stage no cost (must omit, not 0).
      const costBySeq = [0.1, undefined];
      const costByRunId = new Map<string, number | undefined>();
      h.core.start.mockImplementation(async (spec: { ownerId: string; cwd: string }) => {
        const runId = `${spec.ownerId}_${cwds.length}`;
        costByRunId.set(runId, costBySeq[cwds.length]);
        await fs.writeFile(path.join(spec.cwd, "marker.txt"), runId, "utf8");
        cwds.push(spec.cwd);
        return { runId };
      });
      h.core.get.mockImplementation((runId: string) => {
        const costUsd = costByRunId.get(runId);
        return { runId, status: "done", ...(costUsd != null ? { costUsd } : {}) };
      });

      await drive(run, loopWorkflow);

      expect(run.status).toBe("done");
      expect(run.stageRuns.map((s) => s.costUsd)).toEqual([0.1, undefined]);
    });

    it("resolveOutputSource (no output/ dir): targets the LATEST numbered folder of the producing phase", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      run.stageRuns = [
        { phaseId: "developer", runId: "r1", attempt: 1, status: "done", dir: "01_developer" },
        { phaseId: "code-review", runId: "r2", attempt: 1, status: "error", dir: "02_code-review" },
        { phaseId: "developer", runId: "r3", attempt: 2, status: "done", dir: "03_developer" },
      ];
      await expect(resolveOutputSource(run, loopWorkflow, "out.md")).resolves.toBe(
        path.join(run.cwd, "03_developer", "out.md"),
      );
    });

    it("backcompat: no output/ dir on disk (pre-P1-T3 run) — old flat phase-id folder lookup", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      run.stageRuns = [{ phaseId: "developer", runId: "r1", attempt: 1, status: "done" }];
      await expect(resolveOutputSource(run, loopWorkflow, "out.md")).resolves.toBe(
        path.join(run.cwd, "developer", "out.md"),
      );
    });

    it("P1-T3 (Fáze 4): with an output/ dir present, resolveOutputSource links + reads output/<name>", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      run.stageRuns = [
        { phaseId: "developer", runId: "r1", attempt: 1, status: "done", dir: "01_developer" },
      ];
      await fs.mkdir(path.join(run.cwd, "01_developer"), { recursive: true });
      await fs.writeFile(path.join(run.cwd, "01_developer", "out.md"), "canonical", "utf8");
      await fs.mkdir(path.join(run.cwd, "output"), { recursive: true }); // start() creates this

      const resolved = await resolveOutputSource(run, loopWorkflow, "out.md");

      expect(resolved).toBe(path.join(run.cwd, "output", "out.md"));
      const lst = await fs.lstat(resolved!);
      expect(lst.isSymbolicLink()).toBe(true);
      expect(path.isAbsolute(await fs.readlink(resolved!))).toBe(false);
      expect(await fs.readFile(resolved!, "utf8")).toBe("canonical");

      // A second read is idempotent — the existing link is left alone, not replaced.
      const resolvedAgain = await resolveOutputSource(run, loopWorkflow, "out.md");
      expect(resolvedAgain).toBe(resolved);
      expect(await fs.readlink(resolvedAgain!)).toBe(await fs.readlink(resolved!));
    });

    it("a synthetic escalation marker (no dir) does not mask the real latest folder", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      run.stageRuns = [
        { phaseId: "developer", runId: "r1", attempt: 1, status: "done", dir: "01_developer" },
        { phaseId: "developer", runId: "x.developer.escalated", attempt: 1, status: "error" },
      ];
      await expect(resolveOutputSource(run, loopWorkflow, "out.md")).resolves.toBe(
        path.join(run.cwd, "01_developer", "out.md"),
      );
    });

    it("recomputeHandoff feeds the latest numbered folder's produces (falls back flat)", () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      const recompute = (r: WorkflowRun) =>
        (
          h.service as unknown as {
            recomputeHandoff(run: WorkflowRun, p: unknown, cursor: string): string | null;
          }
        ).recomputeHandoff(r, loopWorkflow, "code-review");
      run.stageRuns = [
        { phaseId: "developer", runId: "r1", attempt: 1, status: "done", dir: "01_developer" },
        { phaseId: "developer", runId: "r3", attempt: 2, status: "done", dir: "03_developer" },
      ];
      expect(recompute(run)).toBe(path.join(run.cwd, "03_developer", "out.md"));
      // Pre-numbering records (no dir) keep the old flat shape.
      run.stageRuns = [{ phaseId: "developer", runId: "r1", attempt: 1, status: "done" }];
      expect(recompute(run)).toBe(path.join(run.cwd, "developer", "out.md"));
    });

    it("recomputeHandoff re-feeds the run input when re-driving the first phase", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      const first = loopWorkflow.phases[0]?.id ?? "";
      const recompute = () =>
        (
          h.service as unknown as {
            recomputeHandoff(run: WorkflowRun, p: unknown, cursor: string): string | null;
          }
        ).recomputeHandoff(run, loopWorkflow, first);
      run.stageRuns = [];
      expect(recompute()).toBeNull();
      await fs.mkdir(path.join(run.cwd, "context"), { recursive: true });
      await fs.writeFile(path.join(run.cwd, "context", "input.md"), "task", "utf8");
      expect(recompute()).toBe(path.join(run.cwd, "context", "input.md"));
    });

    describe("readArtifact folder lookup", () => {
      it("backcompat: finds an artifact in an old flat phase folder (record without dir)", async () => {
        const run = h.runs.get(WORKFLOW_RUN_ID);
        if (!run) throw new Error("missing run");
        run.currentStage = null;
        run.stageRuns = [{ phaseId: "dok", runId: "r1", attempt: 1, status: "done" }];
        await fs.mkdir(path.join(run.cwd, "dok"), { recursive: true });
        await fs.writeFile(path.join(run.cwd, "dok", "docs.md"), "old shape", "utf8");
        const artifact = await h.service.readArtifact(WORKFLOW_RUN_ID, "docs.md");
        expect(artifact?.content).toBe("old shape");
      });

      it("reads the LATEST numbered folder when a phase ran more than once", async () => {
        const run = h.runs.get(WORKFLOW_RUN_ID);
        if (!run) throw new Error("missing run");
        run.currentStage = null;
        run.stageRuns = [
          { phaseId: "dok", runId: "r1", attempt: 1, status: "done", dir: "01_dok" },
          { phaseId: "dok", runId: "r2", attempt: 2, status: "done", dir: "03_dok" },
        ];
        for (const [dir, body] of [
          ["01_dok", "stale"],
          ["03_dok", "fresh"],
        ] as const) {
          await fs.mkdir(path.join(run.cwd, dir), { recursive: true });
          await fs.writeFile(path.join(run.cwd, dir, "docs.md"), body, "utf8");
        }
        const artifact = await h.service.readArtifact(WORKFLOW_RUN_ID, "docs.md");
        expect(artifact?.content).toBe("fresh");
      });

      it("finds the in-flight phase's numbered folder (not yet in stageRuns)", async () => {
        const run = h.runs.get(WORKFLOW_RUN_ID);
        if (!run) throw new Error("missing run");
        // Two settled stages; the third dispatch is executing → its folder is 03_*.
        run.currentStage = "dok";
        run.stageRuns = [
          { phaseId: "a", runId: "r1", attempt: 1, status: "done", dir: "01_a" },
          { phaseId: "b", runId: "r2", attempt: 1, status: "done", dir: "02_b" },
        ];
        await fs.mkdir(path.join(run.cwd, "03_dok"), { recursive: true });
        await fs.writeFile(path.join(run.cwd, "03_dok", "docs.md"), "in flight", "utf8");
        const artifact = await h.service.readArtifact(WORKFLOW_RUN_ID, "docs.md");
        expect(artifact?.content).toBe("in flight");
      });

      it("P2-T1: a name outside WORKFLOW_RUN_ARTIFACTS is allowed when it matches the run's own file output", async () => {
        const run = h.runs.get(WORKFLOW_RUN_ID);
        if (!run) throw new Error("missing run");
        run.currentStage = null;
        run.stageRuns = [];
        run.outputsOverride = [
          { type: "file", from: "custom-report.md", dest: "project", to: "docs/report.md" },
        ];
        await fs.writeFile(path.join(run.cwd, "custom-report.md"), "audit findings", "utf8");
        const artifact = await h.service.readArtifact(WORKFLOW_RUN_ID, "custom-report.md");
        expect(artifact?.content).toBe("audit findings");
      });

      it("P2-T1: a name outside WORKFLOW_RUN_ARTIFACTS and outside outputsOverride is still refused", async () => {
        const run = h.runs.get(WORKFLOW_RUN_ID);
        if (!run) throw new Error("missing run");
        run.currentStage = null;
        run.stageRuns = [];
        run.outputsOverride = [
          { type: "file", from: "custom-report.md", dest: "project", to: "docs/report.md" },
        ];
        await fs.writeFile(path.join(run.cwd, "some-other-name.md"), "should not leak", "utf8");
        const artifact = await h.service.readArtifact(WORKFLOW_RUN_ID, "some-other-name.md");
        expect(artifact).toBeNull();
      });

      it("falls back to the workflow definition's own `outputs:` when the run has no outputsOverride", async () => {
        const run = h.runs.get(WORKFLOW_RUN_ID);
        if (!run) throw new Error("missing run");
        run.currentStage = null;
        run.stageRuns = [];
        (
          h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
        ).workflows.get.mockResolvedValueOnce({
          id: "release",
          phases: [],
          instructions: "ship",
          outputs: [{ type: "file", from: "audit-report.md", dest: "vault", to: "report" }],
        });
        await fs.writeFile(path.join(run.cwd, "audit-report.md"), "audit findings", "utf8");
        const artifact = await h.service.readArtifact(WORKFLOW_RUN_ID, "audit-report.md");
        expect(artifact?.content).toBe("audit findings");
      });

      it("a name outside WORKFLOW_RUN_ARTIFACTS and outputs is allowed when it matches a phase's own `produces`", async () => {
        const run = h.runs.get(WORKFLOW_RUN_ID);
        if (!run) throw new Error("missing run");
        run.currentStage = null;
        run.stageRuns = [];
        (
          h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
        ).workflows.get.mockResolvedValue({
          id: "research",
          phases: [
            {
              id: "synthesize",
              type: "agent",
              agent: "writer",
              consumes: "sources.md",
              produces: "report.md",
              model: "sonnet",
              thinking: "medium",
            },
          ],
          instructions: "research",
        });
        await fs.writeFile(path.join(run.cwd, "report.md"), "final synthesis", "utf8");
        const artifact = await h.service.readArtifact(WORKFLOW_RUN_ID, "report.md");
        expect(artifact?.content).toBe("final synthesis");
      });
    });

    describe("readLatestArtifact (no fixed name list — any workflow shape)", () => {
      const researchWorkflow = {
        id: "research",
        phases: [
          {
            id: "scan",
            type: "agent",
            agent: "writer",
            consumes: "in.md",
            produces: "sources.md",
            model: "sonnet",
            thinking: "medium",
          },
          {
            id: "synthesize",
            type: "agent",
            agent: "writer",
            consumes: "sources.md",
            produces: "report.md",
            model: "sonnet",
            thinking: "medium",
          },
        ],
        instructions: "research",
      };

      it("returns the LAST phase's produces content when present, not a hardcoded delivery-loop name", async () => {
        const run = h.runs.get(WORKFLOW_RUN_ID);
        if (!run) throw new Error("missing run");
        run.currentStage = null;
        run.stageRuns = [];
        (
          h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
        ).workflows.get.mockResolvedValue(researchWorkflow);
        await fs.writeFile(path.join(run.cwd, "sources.md"), "raw sources", "utf8");
        await fs.writeFile(path.join(run.cwd, "report.md"), "final synthesis", "utf8");

        const artifact = await h.service.readLatestArtifact(WORKFLOW_RUN_ID);
        expect(artifact).toEqual({ name: "report.md", content: "final synthesis" });
      });

      it("falls back to an earlier phase's produces when the last phase never wrote its file", async () => {
        const run = h.runs.get(WORKFLOW_RUN_ID);
        if (!run) throw new Error("missing run");
        run.currentStage = null;
        run.stageRuns = [];
        (
          h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
        ).workflows.get.mockResolvedValue(researchWorkflow);
        // The synthesize phase died before writing report.md — only the earlier
        // scan artifact exists. The distiller should still get something.
        await fs.writeFile(path.join(run.cwd, "sources.md"), "raw sources", "utf8");

        const artifact = await h.service.readLatestArtifact(WORKFLOW_RUN_ID);
        expect(artifact).toEqual({ name: "sources.md", content: "raw sources" });
      });

      it("returns null when the workflow definition can't be resolved", async () => {
        (
          h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
        ).workflows.get.mockRejectedValueOnce(new Error("gone"));

        const artifact = await h.service.readLatestArtifact(WORKFLOW_RUN_ID);
        expect(artifact).toBeNull();
      });
    });
  });

  describe("symlink handoff + read-only produces (P1-T2)", () => {
    const twoPhaseWorkflow = {
      id: "release",
      phases: [
        {
          id: "developer",
          type: "agent",
          agent: "writer",
          consumes: "in.md",
          produces: "out.md",
          model: "sonnet",
          thinking: "medium",
        },
        {
          id: "code-review",
          type: "agent",
          agent: "writer",
          consumes: "out.md",
          produces: "review.md",
          model: "sonnet",
          thinking: "medium",
        },
      ],
      instructions: "ship",
    };

    /**
     * Replace `runStage` with a scriptable double that really writes each phase's
     * `produces` artifact to disk (via the real `write` callback) and reports "done" —
     * so the REAL `placeHandoff`/chmod code in `drive()` runs against real files.
     */
    function scriptRunStage(write: (phaseId: string, cwd: string) => Promise<void>): void {
      (h.service as unknown as { runStage: unknown }).runStage = vi.fn(
        async (_run: unknown, p: { id: string }, cwd: string, attempt: number) => {
          await write(p.id, cwd);
          return {
            phaseId: p.id,
            runId: `${WORKFLOW_RUN_ID}.${p.id}_${attempt}`,
            attempt,
            status: "done" as const,
          };
        },
      );
    }

    const drive = (run: WorkflowRun, workflow: unknown) =>
      (h.service as unknown as { drive(r: WorkflowRun, p: unknown): Promise<void> }).drive(
        run,
        workflow,
      );

    it("handoff into the next stage is a relative symlink reading the previous phase's produces", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      scriptRunStage(async (phaseId, cwd) => {
        if (phaseId === "developer") {
          await fs.writeFile(path.join(cwd, "out.md"), "developer output", "utf8");
        }
      });

      await drive(run, twoPhaseWorkflow);

      expect(run.status).toBe("done");
      const dest = path.join(run.cwd, "02_code-review", "out.md");

      const lst = await fs.lstat(dest);
      expect(lst.isSymbolicLink()).toBe(true);

      // Relative, not absolute — survives moving the whole run folder.
      const linkTarget = await fs.readlink(dest);
      expect(path.isAbsolute(linkTarget)).toBe(false);
      expect(linkTarget).toBe(path.join("..", "01_developer", "out.md"));

      // Reading through the link returns the source's real content.
      expect(await fs.readFile(dest, "utf8")).toBe("developer output");

      // Moving the run root doesn't break the relative link.
      const movedRoot = path.join(dir, "moved-run");
      await fs.rename(run.cwd, movedRoot);
      const movedContent = await fs.readFile(
        path.join(movedRoot, "02_code-review", "out.md"),
        "utf8",
      );
      expect(movedContent).toBe("developer output");
    });

    it("a phase's produces file becomes read-only once the phase completes", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      scriptRunStage(async (phaseId, cwd) => {
        if (phaseId === "developer") await fs.writeFile(path.join(cwd, "out.md"), "v1", "utf8");
        if (phaseId === "code-review") {
          await fs.writeFile(path.join(cwd, "review.md"), "r1", "utf8");
        }
      });

      await drive(run, twoPhaseWorkflow);

      const producesPath = path.join(run.cwd, "01_developer", "out.md");
      const mode = (await fs.stat(producesPath)).mode;
      // No write bits for owner/group/other.
      expect(mode & 0o222).toBe(0);
      // Real enforcement, not just the bit: a direct write attempt fails.
      await expect(fs.writeFile(producesPath, "corrupt", "utf8")).rejects.toThrow();
      // A subsequent phase's own produces file is read-only too.
      const reviewPath = path.join(run.cwd, "02_code-review", "review.md");
      expect((await fs.stat(reviewPath)).mode & 0o222).toBe(0);
    });

    it("read-only produces files don't block removing the whole run directory (cleanup)", async () => {
      const run = h.runs.get(WORKFLOW_RUN_ID);
      if (!run) throw new Error("missing run");
      scriptRunStage(async (phaseId, cwd) => {
        if (phaseId === "developer") await fs.writeFile(path.join(cwd, "out.md"), "v1", "utf8");
        if (phaseId === "code-review") {
          await fs.writeFile(path.join(cwd, "review.md"), "r1", "utf8");
        }
      });

      await drive(run, twoPhaseWorkflow);

      await expect(fs.rm(run.cwd, { recursive: true, force: true })).resolves.toBeUndefined();
      await expect(fs.access(run.cwd)).rejects.toThrow();
    });
  });

  describe("context/ workflow-level input folder (P1-T3)", () => {
    /** Drive start() to completion through a scripted runStage (real fs, no core). */
    function scriptRunStage(write: (phaseId: string, cwd: string) => Promise<void>): string[] {
      const cwds: string[] = [];
      (h.service as unknown as { runStage: unknown }).runStage = vi.fn(
        async (
          _run: unknown,
          p: { id: string; produces?: string },
          cwd: string,
          attempt: number,
        ) => {
          cwds.push(cwd);
          await write(p.id, cwd);
          return {
            phaseId: p.id,
            runId: `${WORKFLOW_RUN_ID}.${p.id}_${attempt}`,
            attempt,
            status: "done" as const,
          };
        },
      );
      return cwds;
    }

    const twoPhaseWorkflow = {
      id: "release",
      phases: [
        {
          id: "a",
          type: "agent",
          agent: "writer",
          consumes: "in.md",
          produces: "out.md",
          model: "sonnet",
          thinking: "medium",
        },
        {
          id: "b",
          type: "agent",
          agent: "writer",
          consumes: "out.md",
          produces: "final.md",
          model: "sonnet",
          thinking: "medium",
        },
      ],
      instructions: "ship",
    };

    it("start() creates a shared context/ folder; every stage gets it via a relative symlink", async () => {
      (
        h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
      ).workflows.get.mockResolvedValue(twoPhaseWorkflow);
      const cwds = scriptRunStage(async (phaseId, cwd) => {
        await fs.writeFile(path.join(cwd, phaseId === "a" ? "out.md" : "final.md"), "x", "utf8");
      });

      const run = await h.service.start("release");
      await vi.waitFor(() => expect(run.status).toBe("done"));

      const contextDir = path.join(run.cwd, "context");
      expect((await fs.stat(contextDir)).isDirectory()).toBe(true);
      expect(cwds).toHaveLength(2);
      for (const cwd of cwds) {
        const link = path.join(cwd, "context");
        const lst = await fs.lstat(link);
        expect(lst.isSymbolicLink()).toBe(true);
        // Relative — survives moving the whole run folder, same as the handoff link.
        expect(path.isAbsolute(await fs.readlink(link))).toBe(false);
      }
    });

    it("N2b chain input lands in context/input.md, read-only, symlinked as the first phase's consumes", async () => {
      const onePhaseWorkflow = {
        id: "release",
        phases: [twoPhaseWorkflow.phases[0]],
        instructions: "ship",
      };
      (
        h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
      ).workflows.get.mockResolvedValue(onePhaseWorkflow);
      scriptRunStage(async (_phaseId, cwd) => {
        await fs.writeFile(path.join(cwd, "out.md"), "done", "utf8");
      });

      const run = await h.service.start(
        "release",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "chain content here",
      );
      await vi.waitFor(() => expect(run.status).toBe("done"));

      const inputPath = path.join(run.cwd, "context", "input.md");
      expect(await fs.readFile(inputPath, "utf8")).toBe("chain content here");
      expect((await fs.stat(inputPath)).mode & 0o222).toBe(0); // read-only

      const consumesLink = path.join(run.cwd, "01_a", "in.md");
      const lst = await fs.lstat(consumesLink);
      expect(lst.isSymbolicLink()).toBe(true);
      expect(path.isAbsolute(await fs.readlink(consumesLink))).toBe(false);
      expect(await fs.readFile(consumesLink, "utf8")).toBe("chain content here");
    });

    it("fromRun copies the prior artifact read-only into context/from-run/ and names it", async () => {
      vi.spyOn(h.service, "readLatestArtifact").mockImplementation(async (id) =>
        id === "research_1" ? { name: "brief.md", content: "prior output" } : null,
      );
      scriptRunStage(async (_phaseId, cwd) => {
        await fs.writeFile(path.join(cwd, "out.md"), "done", "utf8");
      });
      const start = (fromRun: string) => {
        const none = undefined;
        return h.service.start(
          "release",
          none,
          none,
          none,
          none,
          none,
          "build it",
          none,
          none,
          none,
          fromRun,
        );
      };

      const run = await start("research_1");
      const copy = path.join(run.cwd, "context", "from-run", "brief.md");
      expect(await fs.readFile(copy, "utf8")).toBe("prior output");
      expect((await fs.stat(copy)).mode & 0o222).toBe(0);
      const input = await fs.readFile(path.join(run.cwd, "context", "input.md"), "utf8");
      expect(input).toContain("build it\n\n## Výstup běhu research_1");
      expect(input).toContain("context/from-run/brief.md");
      expect(input).toContain("- pr: https://example.test/pr/1");

      await vi.waitFor(() => expect(run.status).toBe("done"));

      const plain = await start("unknown_1");
      await vi.waitFor(() => expect(plain.status).toBe("done"));
      expect(await fs.readFile(path.join(plain.cwd, "context", "input.md"), "utf8")).toBe(
        "build it",
      );
    });

    it("writes context/input.md for a first phase without consumes, without handing it off", async () => {
      (
        h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
      ).workflows.get.mockResolvedValue({
        id: "release",
        phases: [
          { id: "a", type: "agent", agent: "writer" },
          { id: "b", type: "agent", agent: "writer", consumes: "nothing.md" },
        ],
        instructions: "ship",
      });
      scriptRunStage(async () => {});

      const run = await h.service.start(
        "release",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "the request",
      );
      await vi.waitFor(() => expect(run.status).toBe("done"));

      const inputPath = path.join(run.cwd, "context", "input.md");
      expect(await fs.readFile(inputPath, "utf8")).toBe("the request");
      expect((await fs.stat(inputPath)).mode & 0o777).toBe(0o444);
      expect(await fs.readdir(path.join(run.cwd, "01_a"))).toEqual(["context"]);
      // A later consuming phase with nothing upstream gets the original request.
      expect(
        (
          h.service as unknown as {
            recomputeHandoff(run: WorkflowRun, p: unknown, cursor: string): string | null;
          }
        ).recomputeHandoff(run, await h.service["workflows"].get("release"), "b"),
      ).toBe(inputPath);
    });

    it("a failed context/input.md write does not fail a run whose first phase consumes nothing", async () => {
      (
        h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
      ).workflows.get.mockResolvedValue({
        id: "release",
        phases: [{ id: "a", type: "agent", agent: "writer" }],
        instructions: "ship",
      });
      scriptRunStage(async () => {});
      const write = fs.writeFile;
      const spy = vi.spyOn(fs, "writeFile").mockImplementation(async (file, data, options) => {
        if (String(file).endsWith(path.join("context", "input.md"))) throw new Error("ENOSPC");
        return write(file, data, options);
      });

      try {
        const run = await h.service.start(
          "release",
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          "the request",
        );
        await vi.waitFor(() => expect(run.status).toBe("done"));
      } finally {
        spy.mockRestore();
      }
    });

    it("writes no context/input.md for blank input when the first phase consumes nothing", async () => {
      (
        h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
      ).workflows.get.mockResolvedValue({
        id: "release",
        phases: [{ id: "a", type: "agent", agent: "writer" }],
        instructions: "ship",
      });
      scriptRunStage(async () => {});

      const run = await h.service.start(
        "release",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        " \n ",
      );
      await vi.waitFor(() => expect(run.status).toBe("done"));

      expect(await fs.readdir(path.join(run.cwd, "context"))).toEqual([]);
    });

    it("Spending audit: attachments are copied into context/attachments/ and listed in the first phase's input; unsafe names are skipped", async () => {
      (
        h.service as unknown as { workflows: { get: ReturnType<typeof vi.fn> } }
      ).workflows.get.mockResolvedValue({
        id: "release",
        phases: [twoPhaseWorkflow.phases[0]],
        instructions: "ship",
      });
      scriptRunStage(async (_phaseId, cwd) => {
        await fs.writeFile(path.join(cwd, "out.md"), "done", "utf8");
      });
      const attDir = path.join(dir, "att-src");
      await fs.mkdir(attDir, { recursive: true });
      await fs.writeFile(path.join(attDir, "a.pdf"), "pdf-bytes", "utf8");
      await fs.writeFile(path.join(dir, "evil.txt"), "nope", "utf8");

      const run = await h.service.start(
        "release",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "brief",
        undefined,
        { dir: attDir, names: ["a.pdf", "../evil.txt", "sub/x.txt"] },
      );
      await vi.waitFor(() => expect(run.status).toBe("done"));

      const copied = path.join(run.cwd, "context", "attachments");
      expect(await fs.readdir(copied)).toEqual(["a.pdf"]);
      expect(await fs.readFile(path.join(copied, "a.pdf"), "utf8")).toBe("pdf-bytes");
      expect(await fs.readFile(path.join(run.cwd, "context", "input.md"), "utf8")).toBe(
        "brief\n\n## Přílohy\n- context/attachments/a.pdf",
      );
    });
  });

  describe("Phase 77 — clone-if-missing dispatch (ProjectLocalService.resolveForRun)", () => {
    const PROJECT: Project = { id: "proj-1", name: "Proj One", path: "/repo/proj-1" };

    /** Bypass the real core entirely — the single "build" phase settles instantly. */
    function stubRunStage(): void {
      (h.service as unknown as { runStage: unknown }).runStage = vi.fn(
        async (_run: unknown, p: { id: string }, _cwd: string, attempt: number) => ({
          phaseId: p.id,
          runId: `${WORKFLOW_RUN_ID}.${p.id}_${attempt}`,
          attempt,
          status: "done" as const,
        }),
      );
    }

    function projectsDouble() {
      return (h.service as unknown as { projects: { get: ReturnType<typeof vi.fn> } }).projects;
    }
    function projectLocalDouble() {
      return (h.service as unknown as { projectLocal: { resolveForRun: ReturnType<typeof vi.fn> } })
        .projectLocal;
    }
    function workspaceDouble() {
      return (h.service as unknown as { workspace: { createWorktree: ReturnType<typeof vi.fn> } })
        .workspace;
    }

    it("present project: createWorktree gets resolveForRun's resolvedPath, not project.path", async () => {
      projectsDouble().get.mockResolvedValue(PROJECT);
      const resolveForRun = vi
        .fn()
        .mockResolvedValue({ path: "/machine-local/proj-1", isGitRepo: true });
      projectLocalDouble().resolveForRun = resolveForRun;
      workspaceDouble().createWorktree.mockResolvedValue({
        branch: "zibby/x",
        path: "/wt/x",
        baseRef: "abc123",
      });
      stubRunStage();

      const run = await h.service.start("release", undefined, "proj-1");
      await vi.waitFor(() => expect(run.status).toBe("done"));

      expect(resolveForRun).toHaveBeenCalledWith(PROJECT);
      expect(workspaceDouble().createWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ projectPath: "/machine-local/proj-1" }),
      );
      expect(run.workspace?.path).toBe("/wt/x");
    });

    it("absent + gitRemote: clones (via resolveForRun) then createWorktree uses the cloned path", async () => {
      const withRemote: Project = { ...PROJECT, gitRemote: "https://example.invalid/proj-1.git" };
      projectsDouble().get.mockResolvedValue(withRemote);
      const resolveForRun = vi
        .fn()
        .mockResolvedValue({ path: "/clone-root/proj-1", isGitRepo: true });
      projectLocalDouble().resolveForRun = resolveForRun;
      workspaceDouble().createWorktree.mockResolvedValue({
        branch: "zibby/x",
        path: "/wt/x",
        baseRef: "abc123",
      });
      stubRunStage();

      const run = await h.service.start("release", undefined, "proj-1");
      await vi.waitFor(() => expect(run.status).toBe("done"));

      expect(resolveForRun).toHaveBeenCalledWith(withRemote);
      expect(workspaceDouble().createWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ projectPath: "/clone-root/proj-1" }),
      );
    });

    it("absent + no gitRemote: fails the run clearly (ProjectLocalUnresolvedError)", async () => {
      projectsDouble().get.mockResolvedValue(PROJECT);
      projectLocalDouble().resolveForRun = vi
        .fn()
        .mockRejectedValue(new ProjectLocalUnresolvedError(PROJECT.id));
      stubRunStage();

      const run = await h.service.start("release", undefined, "proj-1");

      expect(run.status).toBe("failed");
      expect(run.currentStage).toBeNull();
      expect(workspaceDouble().createWorktree).not.toHaveBeenCalled();
    });
  });
});

describe("operator pause (D-PAUSE)", () => {
  let dir: string;
  let h: Harness;

  const phase = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    type: "agent",
    agent: "writer",
    consumes: "in.md",
    produces: `${id}.md`,
    model: "sonnet",
    thinking: "medium",
    ...extra,
  });
  const threePhases = {
    id: "release",
    phases: [phase("phase1"), phase("phase2"), phase("phase3")],
    instructions: "ship",
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-pause-"));
    h = await makeHarness(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const svc = () =>
    h.service as unknown as {
      runStage: unknown;
      drive(r: WorkflowRun, w: unknown): Promise<void>;
      workflows: { get: ReturnType<typeof vi.fn> };
      reconstruct(): Promise<void>;
    };

  /** runStage double: records the order, runs `during` mid-stage, returns `statusFor`. */
  function scriptStages(
    order: string[],
    during: (phaseId: string, attempt: number) => Promise<void> | void,
    statusFor: (phaseId: string, attempt: number) => string = () => "done",
  ): void {
    svc().runStage = vi.fn(
      async (_r: unknown, p: { id: string }, _cwd: string, attempt: number) => {
        order.push(p.id);
        await during(p.id, attempt);
        return {
          phaseId: p.id,
          runId: `${WORKFLOW_RUN_ID}.${p.id}_${order.length}`,
          attempt,
          status: statusFor(p.id, attempt),
        };
      },
    );
  }

  const runOf = (): WorkflowRun => {
    const run = h.runs.get(WORKFLOW_RUN_ID);
    if (!run) throw new Error("missing run");
    return run;
  };

  it("pause lands after the current stage", async () => {
    const run = runOf();
    const order: string[] = [];
    let seenDuring: WorkflowRun | undefined;
    scriptStages(order, async (id) => {
      if (id !== "phase1") return;
      seenDuring = { ...(await h.service.requestPause(WORKFLOW_RUN_ID)) };
    });

    await svc().drive(run, threePhases);

    expect(seenDuring?.pauseRequested).toBe(true);
    expect(seenDuring?.status).toBe("running");
    expect(run.status).toBe("parked");
    expect(run.parkedReason).toBe("paused");
    expect(run.currentStage).toBe("phase2");
    expect(run.pauseRequested).toBeFalsy();
    expect(order).toEqual(["phase1"]); // phase 2 never started (no lease, no fuse slot)
  });

  it("an exhausted Claude window pauses a claude stage but never an opencode one", async () => {
    const internals = h.service as unknown as {
      limits: { windowExhausted: ReturnType<typeof vi.fn> };
      claude: { resolveEngine: () => { engine: string; model?: string } };
    };
    internals.limits.windowExhausted.mockResolvedValue({ exhausted: true, resumeAt: 1 });
    internals.claude.resolveEngine = () => ({ engine: "opencode", model: "opencode/big-pickle" });
    const run = runOf();
    const order: string[] = [];
    scriptStages(order, () => {});

    await svc().drive(run, threePhases);

    expect(order).toEqual(["phase1", "phase2", "phase3"]);
    expect(run.status).not.toBe("paused-limit");

    // The same window on claude parks at the first boundary.
    internals.claude.resolveEngine = () => ({ engine: "claude" });
    const again = { ...runOf(), status: "running" as const, stageRuns: [] };
    h.runs.set(WORKFLOW_RUN_ID, again);
    order.length = 0;
    await svc().drive(again, threePhases);
    expect(order).toEqual([]);
    expect(again.status).toBe("paused-limit");

    // So does opencode's claude-agent provider: it spends the Claude subscription.
    internals.claude.resolveEngine = () => ({ engine: "opencode", model: "claude-agent/haiku" });
    const third = { ...runOf(), status: "running" as const, stageRuns: [] };
    h.runs.set(WORKFLOW_RUN_ID, third);
    await svc().drive(third, threePhases);
    expect(order).toEqual([]);
    expect(third.status).toBe("paused-limit");
  });

  it("rejecting a stage's approval interrupts the run, no retry", async () => {
    await h.service.onModuleInit();
    const run = runOf();
    const workflow = {
      ...threePhases,
      phases: [
        phase("phase1"),
        phase("phase2", { loop: { to: "phase1", maxRetries: 2, escalate: false, then: "park" } }),
        phase("phase3"),
      ],
    };
    const order: string[] = [];
    scriptStages(
      order,
      (id) => {
        // The stage is held on an approval; the operator rejects it.
        if (id === "phase2") h.registered.get("workflow-stage")?.cancel(STAGE_RUN_ID);
      },
      (id) => (id === "phase2" ? "interrupted" : "done"),
    );

    await svc().drive(run, workflow);

    expect(h.core.cancel).toHaveBeenCalledWith(STAGE_RUN_ID);
    expect(run.status).toBe("interrupted");
    expect(order).toEqual(["phase1", "phase2"]); // no retry, no further stage
    expect(run.stageRuns.map((s) => [s.phaseId, s.status])).toEqual([
      ["phase1", "done"],
      ["phase2", "interrupted"],
    ]);
  });

  it("stopping a run parked on a live stage approval kills the stage and drops the approval", async () => {
    await h.service.onModuleInit();
    const run = runOf();
    const order: string[] = [];
    scriptStages(
      order,
      async (id) => {
        if (id !== "phase2") return;
        // The live stage raises an intent → the run parks on its approval.
        run.currentStageRunId = STAGE_RUN_ID;
        await fireIntent(h);
        expect(run.parkedReason).toBe("approval");
        // RE-RUN FRESH stops the parked run while drive() still waits on the stage.
        await h.service.stop(WORKFLOW_RUN_ID);
      },
      (id) => (id === "phase2" ? "interrupted" : "done"),
    );

    await svc().drive(run, threePhases);

    expect(h.core.cancel).toHaveBeenCalledWith(STAGE_RUN_ID);
    expect(h.approvals.cancelPendingForRun).toHaveBeenCalledWith(STAGE_RUN_ID);
    expect(run.status).toBe("interrupted");
    expect(order).toEqual(["phase1", "phase2"]); // phase3 never runs on the stopped run
  });

  it("rejecting a stale stage approval (terminal stage) leaves no stop mark behind", async () => {
    await h.service.onModuleInit();
    const run = runOf();
    // After a restart: the run was reconciled to failed, its stage record is terminal,
    // but the approval is still pending — the operator rejects it now.
    run.status = "failed";
    run.stageRuns = [{ phaseId: "phase1", runId: STAGE_RUN_ID, attempt: 1, status: "error" }];
    h.core.get.mockReturnValue({
      runId: STAGE_RUN_ID,
      workflowRunId: WORKFLOW_RUN_ID,
      phaseId: "phase1",
      status: "interrupted",
    });
    h.registered.get("workflow-stage")?.cancel(STAGE_RUN_ID);

    const order: string[] = [];
    scriptStages(order, () => {});
    svc().workflows.get.mockResolvedValue(threePhases);
    await h.service.continueFailed(WORKFLOW_RUN_ID);
    await vi.waitFor(() => expect(run.status).toBe("done"));
    expect(order).toEqual(["phase1", "phase2", "phase3"]);
  });

  it("a lingering stop mark is cleared when a parked run resumes", async () => {
    const run = runOf();
    run.status = "parked";
    run.parkedReason = "paused";
    run.currentStage = "phase1";
    (h.service as unknown as { stopRequested: Set<string> }).stopRequested.add(WORKFLOW_RUN_ID);
    const order: string[] = [];
    scriptStages(order, () => {});
    svc().workflows.get.mockResolvedValue(threePhases);
    await h.service.resumeParked(WORKFLOW_RUN_ID);
    await vi.waitFor(() => expect(run.status).toBe("done"));
    expect(order).toEqual(["phase1", "phase2", "phase3"]);
  });

  it("resume continues at the paused phase", async () => {
    const run = runOf();
    const order: string[] = [];
    scriptStages(order, async (id) => {
      if (id === "phase1" && order.length === 1) await h.service.requestPause(WORKFLOW_RUN_ID);
    });
    svc().workflows.get.mockResolvedValue(threePhases);
    await svc().drive(run, threePhases);
    expect(run.parkedReason).toBe("paused");

    await h.service.resumeParked(WORKFLOW_RUN_ID);
    await vi.waitFor(() => expect(run.status).toBe("done"));
    expect(run.stageRuns.map((s) => s.phaseId)).toEqual(["phase1", "phase2", "phase3"]);
    expect(run.pendingGate).toBeUndefined();
  });

  it("a retry loop still pauses at the next boundary", async () => {
    const run = runOf();
    const workflow = {
      ...threePhases,
      phases: [
        phase("phase1"),
        phase("phase2", { loop: { to: "phase1", maxRetries: 2, escalate: false, then: "park" } }),
        phase("phase3"),
      ],
    };
    const order: string[] = [];
    scriptStages(
      order,
      async (id) => {
        if (id === "phase2") await h.service.requestPause(WORKFLOW_RUN_ID);
      },
      (id) => (id === "phase2" ? "error" : "done"),
    );

    await svc().drive(run, workflow);

    expect(run.status).toBe("parked");
    expect(run.parkedReason).toBe("paused");
    expect(run.currentStage).toBe("phase1");
    // The back-edge's failure context is the handoff the resume re-enters with.
    expect(run.pendingGate?.handoffSource).toContain("phase2.failure.txt");
    expect(run.retries).toEqual({ phase2: 1 });
  });

  it("parking on exhausted retries clears the pause request", async () => {
    const run = runOf();
    const workflow = {
      ...threePhases,
      phases: [
        phase("phase1"),
        phase("phase2", { loop: { to: "phase1", maxRetries: 0, escalate: false, then: "park" } }),
      ],
    };
    scriptStages(
      [],
      async (id) => {
        if (id === "phase2") await h.service.requestPause(WORKFLOW_RUN_ID);
      },
      (id) => (id === "phase2" ? "error" : "done"),
    );

    await svc().drive(run, workflow);

    expect(run.parkedReason).toBe("retries");
    expect(run.pauseRequested).toBeFalsy();
  });

  it("paused survives a restart", async () => {
    const ghostId = "ghost_1780000000099";
    const root = path.join(dir, ghostId);
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(
      path.join(root, "run.json"),
      JSON.stringify({
        workflowRunId: ghostId,
        workflowId: "release",
        status: "parked",
        parkedReason: "paused",
        pendingGate: { phaseId: "phase2", cursor: "phase2", handoffSource: null },
        currentStage: "phase2",
        stageRuns: [],
        startedAt: new Date().toISOString(),
        cwd: root,
      }),
      "utf8",
    );
    await svc().reconstruct();
    const run = h.service.get(ghostId);
    expect(run.status).toBe("parked");
    expect(run.parkedReason).toBe("paused");
  });

  it("a pause request survives a restart in run.json", async () => {
    await h.service.requestPause(WORKFLOW_RUN_ID);
    const sidecar = JSON.parse(
      await fs.readFile(path.join(dir, WORKFLOW_RUN_ID, "run.json"), "utf8"),
    ) as WorkflowRun;
    expect(sidecar.pauseRequested).toBe(true);
  });

  it("stop a paused run", async () => {
    const run = runOf();
    run.status = "parked";
    run.parkedReason = "paused";
    await h.service.stop(WORKFLOW_RUN_ID);
    expect(run.status).toBe("interrupted");
    expect(run.parkedReason).toBeUndefined();
  });

  it("stop a limit-paused run: lands interrupted, never auto-resumes", async () => {
    const run = runOf();
    run.status = "paused-limit";
    run.resumeAt = Date.now() + 60_000;
    await h.service.stop(WORKFLOW_RUN_ID);
    expect(run.status).toBe("interrupted");
    expect(run.resumeAt).toBeNull();
    expect(h.service.listLimitPaused()).toHaveLength(0);
  });

  it("a stop racing the limit auto-resume wins: the run stays interrupted", async () => {
    const run = runOf();
    run.status = "paused-limit";
    run.resumeAt = Date.now() + 60_000;
    const drive = vi.fn(async () => {});
    (svc() as unknown as { drive: unknown }).drive = drive;
    // Hold the resume inside its `workflows.get` await while the stop lands.
    let release!: () => void;
    const original = svc().workflows.get.getMockImplementation();
    svc().workflows.get.mockImplementationOnce(async (...args: unknown[]) => {
      await new Promise<void>((r) => (release = r));
      return original?.(...args);
    });
    const resuming = h.service.resumeLimitPaused(WORKFLOW_RUN_ID);
    await new Promise((r) => setImmediate(r));
    await h.service.stop(WORKFLOW_RUN_ID);
    release();
    await resuming;
    expect(run.status).toBe("interrupted");
    expect(drive).not.toHaveBeenCalled();
  });

  it("stop lands interrupted synchronously, before the stage discards settle", async () => {
    const run = runOf();
    run.status = "paused-limit";
    run.resumeAt = Date.now() + 60_000;
    run.stageRuns = [{ phaseId: "phase1", runId: "s1", attempt: 1, status: "paused-limit" }];
    const discard = vi.fn(() => new Promise<void>((r) => setTimeout(r, 5)));
    (h.core as unknown as { discardPausedLimit: unknown }).discardPausedLimit = discard;
    const stopping = h.service.stop(WORKFLOW_RUN_ID);
    expect(run.status).toBe("interrupted");
    expect(run.resumeAt).toBeNull();
    await stopping;
  });

  it("a stopped paused run drops its gate cursor", async () => {
    await h.service.onModuleInit();
    const run = runOf();
    run.status = "parked";
    run.parkedReason = "paused";
    run.pendingGate = { phaseId: "phase1", cursor: "phase1", handoffSource: null };
    await h.service.stop(WORKFLOW_RUN_ID);
    expect(run.pendingGate).toBeUndefined();
  });

  it("pause is refused on a done run", async () => {
    runOf().status = "done";
    await expect(h.service.requestPause(WORKFLOW_RUN_ID)).rejects.toMatchObject({
      name: "WorkflowRunNotPausableError",
    });
  });

  it("cancelPause withdraws a pending pause", async () => {
    await h.service.requestPause(WORKFLOW_RUN_ID);
    const run = await h.service.cancelPause(WORKFLOW_RUN_ID);
    expect(run.pauseRequested).toBe(false);
  });
});

describe("operator messages (D-MSG)", () => {
  let dir: string;
  let h: Harness;

  const phase = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    type: "agent",
    agent: "writer",
    consumes: "in.md",
    produces: `${id}.md`,
    model: "sonnet",
    thinking: "medium",
    ...extra,
  });
  const threePhases = {
    id: "release",
    phases: [phase("phase1"), phase("phase2"), phase("phase3")],
    instructions: "ship",
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-msg-"));
    h = await makeHarness(dir);
    svc().workflows.get.mockResolvedValue(threePhases);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const svc = () =>
    h.service as unknown as {
      runStage: unknown;
      drive(r: WorkflowRun, w: unknown): Promise<void>;
      workflows: { get: ReturnType<typeof vi.fn> };
    };

  /** runStage double capturing each dispatch's resume context (arg 6). */
  function scriptStages(
    seen: { id: string; ctx: string }[],
    during: (phaseId: string) => Promise<void> | void,
    statusFor: (phaseId: string, attempt: number) => string = () => "done",
  ): void {
    svc().runStage = vi.fn(
      async (
        _r: unknown,
        p: { id: string },
        _cwd: string,
        attempt: number,
        _project: unknown,
        ctx?: string,
      ) => {
        seen.push({ id: p.id, ctx: ctx ?? "" });
        await during(p.id);
        return {
          phaseId: p.id,
          runId: `${WORKFLOW_RUN_ID}.${p.id}_${seen.length}`,
          attempt,
          status: statusFor(p.id, attempt),
        };
      },
    );
  }

  const runOf = (): WorkflowRun => {
    const run = h.runs.get(WORKFLOW_RUN_ID);
    if (!run) throw new Error("missing run");
    return run;
  };

  it("a message reaches the next stage, not the current one", async () => {
    const run = runOf();
    const seen: { id: string; ctx: string }[] = [];
    scriptStages(seen, async (id) => {
      if (id === "phase1") {
        await h.service.addOperatorMessage(WORKFLOW_RUN_ID, { text: "use pnpm", to: "all" });
      }
    });

    await svc().drive(run, threePhases);

    expect(seen[0]?.ctx).not.toContain("use pnpm");
    expect(seen[1]?.ctx).toContain("use pnpm");
    expect(seen[1]?.ctx).toContain("### Messages from the operator");
    expect(seen[2]?.ctx).not.toContain("use pnpm");
    expect(run.operatorMessages?.[0]).toMatchObject({ deliveredPhaseId: "phase2" });
    expect(run.operatorMessages?.[0]?.deliveredAt).toBeDefined();
  });

  it("a phase-addressed message waits for that phase", async () => {
    const run = runOf();
    const seen: { id: string; ctx: string }[] = [];
    scriptStages(seen, async (id) => {
      if (id === "phase1") {
        await h.service.addOperatorMessage(WORKFLOW_RUN_ID, { text: "for three", to: "phase3" });
      }
    });

    await svc().drive(run, threePhases);

    expect(seen.find((s) => s.id === "phase2")?.ctx).not.toContain("for three");
    expect(seen.find((s) => s.id === "phase3")?.ctx).toContain("for three");
    expect(run.operatorMessages?.[0]?.deliveredPhaseId).toBe("phase3");
  });

  it("a message is delivered once", async () => {
    const run = runOf();
    const workflow = {
      ...threePhases,
      phases: [
        phase("phase1"),
        phase("phase2", { loop: { to: "phase1", maxRetries: 1, escalate: false, then: "fail" } }),
      ],
    };
    const seen: { id: string; ctx: string }[] = [];
    let first = true;
    scriptStages(
      seen,
      async (id) => {
        if (id === "phase1" && first) {
          first = false;
          await h.service.addOperatorMessage(WORKFLOW_RUN_ID, { text: "once", to: "all" });
        }
      },
      (id, attempt) => (id === "phase2" && attempt === 1 ? "error" : "done"),
    );

    await svc().drive(run, workflow);

    expect(seen.map((s) => s.id)).toEqual(["phase1", "phase2", "phase1", "phase2"]);
    expect(seen.filter((s) => s.ctx.includes("once"))).toHaveLength(1);
    expect(seen[1]?.ctx).toContain("once");
  });

  it("a non-agent phase leaves the message queued for the next agent phase", async () => {
    const run = runOf();
    const workflow = {
      ...threePhases,
      phases: [
        phase("phase1"),
        { id: "check", type: "tool", commands: ["true"], produces: "c.txt" },
        phase("phase3"),
      ],
    };
    const seen: { id: string; ctx: string }[] = [];
    scriptStages(seen, async (id) => {
      if (id === "phase1") {
        await h.service.addOperatorMessage(WORKFLOW_RUN_ID, { text: "later", to: "all" });
      }
    });

    await svc().drive(run, workflow);

    expect(seen.find((s) => s.id === "check")?.ctx).not.toContain("later");
    expect(run.operatorMessages?.[0]?.deliveredPhaseId).toBe("phase3");
  });

  it("terminal run refuses messages; an unknown phase is refused", async () => {
    await expect(
      h.service.addOperatorMessage(WORKFLOW_RUN_ID, { text: "x", to: "nope" }),
    ).rejects.toMatchObject({ name: "WorkflowRunNotMessageableError" });
    runOf().status = "done";
    await expect(
      h.service.addOperatorMessage(WORKFLOW_RUN_ID, { text: "x", to: "all" }),
    ).rejects.toMatchObject({ name: "WorkflowRunNotMessageableError" });
  });

  it("a paused run's resume note is queued and delivered to the next stage", async () => {
    const run = runOf();
    const seen: { id: string; ctx: string }[] = [];
    scriptStages(seen, async (id) => {
      if (id === "phase1" && seen.length === 1) await h.service.requestPause(WORKFLOW_RUN_ID);
    });
    await svc().drive(run, threePhases);
    expect(run.parkedReason).toBe("paused");

    await h.service.resumeParked(WORKFLOW_RUN_ID, "focus on tests");
    await vi.waitFor(() => expect(run.status).toBe("done"));
    expect(seen.find((s) => s.id === "phase2")?.ctx).toContain("focus on tests");
    expect(run.operatorMessages?.[0]).toMatchObject({
      text: "focus on tests",
      to: "all",
      deliveredPhaseId: "phase2",
    });
  });
});

describe("workflow branching (when / consumes-by-name / gate presenter)", () => {
  let dir: string;
  let h: Harness;

  const phase = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    type: "agent",
    agent: "writer",
    consumes: "in.md",
    produces: `${id}.md`,
    model: "sonnet",
    thinking: "medium",
    ...extra,
  });
  const wf = (phases: unknown[]) => ({ id: "release", phases, instructions: "ship" });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-branch-"));
    h = await makeHarness(dir);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const svc = () =>
    h.service as unknown as {
      runStage: unknown;
      drive(r: WorkflowRun, w: unknown): Promise<void>;
      workflows: { get: ReturnType<typeof vi.fn> };
    };
  const runOf = (): WorkflowRun => {
    const run = h.runs.get(WORKFLOW_RUN_ID);
    if (!run) throw new Error("missing run");
    return run;
  };

  /** runStage double: each phase writes `outputs[id]` (default "out") into its produces file. */
  function script(
    outputs: Record<string, string>,
    executed: string[],
    consumed: Record<string, string> = {},
  ): void {
    svc().runStage = vi.fn(async (_r: unknown, p: WorkflowPhase, cwd: string, attempt: number) => {
      executed.push(p.id);
      if (p.consumes)
        consumed[p.id] = await fs.readFile(path.join(cwd, p.consumes), "utf8").catch(() => "");
      if (p.produces) await fs.writeFile(path.join(cwd, p.produces), outputs[p.id] ?? "out");
      return {
        phaseId: p.id,
        runId: `${WORKFLOW_RUN_ID}.${p.id}_${executed.length}`,
        attempt,
        dir: path.basename(cwd),
        status: "done" as const,
      };
    });
  }

  it("skips a phase whose `when.exists` is false and records a skipped stage", async () => {
    const run = runOf();
    const executed: string[] = [];
    script({ a: "" }, executed);
    const w = wf([phase("a"), phase("b", { when: { phase: "a" } }), phase("c")]);
    await svc().drive(run, w);
    expect(executed).toEqual(["a", "c"]);
    expect(run.stageRuns.map((s) => [s.phaseId, s.status])).toEqual([
      ["a", "done"],
      ["b", "skipped"],
      ["c", "done"],
    ]);
    expect(run.status).toBe("done");
  });

  it("a skipped last phase ends the run normally, and a skipped `ask` phase does not park", async () => {
    const run = runOf();
    const executed: string[] = [];
    script({ a: "" }, executed);
    await svc().drive(run, wf([phase("a"), phase("b", { approval: "ask", when: { phase: "a" } })]));
    expect(run.status).toBe("done");
    expect(h.approvals.requestApproval).not.toHaveBeenCalled();
  });

  it("A/B branch: match + negate run exactly one of the two", async () => {
    for (const [route, expected] of [
      ["route: a", ["route", "build-a", "after"]],
      ["route: b", ["route", "build-b", "after"]],
    ] as const) {
      const cwd = path.join(dir, `iter-${route.slice(-1)}`);
      await fs.mkdir(cwd, { recursive: true });
      const run = { ...runOf(), cwd, stageRuns: [], status: "running" as const };
      const executed: string[] = [];
      script({ route }, executed);
      await svc().drive(
        run,
        wf([
          phase("route"),
          phase("build-a", { when: { phase: "route", match: "^route: a$" } }),
          phase("build-b", { when: { phase: "route", match: "^route: a$", negate: true } }),
          phase("after"),
        ]),
      );
      expect(executed).toEqual(expected);
    }
  });

  it("verdict condition", async () => {
    const run = runOf();
    const executed: string[] = [];
    script({ a: "x <verdict>gap</verdict>" }, executed);
    await svc().drive(
      run,
      wf([
        phase("a"),
        phase("b", { when: { phase: "a", verdict: "pass" } }),
        phase("c", { when: { phase: "a", verdict: "gap" } }),
      ]),
    );
    expect(executed).toEqual(["a", "c"]);
  });

  it("consumes resolves by name, not by the last produced file", async () => {
    const run = runOf();
    const executed: string[] = [];
    const consumed: Record<string, string> = {};
    script({ a: "report", b: "replies" }, executed, consumed);
    await svc().drive(
      run,
      wf([phase("a"), phase("b", { consumes: "a.md" }), phase("c", { consumes: "a.md" })]),
    );
    expect(consumed.c).toBe("report");
  });

  it("gate presenter: handled raises no workflow-gate; decideGate(approved) continues", async () => {
    const run = runOf();
    const executed: string[] = [];
    script({}, executed);
    const presenter = vi.fn(async () => "handled" as const);
    h.service.setGatePresenter(presenter);
    const w = wf([phase("a", { approval: "ask" }), phase("b")]);
    svc().workflows.get.mockResolvedValue(w);
    await svc().drive(run, w);
    expect(presenter).toHaveBeenCalledWith(expect.objectContaining({ phaseId: "a", cursor: "b" }));
    expect(run.status).toBe("parked");
    expect(h.approvals.requestApproval).not.toHaveBeenCalled();
    await h.service.decideGate(WORKFLOW_RUN_ID, "approved");
    await vi.waitFor(() => expect(run.status).toBe("done"));
    expect(executed).toEqual(["a", "b"]);
  });

  it("gate presenter may decide synchronously (re-entrant decideGate)", async () => {
    const run = runOf();
    const executed: string[] = [];
    script({}, executed);
    h.service.setGatePresenter(async () => {
      await h.service.decideGate(WORKFLOW_RUN_ID, "approved");
      return "handled";
    });
    const w = wf([phase("a", { approval: "ask" }), phase("b")]);
    svc().workflows.get.mockResolvedValue(w);
    await svc().drive(run, w);
    await vi.waitFor(() => expect(run.status).toBe("done"));
    expect(executed).toEqual(["a", "b"]);
  });

  it("gate presenter fail ends the run like a rejected gate", async () => {
    const run = runOf();
    script({}, []);
    h.service.setGatePresenter(async () => "fail");
    const w = wf([phase("a", { approval: "ask" }), phase("b")]);
    svc().workflows.get.mockResolvedValue(w);
    await svc().drive(run, w);
    expect(run.status).toBe("failed");
    expect(h.approvals.requestApproval).not.toHaveBeenCalled();
  });

  it("a throwing presenter falls back to the default workflow-gate", async () => {
    const run = runOf();
    script({}, []);
    h.service.setGatePresenter(async () => {
      throw new Error("boom");
    });
    const w = wf([phase("a", { approval: "ask" }), phase("b")]);
    svc().workflows.get.mockResolvedValue(w);
    await svc().drive(run, w);
    expect(run.status).toBe("parked");
    expect(h.approvals.requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "workflow-gate" }),
    );
  });

  it("replaceArtifact rewrites the latest stage copy and keeps it read-only", async () => {
    const run = runOf();
    script({ a: "old" }, []);
    const w = wf([phase("a")]);
    svc().workflows.get.mockResolvedValue(w);
    await svc().drive(run, w);
    await h.service.replaceArtifact(WORKFLOW_RUN_ID, "a.md", "new");
    const dirName = run.stageRuns[0]?.dir ?? "a";
    const file = path.join(run.cwd, dirName, "a.md");
    expect(await fs.readFile(file, "utf8")).toBe("new");
    expect((await fs.stat(file)).mode & 0o777).toBe(0o444);
  });
});

describe("system phases (in-process actions)", () => {
  let dir: string;
  let h: Harness;
  const sys = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    type: "system",
    action: `act.${id}`,
    ...extra,
  });
  const wf = (phases: unknown[]) => ({ id: "release", phases, instructions: "ship" });
  const drive = (r: WorkflowRun, w: unknown) =>
    (h.service as unknown as { drive(r: WorkflowRun, w: unknown): Promise<void> }).drive(r, w);
  const runOf = (): WorkflowRun => {
    const run = h.runs.get(WORKFLOW_RUN_ID);
    if (!run) throw new Error("missing run");
    return run;
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-system-"));
    h = await makeHarness(dir);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("runs the action in-process, writes produces read-only and continues", async () => {
    const run = runOf();
    const fn = vi.fn(async () => ({ ok: true as const, output: "# delivered" }));
    h.service.registerSystemAction("act.a", fn);
    await drive(run, wf([sys("a", { produces: "report.md" })]));
    expect(fn).toHaveBeenCalledWith(expect.objectContaining({ phase: expect.anything() }));
    expect(run.status).toBe("done");
    const st = run.stageRuns[0];
    expect(st?.status).toBe("done");
    const file = path.join(run.cwd, st?.dir ?? "", "report.md");
    expect(await fs.readFile(file, "utf8")).toBe("# delivered");
    expect((await fs.stat(file)).mode & 0o777).toBe(0o444);
  });

  it("{ ok: false } takes loop.then and hands over the error as failure context", async () => {
    const run = runOf();
    h.service.registerSystemAction("act.a", async () => ({ ok: false as const, error: "nope" }));
    const second = vi.fn(async () => ({ ok: true as const }));
    h.service.registerSystemAction("act.b", second);
    await drive(
      run,
      wf([sys("a", { loop: { to: "a", maxRetries: 0, escalate: false, then: "b" } }), sys("b")]),
    );
    expect(second).toHaveBeenCalled();
    expect(run.stageRuns.map((s) => [s.phaseId, s.status])).toEqual([
      ["a", "error"],
      ["b", "done"],
    ]);
    const failed = `${run.stageRuns[0]?.dir}.failure.txt`;
    expect(await fs.readFile(path.join(run.cwd, failed), "utf8")).toContain("nope");
    expect(run.status).toBe("done");
  });

  it("a thrown error fails the run when there is no loop", async () => {
    const run = runOf();
    h.service.registerSystemAction("act.a", async () => {
      throw new Error("kaboom");
    });
    await drive(run, wf([sys("a")]));
    expect(run.status).toBe("failed");
    expect(run.stageRuns[0]?.status).toBe("error");
  });

  it("an unknown action errors the stage", async () => {
    const run = runOf();
    await drive(run, wf([sys("zzz")]));
    expect(run.status).toBe("failed");
    expect(run.stageRuns[0]?.status).toBe("error");
    const err = path.join(run.cwd, run.stageRuns[0]?.dir ?? "", "system.error.txt");
    expect(await fs.readFile(err, "utf8")).toContain("unknown system action");
  });
});

describe("parallel phases — branch settle + restart", () => {
  let dir: string;
  let h: Harness;
  type Internals = {
    reconstruct(): Promise<void>;
    onChildStatus(child: WorkflowRun): Promise<void>;
    workflows: { get: (id: string) => Promise<unknown> };
  };
  const internals = () => h.service as unknown as Internals;
  const parallelWorkflow = {
    id: "par-parent",
    instructions: "fan",
    phases: [
      {
        id: "fan",
        type: "parallel",
        consumes: "fan.in",
        produces: "fan.out",
        branches: [
          { id: "a", workflow: "wf-a" },
          { id: "b", workflow: "wf-b" },
        ],
      },
    ],
  };
  const aggregate = (id: string, extra: Record<string, unknown>) => ({
    workflowRunId: id,
    workflowId: "par-parent",
    currentStage: "fan",
    stageRuns: [],
    startedAt: new Date().toISOString(),
    cwd: path.join(dir, id),
    ...extra,
  });
  const seed = async (id: string, extra: Record<string, unknown>) => {
    await fs.mkdir(path.join(dir, id, "01_fan"), { recursive: true });
    await fs.writeFile(
      path.join(dir, id, "run.json"),
      JSON.stringify(aggregate(id, extra)),
      "utf8",
    );
  };
  const pendingBranches = (ids: [string | undefined, string | undefined]) => ({
    phaseId: "fan",
    attempt: 1,
    stageDir: "01_fan",
    handoffSource: null,
    startedAt: new Date().toISOString(),
    branches: [
      { id: "a", workflow: "wf-a", produces: "a.md", ...(ids[0] ? { childRunId: ids[0] } : {}) },
      { id: "b", workflow: "wf-b", produces: "b.md", ...(ids[1] ? { childRunId: ids[1] } : {}) },
    ],
  });
  const driveSpy = () =>
    vi
      .spyOn(h.service as unknown as { drive: () => Promise<void> }, "drive")
      .mockResolvedValue(undefined);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-parallel-"));
    h = await makeHarness(dir);
    internals().workflows.get = vi.fn(async () => parallelWorkflow);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("restart: a running parent with pendingBranches is not failed; a vanished child fails its branch, a parked one parks the parent", async () => {
    await seed("par_1", {
      status: "running",
      pendingBranches: pendingBranches(["par_1_child_a", "par_1_child_gone"]),
    });
    await seed("par_1_child_a", {
      workflowId: "wf-a",
      parentRunId: "par_1",
      status: "parked",
      parkedReason: "gate",
    });
    await internals().reconstruct();
    const parent = h.service.get("par_1");
    expect(parent.status).toBe("parked");
    expect(parent.parkedReason).toBe("child");
    expect(parent.pendingBranches?.branches.map((b) => `${b.id}:${b.status}`)).toEqual([
      "a:parked",
      "b:failed",
    ]);
  });

  it("restart: a branch that never got an id (crash mid-start) is failed and the join fires once", async () => {
    const drive = driveSpy();
    await seed("par_2", {
      status: "running",
      pendingBranches: pendingBranches(["par_2_child_a", undefined]),
    });
    await seed("par_2_child_a", { workflowId: "wf-a", parentRunId: "par_2", status: "done" });
    await internals().reconstruct();
    await vi.waitFor(() => expect(drive).toHaveBeenCalledTimes(1));
    const resume = (drive.mock.calls[0] as unknown[])[3] as { child: WorkflowRun["stageRuns"][0] };
    expect(resume.child.status).toBe("error");
    expect(resume.child.branches?.map((b) => `${b.id}:${b.status}`)).toEqual([
      "a:done",
      "b:failed",
    ]);
    expect(h.service.get("par_2").pendingBranches).toBeUndefined();
  });

  it("two children finishing in the same tick re-enter drive() exactly once, with one joined stage", async () => {
    const drive = driveSpy();
    const parent = h.runs.get("release_100");
    if (!parent) throw new Error("seeded run missing");
    Object.assign(parent, {
      workflowId: "par-parent",
      pendingBranches: pendingBranches(["c_a", "c_b"]),
    });
    await fs.mkdir(path.join(parent.cwd, "01_fan"), { recursive: true });
    const child = (id: string, wf: string, spent: number): WorkflowRun => ({
      workflowRunId: id,
      workflowId: wf,
      parentRunId: parent.workflowRunId,
      status: "done",
      currentStage: null,
      stageRuns: [{ phaseId: "p", runId: `${id}.p`, attempt: 1, status: "done", costUsd: spent }],
      startedAt: new Date().toISOString(),
      cwd: path.join(dir, id),
    });
    h.runs.set("c_a", child("c_a", "wf-a", 0.5));
    h.runs.set("c_b", child("c_b", "wf-b", 0.25));
    await Promise.all([
      internals().onChildStatus(h.runs.get("c_a") as WorkflowRun),
      internals().onChildStatus(h.runs.get("c_b") as WorkflowRun),
      internals().onChildStatus(h.runs.get("c_b") as WorkflowRun), // duplicate event
    ]);
    await vi.waitFor(() => expect(drive).toHaveBeenCalledTimes(1));
    const stage = ((drive.mock.calls[0] as unknown[])[3] as { child: WorkflowRun["stageRuns"][0] })
      .child;
    expect(stage.status).toBe("done");
    expect(stage.costUsd).toBeCloseTo(0.75);
    expect(stage.childRunId).toBeUndefined();
    expect(stage.branches?.map((b) => b.id)).toEqual(["a", "b"]);
    expect(parent.pendingBranches).toBeUndefined();
    const joined = await fs.readFile(path.join(parent.cwd, "01_fan", "fan.out"), "utf8");
    expect(joined).toMatch(/^# fan\n/);
    expect(joined).toContain("## a — wf-a (done)");
    expect(joined).toContain("## b — wf-b (done)");
  });

  const inlineWorkflow = {
    ...parallelWorkflow,
    phases: [
      {
        ...parallelWorkflow.phases[0],
        branches: [
          { id: "a", type: "agent", agent: "x", model: "haiku", thinking: "low" },
          { id: "b", workflow: "wf-b" },
        ],
      },
    ],
  };

  it("starts an inline agent branch as a child of the synthetic workflow", async () => {
    internals().workflows.get = vi.fn(async () => inlineWorkflow);
    const parent = h.runs.get("release_100");
    if (!parent) throw new Error("seeded run missing");
    parent.workflowId = "par-parent";
    await fs.mkdir(path.join(parent.cwd, "01_fan"), { recursive: true });
    const start = vi.spyOn(h.service, "start").mockImplementation(async (workflowId: string) => ({
      workflowRunId: `child_${workflowId}`,
      workflowId,
      parentRunId: parent.workflowRunId,
      status: "running",
      currentStage: null,
      stageRuns: [],
      startedAt: new Date().toISOString(),
      cwd: path.join(dir, `child_${workflowId}`),
    }));
    const svc = h.service as unknown as {
      startBranches(...a: unknown[]): Promise<null>;
    };
    await svc.startBranches(
      parent,
      inlineWorkflow,
      inlineWorkflow.phases[0],
      "01_fan",
      1,
      null,
      new Map<string, number>(),
      ["fan"],
      null,
    );
    expect(start.mock.calls.map((c) => c[0])).toEqual(["par-parent.branch-0-0", "wf-b"]);
    expect(parent.pendingBranches?.branches[0]?.workflow).toBe("par-parent.branch-0-0");
    expect(parent.pendingBranches?.branches[0]?.childRunId).toBe("child_par-parent.branch-0-0");
  });

  it("labels an inline branch by its agent in the joined artifact", async () => {
    internals().workflows.get = vi.fn(async () => inlineWorkflow);
    const drive = driveSpy();
    const parent = h.runs.get("release_100");
    if (!parent) throw new Error("seeded run missing");
    const pending = pendingBranches(["c_a", "c_b"]);
    const first = pending.branches[0];
    if (!first) throw new Error("branch missing");
    first.workflow = "par-parent.branch-0-0";
    Object.assign(parent, { workflowId: "par-parent", pendingBranches: pending });
    await fs.mkdir(path.join(parent.cwd, "01_fan"), { recursive: true });
    const child = (id: string, wf: string): WorkflowRun => ({
      workflowRunId: id,
      workflowId: wf,
      parentRunId: parent.workflowRunId,
      status: "done",
      currentStage: null,
      stageRuns: [{ phaseId: "p", runId: `${id}.p`, attempt: 1, status: "done", costUsd: 0.1 }],
      startedAt: new Date().toISOString(),
      cwd: path.join(dir, id),
    });
    h.runs.set("c_a", child("c_a", "par-parent.branch-0-0"));
    h.runs.set("c_b", child("c_b", "wf-b"));
    await internals().onChildStatus(h.runs.get("c_a") as WorkflowRun);
    await internals().onChildStatus(h.runs.get("c_b") as WorkflowRun);
    await vi.waitFor(() => expect(drive).toHaveBeenCalledTimes(1));
    const joined = await fs.readFile(path.join(parent.cwd, "01_fan", "fan.out"), "utf8");
    expect(joined).toContain("## a — agent x (done)");
    expect(joined).toContain("## b — wf-b (done)");
  });
});

describe("withProducesWrite", () => {
  it("adds Write to a restricted agent only when the phase produces a file", () => {
    expect(withProducesWrite(["Read", "Grep"], "plan.md")).toEqual(["Read", "Grep", "Write"]);
    expect(withProducesWrite(["Read"], undefined)).toEqual(["Read"]);
    expect(withProducesWrite(undefined, "plan.md")).toBeUndefined();
    expect(withProducesWrite(["Read", "Write"], "plan.md")).toEqual(["Read", "Write"]);
  });
});

describe("retry brief (#14)", () => {
  let dir: string;
  let h: Harness;

  const phase = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    type: "agent",
    agent: "writer",
    produces: `${id}.md`,
    model: "sonnet",
    thinking: "medium",
    ...extra,
  });
  const loop = (extra: Record<string, unknown> = {}) => ({
    to: "build",
    maxRetries: 2,
    escalate: false,
    then: "fail",
    ...extra,
  });
  const workflow = {
    id: "release",
    phases: [
      phase("architekt", { produces: "plan.md" }),
      phase("build", { consumes: "plan.md" }),
      phase("review", { consumes: "build.md", qualify: true, loop: loop() }),
      phase("ship"),
    ],
    instructions: "ship",
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipe-runner-brief-"));
    h = await makeHarness(dir);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  const svc = () =>
    h.service as unknown as {
      runStage: unknown;
      drive: unknown;
      workflows: { get: ReturnType<typeof vi.fn> };
      writeFailureContext(...a: unknown[]): Promise<string>;
      recomputeHandoff: unknown;
    };
  const runOf = (): WorkflowRun => {
    const run = h.runs.get(WORKFLOW_RUN_ID);
    if (!run) throw new Error("missing run");
    return run;
  };

  interface Dispatch {
    phaseId: string;
    consumed: string;
    resumeContext: string;
  }

  /** runStage double: `review` answers with the next of `reviews` ("crash" = no artifact). */
  function script(reviews: string[]): Dispatch[] {
    const dispatched: Dispatch[] = [];
    svc().runStage = vi.fn(
      async (
        _r: unknown,
        p: WorkflowPhase,
        cwd: string,
        attempt: number,
        _project: unknown,
        resumeContext?: string,
      ) => {
        const consumed = p.consumes
          ? await fs.readFile(path.join(cwd, p.consumes), "utf8").catch(() => "")
          : "";
        dispatched.push({ phaseId: p.id, consumed, resumeContext: resumeContext ?? "" });
        const verdict = p.id === "review" ? (reviews.shift() ?? "pass") : null;
        if (p.produces && verdict !== "crash")
          await fs.writeFile(
            path.join(cwd, p.produces),
            verdict ? `<verdict>${verdict}</verdict>` : "out",
          );
        return {
          phaseId: p.id,
          runId: `${WORKFLOW_RUN_ID}.${p.id}_${dispatched.length}`,
          attempt,
          dir: path.basename(cwd),
          status: verdict === "crash" ? "error" : "done",
        };
      },
    );
    return dispatched;
  }

  const drive = (run: WorkflowRun, w: unknown) =>
    (h.service as unknown as { drive(r: WorkflowRun, w: unknown): Promise<void> }).drive(run, w);

  async function writeRequest(run: WorkflowRun): Promise<string> {
    const file = path.join(run.cwd, "context", "input.md");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "the request", "utf8");
    return file;
  }

  it("two rejections leave two briefs and two logs, and the retry gets the brief, not the log", async () => {
    const run = runOf();
    const request = await writeRequest(run);
    const dispatched = script(["gap", "gap"]);

    await drive(run, workflow);

    expect(run.status).toBe("done");
    const files = await fs.readdir(run.cwd);
    const briefs = files.filter((f) => f.endsWith(".failure.txt")).sort();
    expect(briefs).toHaveLength(2);
    expect(files.filter((f) => f.endsWith(".failure.log"))).toHaveLength(2);

    const second = await fs.readFile(path.join(run.cwd, briefs[1] ?? ""), "utf8");
    const reviews = run.stageRuns
      .filter((s) => s.phaseId === "review" && s.verdict === "gap")
      .map((s) => `"${path.join(run.cwd, s.dir ?? "", "review.md")}"`);
    expect(reviews).toHaveLength(2);
    for (const file of reviews) expect(second).toContain(file);
    expect(second).toContain("plan.md");
    expect(second).toContain(`"${request}"`);

    const retried = dispatched.filter((d) => d.phaseId === "build")[2];
    expect(retried?.consumed).toBe(second);
    expect(retried?.resumeContext).toContain("This is a RETRY");
    expect(retried?.resumeContext).toContain("verdict=gap");
    expect(retried?.resumeContext).not.toContain("tail of the failure");

    const log = await fs.readFile(
      path.join(run.cwd, (briefs[0] ?? "").replace(/txt$/, "log")),
      "utf8",
    );
    expect(log).toContain("tail of the failure");
  });

  it("a crash without an artifact keeps the log tail in the retry's resume context", async () => {
    const run = runOf();
    const dispatched = script(["crash"]);

    await drive(run, workflow);

    const retried = dispatched.filter((d) => d.phaseId === "build")[1];
    expect(retried?.consumed).toContain("The log of the failed phase");
    expect(retried?.resumeContext).toContain("tail of the failure");
  });

  it("a tool target still gets the log text", async () => {
    const run = runOf();
    const review = phase("review", { loop: loop() });
    const file = await svc().writeFailureContext(
      run,
      workflow,
      review,
      { phaseId: "review", runId: "r", attempt: 1, status: "error", dir: "03_review" },
      { id: "build", type: "tool" },
    );
    expect(file).toBe(path.join(run.cwd, "03_review.failure.txt"));
    expect(await fs.readFile(file, "utf8")).toContain("tail of the failure");
    expect(await fs.readdir(run.cwd)).not.toContain("03_review.failure.log");
  });

  it("falls back to the log text when the brief cannot be assembled", async () => {
    const run = runOf();
    svc().recomputeHandoff = () => {
      throw new Error("boom");
    };
    const file = await svc().writeFailureContext(
      run,
      workflow,
      workflow.phases[2],
      { phaseId: "review", runId: "r", attempt: 1, status: "error", dir: "03_review" },
      workflow.phases[1],
    );
    expect(await fs.readFile(file, "utf8")).toContain("tail of the failure");
  });

  it("a target that consumes nothing, with no request, keeps the log tail", async () => {
    const run = runOf();
    const dispatched = script(["gap"]);
    const bare = {
      ...workflow,
      phases: [
        phase("build"),
        phase("review", { consumes: "build.md", qualify: true, loop: loop() }),
      ],
    };

    await drive(run, bare);

    const retried = dispatched.filter((d) => d.phaseId === "build")[1];
    expect(retried?.resumeContext).toContain("tail of the failure");
    expect(retried?.resumeContext).not.toContain("This is a RETRY");
    expect((await fs.readdir(run.cwd)).filter((f) => f.endsWith(".failure.log"))).toHaveLength(0);
  });

  it("a target that consumes nothing gets a brief when the run has a request", async () => {
    const run = runOf();
    await writeRequest(run);
    const file = await svc().writeFailureContext(
      run,
      workflow,
      workflow.phases[2],
      { phaseId: "review", runId: "r", attempt: 1, status: "error", dir: "03_review" },
      phase("build"),
    );
    expect(await fs.readFile(file, "utf8")).toContain("This is a RETRY");
  });

  it("never names a file outside the run folder", async () => {
    const run = runOf();
    await fs.writeFile(path.join(dir, "outside.md"), "x", "utf8");
    const produces = path.relative(path.join(run.cwd, "03_review"), path.join(dir, "outside.md"));
    const review = phase("review", { produces, loop: loop() });
    const w = { ...workflow, phases: [workflow.phases[0], workflow.phases[1], review] };
    const failed = {
      phaseId: "review",
      runId: "r2",
      attempt: 2,
      status: "error",
      dir: "03_review",
    };
    run.stageRuns = [{ ...failed, runId: "r1", attempt: 1 }, failed] as WorkflowRun["stageRuns"];
    await fs.mkdir(path.join(run.cwd, "03_review"), { recursive: true });

    const file = await svc().writeFailureContext(run, w, review, failed, w.phases[1]);

    const brief = await fs.readFile(file, "utf8");
    expect(brief).toContain("This is a RETRY");
    expect(brief).not.toContain("outside.md");
  });

  it("keeps an earlier rejection whose run id repeats the failed stage's", async () => {
    const run = runOf();
    const earlier = {
      phaseId: "review",
      runId: "same",
      attempt: 1,
      status: "error",
      dir: "03_review",
    };
    const between = { ...earlier, runId: "other", dir: "05_review" };
    const failed = { ...earlier, dir: "07_review" };
    run.stageRuns = [earlier, between, failed] as WorkflowRun["stageRuns"];
    for (const s of run.stageRuns) {
      await fs.mkdir(path.join(run.cwd, s.dir ?? ""), { recursive: true });
      await fs.writeFile(path.join(run.cwd, s.dir ?? "", "review.md"), "no", "utf8");
    }

    const file = await svc().writeFailureContext(
      run,
      workflow,
      workflow.phases[2],
      failed,
      workflow.phases[1],
    );

    const brief = await fs.readFile(file, "utf8");
    expect(brief.split("Earlier rejections")[1]).toContain(path.join("05_review", "review.md"));
    expect(brief.split("Earlier rejections")[1]).toContain(path.join("03_review", "review.md"));
  });

  it("a budget pause between a rejection and the retry still hands over the brief", async () => {
    const run = runOf();
    run.budget = { maxCostUsd: 1, warnAtPct: 70, spentUsd: 0 };
    const dispatched = script(["gap"]);
    (h.service as unknown as { updateSpend(r: WorkflowRun): void }).updateSpend = (r) => {
      if (r.budget) r.budget.spentUsd = dispatched.length === 3 ? 2 : 0;
    };
    svc().workflows.get.mockResolvedValue(workflow);

    await drive(run, workflow);
    expect(run.parkedReason).toBe("budget");
    await (
      h.service as unknown as { resumeGate(id: string, d: "approved"): Promise<void> }
    ).resumeGate(WORKFLOW_RUN_ID, "approved");

    await vi.waitFor(() => expect(run.status).toBe("done"));
    const retried = dispatched.filter((d) => d.phaseId === "build")[1];
    expect(retried?.consumed).toContain("This is a RETRY");
    // The same resume context a limit resume gets: progress plus the pending failure.
    expect(retried?.resumeContext).toContain("architekt");
    expect(retried?.resumeContext).toContain("This is a RETRY");
  });

  describe("a brief still pending after a pause or crash", () => {
    const stage = (
      phaseId: string,
      n: number,
      status: string,
      extra: Record<string, unknown> = {},
    ) => ({
      phaseId,
      runId: `s${n}`,
      attempt: 1,
      dir: `0${n}_${phaseId}`,
      status,
      ...extra,
    });
    const rejected = () =>
      [
        stage("architekt", 1, "done"),
        stage("build", 2, "done"),
        stage("review", 3, "done", { verdict: "gap" }),
      ] as WorkflowRun["stageRuns"];

    async function seed(stageRuns: WorkflowRun["stageRuns"]) {
      const run = runOf();
      run.stageRuns = stageRuns;
      run.currentStage = "build";
      const brief = path.join(run.cwd, "03_review.failure.txt");
      await fs.writeFile(brief, "THE BRIEF", "utf8");
      svc().workflows.get.mockResolvedValue(workflow);
      (h.core as unknown as { discardPausedLimit: unknown }).discardPausedLimit = vi.fn(
        async () => {},
      );
      const driven = vi.fn(async () => {});
      svc().drive = driven;
      const resume = async (call = 0) => {
        await vi.waitFor(() => expect(driven.mock.calls.length).toBeGreaterThan(call));
        return (driven.mock.calls[call] as unknown as unknown[])[3] as {
          handoffSource: string | null;
          resumeContext: string;
        };
      };
      return { run, brief, resume };
    }

    it.each([
      ["at a boundary", rejected()],
      ["mid-stage", [...rejected(), stage("build", 4, "paused-limit")] as WorkflowRun["stageRuns"]],
    ])("limit auto-resume, paused %s", async (_label, stageRuns) => {
      const { run, brief, resume } = await seed(stageRuns);
      run.status = "paused-limit";

      await h.service.resumeLimitPaused(WORKFLOW_RUN_ID);

      expect((await resume()).handoffSource).toBe(brief);
      expect((await resume()).resumeContext).toContain("THE BRIEF");
    });

    it.each(["limit", "paused"] as const)("resume of a run parked on %s", async (reason) => {
      const { run, brief, resume } = await seed(rejected());
      run.status = "parked";
      run.parkedReason = reason;
      if (reason === "limit")
        run.parked = { phaseId: "build", attempts: 1, failureFile: path.join(run.cwd, "x.txt") };

      await h.service.resumeParked(WORKFLOW_RUN_ID);

      expect((await resume()).handoffSource).toBe(brief);
      expect((await resume()).resumeContext).toContain("THE BRIEF");
    });

    it("continueFailed after the retried phase itself crashed", async () => {
      const { run, brief, resume } = await seed([
        ...rejected(),
        stage("build", 4, "error"),
      ] as WorkflowRun["stageRuns"]);
      run.status = "failed";

      await h.service.continueFailed(WORKFLOW_RUN_ID);

      expect((await resume()).handoffSource).toBe(brief);
    });

    it("continueFailed after a restart killed the retried phase re-enters the loop target", async () => {
      const { run, brief, resume } = await seed(rejected());
      run.status = "running";
      run.currentStage = "build";
      run.currentStageRunId = "s4";
      await fs.writeFile(path.join(run.cwd, "run.json"), JSON.stringify(run), "utf8");
      h.runs.delete(WORKFLOW_RUN_ID);
      h.core.get.mockImplementation((id: string) => {
        if (id === "s4") return { status: "interrupted", phaseId: "build", attempt: 1 };
        throw new RunNotFoundError(id);
      });
      await (h.service as unknown as { reconstruct(): Promise<void> }).reconstruct();

      await h.service.continueFailed(WORKFLOW_RUN_ID);

      expect(h.service.get(WORKFLOW_RUN_ID).currentStage).toBe("build");
      expect((await resume()).handoffSource).toBe(brief);
    });

    it("a brief pending behind a driftTo back-edge is handed to the re-plan phase", async () => {
      const { run, brief, resume } = await seed([
        stage("architekt", 1, "done"),
        stage("build", 2, "done"),
        stage("review", 3, "done", { verdict: "drift" }),
      ] as WorkflowRun["stageRuns"]);
      svc().workflows.get.mockResolvedValue({
        ...workflow,
        phases: workflow.phases.map((p) =>
          p.id === "review" ? { ...p, loop: loop({ driftTo: "architekt" }) } : p,
        ),
      });
      run.currentStage = "architekt";
      run.status = "paused-limit";

      await h.service.resumeLimitPaused(WORKFLOW_RUN_ID);

      expect((await resume()).handoffSource).toBe(brief);
      expect((await resume()).resumeContext).toContain("THE BRIEF");
    });

    it("a pending log handoff (no brief) enters the resume context as its tail only", async () => {
      const { brief, run, resume } = await seed(rejected());
      await fs.writeFile(brief, `LOG-HEAD${"x".repeat(5000)}LOG-TAIL`, "utf8");
      run.status = "paused-limit";

      await h.service.resumeLimitPaused(WORKFLOW_RUN_ID);

      expect((await resume()).resumeContext).toContain("LOG-TAIL");
      expect((await resume()).resumeContext).not.toContain("LOG-HEAD");
    });

    it("skipParked drops it: a later limit pause does not hand it to the next phase", async () => {
      const { run, brief, resume } = await seed(rejected());
      run.status = "parked";
      run.parkedReason = "retries";
      run.parked = { phaseId: "review", attempts: 3, failureFile: brief };
      await h.service.skipParked(WORKFLOW_RUN_ID);
      await resume(0);
      run.status = "paused-limit";

      await h.service.resumeLimitPaused(WORKFLOW_RUN_ID);

      expect(run.currentStage).toBe("ship");
      expect((await resume(1)).handoffSource).not.toBe(brief);
      expect((await resume(1)).resumeContext).not.toContain("THE BRIEF");
    });
  });
});

describe("WorkflowRunnerService — active work (#19)", () => {
  let dir: string;
  let h: Harness;
  let warn: ReturnType<typeof vi.fn>;
  let stageCwd: string;
  let logFile: string;
  const project: Project = { id: "p1", name: "P1", path: "/srv/p1" };
  const phase: WorkflowPhase = { id: "build", type: "agent", agent: "writer" };
  const task = (id: string, over: object = {}) => ({
    id,
    title: `Title ${id}`,
    projectId: "p1",
    status: "dispatched",
    runRef: `${path.basename(dir)}-${id}`,
    ...over,
  });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "wf-active-"));
    h = await makeHarness(dir);
    stageCwd = path.join(dir, WORKFLOW_RUN_ID, "01_build");
    await fs.mkdir(stageCwd, { recursive: true });
    logFile = path.join(dir, "stage.log");
    h.core.start.mockResolvedValue({ runId: STAGE_RUN_ID, logFile });
    const inner = h.service as unknown as {
      log: { warn: unknown };
      workspace: { liveChanges: unknown };
      waitForStage: unknown;
    };
    warn = vi.fn();
    inner.log.warn = warn;
    inner.waitForStage = vi.fn(async () => "done");
    inner.workspace.liveChanges = vi.fn(async ({ worktreePath }: { worktreePath: string }) => ({
      branch: `zibby/${path.basename(worktreePath)}`,
      files: ["shared.ts"],
    }));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
    for (const id of ["other", "done", "foreign", "own", "parent"]) {
      await fs.rm(path.join(resolveWorktreeRoot(), `${path.basename(dir)}-${id}`), {
        recursive: true,
        force: true,
      });
    }
  });

  const start = async (list: () => Promise<unknown[]>): Promise<void> => {
    (h.service as unknown as { tasks: unknown }).tasks = { listActive: vi.fn(list) };
    const run = h.runs.get(WORKFLOW_RUN_ID)!;
    run.taskId = "own";
    run.workspace = {
      path: path.join(resolveWorktreeRoot(), `${path.basename(dir)}-parent`),
      branch: "zibby/own",
      baseRef: "base",
    } as WorkflowRun["workspace"];
    await (
      h.service as unknown as { runStageUnlocked(...a: unknown[]): Promise<unknown> }
    ).runStageUnlocked(run, phase, stageCwd, 1, project);
  };

  it("lists only other live work of the project and warns on overlap", async () => {
    const tasks = [
      task("other", { title: "Other\nwork" }),
      task("done", { outcome: { status: "done" } }),
      task("foreign", { projectId: "p2" }),
      task("own"),
      task("parent"),
    ];
    for (const t of tasks) {
      await fs.mkdir(path.join(resolveWorktreeRoot(), t.runRef), { recursive: true });
    }

    await start(async () => tasks);

    const file = await fs.readFile(path.join(stageCwd, "active-work.md"), "utf8");
    expect(file).toContain("Other work");
    expect(file).toContain("## Overlap warning");
    for (const id of ["done", "foreign", "own", "parent"]) {
      expect(file).not.toContain(`Title ${id}`);
    }
    expect(await fs.readFile(logFile, "utf8")).toContain('⚠ overlap with "Other work": shared.ts');
    expect(warn).toHaveBeenCalledWith("workflow stage overlaps other live work", expect.anything());
  });

  it("a sub-run does not list the task of the run that started it, worktree or not", async () => {
    const run = h.runs.get(WORKFLOW_RUN_ID)!;
    run.parentRunId = "release_parent";
    (h.service as unknown as { tasks: unknown }).tasks = {
      listActive: async () => [task("parent", { runRef: "release_parent" })],
    };
    await (
      h.service as unknown as { runStageUnlocked(...a: unknown[]): Promise<unknown> }
    ).runStageUnlocked(run, phase, stageCwd, 1, project);

    expect(existsSync(path.join(stageCwd, "active-work.md"))).toBe(false);
  });

  it.each(["done", "failed", "interrupted"] as const)(
    "does not list a task whose workflow run is %s, outcome or not",
    async (status) => {
      const dead = task("other");
      await fs.mkdir(path.join(resolveWorktreeRoot(), dead.runRef), { recursive: true });
      const aggregate = { ...h.runs.get(WORKFLOW_RUN_ID)!, workflowRunId: dead.runRef, status };
      if (status === "interrupted") {
        // Only on disk, as after a restart.
        const writer = h.service as unknown as { writeAggregate(r: WorkflowRun): Promise<void> };
        aggregate.cwd = path.join(dir, dead.runRef);
        await fs.mkdir(aggregate.cwd, { recursive: true });
        await writer.writeAggregate(aggregate);
        h.runs.delete(dead.runRef);
      } else h.runs.set(dead.runRef, aggregate);

      await start(async () => [dead]);

      expect(existsSync(path.join(stageCwd, "active-work.md"))).toBe(false);
    },
  );

  it.each([
    ["agent", "done"],
    ["agent", "error"],
    ["agent", "interrupted"],
    ["loop", "done"],
    ["loop", "failed"],
    ["loop", "interrupted"],
  ] as const)("does not list a %s task whose run is %s", async (kind, status) => {
    const probe = vi.fn(() => status);
    h.service.setRunStatusProbe(probe);

    await start(async () => [task("other", { target: { kind, id: "x" } })]);

    expect(probe).toHaveBeenCalledWith(kind, expect.stringContaining("-other"));
    expect(existsSync(path.join(stageCwd, "active-work.md"))).toBe(false);
  });

  it("keeps a live or unknown agent run listed, asking about a task with no target as an agent", async () => {
    const probe = vi.fn((_kind: string, ref: string) =>
      ref.endsWith("-other") ? "running" : null,
    );
    h.service.setRunStatusProbe(probe);

    await start(async () => [task("other"), task("foreign2")]);

    const file = await fs.readFile(path.join(stageCwd, "active-work.md"), "utf8");
    expect(file).toContain("Title other");
    expect(file).toContain("Title foreign2");
    expect(probe).toHaveBeenCalledWith("agent", expect.stringContaining("-other"));
  });

  it("removes a stale overview when nothing else runs", async () => {
    await fs.writeFile(path.join(stageCwd, "active-work.md"), "old", "utf8");

    await start(async () => []);

    expect(existsSync(path.join(stageCwd, "active-work.md"))).toBe(false);
  });

  it("reads the project's live tasks from the index, not the whole task list", async () => {
    const listActive = vi.fn(async () => [task("other")]);
    (h.service as unknown as { tasks: unknown }).tasks = { listActive };

    await (
      h.service as unknown as { runStageUnlocked(...a: unknown[]): Promise<unknown> }
    ).runStageUnlocked(h.runs.get(WORKFLOW_RUN_ID), phase, stageCwd, 1, project);

    expect(listActive).toHaveBeenCalledWith("p1");
    expect(existsSync(path.join(stageCwd, "active-work.md"))).toBe(true);
  });

  it("a failing tasks.listActive leaves the stage running without the file", async () => {
    await start(() => Promise.reject(new Error("boom")));

    expect(h.core.start).toHaveBeenCalled();
    expect(existsSync(path.join(stageCwd, "active-work.md"))).toBe(false);
  });

  it("claude: the task names the overview, grounding is composed without it", async () => {
    process.env.TEST_AGENT_RUNNER_MODE = "claude";
    const buildClaude = vi.fn<(opts: { task: string }) => Promise<unknown>>();
    buildClaude.mockResolvedValue({ command: "claude", args: [] });
    const compose = vi.fn<(opts: { task: string }) => Promise<string>>();
    compose.mockResolvedValue("");
    Object.assign(h.service as unknown as object, {
      claude: withRunEngine({
        buildClaudeCommand: buildClaude,
        resolveEngine: () => ({ engine: "claude" }),
      }),
      grounding: { compose },
    });
    await fs.writeFile(path.join(stageCwd, "active-work.md"), "x\n## Overlap warning\n", "utf8");
    try {
      await (
        h.service as unknown as { buildStageCommand(...a: unknown[]): Promise<unknown> }
      ).buildStageCommand(phase, stageCwd, null);
    } finally {
      process.env.TEST_AGENT_RUNNER_MODE = "demo";
    }

    expect(buildClaude.mock.calls[0]?.[0].task).toContain("POZOR");
    expect(compose.mock.calls[0]?.[0].task).not.toContain("active-work.md");
  });

  it.each<[string, Partial<WorkflowRun>, (() => Promise<unknown>) | undefined, string | undefined]>(
    [
      ["no project anywhere", { taskId: "own" }, async () => ({}), "personal"],
      ["no task", {}, undefined, "personal"],
      ["a project that did not resolve", { unresolvedProject: "gone" }, undefined, undefined],
      ["the task's project", { taskId: "own" }, async () => ({ projectId: "acme" }), undefined],
      ["an unreadable task", { taskId: "own" }, () => Promise.reject(new Error("gone")), undefined],
      ["a parent run that names one", { parentRunId: "parent" }, undefined, undefined],
      ["an unreadable parent run", { parentRunId: "lost" }, undefined, undefined],
    ],
  )("claude: a Personal Office stage with %s", async (_name, fields, get, domain) => {
    const run = Object.assign(h.runs.get(WORKFLOW_RUN_ID)!, fields);
    h.runs.set("parent", { ...run, workflowRunId: "parent", unresolvedProject: "gone" });
    delete h.runs.get("parent")!.parentRunId;
    const build = vi.fn(async () => ({ command: "true", args: [] }));
    const compose = vi.fn<(opts: { domain?: string }) => Promise<string>>();
    compose.mockResolvedValue("");
    Object.assign(h.service as unknown as object, {
      tasks: { list: async () => [], get },
      workflows: {
        get: async () => ({ id: "w", department: "per", phases: [phase, { id: "end" }] }),
      },
      commandMaterializer: { materialize: async () => null },
      claude: withRunEngine({
        buildClaudeCommand: build,
        resolveEngine: () => ({ engine: "claude" }),
      }),
      grounding: { compose },
    });
    process.env.TEST_AGENT_RUNNER_MODE = "claude";
    try {
      await (
        h.service as unknown as { runStageUnlocked(...a: unknown[]): Promise<unknown> }
      ).runStageUnlocked(run, phase, stageCwd, 1, null);
    } finally {
      process.env.TEST_AGENT_RUNNER_MODE = "demo";
    }
    expect(compose).toHaveBeenCalledOnce();
    expect(compose.mock.calls[0]?.[0].domain).toBe(domain);
  });

  it("claude: grounding is personal only for the Personal Office without a project", async () => {
    process.env.TEST_AGENT_RUNNER_MODE = "claude";
    const compose = vi.fn<(opts: { domain?: string }) => Promise<string>>();
    compose.mockResolvedValue("");
    Object.assign(h.service as unknown as object, {
      claude: withRunEngine({
        buildClaudeCommand: vi.fn(async () => ({ command: "claude", args: [] })),
        resolveEngine: () => ({ engine: "claude" }),
      }),
      grounding: { compose },
    });
    const service = h.service as unknown as {
      buildStageCommand(...a: unknown[]): Promise<unknown>;
    };
    const none = undefined;
    try {
      for (const [project, department] of [
        [null, "per"],
        [{ id: "acme", name: "Acme", path: stageCwd }, "per"],
        [null, "dev"],
      ]) {
        await service.buildStageCommand(
          ...[phase, stageCwd, project, null, none, none, none, none, department],
        );
      }
    } finally {
      process.env.TEST_AGENT_RUNNER_MODE = "demo";
    }
    expect(compose.mock.calls.map(([input]) => input.domain)).toEqual(["personal", none, none]);
  });
});
