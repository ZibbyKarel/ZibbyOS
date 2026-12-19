import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DownloadBatch } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DownloadsStore } from "./downloads.store";

const batch = (title = "t"): DownloadBatch => ({
  id: "dl_1",
  title,
  destination: "/tmp/x",
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: null,
  approvalId: null,
  expiresAt: null,
  items: [
    {
      id: "1",
      providerId: "webshare",
      url: "https://webshare.cz/file/a",
      name: "a.bin",
      size: null,
      state: "done",
      acceptedAt: null,
      receivedBytes: 0,
      bytesPerSec: null,
      wait: null,
      error: null,
      retries: 0,
      partPath: null,
      path: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: null,
    },
  ],
});

describe("DownloadsStore", () => {
  let dir: string;
  let store: DownloadsStore;
  const file = () => path.join(dir, "dl_1.json");

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "dl-store-"));
    store = new DownloadsStore(dir);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("writes again over its own content", async () => {
    expect(await store.write(batch("a"))).toBe(true);
    expect(await store.write(batch("b"))).toBe(true);
    expect(store.known("dl_1")?.title).toBe("b");
  });

  it("never overwrites a hand edit", async () => {
    await store.write(batch("a"));
    await writeFile(file(), JSON.stringify(batch("hand")));
    expect(await store.write(batch("b"))).toBe(false);
    expect(JSON.parse(await readFile(file(), "utf8")).title).toBe("hand");
  });

  it("never recreates a deleted file", async () => {
    await store.write(batch("a"));
    await rm(file());
    expect(await store.write(batch("b"))).toBe(false);
    await expect(readFile(file(), "utf8")).rejects.toThrow();
  });

  it("skips a batch that is no longer current", async () => {
    expect(await store.write(batch("a"), () => false)).toBe(false);
    await expect(readFile(file(), "utf8")).rejects.toThrow();
  });

  it("reads broken JSON as invalid and keeps the last good content known", async () => {
    await store.write(batch("a"));
    await writeFile(file(), "{ broken");
    const files = await store.readFiles();
    expect(files.get("dl_1")).toBe("invalid");
    expect(store.known("dl_1")?.title).toBe("a");
    // Still a hand edit: not overwritten.
    expect(await store.write(batch("b"))).toBe(false);
  });

  it("tells own content from a hand edit; adopt makes the edit known", async () => {
    await store.write(batch("a"));
    expect((await store.readFiles()).get("dl_1")).toMatchObject({ changed: false });
    await writeFile(file(), JSON.stringify(batch("hand")));
    const read = (await store.readFiles()).get("dl_1");
    if (!read || read === "invalid") throw new Error("expected a batch");
    expect(read).toMatchObject({ changed: true, batch: { title: "hand" } });
    await store.adopt("dl_1", read.raw);
    expect(await store.write(batch("b"))).toBe(true);
  });

  it("remove deletes the file and forgets it", async () => {
    await store.write(batch("a"));
    await store.remove("dl_1");
    expect(store.known("dl_1")).toBeUndefined();
    expect((await store.readFiles()).size).toBe(0);
  });
});
