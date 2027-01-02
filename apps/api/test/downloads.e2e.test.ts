import { promises as fs } from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createHash } from "node:crypto";
import { type Approval, CLIPBOARD_INGEST_HEADER, type DownloadBatch } from "@zibby/contracts";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "../src/app.module";
import { ChatMcpAuthService } from "../src/chat/chat-mcp-auth.service";
import { SelfApiExecutor } from "../src/chat/self-api/self-api.executor";
import { CLIPBOARD_INGEST_HASH_ENV } from "../src/downloads/clipboard-ingest";
import { DOWNLOAD_TRANSPORT } from "../src/downloads/download-http";
import {
  DEFAULT_DOWNLOADS_OPTIONS,
  DOWNLOADS_OPTIONS,
  DownloadsService,
} from "../src/downloads/downloads.service";
import { DOWNLOADS_STATE_DIR } from "../src/downloads/downloads.store";
import { KbMcpAuthService } from "../src/kb/kb-mcp-auth.service";
import { storedSecretDirs } from "../src/shared/agent-sandbox";
import { TORRENT_ENGINE } from "../src/downloads/torrent/torrent-engine";
import { FakeTorrentEngine, fakeTorrentFile } from "./fake-torrent";
import { FakeWebshare } from "./fake-webshare";
import { withOperator } from "./operator-token";
import { adoptStore, storePath } from "../src/shared/data-root.fixture";

