import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Note, SearchHit, Skill } from "@zibby/contracts";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AutomationsStorageService } from "../automations/automations.storage.service";
import { CommandsStorageService } from "../commands/commands.storage.service";
import { CompaniesStorageService } from "../companies/companies.storage.service";
import { LoopsStorageService } from "../loops/loops.storage.service";
import { HooksStorageService } from "../hooks/hooks.storage.service";
import { KbMcpAuthGuard } from "../kb/kb-mcp-auth.guard";
import { KbMcpAuthService } from "../kb/kb-mcp-auth.service";
import { IntegrationsStorageService } from "../integrations/integrations.storage.service";
import { McpServersStorageService } from "../mcp/mcp.storage.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { SkillsStorageService } from "../skills/skills.storage.service";
import { EntityMcpController } from "./entity-mcp.controller";
import { RUN_PROJECT_RESOLVER } from "./recall.helper";
import { VaultService } from "./vault.service";

const skillsList = vi.fn<() => Promise<Skill[]>>();
const search = vi.fn<(query: string, within?: readonly Note[]) => Promise<SearchHit[]>>();
const allNotes = vi.fn<() => Promise<Note[]>>();
const note = (id: string, title: string, frontmatter: Record<string, unknown>): Note => ({
  id,
  title,
  path: `wiki/meta/${id}.md`,
  tier: "memory",
  frontmatter,
  body: title,
  links: [],
  backlinks: [],
});
const emptyList = () => vi.fn().mockResolvedValue([]);
const projectIdForRun = vi.fn<(runId: string) => Promise<string | null>>();
const domainForRun = vi.fn<(runId: string) => Promise<"personal" | undefined>>();

/**
 * HTTP e2e for the entity-directory MCP server (Phase 106) — same minimal
 * testing-module shape as `../tasks/tasks-attachments.test.ts`: only the
 * controller + stubbed storage services, no full module tree. There is no
 * existing test for `ChatMcpController` to mirror (its transport wiring has
 * never been exercised end to end in this repo), so this drives the REAL
 * `StreamableHTTPServerTransport` over a real listening port with the MCP
 * SDK's own client (`Client` + `StreamableHTTPClientTransport`), rather than
 * hand-rolling the JSON-RPC framing — the surest way to prove the stateless
 * (`sessionIdGenerator: undefined`) wiring actually round-trips.
 */
