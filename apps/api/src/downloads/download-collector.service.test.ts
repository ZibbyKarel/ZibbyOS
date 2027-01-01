import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { type DownloadBatch, MAX_COLLECTOR_ENTRIES, MAX_LINK_LENGTH } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSite } from "../../test/fake-fastshare";
import { FakeTorrentEngine } from "../../test/fake-torrent";
import type { DnsLookup } from "../shared/net/ssrf-guard";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import type { DownloadApprovalService } from "./download-approval.service";
import { DownloadCollectorService } from "./download-collector.service";
import { DownloadCollectorStore } from "./download-collector.store";
import { DownloadEventsService } from "./download-events.service";
import { DownloadHttp } from "./download-http";
import {
  DownloadConflictError,
  DownloadInvalidError,
  DownloadNotFoundError,
} from "./downloads.errors";
import type { DownloadsService } from "./downloads.service";
import { DirectProvider } from "./providers/direct.provider";
import { FastshareProvider } from "./providers/fastshare.provider";
import type { DownloadProvider } from "./providers/provider";
import { TorrentProvider } from "./providers/torrent.provider";
import { WebshareProvider } from "./providers/webshare.provider";

const WS = (id: string) => `https://webshare.cz/file/${id}/name`;
const FS = (id: number) => `https://fastshare.cloud/${id}/name`;
const HASH = "08ada5a7a6183aae1e09d831df6748d566095a10";
const BASE32 = "BCW2LJ5GDA5K4HQJ3AY56Z2I2VTASWQQ"; // the same 160 bits
const MAGNET = `magnet:?xt=urn:btih:${HASH}`;

