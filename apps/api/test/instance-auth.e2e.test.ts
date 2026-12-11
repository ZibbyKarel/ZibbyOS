import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { applyInstanceAuth } from "../src/instance-auth/apply-instance-auth";

const TOKEN = "test-instance-token";

/**
 * Every route that does NOT answer an uncredentialed call with the instance 401. A new
 * `@SkipInstanceAuth` or a new route outside Nest's guards must show up here on purpose.
 */
const EXEMPT = [
  "GET /api/health",
  // Agent callbacks: each controller keeps its own per-boot bearer guard.
  "GET /api/chat/gate/:approvalId",
  "POST /api/chat/gate",
  "GET /api/chat/mcp",
  "POST /api/chat/mcp",
  "GET /api/kb/mcp",
  "POST /api/kb/mcp",
  "GET /api/memory/mcp",
  "POST /api/memory/mcp",
  "GET /api/runs/mcp",
  "POST /api/runs/mcp",
];

interface RouteLayer {
  route?: { path: string; methods: Record<string, boolean> };
}

describe("Instance auth (e2e)", () => {
  let app: INestApplication;
  let dir: string;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "instance-auth-e2e-"));
    process.env.AGENTS_DIR = path.join(dir, "agents");
    process.env.AGENT_RUNS_DIR = path.join(dir, "runs");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    applyInstanceAuth(app);
    // Listen once: supertest otherwise binds a fresh ephemeral port per request, and with
    // ~350 requests a port recycled by a parallel suite can answer (a stray 404).
    await app.listen(0, "127.0.0.1");
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
    delete process.env.AGENTS_DIR;
    delete process.env.AGENT_RUNS_DIR;
  });

  it("guards every route except the pinned exempt set", async () => {
    const express = app.getHttpAdapter().getInstance() as { router: { stack: RouteLayer[] } };
    const routes = express.router.stack.flatMap((layer) =>
      layer.route
        ? Object.keys(layer.route.methods).map((m) => ({
            // An @All() route registers `_all`: probe it with GET rather than skip it.
            method: m === "_all" ? "ALL" : m.toUpperCase(),
            path: layer.route!.path,
          }))
        : [],
    );
    expect(routes.length).toBeGreaterThan(300);

    const notInstance401: string[] = [];
    for (const { method, path: routePath } of routes) {
      const url = routePath.replace(/\{\*\w+\}|\*\w+|:\w+/g, "x");
      const verb = method === "ALL" ? "get" : method.toLowerCase();
      const res = await request(app.getHttpServer())[
        verb as "get" | "post" | "put" | "patch" | "delete"
      ](url);
      if (!(res.status === 401 && res.body?.code === "instance-token-required")) {
        notInstance401.push(`${method} ${routePath}`);
      }
    }
    expect(notInstance401.sort()).toEqual([...EXEMPT].sort());
  });

  it("accepts the token as the header or the cookie, nothing else", async () => {
    const server = app.getHttpServer();
    await request(server).get("/api/agents").set("x-zibby-instance-token", TOKEN).expect(200);
    await request(server).get("/api/agents").set("Cookie", `zibby_instance=${TOKEN}`).expect(200);
    await request(server)
      .get("/api/agents")
      .set("Cookie", `other=1; zibby_instance=${TOKEN}`)
      .expect(200);
    const wrong = "X".repeat(TOKEN.length);
    const bad = await request(server).get("/api/agents").set("x-zibby-instance-token", wrong);
    expect(bad.status).toBe(401);
    expect(bad.body).toMatchObject({
      message: "This ZibbyOS instance requires its access token.",
      code: "instance-token-required",
    });
    await request(server).get("/api/agents").set("Cookie", `zibby_instance=${wrong}`).expect(401);
    await request(server).get(`/api/agents?token=${TOKEN}`).expect(401);
    // A present header wins: a wrong one is not rescued by a valid cookie.
    await request(server)
      .get("/api/agents")
      .set("x-zibby-instance-token", wrong)
      .set("Cookie", `zibby_instance=${TOKEN}`)
      .expect(401);
  });

  it("refuses a cookie-authenticated write from an origin outside CORS_ORIGIN", async () => {
    const server = app.getHttpServer();
    const cookie = `zibby_instance=${TOKEN}`;
    // A same-site page on another localhost port submitting a plain form: 403 before any handler.
    const csrf = await request(server)
      .post("/api/chat/messages")
      .set("Cookie", cookie)
      .set("Origin", "http://localhost:9999")
      .type("form")
      .send("text=csrf-probe");
    expect(csrf.status).toBe(403);
    // A sandboxed frame (opaque origin) and a cross-site fetch without Origin are refused too.
    await request(server)
      .post("/api/agents")
      .set("Cookie", cookie)
      .set("Origin", "null")
      .send({})
      .expect(403);
    await request(server)
      .post("/api/agents")
      .set("Cookie", cookie)
      .set("Sec-Fetch-Site", "same-site")
      .send({})
      .expect(403);
    // Allowed: the web origin (default CORS_ORIGIN), a same-origin browser request, a client
    // without Origin (curl), and the header token from any origin. 400 = past the guard.
    for (const set of [
      { Origin: "http://localhost:3000" },
      { Origin: "http://127.0.0.1:3333", "Sec-Fetch-Site": "same-origin" },
      {},
    ]) {
      await request(server).post("/api/agents").set("Cookie", cookie).set(set).send({}).expect(400);
    }
    await request(server)
      .post("/api/agents")
      .set("x-zibby-instance-token", TOKEN)
      .set("Origin", "http://localhost:9999")
      .send({})
      .expect(400);
    // Reads stay open to the cookie whatever the origin (EventSource, img).
    await request(server)
      .get("/api/agents")
      .set("Cookie", cookie)
      .set("Origin", "http://localhost:9999")
      .expect(200);
  });

  it("creates a session by setting the HttpOnly Strict cookie", async () => {
    const server = app.getHttpServer();
    const res = await request(server)
      .post("/api/instance-auth/session")
      .set("x-zibby-instance-token", TOKEN)
      .expect(200);
    expect(res.body).toEqual({ ok: true });
    expect(res.headers["cache-control"]).toBe("no-store");
    const cookie = String(res.headers["set-cookie"]);
    expect(cookie).toContain(`zibby_instance=${TOKEN}`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    // Path=/api: the Next server (same host, other port) never receives the token.
    expect(cookie).toMatch(/Path=\/api(;|$)/);
    expect(cookie).toContain("Max-Age=31536000");
    expect(cookie).not.toContain("Secure");
    expect(cookie).not.toContain("Domain");

    const https = await request(server)
      .post("/api/instance-auth/session")
      .set("x-zibby-instance-token", TOKEN)
      .set("x-forwarded-proto", "https")
      .expect(200);
    expect(String(https.headers["set-cookie"])).toContain("Secure");

    const anon = await request(server).post("/api/instance-auth/session").expect(401);
    expect(anon.headers["set-cookie"]).toBeUndefined();
  });

  it("serves the session check and the token to a paired caller", async () => {
    const server = app.getHttpServer();
    await request(server)
      .get("/api/instance-auth/session")
      .set("Cookie", `zibby_instance=${TOKEN}`)
      .expect(200, { ok: true });
    const tokenRes = await request(server)
      .get("/api/instance-auth/token")
      .set("x-zibby-instance-token", TOKEN)
      .expect(200, { token: TOKEN });
    expect(tokenRes.headers["cache-control"]).toBe("no-store");
  });

  it("puts the run bearer on /api/memory/mcp, so it is exempt but not open", async () => {
    const res = await request(app.getHttpServer()).post("/api/memory/mcp").send({});
    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Missing or malformed Authorization header.");
  });

  it("keeps /api/health open, but only the token holder gets its detail", async () => {
    const open = await request(app.getHttpServer()).get("/api/health").expect(200);
    expect(open.body).toMatchObject({ status: "ok", uptime: 0, claude: { ok: true } });
    expect(open.body.departments).toEqual([]);
    expect(open.body.watchers).toEqual([]);
    expect(open.body).not.toHaveProperty("instance");
    expect(open.body.claude).not.toHaveProperty("version");
    const wrong = await request(app.getHttpServer())
      .get("/api/health")
      .set("x-zibby-instance-token", "nope")
      .expect(200);
    expect(wrong.body.departments).toEqual([]);
    const full = await request(app.getHttpServer())
      .get("/api/health")
      .set("x-zibby-instance-token", TOKEN)
      .expect(200);
    expect(full.body.departments.length).toBeGreaterThan(0);
  });
});

/** Defense in depth: the token-bearing routes stay closed even when the global guard is off. */
describe("Instance auth (e2e) — global guard not applied", () => {
  let app: INestApplication;
  let dir: string;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "instance-auth-noguard-e2e-"));
    process.env.AGENTS_DIR = path.join(dir, "agents");
    process.env.AGENT_RUNS_DIR = path.join(dir, "runs");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Listen once: supertest otherwise binds a fresh ephemeral port per request, and with
    // ~350 requests a port recycled by a parallel suite can answer (a stray 404).
    await app.listen(0, "127.0.0.1");
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
    delete process.env.AGENTS_DIR;
    delete process.env.AGENT_RUNS_DIR;
  });

  it("GET /token and POST /session refuse a caller without the token", async () => {
    const server = app.getHttpServer();
    const token = await request(server).get("/api/instance-auth/token").expect(401);
    expect(token.body.code).toBe("instance-token-required");
    expect(token.body.token).toBeUndefined();
    const session = await request(server)
      .post("/api/instance-auth/session")
      .set("x-zibby-instance-token", "anything")
      .expect(401);
    expect(session.headers["set-cookie"]).toBeUndefined();
  });
});
