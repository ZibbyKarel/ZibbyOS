import { describe, expect, it } from "vitest";
import { AgentIdSchema } from "../agents/agent.schema";
import { RunArtifactSchema, RunStatusSchema } from "../common.schema";
import { StageRunStatusSchema } from "./workflow-run.schema";
import { WorkflowIdSchema } from "./workflow.schema";
import { WorkflowRunArtifactSchema } from "./workflows.contract";
import {
  WORKFLOW_COMPLEXITY_ORDER,
  WorkflowComplexitySchema,
  WorkflowRunSchema,
  WorkflowSchema,
  resolvePhaseAdvisor,
  workflowRunsContract,
  workflowsContract,
} from "../index";

const phase = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  agent: "writer",
  consumes: "in.md",
  produces: "out.md",
  model: "sonnet",
  thinking: "medium",
  ...extra,
});

describe("workflowsContract", () => {
  it("exposes CRUD and keeps only the catalog-liveness run list", () => {
    expect(workflowsContract.createWorkflow.path).toBe("/api/workflows");
    expect(workflowsContract.getWorkflow.path).toBe("/api/workflows/:id");
    expect(workflowRunsContract.listWorkflowRuns.path).toBe("/api/workflows/runs");
    // The per-kind run lifecycle routes moved to the unified `taskRuns` contract.
    expect(workflowRunsContract).not.toHaveProperty("startWorkflowRun");
    expect(workflowRunsContract).not.toHaveProperty("listAllWorkflowRuns");
    expect(workflowRunsContract).not.toHaveProperty("getWorkflowRun");
    expect(workflowRunsContract).not.toHaveProperty("resumeWorkflowRun");
    expect(workflowRunsContract).not.toHaveProperty("getStageRunLogs");
    expect(workflowRunsContract).not.toHaveProperty("getWorkflowRunArtifact");
    expect(workflowRunsContract).not.toHaveProperty("deleteWorkflowRun");
  });
});

