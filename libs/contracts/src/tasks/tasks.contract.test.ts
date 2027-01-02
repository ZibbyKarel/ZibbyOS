import { describe, expect, it } from "vitest";
import {
  AttachmentSchema,
  ClassificationTraceSchema,
  CreateTaskInputSchema,
  ProposedLoopSchema,
  ResolvedPathSchema,
  ScheduledTaskSchema,
  ScheduledTaskStatusSchema,
  TaskOutputSchema,
  TaskRoutingSchema,
  TaskRunChangesSchema,
  TaskTargetSchema,
  priorityRank,
  taskRunsContract,
  tasksContract,
} from "../index";

describe("tasksContract", () => {
  it("exposes a POST /api/tasks/classify route returning 200 and 422", () => {
    expect(tasksContract.classifyTask.method).toBe("POST");
    expect(tasksContract.classifyTask.path).toBe("/api/tasks/classify");
    expect(tasksContract.classifyTask.responses).toHaveProperty("200");
    expect(tasksContract.classifyTask.responses).toHaveProperty("422");
  });
});

describe("TaskRoutingSchema", () => {
  const valid = {
    target: { kind: "agent", id: "curator", name: "Kurátor", glyph: "film", category: "Média" },
    confidence: 0.71,
    reason: "Matched: média, knihovna",
    matchedTerms: ["média", "knihovna"],
    candidates: [{ kind: "agent", id: "curator", name: "Kurátor" }],
  };

  it("accepts a well-formed routing verdict", () => {
    expect(TaskRoutingSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects a confidence above 1", () => {
    expect(TaskRoutingSchema.safeParse({ ...valid, confidence: 1.4 }).success).toBe(false);
  });

  it("rejects a missing target", () => {
    const { confidence, reason, matchedTerms, candidates } = valid;
    expect(
      TaskRoutingSchema.safeParse({ confidence, reason, matchedTerms, candidates }).success,
    ).toBe(false);
  });

  it("rejects an empty candidate list", () => {
    expect(TaskRoutingSchema.safeParse({ ...valid, candidates: [] }).success).toBe(false);
  });

  it("accepts the orchestrator fallback target (no id, synthetic display)", () => {
    const routing = {
      ...valid,
      target: { kind: "orchestrator", name: "Orchestrator", glyph: "compass" },
    };
    expect(TaskRoutingSchema.safeParse(routing).success).toBe(true);
  });

  it("rejects an agent target without an id", () => {
    const routing = { ...valid, target: { kind: "agent", name: "Kurátor" } };
    expect(TaskRoutingSchema.safeParse(routing).success).toBe(false);
  });

  // ── Phase 11: mode / proposedLoop / paths (additive, back-compatible) ──────
  it("applies defaults to an old-shaped response (single / null / [])", () => {
    const parsed = TaskRoutingSchema.safeParse(valid);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.mode).toBe("single");
    expect(parsed.data.proposedLoop).toBeNull();
    expect(parsed.data.paths).toEqual([]);
    expect(parsed.data.toolGrants).toEqual([]);
  });

  // ── Phase 105: toolGrants (additive default, back-compatible) ──────────────
  it("defaults toolGrants to [] when absent", () => {
    const parsed = TaskRoutingSchema.safeParse(valid);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.toolGrants).toEqual([]);
  });

  it("round-trips a provided toolGrants array", () => {
    const parsed = TaskRoutingSchema.safeParse({ ...valid, toolGrants: ["recall_memory"] });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.toolGrants).toEqual(["recall_memory"]);
  });

  it("round-trips a loop verdict carrying a synthesized proposedLoop + resolved paths", () => {
    const loop = {
      ...valid,
      mode: "loop" as const,
      proposedLoop: {
        objective: "fix the failing test until it's green",
        maker: { kind: "workflow", id: "delivery" },
        verifier: { kind: "claude", agent: "code-reviewer" },
        maxIterations: 6,
        instructions: "fix the failing test until it's green",
      },
      paths: [
        { path: "~/Projects/alpha", project: { id: "alpha", name: "Alpha" } },
        { path: "/tmp/scratch", project: null },
      ],
    };
    const parsed = TaskRoutingSchema.safeParse(loop);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.mode).toBe("loop");
    expect(parsed.data.proposedLoop?.maker).toEqual({ kind: "workflow", id: "delivery" });
    expect(parsed.data.paths[0]?.project?.name).toBe("Alpha");
    expect(parsed.data.paths[1]?.project).toBeNull();
  });
});

