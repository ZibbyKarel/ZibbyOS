import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { OPERATOR_TOKEN_HEADER } from "@zibby/contracts";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { withOperator } from "./operator-token";

describe("Hooks API (e2e)", () => {
  let app: INestApplication;
  let hooksDir: string;

  beforeAll(async () => {
    hooksDir = await fs.mkdtemp(path.join(os.tmpdir(), "hooks-e2e-"));
    process.env.HOOKS_DIR = hooksDir;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(hooksDir, { recursive: true, force: true });
    delete process.env.HOOKS_DIR;
  });

  const server = () => app.getHttpServer();
  const op = () => ({
    post: (url: string) => withOperator(request(server()).post(url)),
    patch: (url: string) => withOperator(request(server()).patch(url)),
    delete: (url: string) => withOperator(request(server()).delete(url)),
  });

  it("every write needs the operator token (401), a wrong one too; reads stay open", async () => {
    const hook = { id: "guarded", event: "Stop", command: "echo hi" };
    await request(server()).post("/api/hooks").send(hook).expect(401);
    await request(server())
      .post("/api/hooks")
      .set(OPERATOR_TOKEN_HEADER, "wrong-token")
      .send(hook)
      .expect(401);
    await request(server()).patch("/api/hooks/guarded").send({ enabled: false }).expect(401);
    await request(server()).delete("/api/hooks/guarded").expect(401);

    const list = await request(server()).get("/api/hooks").expect(200);
    expect(list.body.some((h: { id: string }) => h.id === "guarded")).toBe(false);
    await request(server()).get("/api/hooks/guarded").expect(404);
  });

  it("creates, lists, updates and deletes a hook", async () => {
    await op()
      .post("/api/hooks")
      .send({ id: "notify-done", event: "Stop", command: "/usr/bin/notify done" })
      .expect(201);

    const list = await request(server()).get("/api/hooks").expect(200);
    expect(list.body.some((h: { id: string }) => h.id === "notify-done")).toBe(true);

    await op().patch("/api/hooks/notify-done").send({ enabled: false }).expect(200);
    const one = await request(server()).get("/api/hooks/notify-done").expect(200);
    expect(one.body.enabled).toBe(false);

    await op().delete("/api/hooks/notify-done").expect(200);
    await request(server()).get("/api/hooks/notify-done").expect(404);
  });

  it("409s on a duplicate id", async () => {
    await op()
      .post("/api/hooks")
      .send({ id: "dupe", event: "PostToolUse", command: "echo hi" })
      .expect(201);
    await op()
      .post("/api/hooks")
      .send({ id: "dupe", event: "PostToolUse", command: "echo hi" })
      .expect(409);
  });
});
