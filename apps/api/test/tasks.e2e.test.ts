import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { LoopRunnerService } from "../src/loops/loop-runner.service";
import { WorkflowRunnerService } from "../src/workflows/workflow-runner.service";
import { isAlive } from "../src/runner/runner-core";
import { TaskSchedulerService } from "../src/tasks/task-scheduler.service";
import { adoptStore } from "../src/shared/data-root.fixture";

const CLASSIFY = "/api/tasks/classify";
const CREATE = "/api/tasks";
const SCHEDULED = "/api/tasks/scheduled";

/** Token-free stand-in for the real `claude` CLI (see fixtures/fake-claude.mjs). */
const FAKE_CLAUDE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures/fake-claude.mjs",
);

/**
 * Under the test runner the `claude -p` router self-disables (same guard as the
 * usage fetcher), so every request deterministically exercises the keyword-scorer
 * fallback — no live LLM, no quota burn.
 */
describe("Tasks API (e2e)", () => {
  let app: INestApplication;
  let agentsDir: string;
  let workflowsDir: string;
  let runsDir: string;
  let tasksDir: string;
  let projectsDir: string;

  beforeAll(async () => {
    agentsDir = await fs.mkdtemp(path.join(os.tmpdir(), "tasks-agents-e2e-"));
    workflowsDir = await fs.mkdtemp(path.join(os.tmpdir(), "tasks-workflows-e2e-"));
    runsDir = await fs.mkdtemp(path.join(os.tmpdir(), "tasks-runs-e2e-"));
    tasksDir = await fs.mkdtemp(path.join(os.tmpdir(), "tasks-scheduled-e2e-"));
    projectsDir = await fs.mkdtemp(path.join(os.tmpdir(), "tasks-projects-e2e-"));
    agentsDir = adoptStore("AGENTS_DIR", agentsDir);
    workflowsDir = adoptStore("WORKFLOWS_DIR", workflowsDir);
    runsDir = adoptStore("AGENT_RUNS_DIR", runsDir);
    tasksDir = adoptStore("TASKS_DIR", tasksDir);
    projectsDir = adoptStore("PROJECTS_DIR", projectsDir);
    // A dispatch spawns a run; use the stub instead of the real claude CLI.
    process.env.CLAUDE_BIN = FAKE_CLAUDE;
    process.env.FAKE_CLAUDE_STEPS = "2";
    process.env.FAKE_CLAUDE_DELAY_MS = "30";

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    for (const dir of [agentsDir, workflowsDir, tasksDir, projectsDir]) {
      for (const entry of await fs.readdir(dir)) {
        await fs.rm(path.join(dir, entry), {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 50,
        });
      }
    }
  });

  afterAll(async () => {
    await app.close();
    for (const dir of [agentsDir, workflowsDir, runsDir, tasksDir, projectsDir]) {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
    for (const k of ["CLAUDE_BIN", "FAKE_CLAUDE_STEPS", "FAKE_CLAUDE_DELAY_MS"]) {
      delete process.env[k];
    }
  });

  /**
   * Poll the scheduled-tasks record until the background dispatch lands it in the
   * expected status (POST /api/tasks returns `pending` immediately; classify +
   * spawn happen off the response path).
   */
  const untilTaskStatus = (
    id: string,
    status: string,
  ): Promise<{
    id: string;
    status: string;
    runRef?: string;
    error?: string;
    target?: { kind: string; id?: string };
  }> =>
    until(async () => {
      const list = await request(app.getHttpServer()).get(SCHEDULED).expect(200);
      const found = list.body.find((t: { id: string }) => t.id === id);
      return found?.status === status ? found : null;
    });

  /**
   * A task text that overlaps KNOWLEDGE's Czech mandate ("Správa paměti — vault,
   * grounding, noční destilace a poličky znalostí.") on `poličky` + `znalostí`.
   * NS2 F9 made stage 1 department-only and a stage-1 candidate's search blob is
   * its department's MANDATE, so a task that must reach a concrete unit has to
   * overlap a mandate first. Knowledge owns exactly one unit here (`curator`), so
   * stage 2 resolves without a second round-trip.
   */
  const CURATOR_TASK_TEXT = "Srovnej a popiš poličky znalostí v mé knihovně";

  const seedCatalog = async () => {
    await request(app.getHttpServer())
      .post("/api/agents")
      .send({
        id: "curator",
        name: "Kurátor",
        category: "Média",
        description: "Třídí a popisuje média v knihovně",
        instructions: "Spravuj média.",
        // Knowledge (memory/vault/knowledge shelves) rather than dev, so this file
        // exercises the two-hop dispatch with a department that owns ONE unit.
        departments: ["knw"],
      });
    await request(app.getHttpServer())
      .post("/api/agents")
      .send({
        id: "coder",
        name: "Kodér",
        category: "Vývoj",
        description: "Implementuje funkce podle zadání",
        instructions: "Piš kód.",
        departments: ["dev"],
      });
    await request(app.getHttpServer())
      .post("/api/workflows")
      .send({
        id: "build-feature",
        name: "Build Feature",
        desc: "Spec, implementace, testy a docs",
        phases: [
          {
            id: "spec",
            agent: "coder",
            consumes: "task",
            produces: "design",
            model: "sonnet",
            thinking: "medium",
          },
        ],
        instructions: "Postav feature.",
        // NS2 F9: `POST /api/workflows` 422s without an owner (an unowned
        // workflow would be structurally unroutable).
        department: "dev",
      })
      .expect(201);
  };

  // Pre-F9 this asserted `target.id === "curator"` straight off classify. Stage 1
  // now answers only "whose domain is this?", so the same intent — a matching
  // task routes with real confidence and a usable candidate list — is asserted at
  // the department level, and the concrete unit is checked on the dispatch path
  // (the `createTask` test below, which runs the scoped stage-2 hop).
  it("routes a matching task to its owning DEPARTMENT with confidence and candidates", async () => {
    await seedCatalog();
    const res = await request(app.getHttpServer()).post(CLASSIFY).send({ text: CURATOR_TASK_TEXT });

    expect(res.status).toBe(200);
    expect(res.body.target).toMatchObject({ kind: "department", id: "knw" });
    expect(res.body.matchedTerms.length).toBeGreaterThan(0);
    expect(res.body.confidence).toBeGreaterThan(0.4);
    // NS2 F9's invariant, over HTTP: the offered catalog is department-only, so a
    // manual override from this verdict cannot skip the department layer either.
    // Both seated departments are offered (dev via coder/build-feature, knowledge
    // via curator); nothing else owns anything.
    expect(
      res.body.candidates.map((c: { kind: string; id?: string }) => `${c.kind}:${c.id}`),
    ).toEqual(["dev", "knw"].map((id) => `department:${id}`));
  });

  it("routes to the orchestrator (low confidence) when nothing matches", async () => {
    await seedCatalog();
    const res = await request(app.getHttpServer()).post(CLASSIFY).send({ text: "qqq zzz xyzzy" });

    expect(res.status).toBe(200);
    expect(res.body.target.kind).toBe("orchestrator");
    expect(res.body.target.id).toBeUndefined();
    expect(res.body.target.name).toBeTruthy();
    expect(res.body.confidence).toBeLessThan(0.4);
    // The two seated departments are still offered for a manual override — and
    // since NS2 F9 that is the WHOLE catalog (see the test above).
    expect(res.body.candidates).toHaveLength(2);
    expect(res.body.candidates.every((c: { kind: string }) => c.kind === "department")).toBe(true);
  });

  it("returns 422 when the catalog is empty", async () => {
    const res = await request(app.getHttpServer()).post(CLASSIFY).send({ text: "do something" });

    expect(res.status).toBe(422);
  });

  it("rejects an empty task body (contract validation)", async () => {
    const res = await request(app.getHttpServer()).post(CLASSIFY).send({ text: "" });
    expect(res.status).toBe(400);
  });

  it("createTask with an engine or model override needs the operator token (401)", async () => {
    for (const override of [{ engine: "opencode" }, { engineModel: "some/model" }]) {
      await request(app.getHttpServer())
        .post(CREATE)
        .send({ text: CURATOR_TASK_TEXT, ...override })
        .expect(401);
    }
  });

  it("createTask with no scheduledAt returns a pending task and dispatches it in the background", async () => {
    await seedCatalog();
    const res = await request(app.getHttpServer())
      .post(CREATE)
      .send({ title: "Vault sync", text: CURATOR_TASK_TEXT });

    // The interactive path returns at once with a `pending` task (the dialog
    // redirects to it); classify + spawn happen off the response path.
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe("pending");
    expect(res.body.task.status).toBe("pending");

    // The full NS2 F9 journey: stage 1 names knowledge, then
    // `TaskSchedulerService.resolveDepartmentTarget` resolves it to knowledge's own
    // owned unit — so the stored task target is the CONCRETE agent, never a
    // department, exactly as it was before F9 split the decision in two.
    const task = await untilTaskStatus(res.body.task.id, "dispatched");
    expect(task.target?.id).toBe("curator");
    expect(typeof task.runRef).toBe("string");

    // The dispatched agent run exists and carries the title through.
    const run = await request(app.getHttpServer()).get(`/api/tasks/runs/${task.runRef}`);
    expect(run.status).toBe(200);
    expect(run.body.title).toBe("Vault sync");
  });

  it("createTask with an unmatched task dispatches a run via the orchestrator", async () => {
    await seedCatalog();
    const res = await request(app.getHttpServer())
      .post(CREATE)
      .send({ title: "Mystery", text: "qqq zzz xyzzy" });

    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe("pending");
    const task = await untilTaskStatus(res.body.task.id, "dispatched");
    expect(task.target?.kind).toBe("orchestrator");
    expect(typeof task.runRef).toBe("string");

    // The orchestrator run is a normal agent-feed run under the reserved owner id.
    const run = await request(app.getHttpServer()).get(`/api/tasks/runs/${task.runRef}`);
    expect(run.status).toBe(200);
    expect(run.body.owner).toBe("orchestrator");
    expect(run.body.title).toBe("Mystery");
  });

  it("createTask with a future scheduledAt parks the task instead of dispatching", async () => {
    await seedCatalog();
    const scheduledAt = Date.now() + 60 * 60 * 1000;
    const res = await request(app.getHttpServer())
      .post(CREATE)
      .send({ text: "Srovnej a popiš média v mé knihovně", scheduledAt });

    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe("scheduled");
    expect(res.body.task.status).toBe("scheduled");
    expect(res.body.task.scheduledAt).toBe(scheduledAt);

    // It shows up in the queue, and a future task is NOT fired by a tick yet.
    const list = await request(app.getHttpServer()).get(SCHEDULED).expect(200);
    expect(list.body.map((t: { id: string }) => t.id)).toContain(res.body.task.id);

    const scheduler = app.get(TaskSchedulerService);
    const firedEarly = await scheduler.tick(new Date(scheduledAt - 60_000));
    expect(firedEarly).not.toContain(res.body.task.id);
  });

  it("a client cannot claim a server-side source (400); an unstamped create is the operator's", async () => {
    await seedCatalog();
    const scheduledAt = Date.now() + 60 * 60 * 1000;
    for (const source of ["automation", "goal", "inbox", "chat"]) {
      await request(app.getHttpServer())
        .post(CREATE)
        .send({ text: "x", scheduledAt, source })
        .expect(400);
    }
    const plain = await request(app.getHttpServer())
      .post(CREATE)
      .send({ text: "plain", scheduledAt })
      .expect(201);
    expect(plain.body.task.source).toBe("operator");
  });

  it("the scheduler tick fires a due task, dispatching its run", async () => {
    await seedCatalog();
    const scheduledAt = Date.now() + 60 * 60 * 1000;
    const created = await request(app.getHttpServer())
      .post(CREATE)
      .send({ text: "Srovnej a popiš média v mé knihovně", scheduledAt })
      .expect(201);
    const id = created.body.task.id;

    const scheduler = app.get(TaskSchedulerService);
    const fired = await scheduler.tick(new Date(scheduledAt + 1000));
    expect(fired).toContain(id);

    // The task is now marked dispatched with a real run reference.
    const list = await request(app.getHttpServer()).get(SCHEDULED).expect(200);
    const task = list.body.find((t: { id: string }) => t.id === id);
    expect(task.status).toBe("dispatched");
    expect(typeof task.runRef).toBe("string");
    await request(app.getHttpServer()).get(`/api/tasks/runs/${task.runRef}`).expect(200);
  });

  it("cancelling a scheduled task stops it from ever firing", async () => {
    await seedCatalog();
    const scheduledAt = Date.now() + 60 * 60 * 1000;
    const created = await request(app.getHttpServer())
      .post(CREATE)
      .send({ text: "Srovnej a popiš média v mé knihovně", scheduledAt })
      .expect(201);
    const id = created.body.task.id;

    const cancelled = await request(app.getHttpServer()).delete(`${SCHEDULED}/${id}`).expect(200);
    expect(cancelled.body.status).toBe("cancelled");

    const scheduler = app.get(TaskSchedulerService);
    const fired = await scheduler.tick(new Date(scheduledAt + 1000));
    expect(fired).not.toContain(id);
  });

  it("404s on cancelling an unknown scheduled task", async () => {
    await request(app.getHttpServer()).delete(`${SCHEDULED}/ghost`).expect(404);
  });

  it("createTask with an empty catalog flips the pending task to failed (never silent)", async () => {
    // The background path can't 422 on the response; the failure lands on the task
    // record with its reason, so the feed shows WHY nothing ran (Law 5).
    const res = await request(app.getHttpServer()).post(CREATE).send({ text: "do something now" });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe("pending");
    const task = await untilTaskStatus(res.body.task.id, "failed");
    expect(task.error).toContain("No agents or workflows");
  });

  it("an immediate task is persisted, its run carries the taskId, and the outcome lands as done", async () => {
    await seedCatalog();
    const res = await request(app.getHttpServer())
      .post(CREATE)
      .send({ title: "Outcome check", text: "Srovnej a popiš média v mé knihovně" })
      .expect(201);
    expect(res.body.outcome).toBe("pending");
    const dispatched = await untilTaskStatus(res.body.task.id, "dispatched");
    expect(typeof dispatched.runRef).toBe("string");

    // The run was born linked to the task record.
    const run = await request(app.getHttpServer())
      .get(`/api/tasks/runs/${dispatched.runRef}`)
      .expect(200);
    expect(run.body.taskId).toBe(res.body.task.id);

    // Once the run finishes, the outcome is written back onto the task record.
    const task = await until(async () => {
      const list = await request(app.getHttpServer()).get(SCHEDULED).expect(200);
      const found = list.body.find((t: { id: string }) => t.id === res.body.task.id);
      return found?.outcome ? found : null;
    });
    expect(task.outcome.status).toBe("done");
    expect(typeof task.outcome.summary).toBe("string");
    expect(task.outcome.summary.length).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(task.outcome.finishedAt))).toBe(false);
  });

  it("a failing run writes outcome error onto its task", async () => {
    await seedCatalog();
    // The fixture exits non-zero right after starting → the run lands `error`.
    process.env.FAKE_CLAUDE_FAIL = "1";
    try {
      const res = await request(app.getHttpServer())
        .post(CREATE)
        .send({ title: "Doomed", text: "Srovnej a popiš média v mé knihovně" })
        .expect(201);

      const task = await until(async () => {
        const list = await request(app.getHttpServer()).get(SCHEDULED).expect(200);
        const found = list.body.find((t: { id: string }) => t.id === res.body.task.id);
        return found?.outcome ? found : null;
      });
      expect(task.outcome.status).toBe("error");
      // The excerpt is the first line of the engine-written summary.md (docs/api/tasks.md#outcome):
      // the failure header, ahead of the fixture's last log line.
      expect(task.outcome.summary).toBe("Failed: the run ended with an error.");
    } finally {
      delete process.env.FAKE_CLAUDE_FAIL;
    }
  });

  // ── Phase 11 ────────────────────────────────────────────────────────────
  describe("Phase 11 — loop synthesis + path scoping", () => {
    it("classifies a loop-cued task to mode:loop with a claude verifier proposal", async () => {
      await seedCatalog();
      const res = await request(app.getHttpServer())
        .post(CLASSIFY)
        .send({ text: "implementuj feature a opakuj, dokud testy neprojdou" });

      expect(res.status).toBe(200);
      expect(res.body.mode).toBe("loop");
      expect(res.body.proposedLoop).toBeTruthy();
      expect(res.body.proposedLoop.verifier).toEqual({
        kind: "claude",
        agent: "reviewer",
        skills: ["code-reviewer"],
      });
      expect(["agent", "workflow"]).toContain(res.body.proposedLoop.maker.kind);
      // The target stays the maker — never a synthesized loop target (Decision 1).
      expect(res.body.target.kind).not.toBe("loop");
    });

    it("classify writes no loop files (side-effect-free preview)", async () => {
      await seedCatalog();
      const loopsBefore = await request(app.getHttpServer()).get("/api/loops").expect(200);
      await request(app.getHttpServer())
        .post(CLASSIFY)
        .send({ text: "fix the build and keep retrying until it passes" })
        .expect(200);
      const loopsAfter = await request(app.getHttpServer()).get("/api/loops").expect(200);
      expect(loopsAfter.body.length).toBe(loopsBefore.body.length);
    });

    it("resolves a granted folder's path to its project on a later classify", async () => {
      await seedCatalog();
      const folder = await fs.mkdtemp(path.join(os.tmpdir(), "granted-"));

      // Before the grant the path is unattributed.
      const before = await request(app.getHttpServer())
        .post(CLASSIFY)
        .send({ text: `tweak something`, paths: [`${folder}/src/x.ts`] })
        .expect(200);
      expect(before.body.paths[0].project).toBeNull();

      // The operator grants access (createProject) → the path now resolves.
      await request(app.getHttpServer())
        .post("/api/projects")
        .send({ id: "granted", name: "Granted", path: folder })
        .expect(201);
      const after = await request(app.getHttpServer())
        .post(CLASSIFY)
        .send({ text: `tweak something`, paths: [`${folder}/src/x.ts`] })
        .expect(200);
      expect(after.body.paths[0].project).toEqual({ id: "granted", name: "Granted" });

      await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    it("dispatches a task against a non-git granted folder without a worktree error", async () => {
      await seedCatalog();
      const folder = await fs.mkdtemp(path.join(os.tmpdir(), "granted-nongit-"));
      await request(app.getHttpServer())
        .post("/api/projects")
        .send({ id: "nongit", name: "NonGit", path: folder })
        .expect(201);

      // A task whose path lands in the (non-git) granted folder must still run.
      const res = await request(app.getHttpServer())
        .post(CREATE)
        .send({ text: "Implementuj funkce podle zadání", paths: [`${folder}/feature.ts`] });

      expect(res.status).toBe(201);
      expect(res.body.outcome).toBe("pending");
      const task = await untilTaskStatus(res.body.task.id, "dispatched");
      expect(typeof task.runRef).toBe("string");
      const run = await request(app.getHttpServer()).get(`/api/tasks/runs/${task.runRef}`);
      expect(run.status).toBe(200);
      // The run is attributed to the granted project (no WorkspaceSetupError thrown),
      // displayed by its human name — not the raw registry id.
      expect(run.body.project).toBe("NonGit");

      await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });
  });

  // ── Phase 24 Part D ─────────────────────────────────────────────────────
  describe("Phase 24 Part D — assign a run's project", () => {
    it("assigns a project-less run into a project, then clears it back to none", async () => {
      await seedCatalog();
      await request(app.getHttpServer())
        .post("/api/projects")
        .send({ id: "acme", name: "Acme", path: "/tmp/acme-project-e2e" })
        .expect(201);

      const created = await request(app.getHttpServer())
        .post(CREATE)
        .send({ title: "Unattributed", text: "Srovnej a popiš média v mé knihovně" })
        .expect(201);
      const dispatched = await untilTaskStatus(created.body.task.id, "dispatched");
      const runId = dispatched.runRef as string;

      const before = await request(app.getHttpServer()).get(`/api/tasks/runs/${runId}`).expect(200);
      expect(before.body.projectId).toBeUndefined();

      const assigned = await request(app.getHttpServer())
        .patch(`/api/tasks/runs/${runId}/project`)
        .send({ projectId: "acme" })
        .expect(200);
      expect(assigned.body.projectId).toBe("acme");
      // The display label re-resolves to the assigned project's name too.
      expect(assigned.body.project).toBe("Acme");

      // GET reflects the assignment independently of the PATCH response.
      const after = await request(app.getHttpServer()).get(`/api/tasks/runs/${runId}`).expect(200);
      expect(after.body.projectId).toBe("acme");

      const cleared = await request(app.getHttpServer())
        .patch(`/api/tasks/runs/${runId}/project`)
        .send({ projectId: null })
        .expect(200);
      expect(cleared.body.projectId).toBeUndefined();
    });

    it("404s assigning a project to an unknown run", async () => {
      await request(app.getHttpServer())
        .patch("/api/tasks/runs/ghost/project")
        .send({ projectId: "acme" })
        .expect(404);
    });
  });

  // ── Phase 43 — stop a running task (agent/workflow/loop) ───────────────────
  describe("Phase 43 — stop a running task", () => {
    // The committed `apps/api/.env` defaults `TEST_AGENT_DEMO_STEPS=25` /
    // `TEST_AGENT_DEMO_DELAY_MS=1000` (a human-watchable demo pace, ~25s) — a workflow
    // stage's demo child (apps/api/src/workflows/demo-stage.mjs) reads these, NOT
    // `FAKE_CLAUDE_*` (that governs the agent runner's `claude` stand-in, used by
    // a loop's agent maker below). Fast values here so "runs to done" tests don't
    // wait out the real demo pace; restored after every test in the block.
    afterEach(() => {
      process.env.TEST_AGENT_DEMO_STEPS = "2";
      process.env.TEST_AGENT_DEMO_DELAY_MS = "30";
      process.env.FAKE_CLAUDE_STEPS = "2";
      process.env.FAKE_CLAUDE_DELAY_MS = "30";
    });

    it("stops a running workflow run: it lands interrupted and its stage process is reaped", async () => {
      await seedCatalog();
      // Slow enough that the stage is still mid-flight when we call stop.
      process.env.TEST_AGENT_DEMO_STEPS = "20";
      process.env.TEST_AGENT_DEMO_DELAY_MS = "150";

      const workflows = app.get(WorkflowRunnerService);
      const start = await workflows.start("build-feature", undefined, "");
      expect(start.status).toBe("running");

      // Wait for the stage child to actually spawn before stopping it.
      await until(async () => {
        const rec = workflows.get(start.workflowRunId);
        return rec.currentStageRunId ? rec : null;
      });
      const stageRunId = workflows.get(start.workflowRunId).currentStageRunId as string;

      await request(app.getHttpServer())
        .post(`/api/tasks/runs/${start.workflowRunId}/stop`)
        .expect(200);

      // The kill's exit reconciles asynchronously through the driver's own await.
      const stopped = await until(async () => {
        const res = await request(app.getHttpServer()).get(
          `/api/tasks/runs/${start.workflowRunId}`,
        );
        return res.body.status === "interrupted" ? res.body : null;
      });
      expect(stopped.status).toBe("interrupted");
      expect(stopped.stageRuns.at(-1)?.status).toBe("interrupted");

      // The stage's process group is gone — the kill was real, not just a status flip.
      // `RunnerCore` runIds end `<startedMs>_<pid>`; the pid is the trailing segment.
      const pid = Number(stageRunId.split("_").pop());
      expect(isAlive(pid)).toBe(false);

      // A second stop on an already-interrupted run has nothing left to kill.
      await request(app.getHttpServer())
        .post(`/api/tasks/runs/${start.workflowRunId}/stop`)
        .expect(409);
    });

    it("409s stopping a workflow run that isn't currently running", async () => {
      await seedCatalog();
      const workflows = app.get(WorkflowRunnerService);
      const start = await workflows.start("build-feature", undefined, "");
      const done = await until(async () => {
        const rec = workflows.get(start.workflowRunId);
        return rec.status !== "running" ? rec : null;
      });
      expect(done.status).toBe("done");

      await request(app.getHttpServer())
        .post(`/api/tasks/runs/${start.workflowRunId}/stop`)
        .expect(409);
    });

    it("stops a running loop run: it lands interrupted without dispatching a further iteration", async () => {
      await seedCatalog();
      await request(app.getHttpServer())
        .post("/api/loops")
        .send({
          id: "stop-loop",
          objective: "Ship the thing",
          maker: { kind: "agent", id: "coder" },
          verifier: { kind: "claude", agent: "coder" },
          maxIterations: 3,
          instructions: "Iterate until satisfied.",
        })
        .expect(201);

      // The loop's agent maker spawns through the agent runner (always `CLAUDE_BIN`
      // — the fake claude fixture), so it's `FAKE_CLAUDE_*`, not `AGENT_DEMO_*`.
      process.env.FAKE_CLAUDE_STEPS = "8";
      process.env.FAKE_CLAUDE_DELAY_MS = "300";

      const loops = app.get(LoopRunnerService);
      const start = await loops.start("stop-loop", "do it", "", [], "Stop loop test");
      expect(start.status).toBe("running");

      await until(async () => {
        const rec = loops.get(start.loopRunId);
        return rec.iterations[0]?.makerRunRef ? rec : null;
      });

      await request(app.getHttpServer())
        .post(`/api/tasks/runs/${start.loopRunId}/stop`)
        .expect(200);

      const stopped = await until(async () => {
        const res = await request(app.getHttpServer()).get(`/api/tasks/runs/${start.loopRunId}`);
        return res.body.status === "interrupted" ? res.body : null;
      });
      expect(stopped.status).toBe("interrupted");
      // Only the one (killed) iteration was recorded — no further re-dispatch.
      expect(stopped.iterations).toHaveLength(1);
    });
  });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const result = await fn();
    if (result) return result;
    if (Date.now() - start > timeoutMs) throw new Error("until: timed out");
    await sleep(40);
  }
}
