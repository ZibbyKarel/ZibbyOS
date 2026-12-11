import { promises as fs } from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import type { McpCredentialsInput, McpServer } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpCredentialsStore } from "./mcp-credentials.store";
import { McpExclusiveLocksService } from "./mcp-exclusive-locks.service";
import { McpProbeService } from "./mcp-probe.service";

const FAKE = path.resolve(__dirname, "../../test/fixtures/fake-mcp-server.mjs");
const SECRET = "s3cr3t-value-xyz";

const stdio = (mode: string, extra: Partial<McpServer> = {}): McpServer => ({
  id: "fake",
  type: "stdio",
  command: process.execPath,
  args: [FAKE, mode],
  enabled: true,
  hasCredentials: true,
  ...extra,
});

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("McpProbeService", () => {
  let dir: string;
  let pidFile: string;
  let creds: McpCredentialsInput | null;
  let locks: McpExclusiveLocksService;
  let service: McpProbeService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-probe-test-"));
    pidFile = path.join(dir, "pid");
    creds = { env: { FAKE_SECRET: SECRET, FAKE_PIDFILE: pidFile } };
    locks = new McpExclusiveLocksService({ list: async () => [] } as never);
    const store = { read: async () => creds } as unknown as McpCredentialsStore;
    service = new McpProbeService(path.join(dir, "state"), store, locks);
    service.timeoutMs = 1_500;
    service.killGraceMs = 200;
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const pid = async () => Number(await fs.readFile(pidFile, "utf8"));

  it("lists the tools of a healthy stdio server, kills it after, and records the result", async () => {
    const result = await service.probe(stdio("ok"));
    expect(result.ok).toBe(true);
    expect(result.serverInfo).toEqual({ name: "fake-mcp", version: "0.0.1" });
    expect(result.tools?.map((t) => t.name)).toEqual(["echo"]);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    // Same env policy as a run: the operator token never reaches the server; cwd is a temp dir.
    const desc = result.tools?.[0]?.description ?? "";
    expect(desc).toContain("operator=absent");
    expect(desc).not.toContain(process.cwd());
    // Secrets are stripped from server-originated strings.
    expect(desc).toContain("secret=***");
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(isAlive(await pid())).toBe(false);

    expect(await service.last("fake")).toEqual(result);
    const raw = await fs.readFile(path.join(dir, "state", "fake.json"), "utf8");
    expect(raw).not.toContain(SECRET);
    await service.forget("fake");
    expect(await service.last("fake")).toBeUndefined();
  });

  it("times out a hanging server (that ignores SIGTERM) and SIGKILLs it", async () => {
    const result = await service.probe(stdio("hang"));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("No answer within");
    expect(isAlive(await pid())).toBe(false);
  });

  it("reports a crashing server with a secret-free stderr excerpt", async () => {
    const result = await service.probe(stdio("crash"));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("exited before answering");
    expect(result.error).toContain("boom: token *** rejected");
    expect(result.error).not.toContain(SECRET);
  });

  it("reports a command that does not exist", async () => {
    const result = await service.probe(stdio("ok", { command: "/nonexistent/zibby-mcp" }));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Could not start the command");
  });

  it("refuses a disabled server (recorded) and one a run holds (not recorded)", async () => {
    const busy = locks.tryAcquire(["fake"]);
    expect((await service.probe(stdio("ok", { exclusive: true }))).error).toContain("using");
    busy?.();
    expect(await service.last("fake")).toBeUndefined(); // "busy" never overwrites a last result
    expect((await service.probe(stdio("ok", { enabled: false }))).error).toContain("disabled");
    expect((await service.last("fake"))?.ok).toBe(false);
    await expect(fs.access(pidFile)).rejects.toThrow(); // nothing was ever started
  });

  describe("http", () => {
    const servers: http.Server[] = [];
    const listen = async (handler: http.RequestListener) => {
      const server = http.createServer(handler);
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    afterEach(async () => {
      await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
    });

    const httpServer = (url: string): McpServer => ({
      id: "remote",
      type: "http",
      url,
      enabled: true,
      hasCredentials: true,
    });

    it("does initialize + tools/list over streamable http with the stored token", async () => {
      creds = { authToken: SECRET };
      const auth: (string | undefined)[] = [];
      const base = await listen((req, res) => {
        if (req.method !== "POST") return void res.writeHead(405).end();
        auth.push(req.headers.authorization);
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const msg = JSON.parse(body) as { id?: number; method: string };
          if (msg.id === undefined) return void res.writeHead(202).end();
          const result =
            msg.method === "initialize"
              ? {
                  protocolVersion: "2025-06-18",
                  capabilities: { tools: {} },
                  serverInfo: { name: "remote", version: "2" },
                }
              : { tools: [{ name: "search", inputSchema: { type: "object" } }] };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
        });
      });
      const result = await service.probe(httpServer(`${base}/mcp`));
      expect(result).toMatchObject({ ok: true, tools: [{ name: "search" }] });
      expect(auth.every((a) => a === `Bearer ${SECRET}`)).toBe(true);
    });

    it("never follows a redirect — the other origin receives nothing", async () => {
      creds = { authToken: SECRET };
      let hits = 0;
      const other = await listen((_req, res) => {
        hits += 1;
        res.end();
      });
      const base = await listen((_req, res) => {
        res.writeHead(302, { location: `${other}/mcp` }).end();
      });
      const result = await service.probe(httpServer(`${base}/mcp`));
      expect(result.ok).toBe(false);
      expect(hits).toBe(0);
      expect(JSON.stringify(result)).not.toContain(SECRET);
    });
  });
});