describe("DownloadCollectorService", () => {
  let dir: string;
  let queued: string[];
  let add: ReturnType<typeof vi.fn>;
  let events: DownloadEventsService;
  let changes: number;
  let secondary: boolean;
  let engine: FakeTorrentEngine;
  let lookup: ReturnType<typeof vi.fn<DnsLookup>>;

  function make(watch = true) {
    const http = {} as DownloadHttp;
    const downloads = {
      openUrls: () => queued,
      assertPrimary: () => {
        if (secondary)
          throw new DownloadConflictError("Downloads are managed by the primary instance");
      },
      checkFolder: async (folder: string) => {
        if (folder.startsWith("/etc")) throw new DownloadInvalidError("Folder not allowed");
      },
    } as unknown as DownloadsService;
    return new DownloadCollectorService(
      new DownloadCollectorStore(dir),
      fakeSystemConfigStore({ downloadClipboardWatch: watch }),
      events,
      downloads,
      { add } as unknown as DownloadApprovalService,
      [
        new WebshareProvider(http),
        new FastshareProvider(http),
        new DirectProvider(new DownloadHttp(fakeSite(() => ({ status: 404 })).transport)),
        new TorrentProvider(engine, lookup),
      ],
    );
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "collector-"));
    queued = [];
    add = vi.fn(async (input: { urls: string[] }) => ({ id: "dl_1", items: input.urls }));
    events = new DownloadEventsService();
    changes = 0;
    secondary = false;
    engine = new FakeTorrentEngine();
    lookup = vi.fn<DnsLookup>();
    events.onCollectorChange(() => changes++);
    // By default a provider never answers: availability stays unchecked and adds no events of its own.
    vi.spyOn(WebshareProvider.prototype, "probe").mockReturnValue(new Promise(() => undefined));
    vi.spyOn(FastshareProvider.prototype, "probe").mockReturnValue(new Promise(() => undefined));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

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

  it("takes a link to any site only when the operator pastes it, never from the clipboard", async () => {
    const service = make();
    const link = "https://a.example/x?token=hunter2";
    expect(await service.ingest([link], "clipboard")).toMatchObject({ added: 0, unsupported: 1 });
    // Nothing collected: not even a file that could hold it.
    for (const name of readdirSync(dir))
      expect(readFileSync(path.join(dir, name), "utf8")).not.toContain("hunter2");
    expect(await service.ingest([link], "manual")).toMatchObject({ added: 1, unsupported: 0 });
    await service.settled();
    expect((await service.list()).entries).toMatchObject([{ providerId: "direct", url: link }]);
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

  it("collects the operator's pasted links while the watch is off, deduped and counted the same way", async () => {
    queued = [WS("busy")];
    const service = make(false);
    const result = await service.ingest(
      [WS("busy"), WS("fresh"), WS("fresh"), "http://example.com/x"],
      "manual",
    );
    expect(result).toEqual({ added: 1, duplicate: 2, unsupported: 1, full: 0 });
    expect((await service.list()).entries.map((e) => [e.url, e.source])).toEqual([
      [WS("fresh"), "manual"],
    ]);
    // The clipboard route still refuses while the watch is off.
    await expect(service.ingest([WS("other")])).rejects.toBeInstanceOf(DownloadConflictError);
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
    expect(add).toHaveBeenCalledWith({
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
    expect(add).toHaveBeenCalledTimes(1);
    // The next change cleans the file.
    await service.remove([b?.id ?? ""]);
    write.mockRestore();
    expect(JSON.parse(readFileSync(path.join(dir, "collector.json"), "utf8")).entries).toEqual([]);
    expect((await service.list()).entries).toEqual([]);
  });

  it("keeps the links when the add fails or an id is unknown", async () => {
    const service = make();
    await service.ingest([WS("a")]);
    const [entry] = (await service.list()).entries;
    add.mockRejectedValueOnce(new DownloadInvalidError("folder refused"));
    await expect(service.toBatch({ ids: [entry?.id ?? ""] })).rejects.toThrow("folder refused");
    add.mockRejectedValueOnce(new DownloadInvalidError("None of the links can be downloaded"));
    await expect(service.toBatch({ ids: [entry?.id ?? ""] })).rejects.toThrow("None");
    expect((await service.list()).entries).toHaveLength(1);
    await expect(service.toBatch({ ids: ["nope"] })).rejects.toBeInstanceOf(DownloadNotFoundError);
  });

  it("collects a magnet, on the clipboard and pasted", async () => {
    const service = make();
    const other = `magnet:?xt=urn:btih:${"b".repeat(40)}&dn=Film`;
    expect(await service.ingest([MAGNET])).toMatchObject({ added: 1 });
    expect(await service.ingest([other], "manual")).toMatchObject({ added: 1 });
    expect((await service.list()).entries.map((e) => [e.providerId, e.url, e.source])).toEqual([
      ["torrent", MAGNET, "clipboard"],
      ["torrent", other, "manual"],
    ]);
  });

  it("treats two magnets with one hash as duplicates: other trackers, other case, base32", async () => {
    const service = make();
    const result = await service.ingest([
      `${MAGNET}&tr=udp://a.example:80`,
      `${MAGNET}&tr=udp://b.example:80&dn=x`,
      `MAGNET:?XT=URN:BTIH:${HASH.toUpperCase()}`,
      `magnet:?xt=urn:btih:${BASE32}`,
      `magnet:?dn=x&amp;xt=urn:btih:${HASH}`,
    ]);
    expect(result).toEqual({ added: 1, duplicate: 4, unsupported: 0, full: 0 });
  });

  it("skips a magnet whose hash is already in the queue", async () => {
    queued = [`${MAGNET}&tr=udp://a.example:80`];
    expect(await make().ingest([`magnet:?xt=urn:btih:${BASE32}`])).toMatchObject({
      added: 0,
      duplicate: 1,
    });
  });

  it("refuses http, ftp, a v2-only magnet and a link over 8192 characters", async () => {
    const service = make();
    const long = `${MAGNET}&dn=`;
    const result = await service.ingest([
      "http://webshare.cz/file/a1/x",
      "ftp://webshare.cz/file/a1/x",
      `magnet:?xt=urn:btmh:1220${"a".repeat(64)}`,
      long.padEnd(MAX_LINK_LENGTH + 1, "a"),
      // Short enough as typed, too long once percent-encoded: it could not be read back from disk.
      long.padEnd(MAX_LINK_LENGTH, "é"),
    ]);
    expect(result).toEqual({ added: 0, duplicate: 0, unsupported: 5, full: 0 });
    expect(await service.ingest([long.padEnd(MAX_LINK_LENGTH, "a")])).toMatchObject({ added: 1 });
    expect((await service.list()).entries).toHaveLength(1);
  });

  it("a magnet's availability is unknown, never available", async () => {
    const service = make();
    await service.ingest([`${MAGNET}&tr=udp://a.example:80`]);
    await service.settled();
    expect((await service.list()).entries[0]?.available).toBeNull();
    expect(engine.calls).toEqual([]);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("survives a restart", async () => {
    await make().ingest([WS("a")]);
    expect((await make().list()).entries).toHaveLength(1);
  });
});

describe("DownloadCollectorService packages, destinations, order, availability", () => {
  let dir: string;
  let add: ReturnType<typeof vi.fn>;
  let events: DownloadEventsService;

  const defaultProviders = (): DownloadProvider[] => [
    new WebshareProvider({} as DownloadHttp),
    new FastshareProvider({} as DownloadHttp),
  ];

  function make(providers: DownloadProvider[] = defaultProviders()) {
    const downloads = {
      openUrls: () => [],
      assertPrimary: () => undefined,
      checkFolder: async (folder: string) => {
        if (folder.startsWith("/etc")) throw new DownloadInvalidError("Folder not allowed");
      },
    } as unknown as DownloadsService;
    return new DownloadCollectorService(
      new DownloadCollectorStore(dir),
      fakeSystemConfigStore({ downloadClipboardWatch: true }),
      events,
      downloads,
      { add } as unknown as DownloadApprovalService,
      providers,
    );
  }
  const seed = async (names: string[]) => {
    const service = make();
    await service.ingest(names.map(WS));
    const entries = (await service.list()).entries;
    return { service, ids: entries.map((e) => e.id) };
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "collector-pkg-"));
    add = vi.fn(async (input: { urls: string[] }) => ({ id: "dl_1", items: input.urls }));
    events = new DownloadEventsService();
    vi.spyOn(WebshareProvider.prototype, "probe").mockReturnValue(new Promise(() => undefined));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reorders, keeps unlisted links at the end and rejects unknown ids", async () => {
    const { service, ids } = await seed(["a", "b", "c"]);
    const next = await service.reorder([ids[2] ?? "", ids[0] ?? ""]);
    expect(next.entries.map((e) => e.id)).toEqual([ids[2], ids[0], ids[1]]);
    await expect(service.reorder(["nope"])).rejects.toBeInstanceOf(DownloadNotFoundError);
    expect((await service.list()).entries.map((e) => e.id)).toEqual([ids[2], ids[0], ids[1]]);
  });

  it("creates a package at the topmost member's place with a default name", async () => {
    const { service, ids } = await seed(["a", "b", "c"]);
    const next = await service.createPackage([ids[2] ?? "", ids[0] ?? ""]);
    expect(next.packages.map((p) => p.name)).toEqual(["Balík 1"]);
    expect(next.entries.map((e) => e.id)).toEqual([ids[0], ids[2], ids[1]]);
    expect(next.entries.slice(0, 2).every((e) => e.packageId === next.packages[0]?.id)).toBe(true);
    const named = await service.createPackage([ids[1] ?? ""], "Mine");
    expect(named.packages.map((p) => p.name)).toEqual(["Balík 1", "Mine"]);
  });

  it("moves links into a package so they adopt its destination, and out again", async () => {
    const { service, ids } = await seed(["a", "b", "c"]);
    const { packages } = await service.createPackage([ids[0] ?? ""], "P");
    const pid = packages[0]?.id ?? "";
    await service.patchPackage(pid, { destination: "~/Movies" });
    await service.setDestination([ids[2] ?? ""], "~/Other");
    const moved = await service.move([ids[2] ?? "", ids[1] ?? ""], pid);
    expect(moved.entries.map((e) => [e.id, e.packageId, e.destination])).toEqual([
      [ids[0], pid, "~/Movies"],
      [ids[1], pid, "~/Movies"],
      [ids[2], pid, "~/Movies"],
    ]);
    const out = await service.move([ids[1] ?? ""], null);
    expect(out.entries.find((e) => e.id === ids[1])?.packageId).toBeUndefined();
    await expect(service.move([ids[1] ?? ""], "pk_nope")).rejects.toBeInstanceOf(
      DownloadNotFoundError,
    );
  });

  it("drops a package once its last link is gone", async () => {
    const { service, ids } = await seed(["a", "b"]);
    const { packages } = await service.createPackage([ids[0] ?? ""]);
    expect(packages).toHaveLength(1);
    expect((await service.remove([ids[0] ?? ""])).packages).toEqual([]);
    const again = await service.createPackage([ids[1] ?? ""]);
    expect((await service.move([ids[1] ?? ""], null)).packages).toEqual([]);
    expect(again.packages).toHaveLength(1);
  });

  it("sets and clears per-link destinations and refuses a forbidden folder", async () => {
    const { service, ids } = await seed(["a"]);
    const set = await service.setDestination([ids[0] ?? ""], "~/Movies");
    expect(set.entries[0]?.destination).toBe("~/Movies");
    await expect(service.setDestination([ids[0] ?? ""], "/etc/x")).rejects.toBeInstanceOf(
      DownloadInvalidError,
    );
    expect((await service.setDestination([ids[0] ?? ""], null)).entries[0]?.destination).toBe(
      undefined,
    );
    const { packages } = await service.createPackage([ids[0] ?? ""]);
    await expect(
      service.patchPackage(packages[0]?.id ?? "", { destination: "/etc/x" }),
    ).rejects.toBeInstanceOf(DownloadInvalidError);
    await expect(service.patchPackage("pk_nope", { name: "x" })).rejects.toBeInstanceOf(
      DownloadNotFoundError,
    );
  });

  it("renames a package and clears its destination, links following", async () => {
    const { service, ids } = await seed(["a"]);
    const { packages } = await service.createPackage([ids[0] ?? ""]);
    const pid = packages[0]?.id ?? "";
    await service.patchPackage(pid, { name: "Renamed", destination: "~/Movies" });
    const cleared = await service.patchPackage(pid, { destination: null });
    expect(cleared.packages[0]).toEqual({ id: pid, name: "Renamed" });
    expect(cleared.entries[0]?.destination).toBeUndefined();
  });

  it("proposes a package under its name and destination, in the given order", async () => {
    const { service, ids } = await seed(["a", "b", "c"]);
    const { packages } = await service.createPackage([ids[0] ?? "", ids[1] ?? ""], "Season 1");
    await service.patchPackage(packages[0]?.id ?? "", { destination: "~/Movies" });
    await service.toBatch({ ids: [ids[1] ?? "", ids[0] ?? ""] });
    expect(add).toHaveBeenCalledWith({
      urls: [WS("b"), WS("a")],
      title: "Season 1",
      destination: "~/Movies",
    });
    const left = await service.list();
    expect(left.entries.map((e) => e.id)).toEqual([ids[2]]);
    expect(left.packages).toEqual([]);
  });

  it("an explicit title and destination beat the package's; mixed links carry neither", async () => {
    const { service, ids } = await seed(["a", "b"]);
    const { packages } = await service.createPackage([ids[0] ?? ""], "P");
    await service.patchPackage(packages[0]?.id ?? "", { destination: "~/Movies" });
    await service.toBatch({ ids: [ids[0] ?? ""], title: "T", destination: "~/X" });
    expect(add).toHaveBeenLastCalledWith({ urls: [WS("a")], title: "T", destination: "~/X" });
    await service.setDestination([ids[1] ?? ""], "~/Own");
    await service.toBatch({ ids: [ids[1] ?? ""] });
    expect(add).toHaveBeenLastCalledWith({ urls: [WS("b")], destination: "~/Own" });
  });

  it("stores the availability the provider reports: found, gone, or unknown", async () => {
    const probe = vi.spyOn(WebshareProvider.prototype, "probe");
    probe.mockImplementation(async (url) => {
      if (url === WS("ok")) return { kind: "file", name: "x", size: 1 };
      if (url === WS("gone"))
        return { kind: "failed", reason: "not-found", message: "gone", retryable: false };
      if (url === WS("flaky"))
        return { kind: "failed", reason: "network", message: "down", retryable: true };
      throw new Error("boom");
    });
    const service = make();
    await service.ingest(["ok", "gone", "flaky", "throws"].map(WS));
    await service.list();
    await service.settled();
    expect((await service.list()).entries.map((e) => e.available)).toEqual([
      true,
      false,
      null,
      null,
    ]);
    // Asked once per link: another list does not probe again.
    const calls = probe.mock.calls.length;
    await service.list();
    expect(probe.mock.calls.length).toBe(calls);
  });

  it("probes a provider's links no more at a time than it allows downloads, at most 3", async () => {
    const live = { webshare: 0, fastshare: 0 };
    const peak = { webshare: 0, fastshare: 0 };
    const slow = (key: "webshare" | "fastshare") => async () => {
      peak[key] = Math.max(peak[key], ++live[key]);
      await new Promise((r) => setTimeout(r, 5));
      live[key]--;
      return { kind: "file" as const, name: "x", size: 1 };
    };
    vi.spyOn(WebshareProvider.prototype, "probe").mockImplementation(slow("webshare"));
    vi.spyOn(FastshareProvider.prototype, "probe").mockImplementation(slow("fastshare"));
    const service = make();
    await service.ingest([
      ...Array.from({ length: 6 }, (_, i) => WS(`m${i}`)),
      ...Array.from({ length: 6 }, (_, i) => FS(i + 1)),
    ]);
    await service.settled();
    expect(peak.webshare).toBe(2); // Webshare anonymous maxParallel 2
    expect(peak.fastshare).toBe(1); // FastShare maxParallel 1
    expect((await service.list()).entries.every((e) => e.available === true)).toBe(true);
  });

  it("a provider that never answers does not hold back another provider's checks", async () => {
    let release: (v: { kind: "file"; name: string; size: number }) => void = () => undefined;
    vi.spyOn(WebshareProvider.prototype, "probe").mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    vi.spyOn(FastshareProvider.prototype, "probe").mockResolvedValue({
      kind: "file",
      name: "x",
      size: 1,
    });
    const service = make();
    service.probeTimeoutMs = 60_000;
    await service.ingest([...[1, 2, 3].map((i) => WS(`n${i}`)), FS(99)]);
    const availability = async (providerId: string) =>
      (await service.list()).entries
        .filter((e) => e.providerId === providerId)
        .map((e) => e.available);
    await vi.waitFor(async () => expect(await availability("fastshare")).toEqual([true]));
    expect(await availability("webshare")).toEqual([undefined, undefined, undefined]);
    release({ kind: "file", name: "x", size: 1 });
    await service.settled();
    expect(await availability("webshare")).toEqual([true, true, true]);
  });

  it("never probes more than 3 of a provider's links at once, however many it allows", async () => {
    let live = 0;
    let peak = 0;
    vi.spyOn(WebshareProvider.prototype, "probe").mockImplementation(async () => {
      peak = Math.max(peak, ++live);
      await new Promise((r) => setTimeout(r, 5));
      live--;
      return { kind: "file", name: "x", size: 1 };
    });
    const ws = new WebshareProvider({} as DownloadHttp);
    Object.defineProperty(ws, "capabilities", {
      value: { anonymous: { maxParallel: 10, resumable: false } },
    });
    const service = make([ws, new FastshareProvider({} as DownloadHttp)]);
    await service.ingest(Array.from({ length: 12 }, (_, i) => WS(`c${i}`)));
    await service.settled();
    expect(peak).toBe(3);
  });

  it("a password-protected file is unknown, not gone", async () => {
    vi.spyOn(WebshareProvider.prototype, "probe").mockResolvedValue({
      kind: "failed",
      reason: "password-protected",
      message: "x",
      retryable: false,
    });
    const service = make();
    await service.ingest([WS("pw")]);
    await service.settled();
    expect((await service.list()).entries[0]?.available).toBeNull();
  });

  it("treats a provider that never answers as unknown, and never blocks the list", async () => {
    const service = make();
    service.probeTimeoutMs = 20;
    await service.ingest([WS("slow")]);
    const listed = await service.list();
    expect(listed.entries[0]?.available).toBeUndefined();
    await service.settled();
    expect((await service.list()).entries[0]?.available).toBeNull();
  });

  it("reads a store file written before packages existed", async () => {
    writeFileSync(
      path.join(dir, "collector.json"),
      JSON.stringify({
        entries: [
          {
            id: "lk_old",
            url: WS("old"),
            providerId: "webshare",
            capturedAt: "2026-12-17T10:00:00.000Z",
            source: "clipboard",
          },
        ],
      }),
    );
    const listed = await make().list();
    expect(listed.packages).toEqual([]);
    expect(listed.entries.map((e) => e.id)).toEqual(["lk_old"]);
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
