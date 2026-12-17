import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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

  function make(watch = true) {
    const http = {} as DownloadHttp;
    const downloads = {
      openUrls: () => queued,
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

  it("keeps the links when the proposal fails or an id is unknown", async () => {
    const service = make();
    await service.ingest([WS("a")]);
    const [entry] = (await service.list()).entries;
    propose.mockRejectedValueOnce(new Error("folder refused"));
    await expect(service.toBatch({ ids: [entry?.id ?? ""] })).rejects.toThrow("folder refused");
    expect((await service.list()).entries).toHaveLength(1);
    await expect(service.toBatch({ ids: ["nope"] })).rejects.toBeInstanceOf(DownloadNotFoundError);
  });

  it("survives a restart and an unreadable file", async () => {
    await make().ingest([WS("a")]);
    expect((await make().list()).entries).toHaveLength(1);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path.join(dir, "collector.json"), "{ not json");
    expect((await make().list()).entries).toEqual([]);
  });
});
