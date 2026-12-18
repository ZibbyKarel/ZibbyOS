import { describe, expect, it } from "vitest";
import { appContract } from "../app.contract";
import { ApprovalRunKindSchema } from "../approvals/approval.schema";
import { SystemConfigSchema } from "../system/system.schema";
import {
  CreateDownloadBatchSchema,
  DownloadControlSchema,
  DownloadDirSchema,
  DownloadIdSchema,
  DownloadReasonSchema,
  MAX_BATCH_ITEMS,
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
