import { describe, expect, it } from "vitest";
import { appContract } from "../app.contract";
import { SystemConfigSchema } from "../system/system.schema";
import {
  CLIPBOARD_INGEST_HEADER,
  CollectorEntrySchema,
  MAX_CLIPBOARD_LINKS_PER_PASTE,
  MAX_COLLECTOR_ENTRIES,
  downloadCollectorContract,
} from "./download-collector.contract";
import { DownloadProviderInfoSchema, MAX_BATCH_ITEMS } from "./download.schema";

describe("download collector contract", () => {
  it("is mounted on the app contract under /api", () => {
    expect(appContract.downloadCollector.listCollector.path).toBe("/api/downloads/collector");
    expect(appContract.downloadCollector.addClipboardLinks.path).toBe(
      "/api/downloads/collector/clipboard",
    );
  });

  it("clipboard watch is a system-config knob that is off by default", () => {
    expect(SystemConfigSchema.parse({}).downloadClipboardWatch).toBe(false);
  });

  it("an entry carries only the link, its provider and when it was captured", () => {
    const entry = {
      id: "lk_1",
      url: "https://webshare.cz/file/abc/x",
      providerId: "webshare",
      capturedAt: "2026-12-17T10:00:00.000Z",
      source: "clipboard",
    };
    expect(CollectorEntrySchema.parse(entry)).toEqual(entry);
    expect(CollectorEntrySchema.safeParse({ ...entry, source: "agent" }).success).toBe(false);
    expect(CollectorEntrySchema.parse({ ...entry, source: "manual" }).source).toBe("manual");
  });

  it("the operator collects pasted links on its own route, bounded like one paste", () => {
    const route = appContract.downloadCollector.addCollectorLinks;
    expect(route.method).toBe("POST");
    expect(route.path).toBe("/api/downloads/collector/links");
    const urls = (n: number) =>
      Array.from({ length: n }, (_, i) => `https://webshare.cz/file/a${i}/x`);
    expect(route.body.safeParse({ urls: urls(MAX_CLIPBOARD_LINKS_PER_PASTE) }).success).toBe(true);
    expect(route.body.safeParse({ urls: urls(MAX_CLIPBOARD_LINKS_PER_PASTE + 1) }).success).toBe(
      false,
    );
  });

  it("the new entry fields are optional, so a stored entry from before still parses", () => {
    const old = {
      id: "lk_1",
      url: "https://webshare.cz/file/abc/x",
      providerId: "webshare",
      capturedAt: "2026-12-17T10:00:00.000Z",
      source: "clipboard",
    };
    expect(CollectorEntrySchema.parse(old)).toEqual(old);
    const full = { ...old, destination: "~/Movies", packageId: "pk_1", available: null };
    expect(CollectorEntrySchema.parse(full)).toEqual(full);
    expect(CollectorEntrySchema.safeParse({ ...old, destination: "relative" }).success).toBe(false);
  });

  it("bounds what one paste and one batch may carry", () => {
    const { body } = downloadCollectorContract.addClipboardLinks;
    const urls = (n: number) =>
      Array.from({ length: n }, (_, i) => `https://webshare.cz/file/a${i}/x`);
    expect(body.safeParse({ urls: urls(MAX_CLIPBOARD_LINKS_PER_PASTE) }).success).toBe(true);
    expect(body.safeParse({ urls: urls(MAX_CLIPBOARD_LINKS_PER_PASTE + 1) }).success).toBe(false);
    expect(body.safeParse({ urls: [] }).success).toBe(false);
    const batch = downloadCollectorContract.collectorToBatch.body;
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `lk_${i}`);
    expect(batch.safeParse({ ids: ids(MAX_BATCH_ITEMS) }).success).toBe(true);
    expect(batch.safeParse({ ids: ids(MAX_BATCH_ITEMS + 1) }).success).toBe(false);
    expect(MAX_COLLECTOR_ENTRIES).toBe(500);
  });

  it("names the desktop credential header and tells the desktop which hosts to forward", () => {
    expect(CLIPBOARD_INGEST_HEADER).toBe("x-zibby-clipboard-token");
    const info = DownloadProviderInfoSchema.parse({
      id: "webshare",
      name: "Webshare",
      canSearch: true,
      maxParallel: 2,
      resumable: false,
      linkHosts: ["webshare.cz"],
    });
    expect(info.linkHosts).toEqual(["webshare.cz"]);
  });

  it("collects a magnet of at most 8192 characters", () => {
    const magnet = (length: number) => "magnet:?dn=".padEnd(length, "a");
    const entry = (url: string) => ({
      id: "lk_1",
      url,
      providerId: "torrent",
      capturedAt: "2026-12-17T10:00:00.000Z",
      source: "manual",
    });
    const { body } = downloadCollectorContract.addClipboardLinks;
    const full = `magnet:?xt=urn:btih:${"a".repeat(40)}&dn=Big+Film&tr=udp%3A%2F%2Ft.example%3A1`;
    expect(CollectorEntrySchema.parse(entry(full)).url).toBe(full);
    expect(CollectorEntrySchema.safeParse(entry(magnet(8192))).success).toBe(true);
    expect(CollectorEntrySchema.safeParse(entry(magnet(8193))).success).toBe(false);
    expect(body.safeParse({ urls: [magnet(8192)] }).success).toBe(true);
    expect(body.safeParse({ urls: [magnet(8193)] }).success).toBe(false);
  });

  it("a provider may be addressed by link scheme instead of hosts", () => {
    const info = {
      id: "torrent",
      name: "Torrent",
      canSearch: false,
      maxParallel: 2,
      resumable: true,
      linkHosts: [],
      linkSchemes: ["magnet"],
    };
    expect(DownloadProviderInfoSchema.parse(info)).toEqual(info);
    expect(DownloadProviderInfoSchema.safeParse({ ...info, linkSchemes: ["ftp"] }).success).toBe(
      false,
    );
  });
});
