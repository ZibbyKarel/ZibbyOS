import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { GoalEngineService } from "../src/goals/goal-engine.service";
import { TaskRunsService } from "../src/tasks/task-runs.service";
import { GoalDirectorStore } from "../src/goals/goal-director.store";
import { GoalStateStore } from "../src/goals/goal-state.store";
import { withOperator } from "./operator-token";
import { adoptStore } from "../src/shared/data-root.fixture";

const BASE = "/api/goals";
const body = {
  id: "my-goal",
  name: "My goal",
  outcome: "Everything is fine.",
  scope: { kind: "none" },
  enabled: true,
};

describe("Goals API (e2e)", () => {
  let app: INestApplication;
  let dir: string;
  let states: GoalStateStore;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "goals-e2e-"));
    dir = adoptStore("GOALS_DIR", dir);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    // Bind loopback once so supertest reuses this server instead of listen(0) on the wildcard
    // address per request (on macOS another process could answer 127.0.0.1:<port> — rare 401s).
    await app.listen(0, "127.0.0.1");
    states = app.get(GoalStateStore);
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const http = () => request(app.getHttpServer());
  /** Creating an enabled goal (and widening one) needs the operator token. */
  const create = (b: object) => withOperator(http().post(BASE)).send(b);

  it("gives the engine the run artifacts for its findings", () => {
    // Optional injection: a DI miss would only show as findings without the handoff bullets.
    expect(Reflect.get(app.get(GoalEngineService), "taskRuns")).toBe(app.get(TaskRunsService));
  });

  it("CRUD with roll-up, 409 duplicate, 404 unknown", async () => {
    const created = await create(body).expect(201);
    expect(created.body.ceiling).toBe("tier2");
    await create(body).expect(409);

    const list = await http().get(BASE).expect(200);
    const row = list.body.find((g: { id: string }) => g.id === "my-goal");
    expect(row.rollup.status).toBe("planning");
    expect(row.rollup.counts).toEqual({ total: 0, done: 0, parked: 0, active: 0 });

    const patched = await http().patch(`${BASE}/my-goal`).send({ enabled: false }).expect(200);
    expect(patched.body.enabled).toBe(false);
    const st = await http().get(`${BASE}/my-goal/state`).expect(200);
    expect(st.body.rollup.status).toBe("paused");
    expect(st.body.state.cycle.index).toBe(0);

    await http().get(`${BASE}/nope`).expect(404);
    await http().get(`${BASE}/nope/state`).expect(404);
    await http().get(`${BASE}/nope/timeline`).expect(404);
    await http().post(`${BASE}/nope/wake`).expect(404);
  });

  it("rejects mergeGrant on create and update, and deadline with cadence (422)", async () => {
    const mergeGrant = {
      projectIds: ["p"],
      until: "2026-12-01T00:00:00.000Z",
      grantedAt: "2026-11-30T00:00:00.000Z",
    };
    await http()
      .post(BASE)
      .send({ ...body, id: "mg", mergeGrant })
      .expect(422);
    await http().patch(`${BASE}/my-goal`).send({ mergeGrant }).expect(422);
    await http()
      .post(BASE)
      .send({
        ...body,
        id: "both",
        deadline: "2026-12-01T00:00:00.000Z",
        cadence: { every: "day", hour: 9 },
      })
      .expect(422);
    // A patch that would make the stored goal invalid is rejected too.
    await withOperator(http().patch(`${BASE}/my-goal`))
      .send({ deadline: "2026-12-01T00:00:00.000Z", cadence: { every: "day", hour: 9 } })
      .expect(422);
    await http().get(`${BASE}/mg`).expect(404);
  });

  it("PATCH { enabled } keeps the stored ceiling (tier1 and tier3 are not reset to tier2)", async () => {
    for (const ceiling of ["tier1", "tier3"] as const) {
      const id = `keep-${ceiling}`;
      await http()
        .post(BASE)
        .send({ ...body, id, ceiling, enabled: false })
        .expect(201);
      await http().patch(`${BASE}/${id}`).send({ enabled: true }).expect(401);
      const on = await withOperator(http().patch(`${BASE}/${id}`))
        .send({ enabled: true })
        .expect(200);
      expect(on.body.ceiling).toBe(ceiling);
      await http().patch(`${BASE}/${id}`).send({ enabled: false }).expect(200);
      expect((await http().get(`${BASE}/${id}`).expect(200)).body.ceiling).toBe(ceiling);
    }
  });

  it("PATCH validates the merged goal and null clears fields", async () => {
    await create({ ...body, id: "std", cadence: { every: "day", hour: 9 }, cycleHours: 6 }).expect(
      201,
    );
    expect(
      (
        await withOperator(http().patch(`${BASE}/std`))
          .send({ cycleHours: 12 })
          .expect(200)
      ).body.cycleHours,
    ).toBe(12);
    await create({
      ...body,
      id: "oneoff",
      deadline: "2026-12-01T00:00:00.000Z",
      predicate: "p",
    }).expect(201);
    const res = await withOperator(http().patch(`${BASE}/oneoff`))
      .send({ deadline: null, predicate: null, cadence: { every: "week", hour: 8 } })
      .expect(200);
    expect(res.body.cadence).toEqual({ every: "week", hour: 8 });
    expect(res.body).not.toHaveProperty("deadline");
    expect(res.body).not.toHaveProperty("predicate");
  });

  it("operator token: enabled create and widening patches need it, narrowing stays open", async () => {
    await http()
      .post(BASE)
      .send({ ...body, id: "tok" })
      .expect(401);
    await http()
      .post(BASE)
      .send({ ...body, id: "tok", enabled: false, budget: { maxRunsPerCycle: 3 } })
      .expect(201);
    const patch = (b: object) => http().patch(`${BASE}/tok`).send(b);
    await patch({ enabled: true }).expect(401);
    await patch({ ceiling: "tier3" }).expect(401);
    await patch({ budget: { maxRunsPerCycle: 9 } }).expect(401);
    await patch({ budget: null }).expect(401);
    await patch({ scope: { kind: "all" } }).expect(401);
    await patch({ engine: "director" }).expect(401);
    const narrowed = await patch({
      name: "Renamed",
      outcome: "Less.",
      ceiling: "tier1",
      budget: { maxRunsPerCycle: 1, maxCostUsdPerCycle: 2 },
    }).expect(200);
    expect(narrowed.body).toMatchObject({ ceiling: "tier1", budget: { maxRunsPerCycle: 1 } });
    await withOperator(http().patch(`${BASE}/tok`))
      .send({ enabled: true, ceiling: "tier3" })
      .expect(200);
    await http().patch(`${BASE}/nope`).send({ enabled: true }).expect(404);
  });

  it("mandate verbs and expiry: 422 for bad values, widening needs the token, narrowing is open", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const later = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const off = { ...body, id: "mandate", enabled: false };
    await http()
      .post(BASE)
      .send({ ...off, verbs: ["note"] })
      .expect(422);
    await http()
      .post(BASE)
      .send({ ...off, verbs: [] })
      .expect(422);
    await http()
      .post(BASE)
      .send({ ...off, expiresAt: new Date(Date.now() - 60_000).toISOString() })
      .expect(422);
    await http()
      .post(BASE)
      .send({ ...off, expiresAt: "tomorrow" })
      .expect(422);
    const created = await http()
      .post(BASE)
      .send({ ...off, verbs: ["start-task", "message"], expiresAt: later })
      .expect(201);
    expect(created.body).toMatchObject({ verbs: ["start-task", "message"], expiresAt: later });
    const patch = (b: object) => http().patch(`${BASE}/mandate`).send(b);
    await patch({ verbs: ["start-task", "message", "merge"] }).expect(401);
    await patch({ verbs: null }).expect(401);
    await patch({ expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }).expect(401);
    await patch({ expiresAt: null }).expect(401);
    await patch({ verbs: ["pr-action"] }).expect(401);
    await patch({ verbs: ["deploy"] }).expect(422);
    const narrowed = await patch({ verbs: ["start-task"], expiresAt: future }).expect(200);
    expect(narrowed.body).toMatchObject({ verbs: ["start-task"], expiresAt: future });
    const cleared = await withOperator(http().patch(`${BASE}/mandate`))
      .send({ verbs: null, expiresAt: null })
      .expect(200);
    expect(cleared.body.verbs).toBeUndefined();
    expect(cleared.body.expiresAt).toBeUndefined();
  });

  it("wake, resume and timeline", async () => {
    await create({ ...body, id: "wr" })
      // An intermittent 401 was seen here: print the body so the cause shows next time.
      .expect((res) => {
        if (res.status !== 201) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
      });
    const goal = (await http().get(`${BASE}/wr`).expect(200)).body;
    const state = await states.read("wr", goal.createdAt);
    state.instances = {
      p1: { status: "parked", parkedReason: "failed", taskIds: [], fingerprint: "f" },
      p2: { status: "acting", taskIds: [], fingerprint: "g" },
    };
    await states.write(state);

    const rolled = await http().get(`${BASE}/wr/state`).expect(200);
    expect(rolled.body.rollup).toMatchObject({ status: "needs-you", needsYou: 1 });

    const woke = await http().post(`${BASE}/wr/wake`).expect(200);
    expect(woke.body.state.instances.p2.fingerprint).toBeUndefined();

    await http().post(`${BASE}/wr/instances/p2/resume`).expect(409);
    await http().post(`${BASE}/wr/instances/zzz/resume`).expect(404);
    const resumed = await http().post(`${BASE}/wr/instances/p1/resume`).expect(200);
    expect(resumed.body.state.instances.p1.status).toBe("planning");

    const tl = await http().get(`${BASE}/wr/timeline`).expect(200);
    expect(tl.body.map((e: { kind: string }) => e.kind)).toEqual(["wake", "resume"]);
    const only = await http().get(`${BASE}/wr/timeline?instance=p1&cycle=0`).expect(200);
    expect(only.body).toHaveLength(1);
  });

  it("delete removes the definition and its state dir", async () => {
    await create({ ...body, id: "del" }).expect(201);
    await states.appendTimeline("del", {
      at: "2026-11-26T00:00:00.000Z",
      cycle: 0,
      instance: "_",
      kind: "k",
      text: "t",
    });
    await http().delete(`${BASE}/del`).expect(200);
    await expect(fs.stat(path.join(dir, "state", "del"))).rejects.toThrow();
    await http().delete(`${BASE}/del`).expect(404);
  });

  describe("goal director (GET view, POST notes)", () => {
    const view = `${BASE}/dir/instances/_/director`;

    beforeAll(async () => {
      await create({ ...body, id: "dir", engine: "director" }).expect(201);
      const goal = (await http().get(`${BASE}/dir`).expect(200)).body;
      const state = await states.read("dir", goal.createdAt);
      state.instances = { _: { status: "waiting", taskIds: [], fingerprint: "f" } };
      await states.write(state);
    });

    it("404 for an unknown goal or instance", async () => {
      await http().get(`${BASE}/nope/instances/_/director`).expect(404);
      await http().get(`${BASE}/dir/instances/zzz/director`).expect(404);
      await http().post(`${BASE}/nope/instances/_/director/notes`).send({ text: "x" }).expect(404);
      await http().post(`${BASE}/dir/instances/zzz/director/notes`).send({ text: "x" }).expect(404);
    });

    it("an empty view for a fresh instance", async () => {
      const res = await http().get(view).expect(200);
      expect(res.body).toMatchObject({
        criteria: [],
        ledger: "",
        journal: [],
        session: { turn: 0, stall: 0, replans: 0, modelLevel: 0, pendingOperatorNotes: [] },
      });
    });

    it("422 for an invalid note, 202 for a valid one: journal, pending note and a wake", async () => {
      await http().post(`${view}/notes`).send({}).expect(422);
      await http().post(`${view}/notes`).send({ text: "" }).expect(422);
      await http()
        .post(`${view}/notes`)
        .send({ text: "x".repeat(4001) })
        .expect(422);
      const res = await http().post(`${view}/notes`).send({ text: "use staging" }).expect(202);
      expect(res.body).toEqual({ ok: true });
      const after = (await http().get(view).expect(200)).body;
      expect(after.session.pendingOperatorNotes).toEqual(["use staging"]);
      expect(after.journal[0]).toMatchObject({ kind: "operator", text: "use staging" });
      const goal = (await http().get(`${BASE}/dir`).expect(200)).body;
      expect((await states.read("dir", goal.createdAt)).instances._?.fingerprint).toBeUndefined();
    });

    it("operator verdicts: only operator criteria; all passed finishes the instance", async () => {
      const dirs = app.get(GoalDirectorStore);
      await dirs.defineCriteria("dir", "_", [
        { id: "op", text: "Operator", verify: { kind: "operator", spec: "look" } },
        { id: "j", text: "Judge", verify: { kind: "judge", spec: "check" } },
      ]);
      const url = (c: string) => `${view}/criteria/${c}/verdict`;
      await http().post(url("op")).send({}).expect(422);
      await http().post(url("j")).send({ passes: true }).expect(422);
      await http().post(url("zz")).send({ passes: true }).expect(404);
      await http()
        .post(`${BASE}/nope/instances/_/director/criteria/op/verdict`)
        .send({ passes: true })
        .expect(404);
      const first = await http()
        .post(url("op"))
        .send({ passes: true, evidence: "seen" })
        .expect(200);
      expect(first.body.criteria[0]).toMatchObject({ id: "op", passes: true, evidence: "seen" });
      expect(first.body.journal[0]).toMatchObject({ kind: "verify" });
      expect(first.body.journal[0].text).toContain("operator:");
      const goal = (await http().get(`${BASE}/dir`).expect(200)).body;
      expect((await states.read("dir", goal.createdAt)).instances._?.status).toBe("waiting");
      await dirs.recordVerdicts("dir", "_", [{ id: "j", passes: true }], new Date().toISOString());
      await http().post(url("op")).send({ passes: true }).expect(200);
      expect((await states.read("dir", goal.createdAt)).instances._?.status).toBe("done");
    });

    it("deleting the goal removes its director files", async () => {
      await http().delete(`${BASE}/dir`).expect(200);
      await http().get(view).expect(404);
      await expect(fs.stat(path.join(dir, "state", "dir", "director"))).rejects.toThrow();
    });
  });

  describe("merge grant (PUT/DELETE /goals/:id/merge-grant)", () => {
    const grantUrl = `${BASE}/mg3/merge-grant`;
    const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

    beforeAll(async () => {
      for (const [id, ceiling] of [
        ["mg3", "tier3"],
        ["mg2", "tier2"],
      ]) {
        await create({
          ...body,
          id,
          ceiling,
          scope: { kind: "projects", projectIds: ["p1", "p2"] },
        }).expect(201);
      }
    });

    it("needs the operator token (401), even with a valid body; DELETE too", async () => {
      await http()
        .put(grantUrl)
        .send({ projectIds: ["p1"], until: inHours(2) })
        .expect(401);
      await http().delete(grantUrl).expect(401);
      const goal = await http().get(`${BASE}/mg3`).expect(200);
      expect(goal.body.mergeGrant).toBeUndefined();
    });

    it("422: more than 24 h, past, tier2 goal, project outside the scope, empty, grantedAt", async () => {
      const put = (url: string, b: object) => withOperator(http().put(url)).send(b);
      await put(grantUrl, { projectIds: ["p1"], until: inHours(25) }).expect(422);
      await put(grantUrl, { projectIds: ["p1"], until: inHours(-1) }).expect(422);
      await put(`${BASE}/mg2/merge-grant`, { projectIds: ["p1"], until: inHours(2) }).expect(422);
      await put(grantUrl, { projectIds: ["p9"], until: inHours(2) }).expect(422);
      await put(grantUrl, { projectIds: [], until: inHours(2) }).expect(422);
      await put(grantUrl, { projectIds: ["p1"], until: inHours(2), grantedAt: inHours(0) }).expect(
        422,
      );
      await put(`${BASE}/nope/merge-grant`, { projectIds: ["p1"], until: inHours(2) }).expect(404);
    });

    it("422: a company-scoped goal only grants that company's existing projects", async () => {
      await create({
        ...body,
        id: "mgc",
        ceiling: "tier3",
        scope: { kind: "company", companyId: "ghost" },
      }).expect(201);
      await withOperator(http().put(`${BASE}/mgc/merge-grant`))
        .send({ projectIds: ["p1"], until: inHours(2) })
        .expect(422);
    });

    it("sets with the token (server-stamped grantedAt), survives a PATCH, PATCH cannot write it, DELETE clears", async () => {
      const until = inHours(23);
      const set = await withOperator(http().put(grantUrl))
        .send({ projectIds: ["p1"], until })
        .expect(200);
      expect(set.body.mergeGrant).toMatchObject({ projectIds: ["p1"], until });
      expect(Date.parse(set.body.mergeGrant.grantedAt)).toBeLessThanOrEqual(Date.now());

      const forged = { projectIds: ["p1", "p2"], until: inHours(24), grantedAt: inHours(0) };
      await withOperator(http().patch(`${BASE}/mg3`))
        .send({ mergeGrant: forged })
        .expect(422);
      await http().patch(`${BASE}/mg3`).send({ name: "Renamed" }).expect(200);
      const kept = await http().get(`${BASE}/mg3`).expect(200);
      expect(kept.body.mergeGrant.projectIds).toEqual(["p1"]);

      const cleared = await withOperator(http().delete(grantUrl)).expect(200);
      expect(cleared.body.mergeGrant).toBeUndefined();
    });
  });
});
