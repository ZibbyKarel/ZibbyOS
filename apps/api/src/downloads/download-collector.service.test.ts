import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { type DownloadBatch, MAX_COLLECTOR_ENTRIES } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import { DownloadCollectorService } from "./download-collector.service";
import { DownloadCollectorStore } from "./download-collector.store";
import { DownloadEventsService } from "./download-events.service";
import type { DownloadHttp } from "./download-http";
import { DownloadConflictError, DownloadNotFoundError } from "./downloads.errors";
import type { DownloadsService } from "./downloads.service";
import { FastshareProvider } from "./providers/fastshare.provider";
import { WebshareProvider } from "./providers/webshare.provider";

const WS = (id: string) => `https://webshare.cz/file/${id}/name`;
const FS = (id: number) => `https://fastshare.cloud/${id}/name`;

describe("DownloadCollectorService", () => {
  let dir: string;
  let queued: string[];
  let propose: ReturnType<typeof vi.fn>;
  let events: DownloadEventsService;
  let changes: number;
  let secondary: boolean;

  function make(watch = true) {
    const http = {} as DownloadHttp;
    const downloads = {
      openUrls: () => queued,
      assertPrimary: () => {
        if (secondary)
          throw new DownloadConflictError("Downloads are managed by the primary instance");
      },
      propose,
    } as unknown as DownloadsService;
    return new DownloadCollectorService(
      new DownloadCollectorStore(dir),
      fakeSystemConfigStore({ downloadClipboardWatch: watch }),
      events,
      downloads,
      [new WebshareProvider(http), new FastshareProvider(http)],
    );
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "collector-"));
    queued = [];
    propose = vi.fn(async (input: { urls: string[] }) => ({ id: "dl_1", items: input.urls }));
    events = new DownloadEventsService();
    changes = 0;
    secondary = false;
    events.onCollectorChange(() => changes++);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("collects links of every supported provider and names the provider", async () => {
    const service = make();
    const result = await service.ingest([WS("a1"), FS(7)]);
    expect(result).toEqual({ added: 2, duplicate: 0, unsupported: 0, full: 0 });
    const { entries } = await service.list();
    expect(entries.map((e) => [e.providerId, e.url, e.source])).toEqual([
      ["webshare", WS("a1"), "clipboard"],
      ["fastshare", FS(7), "clipboard"],
    ]);
    expect(entries[0]?.capturedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(changes).toBe(1);
  });

  it("counts, never stores, what no provider supports", async () => {
    const service = make();
    const result = await service.ingest([
      "https://example.com/secret-page?token=hunter2",
      "http://webshare.cz/file/a1/x",
      "not a url",
      "https://user:pw@webshare.cz/file/a1/x",
      WS("ok"),
    ]);
    expect(result).toEqual({ added: 1, duplicate: 0, unsupported: 4, full: 0 });
    const onDisk = readFileSync(path.join(dir, "collector.json"), "utf8");
    expect(onDisk).not.toMatch(/hunter2|example\.com|user:pw/);
  });

  it("skips a link already collected, in any spelling of it", async () => {
    const service = make();
    await service.ingest([WS("a1")]);
    const result = await service.ingest([
      WS("a1"),
      "https://www.webshare.cz/file/a1/name/",
      WS("a2"),
      WS("a2"),
    ]);
    expect(result).toEqual({ added: 1, duplicate: 3, unsupported: 0, full: 0 });
    expect((await service.list()).entries).toHaveLength(2);
  });

  it("treats links to the same file as duplicates: slug, fragment form, host variant", async () => {
    const service = make();
    const result = await service.ingest([
      "https://webshare.cz/#/file/Ab12/name-a",
      "https://webshare.cz/#/file/Ab12/name-b",
      "https://webshare.cz/file/Ab12/",
      "https://www.webshare.cz/file/Ab12",
      "https://webshare.cz/file/ab12/name",
      "https://fastshare.cloud/35/a.tgz",
      "https://www.fastshare.cz/35/other-name",
      "https://fastshare.live/35/",
      "https://fastshare.cloud/36/a.tgz",
      `https://fastshare.cloud/${"a1".repeat(16)}`,
      `https://fastshare.cz/${"a1".repeat(16)}/`,
    ]);
    expect(result).toEqual({ added: 5, duplicate: 6, unsupported: 0, full: 0 });
  });

  it("compares the queue by the same key, so another spelling of a queued file is skipped", async () => {
    queued = ["https://webshare.cz/#/file/q1/one", "https://fastshare.cz/9/x"];
    const service = make();
    expect(
      await service.ingest(["https://webshare.cz/file/q1/two", "https://fastshare.cloud/9/y"]),
    ).toMatchObject({ added: 0, duplicate: 2 });
  });

  it("skips a link that is already waiting or running in the download queue", async () => {
    queued = [WS("busy")];
    const service = make();
    expect(await service.ingest([WS("busy"), WS("fresh")])).toMatchObject({
      added: 1,
      duplicate: 1,
    });
  });

  it("refuses new links when full and drops nothing collected", async () => {
    const service = make();
    for (let from = 0; from < MAX_COLLECTOR_ENTRIES; from += 50)
      await service.ingest(Array.from({ length: 50 }, (_, i) => WS(`f${from + i}`)));
    expect((await service.list()).entries).toHaveLength(MAX_COLLECTOR_ENTRIES);
    expect(await service.ingest([WS("late")])).toEqual({
      added: 0,
      duplicate: 0,
      unsupported: 0,
      full: 1,
    });
    expect((await service.list()).entries[0]?.url).toBe(WS("f0"));
  });

  it("refuses everything while the watch is off", async () => {
    const service = make(false);
    await expect(service.ingest([WS("a1")])).rejects.toBeInstanceOf(DownloadConflictError);
    expect((await service.list()).entries).toEqual([]);
  });

  it("serialises parallel adds without losing one", async () => {
    const service = make();
    await Promise.all(Array.from({ length: 10 }, (_, i) => service.ingest([WS(`p${i}`)])));
    expect((await service.list()).entries).toHaveLength(10);
  });

  it("removes some entries, and clears all", async () => {
    const service = make();
    await service.ingest([WS("a"), WS("b"), WS("c")]);
    const [a, b] = (await service.list()).entries;
    const left = await service.remove([a?.id ?? "", b?.id ?? ""]);
    expect(left.entries.map((e) => e.url)).toEqual([WS("c")]);
    expect((await service.clear()).entries).toEqual([]);
    expect(changes).toBe(3);
  });

  it("refuses to change the collector on a secondary instance, and leaves the file alone", async () => {
    const service = make();
    await service.ingest([WS("a")]);
    const [entry] = (await service.list()).entries;
    secondary = true;
    await expect(service.remove([entry?.id ?? ""])).rejects.toBeInstanceOf(DownloadConflictError);
    await expect(service.clear()).rejects.toBeInstanceOf(DownloadConflictError);
    expect((await service.list()).entries).toHaveLength(1);
  });

  it("proposes the selected links like pasted ones and drops them from the collector", async () => {
    const service = make();
    await service.ingest([WS("a"), WS("b"), WS("c")]);
    const ids = (await service.list()).entries.map((e) => e.id);
    const batch = await service.toBatch({
      ids: [ids[0] ?? "", ids[2] ?? ""],
      destination: "~/Movies",
      title: "mine",
    });
    // The operator's own flow: no `agent`, so none of the agent limits apply.
    expect(propose).toHaveBeenCalledWith({
      urls: [WS("a"), WS("c")],
      destination: "~/Movies",
      title: "mine",
    });
    expect((batch as unknown as DownloadBatch).id).toBe("dl_1");
    expect((await service.list()).entries.map((e) => e.url)).toEqual([WS("b")]);
  });

  it("does not propose twice when the batch was proposed but its links could not be removed", async () => {
    const service = make();
    await service.ingest([WS("a"), WS("b")]);
    const [a, b] = (await service.list()).entries;
    const write = vi
      .spyOn(DownloadCollectorStore.prototype, "write")
      .mockRejectedValueOnce(new Error("disk full"));
    const batch = await service.toBatch({ ids: [a?.id ?? ""] });
    expect((batch as unknown as DownloadBatch).id).toBe("dl_1");
    // Hidden at once, and not proposable again, although it is still in the file.
    expect((await service.list()).entries.map((e) => e.id)).toEqual([b?.id]);
    await expect(service.toBatch({ ids: [a?.id ?? ""] })).rejects.toBeInstanceOf(
      DownloadConflictError,
    );
    expect(propose).toHaveBeenCalledTimes(1);
    // The next change cleans the file.
    await service.remove([b?.id ?? ""]);
    write.mockRestore();
    expect(JSON.parse(readFileSync(path.join(dir, "collector.json"), "utf8")).entries).toEqual([]);
    expect((await service.list()).entries).toEqual([]);
  });

  it("keeps the links when the proposal fails or an id is unknown", async () => {
    const service = make();
    await service.ingest([WS("a")]);
    const [entry] = (await service.list()).entries;
    propose.mockRejectedValueOnce(new Error("folder refused"));
    await expect(service.toBatch({ ids: [entry?.id ?? ""] })).rejects.toThrow("folder refused");
    expect((await service.list()).entries).toHaveLength(1);
    await expect(service.toBatch({ ids: ["nope"] })).rejects.toBeInstanceOf(DownloadNotFoundError);
  });

  it("survives a restart", async () => {
    await make().ingest([WS("a")]);
    expect((await make().list()).entries).toHaveLength(1);
  });
});

