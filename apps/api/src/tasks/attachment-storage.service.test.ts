import { beforeEach, describe, expect, it } from "vitest";
import { AttachmentSetNotFoundError, AttachmentStorageService } from "./attachment-storage.service";
import * as fs from "node:fs/promises";
import * as path from "node:path";

function file(name: string, body: string) {
  return {
    originalname: name,
    size: body.length,
    mimetype: "text/plain",
    buffer: Buffer.from(body),
  };
}

describe("AttachmentStorageService", () => {
  let svc: AttachmentStorageService;
  beforeEach(() => {
    svc = new AttachmentStorageService();
  });

  it("saves files and returns an absolute set dir + metadata", async () => {
    const { attachmentSetId, files } = await svc.save([
      file("a.txt", "hello"),
      file("b.csv", "x,y"),
    ]);
    expect(files).toEqual([
      { name: "a.txt", size: 5, mediaType: "text/plain" },
      { name: "b.csv", size: 3, mediaType: "text/plain" },
    ]);
    const dir = svc.dir(attachmentSetId);
    expect(path.isAbsolute(dir)).toBe(true);
    expect(await fs.readFile(path.join(dir, "a.txt"), "utf8")).toBe("hello");
  });

  it("refuses a set id that is not one plain path segment (., .., separators)", async () => {
    for (const bad of [".", "..", "", "a/b", "..\\x", "../tasks"]) {
      expect(() => svc.dir(bad)).toThrow(AttachmentSetNotFoundError);
      expect(await svc.exists(bad)).toBe(false);
      expect(await svc.list(bad)).toEqual([]);
      await expect(svc.remove(bad)).rejects.toThrow(AttachmentSetNotFoundError);
    }
    await expect(svc.save([file("a.txt", "x")], "..")).rejects.toThrow(AttachmentSetNotFoundError);
  });

  it("sanitizes filenames to a basename", async () => {
    const { attachmentSetId, files } = await svc.save([file("../../etc/passwd", "x")]);
    expect(files[0]?.name).toBe("passwd");
    const entries = await fs.readdir(svc.dir(attachmentSetId));
    expect(entries).toEqual(["passwd"]);
  });

  it("lists and removes a set", async () => {
    const { attachmentSetId } = await svc.save([file("a.txt", "hi")]);
    expect(await svc.list(attachmentSetId)).toHaveLength(1);
    await svc.remove(attachmentSetId);
    expect(await svc.list(attachmentSetId)).toEqual([]);
  });

  it("does not let an attachment literally named meta.json collide with the metadata sidecar", async () => {
    const { attachmentSetId } = await svc.save([file("meta.json", "USER_BYTES")]);
    const listed = await svc.list(attachmentSetId);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe("meta.json");
    const dir = svc.dir(attachmentSetId);
    expect(await fs.readFile(path.join(dir, "meta.json"), "utf8")).toBe("USER_BYTES");
  });

  it("appends to an existing set, returning the full list", async () => {
    const first = await svc.save([file("a.txt", "hello")]);
    const second = await svc.save([file("b.txt", "yo")], first.attachmentSetId);
    expect(second.attachmentSetId).toBe(first.attachmentSetId);
    expect(second.files.map((f) => f.name)).toEqual(["a.txt", "b.txt"]);
    expect(await svc.list(first.attachmentSetId)).toEqual(second.files);
    expect(await fs.readFile(path.join(svc.dir(first.attachmentSetId), "a.txt"), "utf8")).toBe(
      "hello",
    );
  });

  it("suffixes a colliding name instead of overwriting (also within one batch)", async () => {
    const first = await svc.save([file("a.txt", "one")]);
    const next = await svc.save(
      [file("a.txt", "two"), file("a.txt", "three")],
      first.attachmentSetId,
    );
    expect(next.files.map((f) => f.name)).toEqual(["a.txt", "a (2).txt", "a (3).txt"]);
    const dir = svc.dir(first.attachmentSetId);
    expect(await fs.readFile(path.join(dir, "a.txt"), "utf8")).toBe("one");
    expect(await fs.readFile(path.join(dir, "a (2).txt"), "utf8")).toBe("two");
  });

  it("refuses to append to an unknown set", async () => {
    await expect(svc.save([file("a.txt", "x")], "set_missing")).rejects.toBeInstanceOf(
      AttachmentSetNotFoundError,
    );
  });

  it("removes one file's bytes and metadata, keeping the rest", async () => {
    const { attachmentSetId } = await svc.save([file("a.txt", "1"), file("b.txt", "2")]);
    const remaining = await svc.removeFile(attachmentSetId, "a.txt");
    expect(remaining.map((f) => f.name)).toEqual(["b.txt"]);
    expect(await svc.list(attachmentSetId)).toEqual(remaining);
    expect(await fs.readdir(svc.dir(attachmentSetId))).toEqual(["b.txt"]);
    await expect(svc.removeFile(attachmentSetId, "a.txt")).rejects.toBeInstanceOf(
      AttachmentSetNotFoundError,
    );
  });
});