describe("ProposedLoopSchema (Phase 11)", () => {
  const valid = {
    objective: "keep going until tests pass",
    maker: { kind: "agent" as const, id: "coder" },
    verifier: { kind: "claude" as const, agent: "code-reviewer" },
    maxIterations: 6,
    instructions: "keep going until tests pass",
  };

  it("validates a synthesized loop proposal", () => {
    expect(ProposedLoopSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects a non-positive maxIterations", () => {
    expect(ProposedLoopSchema.safeParse({ ...valid, maxIterations: 0 }).success).toBe(false);
  });

  it("rejects an empty objective", () => {
    expect(ProposedLoopSchema.safeParse({ ...valid, objective: "" }).success).toBe(false);
  });
});

describe("ResolvedPathSchema (Phase 11)", () => {
  it("round-trips a path scoped to a project", () => {
    const parsed = ResolvedPathSchema.safeParse({
      path: "~/Projects/alpha/src",
      project: { id: "alpha", name: "Alpha" },
    });
    expect(parsed.success).toBe(true);
  });

  it("round-trips an unscoped (null-project) path", () => {
    const parsed = ResolvedPathSchema.safeParse({ path: "/tmp/x", project: null });
    expect(parsed.success).toBe(true);
  });
});

describe("CreateTaskInputSchema (Phase 11 explicit target)", () => {
  it("accepts an optional loop target (scheduled-loop dispatch)", () => {
    const parsed = CreateTaskInputSchema.safeParse({
      text: "loop it",
      target: { kind: "loop", id: "my-loop", name: "My Loop" },
    });
    expect(parsed.success).toBe(true);
  });

  it("Phase 91: accepts a department target with a valid closed-enum id", () => {
    const parsed = CreateTaskInputSchema.safeParse({
      text: "dispatch to the department",
      target: { kind: "department", id: "com", name: "Comms" },
    });
    expect(parsed.success).toBe(true);
  });

  it("Phase 91: rejects a department target whose id isn't in the closed registry", () => {
    const parsed = CreateTaskInputSchema.safeParse({
      text: "dispatch to the department",
      target: { kind: "department", id: "Not A Department", name: "??" },
    });
    expect(parsed.success).toBe(false);
  });

  it("stays valid with no target (the default path)", () => {
    expect(CreateTaskInputSchema.safeParse({ text: "just do it" }).success).toBe(true);
  });

  it("accepts an optional toolGrants (operator's confirmed set)", () => {
    const parsed = CreateTaskInputSchema.safeParse({
      text: "do it with memory recall",
      toolGrants: ["recall_memory"],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.toolGrants).toEqual(["recall_memory"]);
    }
  });

  it("validates without toolGrants (back-compatible)", () => {
    expect(CreateTaskInputSchema.safeParse({ text: "just do it" }).success).toBe(true);
  });

  it("accepts each chosen output (pr / file / void)", () => {
    expect(CreateTaskInputSchema.safeParse({ text: "x", output: { type: "pr" } }).success).toBe(
      true,
    );
    expect(
      CreateTaskInputSchema.safeParse({
        text: "x",
        output: { type: "file", dest: "vault", to: "notes/x.md" },
      }).success,
    ).toBe(true);
    expect(CreateTaskInputSchema.safeParse({ text: "x", output: { type: "void" } }).success).toBe(
      true,
    );
  });

  it("rejects a file output missing its dest/to", () => {
    expect(CreateTaskInputSchema.safeParse({ text: "x", output: { type: "file" } }).success).toBe(
      false,
    );
  });
});

describe("Task 8 — teamId carried beside target, never inside it", () => {
  it("carries an optional teamId on CreateTaskInput", () => {
    const parsed = CreateTaskInputSchema.safeParse({
      text: "co víme o partner portálu?",
      teamId: "devrel",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.teamId).toBe("devrel");
  });

  it("stays valid with no teamId (back-compatible)", () => {
    expect(CreateTaskInputSchema.safeParse({ text: "just do it" }).success).toBe(true);
  });

  it("rejects a teamId that isn't a valid filename-safe id — proves it's TeamIdSchema, not a bare string", () => {
    const parsed = CreateTaskInputSchema.safeParse({ text: "x", teamId: "not/a/valid/id" });
    expect(parsed.success).toBe(false);
  });

  it("does not add a team variant to TaskTarget — a team is scope, not a routing destination", () => {
    expect(TaskTargetSchema.safeParse({ kind: "team", id: "devrel" }).success).toBe(false);
  });

  it("accepts a well-formed but non-existent teamId at the schema level — a dangling reference resolves to 'no team' at runtime (KbScopeService), never a parse-time error", () => {
    const parsed = CreateTaskInputSchema.safeParse({ text: "x", teamId: "no-such-team" });
    expect(parsed.success).toBe(true);
  });
});

describe("TaskOutputSchema", () => {
  it("rejects an unknown output type", () => {
    expect(TaskOutputSchema.safeParse({ type: "email" }).success).toBe(false);
  });

  it("rejects a file dest outside project/vault", () => {
    expect(TaskOutputSchema.safeParse({ type: "file", dest: "s3", to: "x.md" }).success).toBe(
      false,
    );
  });
});

describe("ScheduledTask budget statuses (Phase 8)", () => {
  it("includes held + queued in the lifecycle enum", () => {
    expect(ScheduledTaskStatusSchema.options).toContain("held");
    expect(ScheduledTaskStatusSchema.options).toContain("queued");
  });

  const base = {
    id: "task_1",
    title: "",
    text: "fix the bug",
    paths: [],
    scheduledAt: 1_700_000_000_000,
    status: "queued" as const,
    createdAt: new Date().toISOString(),
  };

  it("accepts a queued task attributed to a project", () => {
    expect(ScheduledTaskSchema.safeParse({ ...base, projectId: "alpha" }).success).toBe(true);
  });

  it("accepts a held task carrying its approval + reason", () => {
    expect(
      ScheduledTaskSchema.safeParse({
        ...base,
        status: "held",
        projectId: "alpha",
        heldReason: "project-daily cap reached",
        approvalId: "task_1_ab",
      }).success,
    ).toBe(true);
  });

  it("includes awaiting-output and round-trips a task parked at the PR gate", () => {
    expect(ScheduledTaskStatusSchema.options).toContain("awaiting-output");
    const parsed = ScheduledTaskSchema.safeParse({
      ...base,
      status: "awaiting-output",
      runRef: "run_1",
      target: { kind: "agent", id: "writer", name: "Writer" },
      output: { type: "pr" },
      pendingOutput: {
        branch: "zibby/run-1-writer",
        repoPath: "/repo",
        approvalId: "task_1_ab",
        title: "Ship it",
        body: "the body",
      },
    });
    expect(parsed.success).toBe(true);
  });
});

describe("ClassificationTraceSchema (F2c)", () => {
  const base = {
    id: "task_1",
    title: "",
    text: "fix the bug",
    paths: [],
    scheduledAt: 1_700_000_000_000,
    status: "dispatched" as const,
    createdAt: new Date().toISOString(),
  };

  it("is omissible on ScheduledTask — an old-shaped record still parses", () => {
    expect(ScheduledTaskSchema.safeParse(base).success).toBe(true);
  });

  it("parses on ScheduledTask when stage-1 delegated to a department", () => {
    const parsed = ScheduledTaskSchema.safeParse({
      ...base,
      target: { kind: "workflow", id: "delivery", name: "Delivery" },
      classification: {
        stage1: { kind: "department", id: "dev", name: "Dev" },
        confidence: 0.8,
        reason: "matches dev's mandate",
        matchedTerms: ["ship"],
        department: "dev",
      },
    });
    expect(parsed.success).toBe(true);
  });

  it("parses on ScheduledTask when stage-1 already named a concrete unit (no department)", () => {
    const parsed = ScheduledTaskSchema.safeParse({
      ...base,
      target: { kind: "agent", id: "writer", name: "Writer" },
      classification: {
        stage1: { kind: "agent", id: "writer", name: "Writer" },
        confidence: 0.9,
        reason: "matched",
        matchedTerms: [],
      },
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects an out-of-range confidence", () => {
    expect(
      ClassificationTraceSchema.safeParse({
        stage1: { kind: "agent", id: "writer", name: "Writer" },
        confidence: 1.5,
        reason: "matched",
        matchedTerms: [],
      }).success,
    ).toBe(false);
  });
});

describe("AttachmentSchema (Task attachments — Phase 1)", () => {
  it("round-trips an attachment", () => {
    const parsed = AttachmentSchema.safeParse({
      name: "spec.pdf",
      size: 1234,
      mediaType: "application/pdf",
    });
    expect(parsed.success).toBe(true);
  });

  it("defaults task attachments to [] and accepts attachmentSetId", () => {
    const task = ScheduledTaskSchema.parse({
      id: "t1",
      text: "do it",
      scheduledAt: 1,
      status: "scheduled",
      createdAt: "2026-07-03T00:00:00.000Z",
      attachmentSetId: "set_1",
    });
    expect(task.attachments).toEqual([]);
    expect(task.attachmentSetId).toBe("set_1");
  });

  it("accepts attachmentSetId on create input", () => {
    const input = CreateTaskInputSchema.parse({ text: "x", attachmentSetId: "set_1" });
    expect(input.attachmentSetId).toBe("set_1");
  });
});

describe("ZB-04a — parentTaskId / chain / source / department stamps", () => {
  const base = {
    id: "task_1",
    title: "",
    text: "fix the bug",
    paths: [],
    scheduledAt: 1_700_000_000_000,
    status: "dispatched" as const,
    createdAt: new Date().toISOString(),
  };

  it("round-trips the task fields; a retired `chain` stamp on disk is ignored", () => {
    const parsed = ScheduledTaskSchema.safeParse({
      ...base,
      parentTaskId: "task_0",
      chain: { id: "rnd-to-rel", step: 1 },
      chainEndedAt: base.createdAt,
      source: "chain",
      department: "dev",
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.parentTaskId).toBe("task_0");
    expect(parsed.data).not.toHaveProperty("chain");
    expect(parsed.data).not.toHaveProperty("chainEndedAt");
    expect(parsed.data.source).toBe("chain");
    expect(parsed.data.department).toBe("dev");
  });

  it("round-trips (and legacy tasks still parse) without any of the new fields", () => {
    const parsed = ScheduledTaskSchema.safeParse(base);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.parentTaskId).toBeUndefined();
    expect(parsed.data.source).toBeUndefined();
    expect(parsed.data.department).toBeUndefined();
  });

  it("rejects an unknown source value", () => {
    expect(ScheduledTaskSchema.safeParse({ ...base, source: "webhook" }).success).toBe(false);
  });

  it("rejects an unknown department id", () => {
    expect(ScheduledTaskSchema.safeParse({ ...base, department: "Not A Department" }).success).toBe(
      false,
    );
  });

  it("CreateTaskInput can no longer create a chain target or a chain/handoff-sourced task", () => {
    expect(
      CreateTaskInputSchema.safeParse({
        text: "handle the next hop",
        target: { kind: "chain", id: "rnd-to-rel", name: "R&D → Release" },
      }).success,
    ).toBe(false);
    expect(CreateTaskInputSchema.safeParse({ text: "x", source: "handoff" }).success).toBe(false);
  });

  it("a client may claim only operator/department; every server-side source is refused on the wire", () => {
    for (const source of ["operator", "department"]) {
      expect(CreateTaskInputSchema.safeParse({ text: "x", source }).success).toBe(true);
    }
    for (const source of [
      "automation",
      "channel",
      "goal",
      "inbox",
      "monitor",
      "project-ci",
      "project-health",
      "roadmap",
      "chat",
    ]) {
      expect(CreateTaskInputSchema.safeParse({ text: "x", source }).success).toBe(false);
    }
  });

  it("stores every server-side source", () => {
    for (const source of ["inbox", "monitor", "project-ci", "project-health", "roadmap", "chat"]) {
      expect(ScheduledTaskSchema.safeParse({ ...base, source }).success).toBe(true);
    }
  });

  it("a stored legacy task with a chain target still parses (target reads as absent)", () => {
    const parsed = ScheduledTaskSchema.safeParse({
      ...base,
      source: "handoff",
      target: { kind: "chain", id: "rnd-to-rel", name: "R&D → Release" },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.target).toBeUndefined();
  });

  it("CreateTaskInput stays valid with none of the new fields (back-compatible)", () => {
    expect(CreateTaskInputSchema.safeParse({ text: "just do it" }).success).toBe(true);
  });
});

describe("createTask contract — D-019 chain-target rejection", () => {
  it("declares a 400 response alongside 201/422/503", () => {
    expect(tasksContract.createTask.responses).toHaveProperty("400");
    expect(tasksContract.createTask.responses).toHaveProperty("201");
    expect(tasksContract.createTask.responses).toHaveProperty("422");
    expect(tasksContract.createTask.responses).toHaveProperty("503");
  });
});

describe("ScheduledTask.prFixCi", () => {
  const base = {
    id: "task_1",
    title: "",
    text: "fix ci",
    paths: [],
    scheduledAt: 1_700_000_000_000,
    status: "queued" as const,
    createdAt: new Date().toISOString(),
  };
  const fix = {
    repo: "acme/app",
    number: 7,
    url: "https://github.com/acme/app/pull/7",
    head: "feat",
    base: "main",
    headSha: "abc",
    state: "awaiting-approval",
  };
  it("accepts a 40-hex fixedSha and rejects a short one", () => {
    const ok = { ...base, prFixCi: { ...fix, ownPr: true, fixedSha: "a".repeat(40) } };
    expect(ScheduledTaskSchema.safeParse(ok).success).toBe(true);
    const bad = { ...base, prFixCi: { ...fix, fixedSha: "abc" } };
    expect(ScheduledTaskSchema.safeParse(bad).success).toBe(false);
  });
});

describe("taskRuns.getTaskRunChanges", () => {
  it("is GET /tasks/runs/:runId/changes (under the /api prefix)", () => {
    expect(taskRunsContract.getTaskRunChanges.method).toBe("GET");
    expect(taskRunsContract.getTaskRunChanges.path).toBe("/api/tasks/runs/:runId/changes");
  });

  it("TaskRunChangesSchema requires diff and truncated", () => {
    expect(TaskRunChangesSchema.parse({ diff: "", truncated: false })).toEqual({
      diff: "",
      truncated: false,
    });
    expect(() => TaskRunChangesSchema.parse({ diff: "" })).toThrow();
  });
});

describe("task priority", () => {
  const base = {
    id: "t1",
    text: "x",
    status: "queued",
    scheduledAt: 1,
    createdAt: "2027-01-01T00:00:00.000Z",
  };

  it("is carried on a scheduled task and rejects an unknown tier", () => {
    expect(ScheduledTaskSchema.parse({ ...base, priority: "high" }).priority).toBe("high");
    expect(ScheduledTaskSchema.safeParse({ ...base, priority: "urgent" }).success).toBe(false);
    expect(CreateTaskInputSchema.parse({ text: "x", priority: "low" }).priority).toBe("low");
  });

  it("ranks an absent priority as normal", () => {
    expect([priorityRank("high"), priorityRank(undefined), priorityRank("low")]).toEqual([0, 1, 2]);
  });
});

describe("reworkOfTaskId", () => {
  it("parses a server-stamped reworkOfTaskId and never accepts it as input", () => {
    const task = {
      id: "task_1",
      title: "",
      text: "x",
      status: "queued",
      scheduledAt: 1,
      createdAt: "2027-01-01T00:00:00.000Z",
      reworkOfTaskId: "task_0",
    };
    expect(ScheduledTaskSchema.parse(task).reworkOfTaskId).toBe("task_0");
    expect("reworkOfTaskId" in CreateTaskInputSchema.shape).toBe(false);
  });
});

describe("projectTodo", () => {
  const ref = { projectId: "p", number: 3 };

  it("accepts only {projectId, number} on create and a text on the stored task", () => {
    const input = { text: "x" };
    expect(CreateTaskInputSchema.parse({ ...input, projectTodo: ref }).projectTodo).toEqual(ref);
    for (const bad of [
      { ...ref, text: "y" },
      { ...ref, number: 0 },
    ]) {
      expect(CreateTaskInputSchema.safeParse({ ...input, projectTodo: bad }).success).toBe(false);
    }
    const stored = ScheduledTaskSchema.shape.projectTodo.parse({ ...ref, text: "fix x" });
    expect(stored?.text).toBe("fix x");
  });
});

describe("fromRunRef", () => {
  it("accepts a run id and refuses anything that could leave the runs folder", () => {
    const parse = (fromRunRef: string) =>
      CreateTaskInputSchema.safeParse({ text: "x", fromRunRef }).success;
    expect(parse("release_100")).toBe(true);
    for (const bad of ["", "..", "../x", "a/b", ".hidden", "a".repeat(201)]) {
      expect(parse(bad)).toBe(false);
    }
  });
});