describe("DownloadCollectorStore", () => {
  let dir: string;
  const file = () => path.join(dir, "collector.json");
  const entry = (n: number) => ({
    id: `lk_${n}`,
    url: WS(`s${n}`),
    providerId: "webshare",
    capturedAt: "2026-12-17T10:00:00.000Z",
    source: "clipboard" as const,
  });
  const bad = () => readdirSync(dir).filter((f) => f.startsWith("collector.json.bad-"));

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "collector-store-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reads a missing file as empty", async () => {
    expect(await new DownloadCollectorStore(dir).read()).toEqual([]);
  });

  it("keeps the valid entries when one is invalid, and keeps the original aside on the next write", async () => {
    writeFileSync(file(), JSON.stringify({ entries: [entry(1), { id: 5 }, entry(2)] }));
    const store = new DownloadCollectorStore(dir);
    expect((await store.read()).map((e) => e.id)).toEqual(["lk_1", "lk_2"]);
    await store.write([entry(1), entry(2), entry(3)]);
    expect(bad()).toHaveLength(1);
    expect(readFileSync(path.join(dir, bad()[0] ?? ""), "utf8")).toContain('"id":5');
    expect((await new DownloadCollectorStore(dir).read()).map((e) => e.id)).toEqual([
      "lk_1",
      "lk_2",
      "lk_3",
    ]);
  });

  it("renames an unparsable file to collector.json.bad-<timestamp> before writing", async () => {
    writeFileSync(file(), "{ not json");
    const store = new DownloadCollectorStore(dir);
    expect(await store.read()).toEqual([]);
    expect(bad()).toHaveLength(0);
    await store.write([entry(1)]);
    expect(bad()).toHaveLength(1);
    expect(readFileSync(path.join(dir, bad()[0] ?? ""), "utf8")).toBe("{ not json");
    expect(await store.read()).toHaveLength(1);
  });

  it("treats a read error other than a missing file as a failure and writes nothing over it", async () => {
    // A directory where the file should be: reading it fails with EISDIR, not ENOENT.
    mkdirSync(file());
    const store = new DownloadCollectorStore(dir);
    await expect(store.read()).rejects.toThrow();
    await expect(store.write([entry(1)])).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(["collector.json"]);
  });
});
