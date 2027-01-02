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
import { adoptStore } from "../src/shared/data-root.fixture";

const HTTP_SERVER = {
  id: "context7",
  type: "http",
  name: "Context7",
  url: "https://mcp.context7.com/mcp",
};

describe("MCP servers API (e2e)", () => {
  let app: INestApplication;
  let mcpDir: string;
  let credsDir: string;
  let stateDir: string;

  beforeAll(async () => {
    mcpDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-MCP_DIR-"));
    credsDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-MCP_CREDENTIALS_DIR-"));
    mcpDir = adoptStore("MCP_DIR", mcpDir);
    credsDir = adoptStore("MCP_CREDENTIALS_DIR", credsDir);
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-MCP_STATE_DIR-"));
    stateDir = adoptStore("MCP_STATE_DIR", stateDir);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(mcpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await fs.rm(credsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await fs.rm(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const op = () => ({
    post: (url: string) => withOperator(request(app.getHttpServer()).post(url)),
    put: (url: string) => withOperator(request(app.getHttpServer()).put(url)),
    patch: (url: string) => withOperator(request(app.getHttpServer()).patch(url)),
    delete: (url: string) => withOperator(request(app.getHttpServer()).delete(url)),
  });

  it("every write needs the operator token (401), a wrong one too; reads stay open", async () => {
    const srv = () => request(app.getHttpServer());
    await srv().post("/api/mcp-servers").send(HTTP_SERVER).expect(401);
    await srv()
      .post("/api/mcp-servers")
      .set(OPERATOR_TOKEN_HEADER, "wrong-token")
      .send(HTTP_SERVER)
      .expect(401);
    await srv().patch("/api/mcp-servers/context7").send({ enabled: false }).expect(401);
    await srv().delete("/api/mcp-servers/context7").expect(401);
    await srv().put("/api/mcp-servers/context7/credentials").send({ authToken: "x" }).expect(401);
    await srv().delete("/api/mcp-servers/context7/credentials").expect(401);
    // The probe starts the server's command — guarded like a write, with the same error body.
    const probe = await srv().post("/api/mcp-servers/context7/probe").expect(401);
    expect(probe.body).toMatchObject({ message: expect.any(String) });
    await srv()
      .post("/api/mcp-servers/context7/probe")
      .set(OPERATOR_TOKEN_HEADER, "wrong-token")
      .expect(401);

    await srv().get("/api/mcp-servers").expect(200);
    await srv().get("/api/mcp-servers/context7").expect(404);
  });

  it("creates, lists and gets a server (hasCredentials false initially)", async () => {
    const created = await op().post("/api/mcp-servers").send(HTTP_SERVER).expect(201);
    expect(created.body.id).toBe("context7");
    expect(created.body.hasCredentials).toBe(false);

    const list = await request(app.getHttpServer()).get("/api/mcp-servers").expect(200);
    expect(list.body.map((s: { id: string }) => s.id)).toContain("context7");
  });

  it("rejects a duplicate id (409) and a stdio server without a command (400)", async () => {
    await op().post("/api/mcp-servers").send(HTTP_SERVER).expect(409);
    await op().post("/api/mcp-servers").send({ id: "bad-stdio", type: "stdio" }).expect(400);
  });

  it("stores credentials separately: the entity file never contains the token", async () => {
    await op()
      .put("/api/mcp-servers/context7/credentials")
      .send({ authToken: "mcp-super-secret-123" })
      .expect(200);

    const got = await request(app.getHttpServer()).get("/api/mcp-servers/context7").expect(200);
    expect(got.body.hasCredentials).toBe(true);
    expect(JSON.stringify(got.body)).not.toContain("mcp-super-secret-123");

    const entityRaw = await fs.readFile(path.join(mcpDir, "context7.json"), "utf8");
    expect(entityRaw).not.toContain("mcp-super-secret-123");
    const credRaw = await fs.readFile(path.join(credsDir, "context7.json"), "utf8");
    expect(credRaw).toContain("mcp-super-secret-123");
  });

  it("rejects a credential whose shape disagrees with the transport (http wants no env)", async () => {
    await op()
      .put("/api/mcp-servers/context7/credentials")
      .send({ env: { NOPE: "1" } })
      .expect(422);
  });

  it("update cannot change the transport type", async () => {
    const updated = await op()
      .patch("/api/mcp-servers/context7")
      .send({ type: "stdio", enabled: false })
      .expect(200);
    // type stays http (immutable); enabled toggles.
    expect(updated.body.type).toBe("http");
    expect(updated.body.enabled).toBe(false);
  });

  it("probe: 404 for an unknown id; a disabled server is refused (ok:false) and kept as lastProbe", async () => {
    await op().post("/api/mcp-servers/nope/probe").expect(404);
    // context7 was disabled by the previous test, so nothing is contacted.
    const res = await op().post("/api/mcp-servers/context7/probe").expect(200);
    expect(res.body).toMatchObject({ ok: false, error: expect.stringContaining("disabled") });
    const got = await request(app.getHttpServer()).get("/api/mcp-servers/context7").expect(200);
    expect(got.body.lastProbe).toEqual(res.body);
    const list = await request(app.getHttpServer()).get("/api/mcp-servers").expect(200);
    expect(list.body.find((s: { id: string }) => s.id === "context7").lastProbe).toBeUndefined();
  });

  it("delete cascades the credentials file and the last-probe sidecar", async () => {
    await fs.access(path.join(stateDir, "context7.json"));
    await op().delete("/api/mcp-servers/context7").expect(200);
    await request(app.getHttpServer()).get("/api/mcp-servers/context7").expect(404);
    await expect(fs.access(path.join(credsDir, "context7.json"))).rejects.toThrow();
    await expect(fs.access(path.join(stateDir, "context7.json"))).rejects.toThrow();
  });
});
