import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { DownloadBatch } from "@zibby/contracts";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "../src/app.module";
import { DOWNLOAD_TRANSPORT } from "../src/downloads/download-http";
import { DEFAULT_DOWNLOADS_OPTIONS, DOWNLOADS_OPTIONS } from "../src/downloads/downloads.service";
import { DOWNLOADS_STATE_DIR } from "../src/downloads/downloads.store";
import { FakeWebshare } from "./fake-webshare";

describe("Downloads API (e2e)", () => {
  let app: INestApplication;
  let root: string;
  let home: string;
  let fake: FakeWebshare;

  const boot = async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DOWNLOAD_TRANSPORT)
      .useValue(fake.transport)
      .overrideProvider(DOWNLOADS_STATE_DIR)
      .useValue(path.join(root, "state"))
      .overrideProvider(DOWNLOADS_OPTIONS)
      .useValue({ ...DEFAULT_DOWNLOADS_OPTIONS, home, freeBytes: async () => 1e12 })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  };

  beforeAll(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "downloads-e2e-")));
    home = path.join(root, "home");
    await fs.mkdir(home);
    fake = await new FakeWebshare().listen();
    await boot();
  });

  afterAll(async () => {
    await app.close();
    await fake.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const post = (url: string, body: object = {}) =>
    request(app.getHttpServer()).post(`/api/downloads${url}`).send(body);
  const read = async (id: string): Promise<DownloadBatch> =>
    (await request(app.getHttpServer()).get(`/api/downloads/batches/${id}`).expect(200)).body;
  const untilState = (id: string, state: string) =>
    vi.waitFor(async () => expect((await read(id)).items[0]?.state).toBe(state), {
      timeout: 10_000,
      interval: 20,
    });

  it("lists providers and searches", async () => {
    const http = request(app.getHttpServer());
    const providers = await http.get("/api/downloads/providers").expect(200);
    expect(providers.body).toEqual([
      { id: "webshare", name: "Webshare", canSearch: true, maxParallel: 2, resumable: false },
    ]);
    fake.add("s1", { name: "needle.zip" });
    const hits = await http.get("/api/downloads/search?provider=webshare&q=needle").expect(200);
    expect(hits.body).toHaveLength(1);
    await http.get("/api/downloads/search?provider=nope&q=x").expect(404);
    await http.get("/api/downloads/search?provider=webshare&q=").expect(400);
  });

  it("propose -> start -> done, over HTTP", async () => {
    const { body: batch } = await post("/batches", { urls: [fake.add("a")] }).expect(201);
    expect(batch).toMatchObject({
      title: "a.bin",
      destination: path.join(home, "Downloads"),
      startedAt: null,
      items: [{ state: "proposed", size: 64_000 }],
    });
    expect(fake.count("get a")).toBe(0);
    await post(`/batches/${batch.id}/start`).expect(200);
    await untilState(batch.id, "done");
    expect(await fs.readFile(path.join(home, "Downloads", "a.bin"))).toEqual(
      fake.files.get("a")?.body,
    );
    await post(`/batches/${batch.id}/start`).expect(409);
    await post(`/batches/${batch.id}/items/1/pause`).expect(409);
  });

  it("maps errors to 400 / 404 / 422", async () => {
    await post("/batches", { urls: [] }).expect(400);
    await post("/batches", { urls: ["https://example.com/x"] }).expect(422);
    await post("/batches", { urls: [fake.add("b")], destination: "/etc" }).expect(422);
    await post("/batches/nope/start").expect(404);
    await post("/batches/..%2Fx/start").expect(400);
    const { body: batch } = await post("/batches", { urls: [fake.add("b")] }).expect(201);
    await post(`/batches/${batch.id}/start`, { itemIds: ["99"] }).expect(404);
    await post(`/batches/${batch.id}/start`, { destination: "~/.ssh" }).expect(422);
    await post(`/batches/${batch.id}/items/1/retry`).expect(409);
    await post(`/batches/${batch.id}/cancel`).expect(200);
    expect((await read(batch.id)).items[0]?.state).toBe("cancelled");
  });

  it("an app restart puts a running download back in the queue and finishes it", async () => {
    const { body: batch } = await post("/batches", {
      urls: [fake.add("r", { transfer: "hold" })],
    }).expect(201);
    await post(`/batches/${batch.id}/start`).expect(200);
    await untilState(batch.id, "downloading");
    await app.close();
    fake.add("r");
    await boot();
    await untilState(batch.id, "done");
    const list = await request(app.getHttpServer()).get("/api/downloads/batches").expect(200);
    expect((list.body as DownloadBatch[])[0]?.id).toBe(batch.id);
  });
});
