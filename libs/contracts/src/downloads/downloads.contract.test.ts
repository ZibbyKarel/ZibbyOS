import { describe, expect, it } from "vitest";
import { appContract } from "../app.contract";
import { SystemConfigSchema } from "../system/system.schema";
import {
  CreateDownloadBatchSchema,
  DownloadDirSchema,
  DownloadIdSchema,
  MAX_BATCH_ITEMS,
  StartDownloadBatchSchema,
} from "./download.schema";
import { downloadsContract } from "./downloads.contract";

describe("downloads contract", () => {
  it("is mounted on the app contract under /api", () => {
    expect(appContract.downloads.startBatch.path).toBe("/api/downloads/batches/:id/start");
    expect(downloadsContract.createBatch.method).toBe("POST");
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
    expect(StartDownloadBatchSchema.safeParse({}).success).toBe(true);
    expect(StartDownloadBatchSchema.safeParse({ itemIds: [] }).success).toBe(false);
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
});
