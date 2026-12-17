import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ApprovalsService } from "../approvals/approvals.service";
import { DownloadToolsService } from "../downloads/download-tools.service";
import { KbMcpAuthGuard } from "../kb/kb-mcp-auth.guard";
import { KbMcpAuthService } from "../kb/kb-mcp-auth.service";
import { RunMcpController } from "./run-mcp.controller";
import { type DirectorToolsPort, GOAL_DIRECTOR_TOOLS } from "./run-mcp-director.port";

const DIRECTOR_TOOLS = [
  "goal_get",
  "catalog_list",
  "criteria_define",
  "ledger_write",
  "journal_append",
  "goal_act",
  "get_run",
  "request_verification",
  "finish_turn",
];
const OLD_TOOLS = ["ask_advisor", "ask_operator"];
/** Offered to every run with a verified run id. */
const DOWNLOAD_TOOLS = ["list_downloads", "propose_downloads", "search_downloads"];
const RUN_TOOLS = [...OLD_TOOLS, ...DOWNLOAD_TOOLS].sort();

const ref = { goalId: "g", instanceKey: "_", project: "", turn: 2 };
const registered = new Set(["goal-director_100"]);
const finishTurn = vi.fn(async () => ({ text: "Turn recorded." }));
const goalAct = vi.fn(async () => ({ text: "refused", isError: true }));
const port = {
  resolve: (id: string | undefined) => (id && registered.has(id) ? ref : null),
  goalGet: async () => ({ text: "{}" }),
  catalogList: async () => ({ text: "{}" }),
  criteriaDefine: async () => ({ text: "ok" }),
  ledgerWrite: async () => ({ text: "ok" }),
  journalAppend: async () => ({ text: "ok" }),
  goalAct,
  getRun: async () => ({ text: "{}" }),
  requestVerification: async () => ({ text: "ok" }),
  finishTurn,
} satisfies DirectorToolsPort;

describe("RunMcpController — director tools", () => {
  let app: INestApplication;
  let bare: INestApplication;
  let baseUrl: string;
  let bareUrl: string;
  let runToken: string;
  let chatToken: string;
  let bareToken: string;

  async function boot(withDirector: boolean) {
    const moduleRef = await Test.createTestingModule({
      controllers: [RunMcpController],
      providers: [
        { provide: ApprovalsService, useValue: { list: async () => [] } },
        ...(withDirector ? [{ provide: GOAL_DIRECTOR_TOOLS, useValue: port }] : []),
        { provide: DownloadToolsService, useValue: {} },
        KbMcpAuthService,
        KbMcpAuthGuard,
      ],
    }).compile();
    const nest = moduleRef.createNestApplication();
    await nest.init();
    await nest.listen(0);
    const { port: p } = nest.getHttpServer().address() as AddressInfo;
    const auth = moduleRef.get(KbMcpAuthService);
    return {
      nest,
      url: `http://127.0.0.1:${p}`,
      run: auth.runBearerToken,
      chat: auth.chatBearerToken,
    };
  }

  beforeAll(async () => {
    const a = await boot(true);
    ({ nest: app, url: baseUrl, run: runToken, chat: chatToken } = a);
    const b = await boot(false);
    ({ nest: bare, url: bareUrl, run: bareToken } = b);
  });
  afterAll(async () => {
    await app.close();
    await bare.close();
  });

  async function client(url: string, token: string, runId?: string, sig?: string | null) {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (runId) headers["X-Zibby-Run-Id"] = runId;
    // The signature a run's own config carries (same persisted key file as the apps under test).
    const signature = sig === undefined && runId ? new KbMcpAuthService().signRunId(runId) : sig;
    if (signature) headers["X-Zibby-Run-Sig"] = signature;
    const c = new Client({ name: "t", version: "1.0.0" });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(`${url}/api/runs/mcp`), {
        requestInit: { headers },
      }),
    );
    return c;
  }
  const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name).sort();

  it("a registered director run sees the director tools next to the old ones", async () => {
    const c = await client(baseUrl, runToken, "goal-director_100");
    expect(await names(c)).toEqual([...RUN_TOOLS, ...DIRECTOR_TOOLS].sort());
    const out = (await c.callTool({
      name: "finish_turn",
      arguments: { summary: "s", progress: true },
    })) as { content: Array<{ text: string }> };
    expect(out.content[0]?.text).toBe("Turn recorded.");
    expect(finishTurn).toHaveBeenCalledWith(ref, { summary: "s", progress: true });
    const refused = (await c.callTool({
      name: "goal_act",
      arguments: { action: { type: "done" } },
    })) as { isError?: boolean };
    expect(refused.isError).toBe(true);
    await c.close();
  });

  it("an unregistered run sees no director tools", async () => {
    for (const runId of ["orchestrator_100", "goal-director_999"]) {
      const c = await client(baseUrl, runToken, runId);
      expect(await names(c)).toEqual(RUN_TOOLS);
      await c.close();
    }
  });

  it("the chat token, a missing and a forged run id see exactly the old tools", async () => {
    for (const c of [
      await client(baseUrl, runToken),
      await client(baseUrl, chatToken, "goal-director_100"),
      // Another run naming the director's id, unsigned or with its own signature.
      await client(baseUrl, runToken, "goal-director_100", null),
      await client(
        baseUrl,
        runToken,
        "goal-director_100",
        new KbMcpAuthService().signRunId("orchestrator_100"),
      ),
    ]) {
      expect(await names(c)).toEqual(OLD_TOOLS);
      await c.close();
    }
  });

  it("without the goal engine mounted, even a director-looking run sees the old tools", async () => {
    const c = await client(bareUrl, bareToken, "goal-director_100");
    expect(await names(c)).toEqual(RUN_TOOLS);
    await c.close();
  });
});
