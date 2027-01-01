import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { withOperator } from "./operator-token";
import { adoptStore, storePath } from "../src/shared/data-root.fixture";

const FAKE_CLAUDE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures/fake-claude.mjs",
);

const ENV_KEYS = ["CLAUDE_BIN", "FAKE_CLAUDE_STEPS", "FAKE_CLAUDE_DELAY_MS"] as const;

/**
 * Phase 8.1 budgets & caps, end to end: a project with `dailyRuns: 1` lets the first
 * matching task dispatch (the ledger gains a line) and HOLDS the second behind a
 * `spend-past-cap` approval of kind `task`. Approving it dispatches the overage;
 * rejecting cancels. GET /api/budget reflects used/cap/held throughout. Token-free —
 * runs spawn the fake-claude stub.
 */
describe("Budget API (e2e)", () => {
  let app: INestApplication;
  const dirs: Record<string, string> = {};

  const server = () => app.getHttpServer();

  const poll = async <T>(fn: () => Promise<T>, pred: (v: T) => boolean, tries = 50): Promise<T> => {
    for (let i = 0; i < tries; i++) {
      const v = await fn();
      if (pred(v)) return v;
      await new Promise((r) => setTimeout(r, 40));
    }
    return fn();
  };

  const scheduled = async (id: string) => {
    const res = await request(server()).get("/api/tasks/scheduled");
    return (res.body as Array<{ id: string }>).find((t) => t.id === id) as
      | { id: string; status: string; approvalId?: string; projectId?: string; heldReason?: string }
      | undefined;
  };

  beforeAll(async () => {
    for (const key of [
      "agents",
      "workflows",
      "runs",
      "tasks",
      "projects",
      "approvals",
      "ledger",
      "activity",
    ]) {
      dirs[key] = await fs.mkdtemp(path.join(os.tmpdir(), `budget-${key}-`));
    }
    dirs.agents = adoptStore("AGENTS_DIR", dirs.agents);
    dirs.workflows = adoptStore("WORKFLOWS_DIR", dirs.workflows);
    dirs.runs = adoptStore("AGENT_RUNS_DIR", dirs.runs);
    dirs.tasks = adoptStore("TASKS_DIR", dirs.tasks);
    dirs.projects = adoptStore("PROJECTS_DIR", dirs.projects);
    dirs.approvals = adoptStore("APPROVALS_DIR", dirs.approvals);
    dirs.ledger = adoptStore("BUDGET_LEDGER_DIR", dirs.ledger);
    adoptStore("BUDGET_CONFIG_FILE", path.join(dirs.ledger!, "budget.json"));
    dirs.activity = adoptStore("ACTIVITY_DIR", dirs.activity);
    process.env.CLAUDE_BIN = FAKE_CLAUDE;
    process.env.FAKE_CLAUDE_STEPS = "2";
    process.env.FAKE_CLAUDE_DELAY_MS = "20";

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    // Seed an agent (non-empty catalog) and a budgeted engagement.
    await request(server())
      .post("/api/agents")
      .send({
        id: "coder",
        name: "Coder",
        category: "Dev",
        description: "Implements fixes",
        instructions: "Write code.",
        departments: ["dev"],
      });
    await request(server())
      .post("/api/projects")
      .send({
        id: "alpha",
        name: "Alpha",
        path: dirs.projects,
        budget: { dailyRuns: 1 },
      });
  });

  afterAll(async () => {
    await app.close();
    for (const dir of Object.values(dirs))
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    for (const k of ENV_KEYS) delete process.env[k];
  });

  it("dispatches the first task, holds the second behind a spend-past-cap approval, and accounts for it", async () => {
    // 1. First matching task dispatches (in the background — POST returns `pending`)
    //    and writes a ledger line.
    const first = await request(server())
      .post("/api/tasks")
      .send({ text: "fix the alpha login bug" });
    expect(first.status).toBe(201);
    expect(first.body.outcome).toBe("pending");
    const firstTask = await poll(
      () => scheduled(first.body.task.id as string),
      (t) => t?.status === "dispatched",
    );
    expect(firstTask?.projectId).toBe("alpha");

    let budget = (await request(server()).get("/api/budget")).body;
    const alpha = budget.projects.find((p: { projectId: string }) => p.projectId === "alpha");
    expect(alpha.daily).toEqual({ used: 1, cap: 1 });

    // 2. Second matching task is over the daily cap → held behind an approval
    //    (the hold too happens off the response path).
    const second = await request(server())
      .post("/api/tasks")
      .send({ text: "refactor alpha auth module" });
    expect(second.status).toBe(201);
    const heldTaskId = second.body.task.id as string;
    const heldTask = await poll(
      () => scheduled(heldTaskId),
      (t) => t?.status === "held",
    );
    expect(heldTask?.approvalId).toBeTruthy();

    // The approval is kind "task" / action "spend-past-cap".
    const approvals = (await request(server()).get("/api/approvals?status=pending")).body as Array<{
      id: string;
      kind: string;
      action: string;
      runId: string;
    }>;
    const approval = approvals.find((a) => a.runId === heldTaskId);
    expect(approval).toBeDefined();
    expect(approval!.kind).toBe("task");
    expect(approval!.action).toBe("spend-past-cap");

    // GET /api/budget shows the held count.
    budget = (await request(server()).get("/api/budget")).body;
    expect(budget.projects.find((p: { projectId: string }) => p.projectId === "alpha").held).toBe(
      1,
    );

    // 3. Approving the override dispatches the held task.
    const approve = await withOperator(
      request(server()).post(`/api/approvals/${approval!.id}/approve`),
    );
    expect(approve.status).toBe(200);
    const dispatched = await poll(
      () => scheduled(heldTaskId),
      (t) => t?.status === "dispatched",
    );
    expect(dispatched?.status).toBe("dispatched");
  });

  it("rejecting a held task's approval cancels the task", async () => {
    const res = await request(server())
      .post("/api/tasks")
      .send({ text: "yet another alpha chore" });
    const taskId = res.body.task.id as string;
    const held = await poll(
      () => scheduled(taskId),
      (t) => t?.status === "held",
    );
    expect(held?.status).toBe("held");
    const approvalId = held?.approvalId as string;

    const reject = await withOperator(
      request(server()).post(`/api/approvals/${approvalId}/reject`),
    );
    expect(reject.status).toBe(200);

    const cancelled = await poll(
      () => scheduled(taskId),
      (t) => t?.status === "cancelled",
    );
    expect(cancelled?.status).toBe("cancelled");
  });

  it("releases ONE held task from the Budgets route: token, pause and not-held refusals, cap untouched, logged", async () => {
    const res = await request(server()).post("/api/tasks").send({ text: "another alpha fix" });
    const taskId = res.body.task.id as string;
    const held = await poll(
      () => scheduled(taskId),
      (t) => t?.status === "held",
    );
    expect(held?.status).toBe("held");
    const release = () => request(server()).post(`/api/budget/held/${taskId}/release`);

    // No operator token → 401, the task stays held.
    await release().expect(401);
    expect((await scheduled(taskId))?.status).toBe("held");

    // Paused → refused with a plain sentence, still held.
    await request(server()).put("/api/autopilot").send({ paused: true }).expect(200);
    const paused = await withOperator(release());
    expect(paused.status).toBe(409);
    expect(paused.body.message).toMatch(/paused/);
    expect((await scheduled(taskId))?.status).toBe("held");
    await withOperator(request(server()).put("/api/autopilot")).send({ paused: false }).expect(200);

    // Released: its own approval is approved and it dispatches once past the cap.
    const ok = await withOperator(release());
    expect(ok.status).toBe(200);
    expect(ok.body.taskId).toBe(taskId);
    const approval = (
      await withOperator(request(server()).get(`/api/approvals/${held?.approvalId}`))
    ).body as { status: string };
    expect(approval.status).toBe("approved");
    const dispatched = await poll(
      () => scheduled(taskId),
      (t) => t?.status === "dispatched",
    );
    expect(dispatched?.status).toBe("dispatched");

    // The cap is unchanged (record and readout).
    expect((await request(server()).get("/api/projects/alpha")).body.budget).toEqual({
      dailyRuns: 1,
    });
    const budget = (await request(server()).get("/api/budget")).body;
    expect(
      budget.projects.find((p: { projectId: string }) => p.projectId === "alpha").daily.cap,
    ).toBe(1);

    // Logged as an operator action with the task and the hold it bypassed.
    const entries = await poll(
      async () =>
        (await request(server()).get("/api/activity")).body as Array<{
          kind: string;
          refs?: { taskId?: string; status?: string };
        }>,
      (list) => list.some((e) => e.kind === "task-released"),
    );
    const entry = entries.find((e) => e.kind === "task-released");
    expect(entry?.refs?.taskId).toBe(taskId);
    expect(held?.heldReason).toBeTruthy();
    expect(entry?.refs?.status).toBe(held?.heldReason);

    // Not held any more → refused; unknown task → 404.
    const again = await withOperator(release());
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/not held/);
    await withOperator(request(server()).post("/api/budget/held/nope/release")).expect(404);
  });

  it("raising or removing a project or company cap needs the operator token; lowering/adding stays open", async () => {
    const patchProject = (budget: object) =>
      request(server()).patch("/api/projects/alpha").send({ budget });
    await patchProject({ dailyRuns: 5 }).expect(401);
    await patchProject({}).expect(401);
    await patchProject({ dailyRuns: 1, weeklyRuns: 10 }).expect(200);
    await patchProject({ dailyRuns: 1, weeklyRuns: 8 }).expect(200);
    // Unrelated fields with the same budget stay open.
    await request(server())
      .patch("/api/projects/alpha")
      .send({ desc: "x", budget: { dailyRuns: 1, weeklyRuns: 8 } })
      .expect(200);
    await withOperator(request(server()).patch("/api/projects/alpha"))
      .send({ budget: { dailyRuns: 1 } })
      .expect(200);

    const company = await request(server())
      .post("/api/companies")
      .send({ id: "acme", name: "Acme", budget: { dailyRuns: 4 } });
    expect(company.status).toBe(201);
    const patchCompany = (budget: object) =>
      request(server()).patch("/api/companies/acme").send({ budget });
    await patchCompany({ dailyRuns: 6 }).expect(401);
    await patchCompany({ dailyRuns: 3 }).expect(200);
    await withOperator(request(server()).patch("/api/companies/acme"))
      .send({ budget: { dailyRuns: 6 } })
      .expect(200);

    // A project override above its company's default raises the EFFECTIVE cap → token.
    await request(server())
      .post("/api/projects")
      .send({ id: "beta", name: "Beta", path: dirs.projects, companyId: "acme" })
      .expect(201);
    await request(server())
      .patch("/api/projects/beta")
      .send({ budget: { dailyRuns: 9 } })
      .expect(401);
    await request(server())
      .patch("/api/projects/beta")
      .send({ budget: { dailyRuns: 2 } })
      .expect(200);
  });

  it("exposes the global ceiling config via GET/PUT /api/budget/config", async () => {
    const put = await request(server()).put("/api/budget/config").send({ pauseAtRollingPct: 90 });
    expect(put.status).toBe(200);
    expect(put.body.pauseAtRollingPct).toBe(90);
    const get = await request(server()).get("/api/budget/config");
    expect(get.body.pauseAtRollingPct).toBe(90);
  });

  it("raising or removing a threshold needs the operator token; lowering/adding stays open", async () => {
    const put = (body: object) => request(server()).put("/api/budget/config").send(body);
    await put({ pauseAtRollingPct: 95 }).expect(401);
    await put({}).expect(401);
    await put({ pauseAtRollingPct: 80, warnAtWeeklyPct: 50 }).expect(200);
    await put({ pauseAtRollingPct: 80, warnAtWeeklyPct: 60 }).expect(401);
    await withOperator(request(server()).put("/api/budget/config")).send({}).expect(200);
  });

  it("repairing an unreadable budget.json needs the operator token", async () => {
    await fs.writeFile(storePath("BUDGET_CONFIG_FILE"), "{ not json");
    await request(server()).put("/api/budget/config").send({ pauseAtRollingPct: 10 }).expect(401);
    await withOperator(request(server()).put("/api/budget/config"))
      .send({ pauseAtRollingPct: 10 })
      .expect(200);
  });
});