async function buildApp(auth: KbMcpAuthService, withResolver: boolean) {
  const moduleRef = await Test.createTestingModule({
    controllers: [EntityMcpController],
    providers: [
      { provide: KbMcpAuthService, useValue: auth },
      KbMcpAuthGuard,
      { provide: VaultService, useValue: { search, allNotes } },
      { provide: SkillsStorageService, useValue: { list: skillsList } },
      { provide: McpServersStorageService, useValue: { list: emptyList() } },
      { provide: CommandsStorageService, useValue: { list: emptyList() } },
      { provide: HooksStorageService, useValue: { list: emptyList() } },
      { provide: ProjectsStorageService, useValue: { list: emptyList() } },
      { provide: CompaniesStorageService, useValue: { list: emptyList() } },
      { provide: IntegrationsStorageService, useValue: { list: emptyList() } },
      { provide: LoopsStorageService, useValue: { list: emptyList() } },
      { provide: AutomationsStorageService, useValue: { list: emptyList() } },
      ...(withResolver
        ? [{ provide: RUN_PROJECT_RESOLVER, useValue: { projectIdForRun, domainForRun } }]
        : []),
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  await app.listen(0);
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, baseUrl: `http://127.0.0.1:${port}` };
}

describe("POST /api/memory/mcp", () => {
  let app: INestApplication;
  let baseUrl: string;
  const auth = new KbMcpAuthService();

  beforeAll(async () => {
    ({ app, baseUrl } = await buildApp(auth, true));
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    skillsList.mockReset();
    search.mockReset();
    allNotes.mockReset();
    projectIdForRun.mockReset();
    domainForRun.mockReset();
  });

  /** Fresh MCP client + transport per call — the server is stateless, so each
   *  request starts its own session-less round trip (mirrors a real run). */
  async function connectClient(
    headers: Record<string, string> = {},
    url = baseUrl,
  ): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(`${url}/api/memory/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${auth.runBearerToken}`, ...headers } },
    });
    const client = new Client({ name: "entity-mcp-test-client", version: "1.0.0" });
    await client.connect(transport);
    return client;
  }

  function firstTextContent(result: unknown): string {
    const content = (result as { content: Array<{ type: "text"; text: string }> }).content;
    const first = content[0];
    if (!first) throw new Error("expected at least one text content block");
    return first.text;
  }

  it("401s a POST without the run bearer, and one with a wrong bearer", async () => {
    const none = await request(app.getHttpServer()).post("/api/memory/mcp").send({});
    expect(none.status).toBe(401);
    expect(none.body.message).toBe("Missing or malformed Authorization header.");
    const wrong = await request(app.getHttpServer())
      .post("/api/memory/mcp")
      .set("Authorization", "Bearer nope")
      .send({});
    expect(wrong.status).toBe(401);
    expect(wrong.body.message).toBe("Invalid token.");
  });

  it("rejects GET with a 405, Allow: POST, and a JSON-RPC -32000 body", async () => {
    const res = await request(app.getHttpServer()).get("/api/memory/mcp");
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe("POST");
    // `rejectGet` (mirroring `ChatMcpController` verbatim) writes the JSON-RPC
    // body via `res.end()` without a Content-Type header, so supertest doesn't
    // auto-parse it into `res.body` — parse the raw text instead.
    expect(JSON.parse(res.text)).toMatchObject({ jsonrpc: "2.0", error: { code: -32000 } });
  });

  it("serves a valid MCP tool list: list_entities + recall_memory", async () => {
    const client = await connectClient();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["list_entities", "recall_memory"]);
    // Run recall returns only the run's project (never Slack digests): don't offer them.
    expect(tools.find((t) => t.name === "recall_memory")?.description).not.toContain("Slack");
    await client.close();
  });

  it("list_entities reduces the storage service's catalog to id/name/description", async () => {
    skillsList.mockResolvedValue([
      { id: "graphify", name: "Graphify", desc: "Knowledge graph." },
    ] as Skill[]);

    const client = await connectClient();
    const result = await client.callTool({ name: "list_entities", arguments: { kind: "skills" } });
    expect(JSON.parse(firstTextContent(result))).toEqual([
      { id: "graphify", name: "Graphify", description: "Knowledge graph." },
    ]);
    await client.close();
  });

  it("list_entities filters by a case-insensitive substring over id/name/description", async () => {
    skillsList.mockResolvedValue([
      { id: "graphify", name: "Graphify", desc: "Knowledge graph." },
      { id: "design-system", name: "Design System", desc: "DS conventions." },
    ] as Skill[]);

    const client = await connectClient();
    const result = await client.callTool({
      name: "list_entities",
      arguments: { kind: "skills", query: "GRAPH" },
    });
    expect(JSON.parse(firstTextContent(result))).toEqual([
      { id: "graphify", name: "Graphify", description: "Knowledge graph." },
    ]);
    await client.close();
  });

  it("fails open: a storage hiccup returns [] instead of throwing the tool", async () => {
    skillsList.mockRejectedValue(new Error("disk on fire"));

    const client = await connectClient();
    const result = await client.callTool({ name: "list_entities", arguments: { kind: "skills" } });
    expect(result.isError).not.toBe(true);
    expect(JSON.parse(firstTextContent(result))).toEqual([]);
    await client.close();
  });

  it("recall_memory delegates to the vault search via the shared recall helper", async () => {
    search.mockResolvedValue([
      {
        id: "calendar-moc",
        title: "Calendar integration",
        tier: "memory",
        snippet: "service-account auth",
      },
    ]);

    const shared = {
      ...note("calendar-moc", "Calendar integration", { domain: "work" }),
      body: "service-account auth",
    };
    allNotes.mockResolvedValue([shared, note("home-moc", "Home", { domain: "personal" })]);

    const client = await connectClient();
    const result = await client.callTool({
      name: "recall_memory",
      arguments: { query: "calendar" },
    });
    const text = firstTextContent(result);
    expect(text).toContain("Calendar integration");
    expect(text).toContain("service-account auth");
    expect(search).toHaveBeenCalledWith("calendar", [shared]);
    await client.close();
  });

  describe("recall_memory scope", () => {
    const signed = () => ({
      "X-Zibby-Run-Id": "coder_1",
      "X-Zibby-Run-Sig": auth.signRunId("coder_1"),
    });

    async function recall(headers: Record<string, string>, url?: string): Promise<string> {
      allNotes.mockResolvedValue([
        note("work-moc", "global note", { domain: "work" }),
        note("home-moc", "unmarked note", {}),
        note("a", "acme note", { project: "acme" }),
      ]);
      // The search returns exactly what it was allowed to look at.
      search.mockImplementation(async (_q, within = []) =>
        within.map((n) => ({ id: n.id, title: n.title, tier: n.tier, snippet: n.title })),
      );
      const client = await connectClient(headers, url);
      const result = await client.callTool({ name: "recall_memory", arguments: { query: "q" } });
      await client.close();
      return firstTextContent(result);
    }

    it("adds the verified run's own project notes to the shared ones", async () => {
      projectIdForRun.mockResolvedValue("acme");
      const out = await recall(signed());
      expect(out).toContain("acme note");
      expect(out).toContain("global note");
      expect(out).toContain("unmarked note");
      expect(projectIdForRun).toHaveBeenCalledWith("coder_1");
    });

    it("reads a personal run's own indexes", async () => {
      projectIdForRun.mockResolvedValue(null);
      domainForRun.mockResolvedValue("personal");
      allNotes.mockResolvedValue([note("home-moc", "Home", { domain: "personal" })]);
      search.mockImplementation(async (_q, within = []) =>
        within.map((n) => ({ id: n.id, title: n.title, tier: n.tier, snippet: n.title })),
      );
      const client = await connectClient(signed());
      const result = await client.callTool({ name: "recall_memory", arguments: { query: "q" } });
      await client.close();
      expect(firstTextContent(result)).toContain("Home");
    });

    it("stays global without a verified run id", async () => {
      projectIdForRun.mockResolvedValue("acme");
      const unsigned: Record<string, string>[] = [{}, { "X-Zibby-Run-Id": "coder_1" }];
      for (const headers of unsigned) {
        const out = await recall(headers);
        expect(out).toContain("global note");
        expect(out).not.toContain("acme note");
      }
      expect(projectIdForRun).not.toHaveBeenCalled();
    });

    it("stays global when the resolver finds nothing or throws", async () => {
      projectIdForRun.mockResolvedValue(null);
      expect(await recall(signed())).not.toContain("acme note");
      projectIdForRun.mockRejectedValue(new Error("boom"));
      expect(await recall(signed())).not.toContain("acme note");
    });

    it("stays global when no resolver is provided", async () => {
      const bare = await buildApp(auth, false);
      try {
        const out = await recall(signed(), bare.baseUrl);
        expect(out).toContain("global note");
        expect(out).not.toContain("acme note");
      } finally {
        await bare.app.close();
      }
    });
  });
});