describe("workflow schema", () => {
  it("accepts a valid linear workflow", () => {
    const result = WorkflowSchema.safeParse({
      id: "release",
      phases: [phase("a"), phase("b")],
      instructions: "ship it",
    });
    expect(result.success).toBe(true);
  });

  it("accepts a tester loop whose targets exist", () => {
    const result = WorkflowSchema.safeParse({
      id: "release",
      phases: [
        phase("build"),
        phase("test", { loop: { to: "build", maxRetries: 2, escalate: true, then: "fail" } }),
      ],
      instructions: "x",
    });
    expect(result.success).toBe(true);
  });

  it("rejects a dangling loop target (superRefine)", () => {
    const result = WorkflowSchema.safeParse({
      id: "release",
      phases: [
        phase("build", { loop: { to: "nope", maxRetries: 1, escalate: false, then: "fail" } }),
      ],
      instructions: "x",
    });
    expect(result.success).toBe(false);
  });

  it("rejects duplicate phase ids", () => {
    const result = WorkflowSchema.safeParse({
      id: "release",
      phases: [phase("dup"), phase("dup")],
      instructions: "x",
    });
    expect(result.success).toBe(false);
  });

  it("requires at least one phase", () => {
    expect(WorkflowSchema.safeParse({ id: "x", phases: [], instructions: "y" }).success).toBe(
      false,
    );
  });

  it("defaults outputs to an empty array (older workflows parse unchanged)", () => {
    const result = WorkflowSchema.safeParse({
      id: "release",
      phases: [phase("a")],
      instructions: "x",
    });
    expect(result.success && result.data.outputs).toEqual([]);
  });

  it("accepts pr + file output sinks drawing from a produced artifact", () => {
    const result = WorkflowSchema.safeParse({
      id: "release",
      phases: [phase("a")],
      outputs: [
        { type: "pr", from: "out.md" },
        { type: "file", from: "out.md", dest: "vault", to: "note-1" },
      ],
      instructions: "x",
    });
    expect(result.success).toBe(true);
  });

  it("accepts a folder sink without any phase producing it; rejects bad from/to", () => {
    const parse = (out: Record<string, string>) =>
      WorkflowSchema.safeParse({
        id: "release",
        phases: [phase("a")],
        outputs: [{ type: "folder", ...out }],
        instructions: "x",
      }).success;
    expect(parse({ from: "book", to: "~/books" })).toBe(true);
    expect(parse({ from: "../x", to: "~/books" })).toBe(false);
    expect(parse({ from: "book", to: "relative/dir" })).toBe(true); // under the generated root
    expect(parse({ from: "book", to: "../escape" })).toBe(false);
  });

  it("rejects an output.from that no phase produces (superRefine)", () => {
    const result = WorkflowSchema.safeParse({
      id: "release",
      phases: [phase("a")],
      outputs: [{ type: "pr", from: "nonexistent.md" }],
      instructions: "x",
    });
    expect(result.success).toBe(false);
  });

  it("rejects a file output missing its dest discriminator", () => {
    const result = WorkflowSchema.safeParse({
      id: "release",
      phases: [phase("a")],
      outputs: [{ type: "file", from: "out.md", to: "x" }],
      instructions: "x",
    });
    expect(result.success).toBe(false);
  });

  it("accepts a qualify review phase with a loop.driftTo to an existing phase (Phase 45)", () => {
    const result = WorkflowSchema.safeParse({
      id: "delivery",
      phases: [
        phase("architekt"),
        phase("koder"),
        phase("review", {
          qualify: true,
          loop: {
            to: "koder",
            driftTo: "architekt",
            maxRetries: 3,
            escalate: true,
            then: "park",
          },
        }),
      ],
      instructions: "x",
    });
    expect(result.success).toBe(true);
  });

  it('accepts a loop with then: "continue"', () => {
    const result = WorkflowSchema.safeParse({
      id: "delivery",
      phases: [
        phase("koder"),
        phase("review", {
          loop: { to: "koder", maxRetries: 2, escalate: false, then: "continue" },
        }),
      ],
      instructions: "x",
    });
    expect(result.success).toBe(true);
  });

  it("rejects qualify on a tool phase (qualify is for agent phases only)", () => {
    const result = WorkflowSchema.safeParse({
      id: "delivery",
      phases: [
        phase("koder"),
        {
          id: "render",
          type: "tool",
          commands: ["true"],
          produces: "r.md",
          qualify: true,
          loop: { to: "koder", maxRetries: 1, escalate: false, then: "fail" },
        },
      ],
      instructions: "x",
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(
        result.error.issues.some((i) => i.message === "qualify is for agent phases only"),
      ).toBe(true);
  });

  it("rejects a qualify phase with no loop", () => {
    const result = WorkflowSchema.safeParse({
      id: "delivery",
      phases: [phase("koder"), phase("review", { qualify: true })],
      instructions: "x",
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues.some((i) => i.message === "a qualify phase requires a loop")).toBe(
        true,
      );
  });

  it("accepts a valid department tag (Phase 81)", () => {
    const result = WorkflowSchema.safeParse({
      id: "delivery",
      phases: [phase("a")],
      instructions: "x",
      department: "dev",
    });
    expect(result.success && result.data.department).toBe("dev");
  });

  it("rejects an unknown department value", () => {
    const result = WorkflowSchema.safeParse({
      id: "delivery",
      phases: [phase("a")],
      instructions: "x",
      department: "Not A Department",
    });
    expect(result.success).toBe(false);
  });

  it("omitting department stays valid (backward compat — existing fixtures unedited)", () => {
    const result = WorkflowSchema.safeParse({
      id: "release",
      phases: [phase("a"), phase("b")],
      instructions: "ship it",
    });
    expect(result.success && result.data.department).toBeUndefined();
  });

  it("rejects a loop.driftTo that names no existing phase", () => {
    const result = WorkflowSchema.safeParse({
      id: "delivery",
      phases: [
        phase("koder"),
        phase("review", {
          qualify: true,
          loop: { to: "koder", driftTo: "ghost", maxRetries: 1, escalate: false, then: "fail" },
        }),
      ],
      instructions: "x",
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues.some((i) => i.message.includes('loop.driftTo "ghost"'))).toBe(
        true,
      );
  });
});

describe("agent phase custom prompt + skill", () => {
  const agentPh = {
    id: "a",
    agent: "writer",
    model: "sonnet",
    thinking: "medium",
    consumes: "in.md",
    produces: "out.md",
  };
  const parse = (ph: Record<string, unknown>) =>
    WorkflowSchema.safeParse({ id: "w", phases: [ph], instructions: "x" });

  it("accepts prompt + skill on an agent phase", () => {
    expect(parse({ ...agentPh, prompt: "Do it well.", skills: ["security-audit"] }).success).toBe(
      true,
    );
  });

  it("rejects prompt on a tool phase", () => {
    const result = parse({ id: "t", type: "tool", commands: ["x"], produces: "r.md", prompt: "p" });
    expect(result.success).toBe(false);
  });

  it("rejects skill on a workflow phase", () => {
    const ph = { id: "s", type: "workflow", workflow: "c", consumes: "i", produces: "o" };
    expect(parse({ ...ph, skills: ["security-audit"] }).success).toBe(false);
  });

  it("accepts reviewPacks on an agent phase and keeps it after the parse", () => {
    const result = parse({ ...agentPh, reviewPacks: true });
    expect(result.success && result.data.phases[0]?.reviewPacks).toBe(true);
  });

  it("rejects reviewPacks on a tool phase", () => {
    const tool = { id: "t", type: "tool", commands: ["x"], produces: "r.md", reviewPacks: true };
    expect(parse(tool).success).toBe(false);
  });
});

describe("workflow phase type `workflow` (sub-run)", () => {
  const sub = (extra: Record<string, unknown> = {}) => ({
    id: "sub",
    type: "workflow",
    workflow: "child",
    consumes: "in.md",
    produces: "out.md",
    ...extra,
  });
  const parse = (ph: Record<string, unknown>, id = "parent") =>
    WorkflowSchema.safeParse({ id, phases: [ph], instructions: "x" });

  it("accepts a valid workflow phase", () => {
    expect(parse(sub()).success).toBe(true);
  });

  it.each(["workflow", "consumes", "produces"])("rejects a workflow phase missing %s", (key) => {
    const ph: Record<string, unknown> = sub();
    delete ph[key];
    expect(parse(ph).success).toBe(false);
  });

  it("rejects an agent on a workflow phase", () => {
    expect(parse(sub({ agent: "writer" })).success).toBe(false);
  });

  it("rejects a workflow phase that runs its own workflow", () => {
    expect(parse(sub({ workflow: "parent" })).success).toBe(false);
  });
});

describe("workflow phase type `parallel` (fan-out)", () => {
  const par = (extra: Record<string, unknown> = {}) => ({
    id: "publish",
    type: "parallel",
    consumes: "in.md",
    produces: "published.md",
    branches: [
      { id: "a", workflow: "wa" },
      { id: "b", workflow: "wb", produces: "b-out.md" },
    ],
    ...extra,
  });
  const parse = (...phases: Record<string, unknown>[]) =>
    WorkflowSchema.safeParse({ id: "parent", phases, instructions: "x" });

  it("accepts a valid parallel phase", () => {
    expect(parse(par()).success).toBe(true);
  });

  it.each(["consumes", "produces", "branches"])("rejects a parallel phase missing %s", (key) => {
    const ph: Record<string, unknown> = par();
    delete ph[key];
    expect(parse(ph).success).toBe(false);
  });

  it("rejects a single branch", () => {
    expect(parse(par({ branches: [{ id: "a", workflow: "wa" }] })).success).toBe(false);
  });

  it("rejects duplicate branch ids", () => {
    const branches = [
      { id: "a", workflow: "wa" },
      { id: "a", workflow: "wb" },
    ];
    expect(parse(par({ branches })).success).toBe(false);
  });

  it("rejects duplicate or phase-colliding branch produces", () => {
    const dup = [
      { id: "a", workflow: "wa", produces: "x.md" },
      { id: "b", workflow: "wb", produces: "x.md" },
    ];
    expect(parse(par({ branches: dup })).success).toBe(false);
    const defaultCollision = [
      { id: "a", workflow: "wa", produces: "b.md" },
      { id: "b", workflow: "wb" },
    ];
    expect(parse(par({ branches: defaultCollision })).success).toBe(false);
    const phaseCollision = [
      { id: "a", workflow: "wa", produces: "published.md" },
      { id: "b", workflow: "wb" },
    ];
    expect(parse(par({ branches: phaseCollision })).success).toBe(false);
  });

  describe("inline branches", () => {
    const agentB = {
      id: "a",
      type: "agent",
      agent: "reviewer",
      model: "haiku",
      thinking: "low",
      skills: ["s1"],
      prompt: "p",
    };
    const toolB = { id: "t", type: "tool", commands: ["echo hi > t.md"] };
    const wfB = { id: "w", workflow: "wa" };
    const issues = (branches: Record<string, unknown>[]) => {
      const r = parse(par({ branches }));
      return r.success ? [] : r.error.issues;
    };

    it("rejects an inline branch whose synthetic workflow id would exceed 128 characters", () => {
      const longId = "w".repeat(120);
      const r = WorkflowSchema.safeParse({
        id: longId,
        instructions: "x",
        phases: [par({ branches: [wfB, agentB] })],
      });
      expect(r.success).toBe(false);
      if (r.success) return;
      const issue = r.error.issues.find((i) => i.message.includes("too long for an inline branch"));
      expect(issue?.path).toEqual(["phases", 0, "branches", 1, "type"]);
      expect(issue?.message).toContain(`${longId}.branch-0-1`);
      // a workflow branch never gets a synthetic id
      expect(
        WorkflowSchema.safeParse({
          id: longId,
          instructions: "x",
          phases: [par()],
        }).success,
      ).toBe(true);
    });

    it("accepts an inline agent branch and a tool branch; legacy has no type key", () => {
      const r = parse(par({ branches: [agentB, toolB, wfB] }));
      expect(r.success).toBe(true);
      if (!r.success) return;
      const bs = (r.data.phases[0] as { branches: Record<string, unknown>[] }).branches;
      expect(bs[0]?.type).toBe("agent");
      expect("type" in (bs[2] ?? {})).toBe(false);
    });

    it.each(["agent", "model", "thinking"])("rejects an agent branch missing %s", (key) => {
      const b: Record<string, unknown> = { ...agentB };
      delete b[key];
      const found = issues([b, wfB]).find((x) => x.message === `an agent branch requires "${key}"`);
      expect(found?.path).toEqual(["phases", 0, "branches", 0, key]);
    });

    it.each([
      ["workflow", "wa"],
      ["commands", ["ls"]],
    ])("rejects %s on an agent branch", (key, value) => {
      const found = issues([{ ...agentB, [key]: value }, wfB]).find(
        (x) => x.message === `an agent branch must not set "${key}"`,
      );
      expect(found?.path).toEqual(["phases", 0, "branches", 0, key]);
    });

    it("rejects a tool branch without commands", () => {
      const found = issues([{ id: "t", type: "tool" }, wfB]).find(
        (x) => x.message === 'a tool branch requires "commands"',
      );
      expect(found?.path).toEqual(["phases", 0, "branches", 0, "commands"]);
    });

    it.each([
      ["agent", "reviewer"],
      ["model", "haiku"],
      ["thinking", "low"],
      ["prompt", "p"],
      ["skills", ["s1"]],
      ["workflow", "wa"],
    ])("rejects %s on a tool branch", (key, value) => {
      expect(
        issues([{ ...toolB, [key]: value }, wfB]).some(
          (x) => x.message === `a tool branch must not set "${key}"`,
        ),
      ).toBe(true);
    });

    it("rejects a workflow branch without workflow", () => {
      expect(
        issues([{ id: "w" }, agentB]).some(
          (x) => x.message === 'a workflow branch requires "workflow"',
        ),
      ).toBe(true);
    });

    it.each([
      ["agent", "reviewer"],
      ["commands", ["ls"]],
    ])("rejects %s on a workflow branch", (key, value) => {
      expect(
        issues([{ ...wfB, [key]: value }, toolB]).some(
          (x) => x.message === `a workflow branch must not set "${key}"`,
        ),
      ).toBe(true);
    });

    it("rejects engineModel without engine opencode on an agent branch", () => {
      expect(
        issues([{ ...agentB, engineModel: "x/y" }, wfB]).some(
          (x) => x.message === 'engineModel requires engine: "opencode"',
        ),
      ).toBe(true);
    });

    it("rejects openaiModel combined with engine on an agent branch", () => {
      expect(
        issues([{ ...agentB, engine: "opencode", openaiModel: "gpt-6-luna" }, wfB]).some((x) =>
          x.message.includes("can't be combined with openaiModel"),
        ),
      ).toBe(true);
    });
  });

  it("rejects an unknown key on a branch", () => {
    const branches = [
      { id: "a", workflow: "wa", extra: 1 },
      { id: "b", workflow: "wb" },
    ];
    expect(parse(par({ branches })).success).toBe(false);
  });

  it.each([
    ["agent", "writer"],
    ["model", "opus"],
    ["thinking", "high"],
    ["commands", ["ls"]],
    ["prompt", "p"],
    ["skills", ["s"]],
    ["reviewPacks", true],
    ["engine", "claude"],
    ["engineModel", "x/y"],
    ["openaiModel", "gpt-5"],
    ["include", ["a.md"]],
    ["qualify", true],
    ["workflow", "child"],
    ["action", "act"],
    ["advisor", false],
  ])("rejects %s on a parallel phase", (key, value) => {
    expect(parse(par({ [key]: value })).success).toBe(false);
  });

  it("rejects a loop on a parallel phase", () => {
    const loop = { to: "publish", maxRetries: 1, escalate: false, then: "fail" };
    expect(parse(par({ loop })).success).toBe(false);
  });

  it("rejects a loop in another phase targeting a parallel phase", () => {
    const tool = (loop: Record<string, unknown>) => ({
      id: "t",
      type: "tool",
      commands: ["ls"],
      consumes: "published.md",
      produces: "t.md",
      loop,
    });
    const base = { maxRetries: 1, escalate: false };
    expect(parse(par(), tool({ ...base, to: "publish", then: "fail" })).success).toBe(false);
    expect(parse(par(), tool({ ...base, to: "t", then: "publish" })).success).toBe(false);
    expect(parse(par(), tool({ ...base, to: "t", then: "fail" })).success).toBe(true);
  });

  it("rejects branches on a non-parallel phase", () => {
    const branches = [
      { id: "a", workflow: "wa" },
      { id: "b", workflow: "wb" },
    ];
    const sub = { id: "s", type: "workflow", workflow: "c", consumes: "i.md", produces: "o.md" };
    expect(parse({ ...sub, branches }).success).toBe(false);
  });
});

describe("workflow run schema", () => {
  it("aggregates stage runs with a workflow state", () => {
    const parsed = WorkflowRunSchema.safeParse({
      workflowRunId: "release_1",
      workflowId: "release",
      status: "running",
      currentStage: "build",
      stageRuns: [
        { phaseId: "build", runId: "release_1.build_1_2", attempt: 1, status: "running" },
      ],
      startedAt: new Date().toISOString(),
      cwd: "/tmp/release_1",
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts a stage run carrying a qualify verdict, and a legacy run without one (Phase 45)", () => {
    const base = {
      workflowRunId: "release_1",
      workflowId: "release",
      status: "running" as const,
      currentStage: "review",
      startedAt: new Date().toISOString(),
      cwd: "/tmp/release_1",
    };
    const withVerdict = WorkflowRunSchema.safeParse({
      ...base,
      stageRuns: [
        {
          phaseId: "review",
          runId: "release_1.review_1",
          attempt: 1,
          status: "done",
          verdict: "gap",
        },
      ],
    });
    expect(withVerdict.success).toBe(true);
    const legacy = WorkflowRunSchema.safeParse({
      ...base,
      stageRuns: [{ phaseId: "review", runId: "release_1.review_1", attempt: 1, status: "done" }],
    });
    expect(legacy.success).toBe(true);
  });
});

describe("T11 finding #36 — WorkflowPhaseSchema.commands array cap (50, no per-string max)", () => {
  const tool = (commands: string[]) => ({ id: "v", type: "tool", commands, produces: "out.txt" });
  it("50 commands passes, 51 rejects", () => {
    expect(
      WorkflowSchema.safeParse({
        id: "release",
        phases: [tool(Array(50).fill("x"))],
        instructions: "x",
      }).success,
    ).toBe(true);
    expect(
      WorkflowSchema.safeParse({
        id: "release",
        phases: [tool(Array(51).fill("x"))],
        instructions: "x",
      }).success,
    ).toBe(false);
  });
});

describe("T11 finding #3 — WorkflowIdSchema (naming alias, not branded)", () => {
  it("is the same schema as AgentIdSchema — an alias, not a distinct branded type", () => {
    expect(WorkflowIdSchema).toBe(AgentIdSchema);
  });
});

describe("T11 finding #29 — WorkflowRunArtifactSchema is the shared RunArtifactSchema", () => {
  it("is the shared common.schema export (identity), proving the dedup happened", () => {
    expect(WorkflowRunArtifactSchema).toBe(RunArtifactSchema);
  });
});

describe("T11 finding #28 — StageRunStatusSchema derives from RunStatusSchema.options", () => {
  it("accepts exactly the shared RunStatus values plus the stage-only `skipped`", () => {
    expect(StageRunStatusSchema.options).toEqual([...RunStatusSchema.options, "skipped"]);
  });

  it("rejects a task-run-only status (scheduled/parked/held/queued/pending) that isn't a run status", () => {
    expect(StageRunStatusSchema.safeParse("queued").success).toBe(false);
  });
});

/**
 * NS2 F9 — the ladder. Two exports describe it: the enum (what parses) and
 * `WORKFLOW_COMPLEXITY_ORDER` (the canonical cheapest-first sort key that
 * `TaskClassifierService.workflowCandidates` sorts by). Nothing structurally ties
 * them together, so a rung added to one and not the other would sort by
 * `indexOf(...) === -1` — silently ordering the new rung FIRST, i.e. cheapest.
 * These assertions are that tie.
 */
describe("NS2 F9 — the workflow complexity ladder", () => {
  it("WORKFLOW_COMPLEXITY_ORDER lists exactly the enum's rungs, cheapest first", () => {
    expect(WorkflowComplexitySchema.options).toEqual(["light", "standard", "deep"]);
    // Same members…
    expect([...WORKFLOW_COMPLEXITY_ORDER].sort()).toEqual(
      [...WorkflowComplexitySchema.options].sort(),
    );
    // …and every rung is actually indexable (no -1 from a drifted name).
    for (const rung of WorkflowComplexitySchema.options) {
      expect(WORKFLOW_COMPLEXITY_ORDER.indexOf(rung)).toBeGreaterThanOrEqual(0);
    }
    // The ORDER is the ladder: cheapest → deepest, not alphabetical.
    expect(WORKFLOW_COMPLEXITY_ORDER).toEqual(["light", "standard", "deep"]);
  });

  it("defaults a workflow with no stated rung to the middle one, so pre-F9 files parse", () => {
    const parsed = WorkflowSchema.parse({
      id: "release",
      phases: [phase("a")],
      instructions: "ship it",
    });
    expect(parsed.complexity).toBe("standard");
  });

  it("carries a stated rung through unchanged, and rejects one off the ladder", () => {
    for (const complexity of WorkflowComplexitySchema.options) {
      const parsed = WorkflowSchema.parse({
        id: "release",
        phases: [phase("a")],
        instructions: "ship it",
        complexity,
      });
      expect(parsed.complexity).toBe(complexity);
    }
    expect(
      WorkflowSchema.safeParse({
        id: "release",
        phases: [phase("a")],
        instructions: "ship it",
        complexity: "gigantic",
      }).success,
    ).toBe(false);
  });
});

describe("removed verify phase (D-024)", () => {
  it("rejects a legacy type: verify phase", () => {
    const result = WorkflowSchema.safeParse({
      id: "delivery",
      phases: [phase("koder"), { id: "verify", type: "verify" }],
      instructions: "x",
    });
    expect(result.success).toBe(false);
  });

  it("an old run.json still carrying verifyEvidence/verifyCommands/prBlockedReason parses (keys stripped)", () => {
    const parsed = WorkflowRunSchema.safeParse({
      workflowRunId: "release_1",
      workflowId: "release",
      status: "done",
      currentStage: null,
      stageRuns: [],
      startedAt: new Date().toISOString(),
      cwd: "/tmp/release_1",
      verifyEvidence: { phaseId: "verify", exitCode: 0 },
      verifyCommands: ["pnpm test"],
      prBlockedReason: "no verify evidence",
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty("verifyEvidence");
    expect(parsed.data).not.toHaveProperty("prBlockedReason");
  });
});

describe("workflow requires (TODO 13 — web-only precondition)", () => {
  const wf = (extra: Record<string, unknown> = {}) => ({
    id: "web-qa",
    phases: [phase("a")],
    instructions: "x",
    ...extra,
  });

  it("is optional — absent stays absent (every existing workflow parses unchanged)", () => {
    const parsed = WorkflowSchema.parse(wf());
    expect(parsed.requires).toBeUndefined();
  });

  it('accepts requires: ["web"]', () => {
    expect(WorkflowSchema.parse(wf({ requires: ["web"] })).requires).toEqual(["web"]);
  });

  it("rejects an unknown requirement (closed vocabulary)", () => {
    expect(WorkflowSchema.safeParse(wf({ requires: ["mobile"] })).success).toBe(false);
  });
});

describe("WorkflowRun.failedReason (TODO 13)", () => {
  it("carries the recorded reason of a refused run", () => {
    const parsed = WorkflowRunSchema.parse({
      workflowRunId: "web-qa_1",
      workflowId: "web-qa",
      status: "failed",
      currentStage: null,
      stageRuns: [],
      startedAt: new Date().toISOString(),
      cwd: "/runs/web-qa_1",
      failedReason: "requires a web project, but the run has no project",
    });
    expect(parsed.failedReason).toContain("web project");
  });
});

describe("phase advisor (todo-9)", () => {
  const delivery = (extra: Record<string, unknown> = {}, koder: Record<string, unknown> = {}) => ({
    id: "delivery",
    phases: [phase("architekt"), phase("koder", koder), phase("review")],
    instructions: "x",
    ...extra,
  });

  it("parses a workflow default and a phase override", () => {
    const parsed = WorkflowSchema.parse(
      delivery(
        { advisor: { model: "opus", thinking: "high", maxCalls: 3 } },
        { advisor: { model: "sonnet", from: "architekt" } },
      ),
    );
    expect(parsed.advisor).toEqual({ model: "opus", thinking: "high", maxCalls: 3 });
    expect(parsed.phases[1]?.advisor).toEqual({ model: "sonnet", from: "architekt" });
  });

  it("accepts advisor: false on a phase", () => {
    expect(WorkflowSchema.safeParse(delivery({}, { advisor: false })).success).toBe(true);
  });

  it("rejects a from that is not a phase id", () => {
    expect(WorkflowSchema.safeParse(delivery({}, { advisor: { from: "nope" } })).success).toBe(
      false,
    );
    expect(WorkflowSchema.safeParse(delivery({ advisor: { from: "nope" } })).success).toBe(false);
  });

  it("rejects an advisor on a tool phase and unknown keys", () => {
    const tool = { id: "t", type: "tool", commands: ["true"], produces: "o.md" };
    expect(
      WorkflowSchema.safeParse({
        id: "w",
        phases: [{ ...tool, advisor: { model: "opus" } }],
        instructions: "x",
      }).success,
    ).toBe(false);
    expect(WorkflowSchema.safeParse(delivery({ advisor: { modle: "opus" } })).success).toBe(false);
  });

  it("resolves to null when neither level configures it", () => {
    expect(resolvePhaseAdvisor(WorkflowSchema.parse(delivery()), "koder")).toBeNull();
  });

  it("uses the workflow default, filled with defaults", () => {
    const wf = WorkflowSchema.parse(delivery({ advisor: { maxCalls: 5 } }));
    expect(resolvePhaseAdvisor(wf, "koder")).toEqual({
      model: "opus",
      thinking: "high",
      maxCalls: 5,
    });
  });

  it("lets the phase override field by field", () => {
    const wf = WorkflowSchema.parse(
      delivery(
        { advisor: { model: "opus", thinking: "high", maxCalls: 2 } },
        { advisor: { thinking: "medium", from: "architekt" } },
      ),
    );
    expect(resolvePhaseAdvisor(wf, "koder")).toEqual({
      model: "opus",
      thinking: "medium",
      maxCalls: 2,
      from: "architekt",
    });
  });

  it("turns off with advisor: false and for an unknown phase", () => {
    const wf = WorkflowSchema.parse(delivery({ advisor: { model: "opus" } }, { advisor: false }));
    expect(resolvePhaseAdvisor(wf, "koder")).toBeNull();
    expect(resolvePhaseAdvisor(wf, "ghost")).toBeNull();
    expect(resolvePhaseAdvisor(wf, "review")).not.toBeNull();
  });
});

describe("per-step engine + model", () => {
  const wf = (phases: unknown[]) =>
    WorkflowSchema.safeParse({ id: "w", instructions: "x", phases });
  const msgs = (r: ReturnType<typeof wf>) =>
    r.success ? [] : r.error.issues.map((i) => i.message);

  it("accepts engine / engineModel on an agent phase", () => {
    expect(
      wf([phase("a", { engine: "opencode", engineModel: "opencode/big-pickle" })]).success,
    ).toBe(true);
    expect(wf([phase("a", { engine: "claude" })]).success).toBe(true);
    expect(wf([phase("a", { model: "fable" })]).success).toBe(true);
  });

  it("rejects engineModel without engine: opencode", () => {
    expect(msgs(wf([phase("a", { engineModel: "x/y" })]))).toContain(
      'engineModel requires engine: "opencode"',
    );
    expect(wf([phase("a", { engine: "claude", engineModel: "x/y" })]).success).toBe(false);
  });

  it("rejects engine next to openaiModel", () => {
    expect(msgs(wf([phase("a", { engine: "opencode", openaiModel: "gpt-6-luna" })]))).toContain(
      "engine / engineModel can't be combined with openaiModel",
    );
  });

  it("rejects engine on tool and workflow phases", () => {
    const tool = {
      id: "t",
      type: "tool",
      commands: ["true"],
      produces: "o.md",
      engine: "opencode",
    };
    expect(msgs(wf([tool]))).toContain('a tool phase must not set "engine"');
    const sub = {
      id: "s",
      type: "workflow",
      workflow: "other",
      consumes: "i.md",
      produces: "o.md",
      engine: "claude",
    };
    expect(msgs(wf([sub]))).toContain('a workflow phase must not set "engine"');
  });
});

describe("phase `when`", () => {
  const base = {
    id: "w",
    instructions: "x",
    phases: [] as unknown[],
  };
  const ph = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    type: "agent",
    agent: "a",
    model: "sonnet",
    thinking: "low",
    consumes: "in.md",
    produces: `${id}.md`,
    ...extra,
  });
  const parse = (phases: unknown[]) => WorkflowSchema.safeParse({ ...base, phases });
  const messages = (phases: unknown[]) => {
    const r = parse(phases);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  it("accepts a valid condition and round-trips it", () => {
    const r = parse([ph("a"), ph("b", { when: { phase: "a", match: "^x$", negate: true } })]);
    expect(r.success && r.data.phases[1]?.when).toEqual({
      phase: "a",
      match: "^x$",
      negate: true,
    });
  });

  it("rejects a non-earlier or unknown phase", () => {
    expect(messages([ph("a", { when: { phase: "b" } }), ph("b")])).toContain(
      'when.phase "b" must be an earlier phase',
    );
    expect(messages([ph("a"), ph("b", { when: { phase: "zzz" } })])).toContain(
      'when.phase "zzz" must be an earlier phase',
    );
  });

  it("rejects a referenced phase without produces", () => {
    const tool = { id: "t", type: "tool", commands: ["true"], produces: undefined };
    expect(messages([{ ...tool, consumes: "in.md" }, ph("b", { when: { phase: "t" } })])).toEqual(
      expect.arrayContaining([expect.stringContaining('has no "produces"')]),
    );
  });

  it("rejects a bad regex, match+verdict, and exists:false with match", () => {
    expect(messages([ph("a"), ph("b", { when: { phase: "a", match: "(" } })])).toContain(
      "when.match is not a valid regular expression",
    );
    expect(
      messages([ph("a"), ph("b", { when: { phase: "a", match: "x", verdict: "pass" } })]),
    ).toContain("when.match and when.verdict are mutually exclusive");
    expect(
      messages([ph("a"), ph("b", { when: { phase: "a", match: "x", exists: false } })]),
    ).toContain("when.match / when.verdict need exists !== false");
  });
});

describe("workflow phase type `system` (in-process action)", () => {
  const sys = (extra: Record<string, unknown> = {}) => ({
    id: "deliver",
    type: "system",
    action: "pr-address-comments.deliver",
    produces: "report.md",
    ...extra,
  });
  const parse = (ph: Record<string, unknown>) =>
    WorkflowSchema.safeParse({ id: "w", phases: [ph], instructions: "x" });
  const msgs = (ph: Record<string, unknown>) => {
    const r = parse(ph);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  it("accepts an action with and without produces", () => {
    expect(parse(sys()).success).toBe(true);
    expect(parse({ id: "d", type: "system", action: "x.y" }).success).toBe(true);
  });

  it("requires an action", () => {
    expect(msgs({ id: "d", type: "system" })).toContain('a system phase requires "action"');
  });

  it("forbids agent-shaped fields", () => {
    expect(msgs(sys({ agent: "writer" }))).toContain('a system phase must not set "agent"');
    expect(msgs(sys({ prompt: "p" }))).toContain('a system phase must not set "prompt"');
    expect(msgs(sys({ commands: ["x"] }))).toContain('a system phase must not set "commands"');
  });

  it("rejects action on a non-system phase", () => {
    const ph = { id: "t", type: "tool", commands: ["x"], produces: "r.md", action: "a" };
    expect(msgs(ph)).toContain("action is for system phases only");
  });
});
