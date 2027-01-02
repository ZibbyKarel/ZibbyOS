import { describe, expect, it } from "vitest";
import { appContract } from "../app.contract";
import { ApprovalRunKindSchema } from "../approvals/approval.schema";
import { SystemConfigSchema } from "../system/system.schema";
import {
  CreateDownloadBatchSchema,
  DownloadControlSchema,
  DownloadDirSchema,
  DownloadIdSchema,
  DownloadItemSchema,
  DownloadReasonSchema,
  MAX_BATCH_ITEMS,
  MAX_LINK_LENGTH,
  MAX_TORRENT_FILE_BYTES,
  SetItemDestinationSchema,
  UploadTorrentSchema,
} from "./download.schema";
import { downloadsContract } from "./downloads.contract";

describe("downloads contract", () => {
  it("is mounted on the app contract under /api", () => {
    expect(appContract.downloads.createBatch.path).toBe("/api/downloads/batches");
  });

  it("exposes the number of running transfers for the desktop", () => {
    expect(appContract.downloads.getActiveDownloads.path).toBe("/api/downloads/active");
    expect(downloadsContract.getActiveDownloads.responses[200].parse({ active: 2 })).toEqual({
      active: 2,
    });
    expect(
      downloadsContract.getActiveDownloads.responses[200].safeParse({ active: -1 }).success,
    ).toBe(false);
  });

  it("exposes a global stop flag for the queue", () => {
    expect(downloadsContract.getDownloadControl.path).toBe("/api/downloads/control");
    expect(downloadsContract.setDownloadControl.method).toBe("POST");
    expect(DownloadControlSchema.safeParse({ stopped: true }).success).toBe(true);
    expect(DownloadControlSchema.safeParse({}).success).toBe(false);
    expect(DownloadReasonSchema.options).toContain("downloads-stopped");
  });

  it("changes an item's folder with a POST", () => {
    expect(downloadsContract.setItemDestination).toMatchObject({
      method: "POST",
      path: "/api/downloads/batches/:id/items/:itemId/destination",
    });
  });

  it("removes history with an explicit choice about the files", () => {
    const { body, path } = downloadsContract.removeItems;
    expect(path).toBe("/api/downloads/history/remove");
    const items = [{ batchId: "dl_1", itemId: "1" }];
    expect(body.safeParse({ items, deleteFiles: false }).success).toBe(true);
    for (const bad of [
      { items },
      { items: [], deleteFiles: true },
      { items: [{ batchId: "..", itemId: "1" }], deleteFiles: true },
      { items: [{ batchId: "dl_1", itemId: "1", path: "/etc" }], deleteFiles: true },
    ])
      expect(body.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(downloadsContract.clearDoneItems.path).toBe("/api/downloads/history/clear");
  });

  it("takes a file selection on upload", () => {
    const parse = (selectedFiles: number[]) =>
      UploadTorrentSchema.safeParse({ torrent: "AAAA", selectedFiles }).success;
    expect(parse([0, 2])).toBe(true);
    expect(parse([])).toBe(false);
    expect(parse([-1])).toBe(false);
    expect(parse(Array.from({ length: 5001 }, (_, i) => i))).toBe(false);
  });

  it("inspects a torrent file", () => {
    const route = downloadsContract.inspectTorrent;
    expect(route.path).toBe("/api/downloads/torrents/inspect");
    expect(route.body.safeParse({ torrent: "AAAA", destination: "~/x" }).success).toBe(false);
  });

  it("has no start route: approving is the only way to start", () => {
    expect(Object.keys(downloadsContract).filter((k) => /start|approve/i.test(k))).toEqual([]);
    const body = appContract.approvals.approveApproval.body;
    const parsed = body.parse({ selectedItemIds: ["1"], destination: "~/Movies" });
    expect(parsed).toEqual({ selectedItemIds: ["1"], destination: "~/Movies" });
    expect(body.safeParse({ selectedItemIds: [] }).success).toBe(false);
    expect(body.safeParse({ destination: "../x" }).success).toBe(false);
    expect(ApprovalRunKindSchema.safeParse("download-batch").success).toBe(true);
  });

  it("lists every open batch and a bounded number of finished ones", () => {
    const { query } = downloadsContract.listBatches;
    expect(query.parse({})).toEqual({});
    expect(query.parse({ finished: "5" })).toEqual({ finished: 5 });
    for (const bad of ["-1", "201", "1.5", "x"])
      expect(query.safeParse({ finished: bad }).success, bad).toBe(false);
  });

  it("refuses ids that could leave the data folder", () => {
    expect(DownloadIdSchema.safeParse("dl_1_ab").success).toBe(true);
    for (const id of ["..", "a/b", "a.json", ""])
      expect(DownloadIdSchema.safeParse(id).success, id).toBe(false);
  });

  it("bounds a batch and takes no item state from the caller", () => {
    const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://a.example/${i}`);
    expect(CreateDownloadBatchSchema.safeParse({ urls: urls(MAX_BATCH_ITEMS) }).success).toBe(true);
    expect(CreateDownloadBatchSchema.safeParse({ urls: urls(MAX_BATCH_ITEMS + 1) }).success).toBe(
      false,
    );
    expect(CreateDownloadBatchSchema.safeParse({ urls: [] }).success).toBe(false);
    expect(CreateDownloadBatchSchema.safeParse({ urls: urls(1), start: true }).success).toBe(false);
  });

  it("takes a .torrent file of at most 2 MiB and nothing it does not know", () => {
    const { body, path } = downloadsContract.uploadTorrent;
    expect(path).toBe("/api/downloads/torrents");
    const file = (bytes: number) => ({ torrent: Buffer.alloc(bytes).toString("base64") });
    expect(body.safeParse(file(MAX_TORRENT_FILE_BYTES)).success).toBe(true);
    expect(body.safeParse(file(MAX_TORRENT_FILE_BYTES + 3)).success).toBe(false);
    expect(body.safeParse({ ...file(3), destination: "~/x" }).success).toBe(true);
    for (const bad of [{ torrent: "" }, { torrent: "?" }, { ...file(3), urls: [] }, {}])
      expect(body.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it("takes only absolute or home-relative folders", () => {
    for (const ok of ["~", "~/Downloads", "/Users/op/x"])
      expect(DownloadDirSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ["Downloads", "../x", "~other/x", ""])
      expect(DownloadDirSchema.safeParse(bad).success, bad).toBe(false);
  });

  it("system config carries the download knobs with defaults", () => {
    const config = SystemConfigSchema.parse({});
    expect(config.maxConcurrentDownloads).toBe(3);
    expect(config.defaultDownloadDir).toBe("~/Downloads");
    expect(SystemConfigSchema.safeParse({ maxConcurrentDownloads: 0 }).success).toBe(false);
  });
  it("takes a link of at most 8192 characters", () => {
    const magnet = (length: number) => "magnet:?dn=".padEnd(length, "a");
    expect(MAX_LINK_LENGTH).toBe(8192);
    expect(CreateDownloadBatchSchema.safeParse({ urls: [magnet(8192)] }).success).toBe(true);
    expect(CreateDownloadBatchSchema.safeParse({ urls: [magnet(8193)] }).success).toBe(false);
  });

  describe("item restarts", () => {
    it("keeps a strong etag and reads anything else as absent", () => {
      const read = (etag: unknown) => DownloadItemSchema.parse({ ...item, etag }).etag;
      expect(read('"abc"')).toBe('"abc"');
      for (const bad of ['W/"abc"', '"a\r\nx: y"', '"abc"\n', `"${"a".repeat(199)}"`, 5, null])
        expect(read(bad)).toBeUndefined();
    });

    const item = {
      id: "1",
      providerId: "webshare",
      url: "https://example.com/a",
      name: "a.zip",
      size: 10,
      state: "queued",
      acceptedAt: null,
      receivedBytes: 0,
      bytesPerSec: null,
      wait: null,
      error: null,
      retries: 0,
      partPath: null,
      path: null,
      createdAt: "2026-07-15T10:00:00.000Z",
      updatedAt: "2026-07-15T10:00:00.000Z",
      finishedAt: null,
    };
    it("an item may carry a rounded size and still reads without one", () => {
      const withSize = DownloadItemSchema.safeParse({ ...item, approxSize: 120_000_000 });
      expect(withSize.success).toBe(true);
      expect(withSize.data?.approxSize).toBe(120_000_000);
      const without = DownloadItemSchema.safeParse(item);
      expect(without.success).toBe(true);
      expect(without.data?.approxSize).toBeUndefined();
      expect(DownloadItemSchema.safeParse({ ...item, approxSize: 0 }).success).toBe(false);
      expect(DownloadItemSchema.safeParse({ ...item, approxSize: 1.5 }).success).toBe(false);
    });

    const restart = {
      at: "2026-07-15T10:00:00.000Z",
      reason: "network",
      bytesBefore: 5,
      logRef: "act_1",
    };

    it("accepts a torrent item: a magnet url, a file count and peers", () => {
      const url = `magnet:?xt=urn:btih:${"a".repeat(40)}&dn=Big+Film&tr=udp%3A%2F%2Ft.example%3A1`;
      expect(DownloadItemSchema.parse({ ...item, url, fileCount: 3, peers: 0 })).toMatchObject({
        url,
        fileCount: 3,
        peers: 0,
      });
      expect(DownloadItemSchema.safeParse({ ...item, fileCount: 0 }).success).toBe(false);
      expect(DownloadItemSchema.safeParse({ ...item, peers: -1 }).success).toBe(false);
      expect(DownloadReasonSchema.options).toEqual(
        expect.arrayContaining(["no-peers", "invalid-torrent"]),
      );
    });

    it("DownloadItem accepts an optional destination", () => {
      expect(DownloadItemSchema.parse({ ...item, destination: "/x" }).destination).toBe("/x");
      expect(DownloadItemSchema.parse(item).destination).toBeUndefined();
      expect(SetItemDestinationSchema.safeParse({ destination: "rel/path" }).success).toBe(false);
      expect(SetItemDestinationSchema.safeParse({ destination: "/a", extra: 1 }).success).toBe(
        false,
      );
    });

    it("keeps old items without a selection valid", () => {
      expect(DownloadItemSchema.parse(item).selectedFiles).toBeUndefined();
      expect(DownloadItemSchema.parse({ ...item, selectedFiles: [1] }).selectedFiles).toEqual([1]);
    });

    it("round-trips an item without restarts and without the key", () => {
      expect(DownloadItemSchema.parse(item)).not.toHaveProperty("restarts");
    });

    it("accepts a restart and caps the list at 50", () => {
      expect(DownloadItemSchema.safeParse({ ...item, restarts: [restart] }).success).toBe(true);
      expect(
        DownloadItemSchema.safeParse({ ...item, restarts: Array(51).fill(restart) }).success,
      ).toBe(false);
    });
  });
});