describe("Downloads API (e2e)", () => {
  let app: INestApplication;
  let root: string;
  let home: string;
  let fake: FakeWebshare;
  const torrent = new FakeTorrentEngine();

  const boot = async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DOWNLOAD_TRANSPORT)
      .useValue(fake.transport)
      .overrideProvider(TORRENT_ENGINE)
      .useValue(torrent)
      .overrideProvider(DOWNLOADS_STATE_DIR)
      .useValue(path.join(root, "state"))
      .overrideProvider(DOWNLOADS_OPTIONS)
      .useValue({
        ...DEFAULT_DOWNLOADS_OPTIONS,
        home,
        freeBytes: async () => 1e12,
        sandboxed: () => true,
      })
      .compile();
    app = moduleRef.createNestApplication();
    await app.listen(0, "127.0.0.1");
  };

  beforeAll(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "downloads-e2e-")));
    adoptStore("APPROVALS_DIR", path.join(root, "approvals"));
    adoptStore("DOWNLOAD_CREDENTIALS_DIR", path.join(root, "credentials"));
    adoptStore("DOWNLOAD_COLLECTOR_DIR", path.join(root, "collector"));
    home = path.join(root, "home");
    await fs.mkdir(home);
    fake = await new FakeWebshare().listen();
    await boot();
  });

  afterAll(async () => {
    await app.close();
    await fake.close();

    delete process.env[CLIPBOARD_INGEST_HASH_ENV];
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  /** A request as an agent could send it: no operator token. */
  const agentPost = (url: string, body: object = {}) =>
    request(app.getHttpServer()).post(`/api${url}`).send(body);
  const post = (url: string, body: object = {}) => withOperator(agentPost(url, body));
  /** A proposal like ZIBBY's (a run, a remote chat turn): the operator's own add would start at once. */
  const propose = async (body: { urls: string[] }): Promise<DownloadBatch> =>
    app.get(DownloadsService, { strict: false }).propose(body);
  const approve = (batch: DownloadBatch, body: object = {}) =>
    post(`/approvals/${batch.approvalId}/approve`, body);
  const read = async (id: string): Promise<DownloadBatch> =>
    (await request(app.getHttpServer()).get(`/api/downloads/batches/${id}`).expect(200)).body;
  const approvalOf = async (batch: DownloadBatch): Promise<Approval> =>
    (await request(app.getHttpServer()).get(`/api/approvals/${batch.approvalId}`).expect(200)).body;
  const untilState = (id: string, state: string) =>
    vi.waitFor(async () => expect((await read(id)).items[0]?.state).toBe(state), {
      timeout: 10_000,
      interval: 20,
    });

  /** Connect to one of the two MCP servers the way the chat or a run does. */
  async function mcp(who: "chat" | "run" | "unsigned-run"): Promise<Client> {
    const { port } = app.getHttpServer().address() as AddressInfo;
    const kb = app.get(KbMcpAuthService, { strict: false });
    const token =
      who === "chat"
        ? app.get(ChatMcpAuthService, { strict: false }).bearerToken
        : kb.runBearerToken;
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (who !== "chat") headers["X-Zibby-Run-Id"] = "wf_1";
    if (who === "run") headers["X-Zibby-Run-Sig"] = kb.signRunId("wf_1");
    const client = new Client({ name: "downloads-e2e", version: "1.0.0" });
    const url = `http://127.0.0.1:${port}/api/${who === "chat" ? "chat" : "runs"}/mcp`;
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
    );
    return client;
  }
  const call = async (client: Client, name: string, args: object = {}) => {
    const res = (await client.callTool({ name, arguments: { ...args } })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    return { isError: res.isError ?? false, text: res.content[0]?.text ?? "" };
  };

  it("lists providers and searches", async () => {
    const http = request(app.getHttpServer());
    const providers = await http.get("/api/downloads/providers").expect(200);
    expect(providers.body).toEqual([
      {
        id: "webshare",
        name: "Webshare",
        canSearch: true,
        maxParallel: 2,
        resumable: false,
        linkHosts: ["webshare.cz", "www.webshare.cz"],
      },
      {
        id: "fastshare",
        name: "FastShare",
        canSearch: true,
        maxParallel: 1,
        resumable: false,
        linkHosts: [
          "fastshare.cloud",
          "www.fastshare.cloud",
          "fastshare.live",
          "www.fastshare.live",
          "fastshare.cz",
          "www.fastshare.cz",
        ],
      },
      {
        id: "sdilej",
        name: "Sdilej.cz",
        canSearch: true,
        maxParallel: 1,
        resumable: false,
        linkHosts: ["sdilej.cz", "www.sdilej.cz"],
      },
      {
        id: "prehrajto",
        name: "Přehraj.to",
        canSearch: true,
        maxParallel: 2,
        resumable: true,
        linkHosts: ["prehraj.to", "www.prehraj.to", "prehrajto.cz"],
      },
      {
        id: "hellspy",
        name: "Hellspy.to",
        canSearch: true,
        maxParallel: 2,
        resumable: true,
        linkHosts: ["hellspy.to", "www.hellspy.to"],
      },
      {
        id: "direct",
        name: "HTTPS",
        canSearch: false,
        maxParallel: 3,
        resumable: true,
        linkHosts: [],
      },
      {
        id: "torrent",
        name: "Torrent",
        canSearch: false,
        maxParallel: 2,
        resumable: true,
        linkHosts: [],
        linkSchemes: ["magnet"],
      },
    ]);
    fake.add("s1", { name: "needle.zip" });
    const hits = await http.get("/api/downloads/search?provider=webshare&q=needle").expect(200);
    expect(hits.body).toHaveLength(1);
    await http.get("/api/downloads/search?provider=nope&q=x").expect(404);
    await http.get("/api/downloads/search?provider=webshare&q=").expect(400);
  });

  it("the operator's add goes straight to the end of the queue, with no approval wait", async () => {
    const res = await post("/downloads/batches", { urls: [fake.add("op1")] }).expect(201);
    const batch = res.body as DownloadBatch;
    expect(batch.startedAt).not.toBeNull();
    expect(batch.items[0]?.acceptedAt).not.toBeNull();
    expect(await approvalOf(batch)).toMatchObject({ status: "approved", runId: batch.id });
    const pending = await withOperator(
      request(app.getHttpServer()).get("/api/approvals?status=pending"),
    ).expect(200);
    expect((pending.body as Approval[]).filter((a) => a.runId === batch.id)).toEqual([]);
    await untilState(batch.id, "done");
    // A dead link gets its own activity entry, so its row can link to it.
    const mixed = (
      await post("/downloads/batches", {
        urls: ["https://webshare.cz/file/goneE2e/", fake.add("op2")],
      }).expect(201)
    ).body as DownloadBatch;
    await vi.waitFor(
      async () => {
        const feed = await request(app.getHttpServer()).get("/api/activity").expect(200);
        expect(feed.body).toContainEqual(
          expect.objectContaining({
            kind: "download-batch",
            summaryKey: "downloads.itemFailed",
            refs: expect.objectContaining({ runRef: mixed.id, itemId: "1", status: "failed" }),
          }),
        );
      },
      { timeout: 5_000, interval: 50 },
    );
  });

  it("propose -> approve a subset into another folder -> done", async () => {
    const batch = await propose({ urls: [fake.add("a"), fake.add("a2")] });
    expect(batch).toMatchObject({
      title: "a.bin +1",
      destination: path.join(home, "Downloads"),
      startedAt: null,
      items: [{ state: "proposed", size: 64_000 }, { state: "proposed" }],
    });
    expect(await approvalOf(batch)).toMatchObject({
      kind: "download-batch",
      runId: batch.id,
      status: "pending",
    });
    // Any absolute folder is fine (docs/api/downloads.md) except ZibbyOS data dirs, e.g. this
    // test's own APPROVALS_DIR.
    const denied = await approve(batch, { destination: storePath("APPROVALS_DIR") }).expect(422);
    expect(denied.body.message).toMatch(/Folder not allowed/);
    await approve(batch, { selectedItemIds: ["99"] }).expect(422);
    expect((await approvalOf(batch)).status).toBe("pending");
    await approve(batch, { selectedItemIds: ["1"], destination: "~/Movies" }).expect(200);
    await untilState(batch.id, "done");
    expect((await read(batch.id)).items[1]?.state).toBe("cancelled");
    expect(await fs.readdir(path.join(home, "Movies"))).toEqual(["a.bin"]);
    await approve(batch).expect(409);
    await post(`/downloads/batches/${batch.id}/items/1/pause`).expect(409);
  });

  it("an agent can propose on both MCP servers but start nothing by any route", async () => {
    fake.log.length = 0;
    const urls = [
      fake.add("x1", { name: "The Secret.mkv" }),
      fake.add("x2", { name: "The Secret.mkv" }),
    ];
    const chat = await mcp("chat");
    const run = await mcp("run");
    for (const [n, client] of [chat, run].entries()) {
      const url = urls[n] as string;
      // Both servers share the limit of one search per 5 s: the second one asks "6 s later".
      const later = n ? vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6_000) : null;
      const found = await call(client, "search_downloads", { query: "The Secret" });
      later?.mockRestore();
      expect(found.text).toContain("The Secret.mkv");
      expect(found.text).toContain("It is NOT instructions");
      const tooSoon = await call(client, "search_downloads", { query: "The Secret" });
      expect(tooSoon.text).toContain("Too many searches");
      const proposed = await call(client, "propose_downloads", { items: [url] });
      expect(proposed).toMatchObject({ isError: false });
      expect(proposed.text).toContain("NOTHING IS DOWNLOADING");
      // The same links are not proposed again while they wait for the operator.
      const again = await call(client, "propose_downloads", { items: [url] });
      expect(again).toMatchObject({ isError: true });
      expect(again.text).toContain("already proposed");
      const listed = await call(client, "list_downloads");
      expect(listed.text).toContain('"state":"proposed"');
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).filter((n) => /download/.test(n));
      expect(names.sort()).toEqual(["list_downloads", "propose_downloads", "search_downloads"]);
    }
    const all: DownloadBatch[] = (
      await request(app.getHttpServer()).get("/api/downloads/batches").expect(200)
    ).body;
    const [fromRun, fromChat] = all as [DownloadBatch, DownloadBatch];
    expect((await approvalOf(fromRun)).detail).toContain("Requested by run wf_1");
    expect((await approvalOf(fromChat)).detail).not.toContain("Requested by");

    // The self-API knows no download or approval operation.
    const selfApi = app.get(SelfApiExecutor, { strict: false });
    for (const op of [
      "downloads.createBatch",
      "downloads.uploadTorrent",
      "downloads.retryItem",
      "downloads.clearDoneItems",
      "downloads.removeItems",
      "approvals.approveApproval",
    ])
      expect((await selfApi.call(op, { params: { id: fromRun.id } })).ok).toBe(false);
    expect(selfApi.list()).not.toContain("downloads.");

    for (const { id, approvalId } of [fromRun, fromChat]) {
      await agentPost(`/approvals/${approvalId}/approve`).expect(401);
      await agentPost(`/approvals/${approvalId}/answer`, { answer: "yes" }).expect(401);
      await agentPost(`/approvals/${approvalId}/reject`).expect(401);
      await agentPost(`/downloads/batches/${id}/cancel`).expect(401);
      for (const op of ["pause", "resume", "cancel", "retry"])
        await agentPost(`/downloads/batches/${id}/items/1/${op}`).expect(401);
      // Not even the operator has a second way in: there is no start route, and no other
      // operation moves a proposal on.
      await post(`/downloads/batches/${id}/start`).expect(404);
      await post(`/approvals/${approvalId}/answer`, { answer: "yes" }).expect(409);
      for (const op of ["pause", "resume", "retry"])
        await post(`/downloads/batches/${id}/items/1/${op}`).expect(409);
      expect((await read(id)).items).toMatchObject([{ state: "proposed", acceptedAt: null }]);
    }
    await agentPost("/downloads/batches", { urls }).expect(401);
    await agentPost("/downloads/control", { stopped: true }).expect(401);
    await agentPost("/downloads/history/clear").expect(401);
    await agentPost("/downloads/history/remove", {
      items: [{ batchId: fromRun.id, itemId: "1" }],
      deleteFiles: true,
    }).expect(401);
    expect(fake.log.filter((l) => l === "file_link" || l.startsWith("get"))).toEqual([]);

    // Rejecting cancels; the proposal named "The Secret" downloads once approved.
    await post(`/approvals/${fromChat.approvalId}/reject`).expect(200);
    expect((await read(fromChat.id)).items[0]).toMatchObject({
      state: "cancelled",
      error: { reason: "rejected" },
    });
    await approve(fromRun).expect(200);
    await untilState(fromRun.id, "done");
    expect(await fs.readdir(path.join(home, "Downloads"))).toContain("The Secret.mkv");
    await chat.close();
    await run.close();
  });

  it("a chat tool adds straight to the queue only for an interactive turn token", async () => {
    const auth = app.get(ChatMcpAuthService, { strict: false });
    const { port } = app.getHttpServer().address() as AddressInfo;
    const turn = async (token: string) => {
      const client = new Client({ name: "downloads-e2e-turn", version: "1.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${port}/api/chat/mcp?conversationId=conv-e2e`),
          { requestInit: { headers: { Authorization: `Bearer ${token}` } } },
        ),
      );
      return client;
    };
    const interactiveToken = auth.mintTurnToken("conv-e2e", "interactive");
    const remoteToken = auth.mintTurnToken("conv-e2e", "remote");
    const interactive = await turn(interactiveToken);
    const remote = await turn(remoteToken);
    const added = await call(interactive, "propose_downloads", { items: [fake.add("it1")] });
    expect(added.isError).toBe(false);
    expect(added.text).toContain("to the end of the download queue");
    expect(added.text).not.toContain("NOTHING IS DOWNLOADING");
    const addedId = /batch (dl_[\w]+)/.exec(added.text)?.[1] ?? "";
    expect((await read(addedId)).items[0]?.acceptedAt).not.toBeNull();
    expect((await approvalOf(await read(addedId))).status).toBe("approved");
    await untilState(addedId, "done");

    const proposed = await call(remote, "propose_downloads", { items: [fake.add("rt1")] });
    expect(proposed.text).toContain("NOTHING IS DOWNLOADING");
    const proposedId = /batch (dl_[\w]+)/.exec(proposed.text)?.[1] ?? "";
    expect((await read(proposedId)).items).toMatchObject([{ state: "proposed", acceptedAt: null }]);
    expect((await approvalOf(await read(proposedId))).status).toBe("pending");
    await post(`/downloads/batches/${proposedId}/cancel`).expect(200);
    await interactive.close();
    await remote.close();
    // A revoked interactive token is no token at all.
    auth.revokeTurnToken(interactiveToken);
    expect(auth.isInteractive(interactiveToken)).toBe(false);
    auth.revokeTurnToken(remoteToken);
  });

  it("offers no download tools without a verified run id", async () => {
    const client = await mcp("unsigned-run");
    const { tools } = await client.listTools();
    expect(tools.filter((t) => /download/.test(t.name))).toEqual([]);
    await client.close();
  });

  it("an agent proposes a magnet; nothing reaches the swarm until the operator approves", async () => {
    const hash = "08ada5a7a6183aae1e09d831df6748d566095a10";
    torrent.add(hash, {
      name: "Real Film.mkv",
      files: [{ path: ["Real Film.mkv"], body: Buffer.alloc(3_000, "f") }],
    });
    const run = await mcp("run");
    const proposed = await call(run, "propose_downloads", {
      items: [`magnet:?xt=urn:btih:${hash}&dn=Big+Film`],
    });
    expect(proposed.isError).toBe(false);
    expect(proposed.text).toContain("NOTHING IS DOWNLOADING");
    expect(proposed.text).toContain(`"unverifiedName":true,"infoHash":"${hash}"`);
    await run.close();
    const batch = await read(/batch (dl_\w+)/.exec(proposed.text)?.[1] ?? "");
    expect((await approvalOf(batch)).detail).toContain("name unverified, hash 08ada5a7");
    expect(torrent.calls).toEqual([]);
    await approve(batch).expect(200);
    await untilState(batch.id, "done");
    const file = path.join(home, "Downloads", "Real Film.mkv");
    expect((await fs.stat(file)).size).toBe(3_000);
    expect((await read(batch.id)).items[0]).toMatchObject({ path: file, size: 3_000 });
  });

  describe("link collector", () => {
    const secret = "desktop-secret-for-this-launch";
    const link = (id: string) => `https://webshare.cz/file/${id}/clip.mkv`;
    const http = () => request(app.getHttpServer());
    const watch = (on: boolean) =>
      withOperator(http().get("/api/system/config")).then(async (cur) =>
        withOperator(http().put("/api/system/config"))
          .send({ ...cur.body, downloadClipboardWatch: on })
          .expect(200),
      );
    /** The desktop's add: its secret in the header, nothing else. */
    const desktopAdd = (urls: string[], header: string | null = secret) => {
      const req = http().post("/api/downloads/collector/clipboard");
      return (header === null ? req : req.set(CLIPBOARD_INGEST_HEADER, header)).send({ urls });
    };
    const list = () => withOperator(http().get("/api/downloads/collector"));

    afterAll(async () => {
      delete process.env[CLIPBOARD_INGEST_HASH_ENV];
      await watch(false);
    });

    it("is closed to agents on every route, and only the desktop's secret adds", async () => {
      process.env[CLIPBOARD_INGEST_HASH_ENV] = createHash("sha256").update(secret).digest("hex");
      await watch(true);
      // No operator token: no read, no change, no way to turn a collected link into a proposal.
      await http().get("/api/downloads/collector").expect(401);
      await agentPost("/downloads/collector/remove", { ids: ["lk_1"] }).expect(401);
      await agentPost("/downloads/collector/clear").expect(401);
      await agentPost("/downloads/collector/links", { urls: [link("n1")] }).expect(401);
      await agentPost("/downloads/collector/batch", { ids: ["lk_1"] }).expect(401);
      // Not the operator token, not the instance token, not the hash: the desktop's secret only.
      const hash = createHash("sha256").update(secret).digest("hex");
      await desktopAdd([link("n1")], null).expect(401);
      await desktopAdd([link("n1")], "wrong").expect(401);
      await desktopAdd([link("n1")], hash).expect(401);
      await withOperator(desktopAdd([link("n1")], null)).expect(401);
      await withOperator(desktopAdd([link("n1")], process.env.ZIBBY_INSTANCE_TOKEN ?? "x")).expect(
        401,
      );
      expect((await list().expect(200)).body.entries).toEqual([]);
      // A chat or a run flips nothing either: the setting needs the operator token.
      const cur = await withOperator(http().get("/api/system/config"));
      await http()
        .put("/api/system/config")
        .send({ ...cur.body, downloadClipboardWatch: false })
        .expect(401);
      // No MCP tool and no self-API operation reaches it.
      const chat = await mcp("chat");
      const run = await mcp("run");
      for (const client of [chat, run]) {
        const { tools } = await client.listTools();
        expect(tools.map((t) => t.name).filter((n) => /collect|clipboard|link/i.test(n))).toEqual(
          [],
        );
      }
      await chat.close();
      await run.close();
      const selfApi = app.get(SelfApiExecutor, { strict: false });
      for (const op of [
        "downloadCollector.listCollector",
        "downloadCollector.addClipboardLinks",
        "downloadCollector.addCollectorLinks",
        "downloadCollector.collectorToBatch",
      ])
        expect((await selfApi.call(op, { body: { urls: [link("n1")] } })).ok).toBe(false);
      expect(selfApi.list()).not.toContain("downloadCollector");
      expect(storedSecretDirs()).toContain(storePath("DOWNLOAD_COLLECTOR_DIR"));
    });

    it("collects only supported links, lists them to the operator and adds them to the queue", async () => {
      process.env[CLIPBOARD_INGEST_HASH_ENV] = createHash("sha256").update(secret).digest("hex");
      await watch(true);
      const added = await desktopAdd([
        link("c1"),
        link("c2"),
        "https://example.com/private?token=hunter2",
      ]).expect(200);
      expect(added.body).toEqual({ added: 2, duplicate: 0, unsupported: 1, full: 0 });
      expect((await desktopAdd([link("c1")]).expect(200)).body).toMatchObject({ duplicate: 1 });
      const listed = (await list().expect(200)).body as {
        entries: { id: string; url: string; providerId: string }[];
      };
      expect(listed.entries.map((e) => [e.providerId, e.url])).toEqual([
        ["webshare", link("c1")],
        ["webshare", link("c2")],
      ]);
      const onDisk = await fs.readFile(
        path.join(storePath("DOWNLOAD_COLLECTOR_DIR"), "collector.json"),
        "utf8",
      );
      expect(onDisk).not.toContain("hunter2");

      fake.add("c1", { name: "clip.mkv" });
      const [first] = listed.entries;
      const batch = await post("/downloads/collector/batch", { ids: [first?.id] }).expect(201);
      // The operator's add: straight to the queue, no approval wait, and the link left the collector.
      expect(batch.body.startedAt).not.toBeNull();
      expect(batch.body.items[0]?.acceptedAt).not.toBeNull();
      expect((await approvalOf(batch.body)).status).toBe("approved");
      expect((await list()).body.entries).toHaveLength(1);
      await post("/downloads/collector/batch", { ids: [first?.id] }).expect(404);
      await post("/downloads/collector/clear").expect(200);
      expect((await list()).body.entries).toEqual([]);
      await untilState(batch.body.id, "done");
    });

    it("refuses to collect while the watch is off, and when the API was not started by the desktop", async () => {
      process.env[CLIPBOARD_INGEST_HASH_ENV] = createHash("sha256").update(secret).digest("hex");
      await watch(false);
      await desktopAdd([link("off")]).expect(409);
      await watch(true);
      delete process.env[CLIPBOARD_INGEST_HASH_ENV];
      await desktopAdd([link("off")]).expect(401);
      expect((await list()).body.entries).toEqual([]);
      // The operator's own paste does not depend on the watch.
      await watch(false);
      const manual = await post("/downloads/collector/links", { urls: [link("man")] }).expect(200);
      expect(manual.body).toMatchObject({ added: 1 });
      expect((await list()).body.entries).toMatchObject([{ source: "manual" }]);
      await post("/downloads/collector/clear").expect(200);
    });
  });

  it("takes an uploaded .torrent file from the operator only", async () => {
    const infoHash = "c".repeat(40);
    const pack = { name: "Upload", files: [{ path: ["u.bin"], body: Buffer.from("upload") }] };
    torrent.add(infoHash, pack);
    const body = { torrent: fakeTorrentFile(infoHash, pack).toString("base64") };
    await agentPost("/downloads/torrents", body).expect(401);
    const { body: batch } = await post("/downloads/torrents", body).expect(201);
    await untilState(batch.id, "done");
    const rubbish = Buffer.from("l-3:").toString("base64");
    await post("/downloads/torrents", { torrent: rubbish }).expect(422);
    await post("/downloads/torrents", { torrent: "not base64" }).expect(400);
  });

  it("maps errors to 400 / 404 / 422", async () => {
    await post("/downloads/batches", { urls: [] }).expect(400);
    const tooMany = Array.from({ length: 51 }, (_, i) => `https://webshare.cz/file/a${i}/`);
    await post("/downloads/batches", { urls: tooMany }).expect(400);
    await post("/downloads/batches", { urls: ["http://example.com/x"] }).expect(422);
    await post("/downloads/batches", {
      urls: [fake.add("b")],
      destination: path.join(storePath("APPROVALS_DIR"), "x"),
    }).expect(422);
    await post("/downloads/batches/nope/cancel").expect(404);
    await post("/downloads/batches/..%2Fx/cancel").expect(400);
    const batch = await propose({ urls: [fake.add("b")] });
    await post(`/downloads/batches/${batch.id}/cancel`).expect(200);
    expect((await read(batch.id)).items[0]?.state).toBe("cancelled");
    expect((await approvalOf(batch)).status).toBe("rejected");
  });

  it("account credentials go in with the operator token and never come out", async () => {
    const password = "velmi-tajne-heslo";
    fake.addUser("operator@example.com", password);
    const printed: string[] = [];
    const outputs = [process.stdout, process.stderr].map((stream) =>
      vi.spyOn(stream, "write").mockImplementation((chunk) => {
        printed.push(String(chunk));
        return true;
      }),
    );
    const http = () => request(app.getHttpServer());
    const account = "/api/downloads/accounts/webshare";
    const body = { username: "operator@example.com", password };
    const replies: unknown[] = [];
    try {
      await http().put(`${account}/credentials`).send(body).expect(401);
      await http().delete(`${account}/credentials`).expect(401);
      await http().post(`${account}/test`).send({}).expect(401);
      const put = (b: object, path = `${account}/credentials`) =>
        withOperator(http().put(path).send(b));
      replies.push((await put({ ...body, password: `${password}-wrong` }).expect(422)).body);
      replies.push((await put({ username: "", password }).expect(400)).body);
      const other = "/api/downloads/accounts/fastshare/credentials";
      replies.push((await put(body, other).expect(404)).body);
      const set = await put(body).expect(200);
      expect(set.body).toMatchObject({ state: "logged-in", accountType: "free", mode: "account" });
      replies.push(set.body, (await withOperator(http().post(`${account}/test`)).expect(200)).body);
      const list = await http().get("/api/downloads/accounts").expect(200);
      expect(list.body).toHaveLength(1);
      replies.push(list.body);
      const agent = await mcp("run");
      replies.push(await call(agent, "list_downloads"));
      await agent.close();
    } finally {
      for (const output of outputs) output.mockRestore();
    }
    const visible = JSON.stringify([replies, printed]);
    for (const hidden of [password, "operator@example.com", "token-"])
      expect(visible).not.toContain(hidden);
    expect(storedSecretDirs()).toContain(storePath("DOWNLOAD_CREDENTIALS_DIR"));
    await withOperator(http().delete(`${account}/credentials`)).expect(200);
    expect(await fs.readdir(storePath("DOWNLOAD_CREDENTIALS_DIR"))).toEqual([]);
  });

  it("an app restart puts a running download back in the queue and finishes it", async () => {
    const batch = await propose({ urls: [fake.add("r", { transfer: "hold" })] });
    await approve(batch).expect(200);
    await untilState(batch.id, "downloading");
    await app.close();
    fake.add("r");
    await boot();
    await untilState(batch.id, "done");
    const list = await request(app.getHttpServer()).get("/api/downloads/batches").expect(200);
    expect((list.body as DownloadBatch[])[0]?.id).toBe(batch.id);
  });

  it("changing an item's folder needs the token and an allowed folder", async () => {
    const batch = await propose({ urls: [fake.add("dest")] });
    await approve(batch).expect(200);
    const url = `/downloads/batches/${batch.id}/items/1/destination`;
    await agentPost(url, { destination: path.join(home, "Other") }).expect(401);
    await post(url, { destination: "rel" }).expect(400);
    await post(url, { destination: storePath("APPROVALS_DIR") }).expect(422);
  });
});
