import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { OPERATOR_TOKEN_HEADER } from "@zibby/contracts";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { RegistryUsageStore } from "../src/shared/registry-usage.store";
import { withOperator } from "./operator-token";
import { adoptStore } from "../src/shared/data-root.fixture";

describe("Hooks API (e2e)", () => {
  let app: INestApplication;
  let usageDir: string;
  let hooksDir: string;

  beforeAll(async () => {
    hooksDir = await fs.mkdtemp(path.join(os.tmpdir(), "hooks-e2e-"));
    usageDir = await fs.mkdtemp(path.join(os.tmpdir(), "hooks-usage-e2e-"));
    usageDir = adoptStore("REGISTRY_USAGE_DIR", usageDir);
    hooksDir = adoptStore("HOOKS_DIR", hooksDir);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(hooksDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

    await fs.rm(usageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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

  it("exposes usage on list and detail, and drops the counter on delete", async () => {
    await op()
      .post("/api/hooks")
      .send({ id: "counted", event: "Stop", command: "echo hi" })
      .expect(201);
    const fresh = await request(app.getHttpServer()).get("/api/hooks/counted").expect(200);
    expect(fresh.body.usage.count).toBe(0);
    expect(typeof fresh.body.usage.since).toBe("string");

    // What the runner writes at its dispatch point (see claude-run-command.service.ts).
    await new RegistryUsageStore(path.join(usageDir, "hooks.json")).record(["counted"]);
    const list = await request(app.getHttpServer()).get("/api/hooks").expect(200);
    const row = list.body.find((h: { id: string }) => h.id === "counted");
    expect(row.usage).toMatchObject({ count: 1, since: fresh.body.usage.since });
    expect(typeof row.usage.lastUsedAt).toBe("string");

    await op().delete("/api/hooks/counted").expect(200);
    await op()
      .post("/api/hooks")
      .send({ id: "counted", event: "Stop", command: "echo hi" })
      .expect(201);
    const again = await request(app.getHttpServer()).get("/api/hooks/counted").expect(200);
    expect(again.body.usage.count).toBe(0);
  });
});
