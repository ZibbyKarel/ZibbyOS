import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { GateEvaluatorService } from "../src/gates/gate-evaluator.service";
import { withOperator } from "./operator-token";

const cells = (over: Record<string, string> = {}) => ({
  autoReview: "manual",
  autoAddressComments: "manual",
  autoImplement: "manual",
  autoCommunicate: "manual",
  autoFixCi: "manual",
  autoDecideGoals: "manual",
  ...over,
});
const AUTO_TREE = {
  companies: { co: cells({ autoAddressComments: "auto" }) },
  teams: {},
};

describe("Autopilot API (e2e)", () => {
  let app: INestApplication;
  let dir: string;
  let gatesDir: string;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "autopilot-e2e-"));
    // Its own gate-rules dir: the migration's input must not depend on module init order.
    gatesDir = await fs.mkdtemp(path.join(os.tmpdir(), "autopilot-e2e-gates-"));
    process.env.AUTOPILOT_DIR = dir;
    process.env.GATE_RULES_DIR = gatesDir;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(gatesDir, { recursive: true, force: true });
    delete process.env.AUTOPILOT_DIR;
    delete process.env.GATE_RULES_DIR;
  });

  const server = () => app.getHttpServer();
  const evalComment = async () => {
    const gates = app.get(GateEvaluatorService);
    return gates.evaluateAt({ action: "gh.pr_comment" });
  };

  it("defaults to running with nothing on, and the pending count", async () => {
    const res = await request(server()).get("/api/autopilot").expect(200);
    expect(res.body).toMatchObject({ paused: false, mode: "manual" });
    expect(typeof res.body.pendingApprovals).toBe("number");
  });

  it("raising a cell without the operator token is 401 and changes nothing", async () => {
    await request(server()).put("/api/autopilot").send({ automation: AUTO_TREE }).expect(401);
    expect((await request(server()).get("/api/autopilot")).body.automation).toBeUndefined();
    await expect(fs.readFile(path.join(dir, "autopilot.json"), "utf8")).rejects.toThrow();
  });

  it("rejects unknown keys with 400/422", async () => {
    const res = await withOperator(request(server()).put("/api/autopilot")).send({
      paused: false,
      extra: 1,
    });
    expect([400, 422]).toContain(res.status);
  });

  it("an auto cell with the token never changes a gate decision; pause needs no token", async () => {
    expect((await evalComment()).decision).toBe("ask");

    const on = await withOperator(request(server()).put("/api/autopilot"))
      .send({ mode: "auto", automation: AUTO_TREE })
      .expect(200);
    expect(on.body).toMatchObject({ paused: false, mode: "auto", by: "operator" });
    // The gate is the autonomy table only: the cell does not lift the ask.
    expect((await evalComment()).decision).toBe("ask");
    expect(JSON.parse(await fs.readFile(path.join(dir, "autopilot.json"), "utf8"))).toMatchObject({
      paused: false,
    });

    const off = await request(server()).put("/api/autopilot").send({ paused: true }).expect(200);
    expect(off.body.paused).toBe(true);
    expect((await evalComment()).decision).toBe("ask");
  });

  it("resuming needs the operator token", async () => {
    await request(server()).put("/api/autopilot").send({ paused: false }).expect(401);
    expect((await request(server()).get("/api/autopilot")).body.paused).toBe(true);
    await withOperator(request(server()).put("/api/autopilot")).send({ paused: false }).expect(200);
    expect((await evalComment()).decision).toBe("ask");
  });

  it("lowering a cell is open; raising one is not", async () => {
    const lower = { companies: { co: cells({ autoAddressComments: "semi" }) }, teams: {} };
    await request(server()).put("/api/autopilot").send({ automation: lower }).expect(200);
    expect((await evalComment()).decision).toBe("ask");
    await request(server()).put("/api/autopilot").send({ automation: AUTO_TREE }).expect(401);
    // A team override that raises is caught too.
    const team = { ...lower, teams: { devrel: { autoReview: "semi" } } };
    await request(server()).put("/api/autopilot").send({ automation: team }).expect(401);
  });

  it("raising a project cell without the token is 401; lowering one is 200", async () => {
    const base = { companies: { co: cells({ autoAddressComments: "semi" }) }, teams: {} };
    const raised = { ...base, projects: { eshop: { autoReview: "auto" } } };
    await request(server()).put("/api/autopilot").send({ automation: raised }).expect(401);
    expect((await request(server()).get("/api/autopilot")).body.automation.projects).toEqual({});
    await withOperator(request(server()).put("/api/autopilot"))
      .send({ automation: raised })
      .expect(200);
    const lowered = { ...base, projects: { eshop: { autoReview: "semi" } } };
    await request(server()).put("/api/autopilot").send({ automation: lowered }).expect(200);
    await request(server()).put("/api/autopilot").send({ automation: base }).expect(200);
  });

  it("stores and echoes the automation tree", async () => {
    const automation = {
      companies: { acme: { autoReview: "auto" } },
      teams: {},
      projects: { eshop: { autoFixCi: "semi" } },
    };
    const put = await withOperator(request(server()).put("/api/autopilot"))
      .send({ automation })
      .expect(200);
    expect(put.body.automation).toEqual(automation);
    expect((await request(server()).get("/api/autopilot").expect(200)).body.automation).toEqual(
      automation,
    );
    await request(server()).put("/api/autopilot").send({ paused: true }).expect(200);
  });

  it("raising the mode needs the operator token; lowering it is open", async () => {
    await request(server()).put("/api/autopilot").send({ mode: "manual" }).expect(200);
    await request(server()).put("/api/autopilot").send({ mode: "semi" }).expect(401);
    expect((await request(server()).get("/api/autopilot")).body.mode).toBe("manual");
    await withOperator(request(server()).put("/api/autopilot")).send({ mode: "auto" }).expect(200);
    const down = await request(server()).put("/api/autopilot").send({ mode: "semi" }).expect(200);
    expect(down.body.mode).toBe("semi");
    await request(server()).put("/api/autopilot").send({ mode: "manual" }).expect(200);
  });

  it("a tokenless request cannot plant a raised tree, and the stored one stays", async () => {
    const stored = (await request(server()).get("/api/autopilot")).body.automation;
    await request(server())
      .put("/api/autopilot")
      .send({
        paused: true,
        automation: {
          companies: {
            co: cells({ autoImplement: "auto", autoReview: "auto", autoAddressComments: "auto" }),
          },
          teams: {},
        },
      })
      .expect(401);
    expect((await request(server()).get("/api/autopilot")).body.automation).toEqual(stored);
  });

  // Each action test starts from an empty tree, so their order does not matter.
  const resetActions = () =>
    withOperator(request(server()).put("/api/autopilot")).send({ actions: {} }).expect(200);

  it("raising an action at a project needs the token; GET shows it", async () => {
    await resetActions();
    const raise = { actions: { projects: { p: { merge: "auto" } } } };
    await request(server()).put("/api/autopilot").send(raise).expect(401);
    expect((await request(server()).get("/api/autopilot")).body.actions.projects).toEqual({});
    await withOperator(request(server()).put("/api/autopilot")).send(raise).expect(200);
    expect((await request(server()).get("/api/autopilot")).body.actions.projects).toEqual({
      p: { merge: "auto" },
    });
  });

  it("lowering an action is open", async () => {
    await resetActions();
    await request(server())
      .put("/api/autopilot")
      .send({ actions: { defaults: { push: "manual" } } })
      .expect(200);
    expect((await request(server()).get("/api/autopilot")).body.actions.defaults).toEqual({
      push: "manual",
    });
  });

  it("removing a push branch entry without the token is 401", async () => {
    await resetActions();
    const withMain = { actions: { defaults: { push: "manual" }, pushBranches: { main: "semi" } } };
    await withOperator(request(server()).put("/api/autopilot")).send(withMain).expect(200);
    await request(server())
      .put("/api/autopilot")
      .send({ actions: { defaults: { push: "manual" } } })
      .expect(401);
    expect((await request(server()).get("/api/autopilot")).body.actions.pushBranches).toEqual({
      main: "semi",
    });
  });

  it("the gate rules read the stored actions: system decisions and push branches follow them", async () => {
    await resetActions();
    const rules = async () =>
      (await request(server()).get("/api/gate-rules").expect(200)).body.rules as {
        id: string;
        decision: string;
      }[];
    expect((await rules()).find((r) => r.id === "floor-git.push")?.decision).toBe("ask");
    await request(server())
      .put("/api/autopilot")
      .send({ actions: { defaults: { push: "manual" }, pushBranches: { main: "manual" } } })
      .expect(200);
    const after = await rules();
    expect(after.find((r) => r.id === "floor-git.push")?.decision).toBe("deny");
    expect(after.find((r) => r.id === "floor-git.push.branch-main")?.decision).toBe("deny");
    await withOperator(request(server()).put("/api/gate-rules/floor-git.push.branch-main"))
      .send({ match: [{ type: "action", action: "git.push", branch: "main" }], decision: "allow" })
      .expect(404);
  });
});
