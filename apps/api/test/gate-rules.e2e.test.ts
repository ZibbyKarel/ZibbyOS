import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { withOperator } from "./operator-token";

describe("Gate rules catalog API (e2e)", () => {
  let app: INestApplication;
  let gateRulesDir: string;

  beforeAll(async () => {
    gateRulesDir = await fs.mkdtemp(path.join(os.tmpdir(), "gate-rules-e2e-"));
    process.env.GATE_RULES_DIR = gateRulesDir;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(gateRulesDir, { recursive: true, force: true });
    delete process.env.GATE_RULES_DIR;
  });

  const server = () => app.getHttpServer();
  const op = () => ({
    post: (url: string) => withOperator(request(server()).post(url)),
    put: (url: string) => withOperator(request(server()).put(url)),
    delete: (url: string) => withOperator(request(server()).delete(url)),
  });

  it("lists the computed system rules and no retired starter rule", async () => {
    const res = await request(server()).get("/api/gate-rules").expect(200);
    const ids = res.body.rules.map((r: { id: string }) => r.id) as string[];
    expect(ids).toContain("floor-pr.merge");
    expect(ids).not.toContain("gr-merge");
    expect(ids.filter((id) => id.startsWith("gr-"))).toEqual([]);
  });

  it("every write needs the operator token (401)", async () => {
    const rule = { match: [{ type: "action", action: "git.force_push" }], decision: "deny" };
    await request(server()).post("/api/gate-rules").send(rule).expect(401);
    await request(server()).put("/api/gate-rules/gr_x").send(rule).expect(401);
    await request(server()).delete("/api/gate-rules/gr_x").expect(401);
  });

  it("creates, edits and deletes a rule", async () => {
    const created = await op()
      .post("/api/gate-rules")
      .send({
        name: "Block force push",
        match: [{ type: "action", action: "git.force_push" }],
        decision: "deny",
      })
      .expect(201);
    const id = created.body.id as string;
    expect(id).toMatch(/^gr_/);
    expect(created.body.decision).toBe("deny");

    const updated = await op()
      .put(`/api/gate-rules/${id}`)
      .send({
        name: "Force push",
        match: [{ type: "action", action: "git.force_push" }],
        decision: "ask",
        resolve: { type: "human" },
      })
      .expect(200);
    expect(updated.body.decision).toBe("ask");

    await op().delete(`/api/gate-rules/${id}`).expect(200);
    await op()
      .put(`/api/gate-rules/${id}`)
      .send({ match: [{ type: "tool", tool: "read" }], decision: "allow" })
      .expect(404);
  });

  it("rejects an 'ask' rule with no resolve at the contract boundary (400)", async () => {
    await op()
      .post("/api/gate-rules")
      .send({ match: [{ type: "action", action: "merge" }], decision: "ask" })
      .expect(400);
  });

  it("a system rule cannot be edited over HTTP (409): actions decide it", async () => {
    const res = await op()
      .put("/api/gate-rules/floor-pr.merge")
      .send({ match: [{ type: "action", action: "pr.merge" }], decision: "allow" })
      .expect(409);
    expect(res.body.message).toBeTruthy();
    const merge = (await request(server()).get("/api/gate-rules")).body.rules.find(
      (r: { id: string }) => r.id === "floor-pr.merge",
    );
    expect(merge.decision).toBe("deny");
  });
});
