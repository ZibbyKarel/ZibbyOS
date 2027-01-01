import { mkdir, mkdtemp, realpath, rm, stat, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertWritableFile,
  numberedName,
  prepareFolder,
  resolveFolder,
  sanitizeFileName,
} from "./destination";
import { capRemoteName } from "./remote-name";

describe("sanitizeFileName", () => {
  it.each([
    ["movie.mkv", "movie.mkv"],
    ["../../etc/passwd", "_.._etc_passwd".replace("..", ".")],
    ["..\\..\\x.txt", "_._x.txt"],
    [".zshrc", "zshrc"],
    ["a\0b\n.txt", "ab.txt"],
    ["photo‮gpj.exe", "photogpj.exe"],
    ["a:b?.txt", "a_b_.txt"],
    ["  spaced   out .txt ", "spaced out.txt"],
    ["..", "download"],
    ["", "download"],
    ["Příliš žluťoučký.mkv", "Příliš žluťoučký.mkv"],
  ])("%j -> %j", (remote, safe) => {
    expect(sanitizeFileName(remote)).toBe(safe);
  });

  it("keeps long names under the limit with their extension and whole characters", () => {
    const name = sanitizeFileName(`${"ž".repeat(400)}.mkv`);
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
    expect(name).toMatch(/^ž+\.mkv$/);
  });

  it("handles a 2 MB pathological name in linear time", () => {
    const started = performance.now();
    expect(sanitizeFileName(`x${". ".repeat(1_000_000)}x`)).toMatch(/^x/);
    expect(sanitizeFileName(`${" ".repeat(2_000_000)}x`)).toBe("download");
    expect(sanitizeFileName(`x${".".repeat(2_000_000)}`)).toBe("x");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("caps a remote name at 255 bytes and keeps the extension", () => {
    const capped = capRemoteName(`${"ž".repeat(5000)}.mkv`);
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(255);
    expect(capped).toMatch(/^ž+\.mkv$/);
    expect(capRemoteName("a.mkv")).toBe("a.mkv");
  });

  it("numbers names before the extension", () => {
    expect([0, 1, 12].map((n) => numberedName("a.tar.gz", n))).toEqual([
      "a.tar.gz",
      "a.tar (1).gz",
      "a.tar (12).gz",
    ]);
  });
});

describe("destination folders", () => {
  let root: string;
  let home: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "dl-dest-")));
    home = path.join(root, "home");
    await mkdir(path.join(home, "Downloads"), { recursive: true });
    await mkdir(path.join(root, "outside"));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("expands ~/ and accepts a folder that does not exist yet", async () => {
    const folder = await resolveFolder("~/Downloads/new/deep", home);
    expect(folder).toBe(path.join(home, "Downloads/new/deep"));
    await prepareFolder(folder, home);
    expect((await stat(folder)).isDirectory()).toBe(true);
  });

  it("refuses a relative path", async () => {
    await expect(resolveFolder("relative", home)).rejects.toMatchObject({
      reason: "destination-denied",
    });
  });

  it("accepts any folder outside home, hidden or not, also a new one", async () => {
    for (const folder of [
      path.join(root, "outside"),
      path.join(root, "outside", ".hidden", "new"),
      path.join(home, ".ssh"),
      path.join(home, "Library", "x"),
      "~",
      "~/../outside",
    ]) {
      const real = await resolveFolder(folder, home);
      expect(path.isAbsolute(real), folder).toBe(true);
    }
    const folder = await resolveFolder(path.join(root, "outside", "new", "deep"), home);
    await prepareFolder(folder, home);
    expect((await stat(folder)).isDirectory()).toBe(true);
  });

  it("follows a link to an allowed folder but judges the real path", async () => {
    await symlink(path.join(root, "outside"), path.join(home, "link"));
    await expect(resolveFolder("~/link/new", home)).resolves.toBe(
      path.join(root, "outside", "new"),
    );
    vi.stubEnv("TEST_VAULT_DIR", path.join(root, "outside"));
    try {
      await expect(resolveFolder("~/link/new", home)).rejects.toMatchObject({
        reason: "destination-denied",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses the Obsidian vault and the extra denied roots, also below them", async () => {
    await mkdir(path.join(home, "vault"));
    await mkdir(path.join(home, "kb"));
    vi.stubEnv("TEST_VAULT_DIR", path.join(home, "vault"));
    try {
      for (const folder of ["~/vault", "~/vault/sub/new"])
        await expect(resolveFolder(folder, home), folder).rejects.toMatchObject({
          reason: "destination-denied",
        });
      const kb = [path.join(home, "kb")];
      await expect(resolveFolder("~/kb/docs", home, kb)).rejects.toMatchObject({
        reason: "destination-denied",
      });
      await expect(prepareFolder(path.join(home, "kb"), home, kb)).rejects.toMatchObject({
        reason: "destination-denied",
      });
      await expect(resolveFolder("~/kb", home)).resolves.toBe(path.join(home, "kb"));
      await expect(resolveFolder(path.join(home, "VAULT", "x"), home)).rejects.toMatchObject({
        reason: "destination-denied",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses a checked folder that was swapped for a link", async () => {
    const folder = await resolveFolder("~/Downloads", home);
    await rm(folder, { recursive: true });
    await mkdir(path.join(home, "other"));
    await symlink(path.join(home, "other"), folder);
    await expect(prepareFolder(folder, home)).rejects.toMatchObject({
      reason: "destination-denied",
    });
  });
});

describe("assertWritableFile", () => {
  it("allows a secret word, refuses a key file and a file in a denied root", async () => {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "dl-file-")));
    try {
      await expect(
        assertWritableFile(path.join(dir, "The Secret.mkv"), dir),
      ).resolves.toBeUndefined();
      await expect(assertWritableFile(path.join(dir, "id_rsa"), dir)).rejects.toMatchObject({
        reason: "destination-denied",
      });
      await expect(assertWritableFile(path.join(dir, "a.pem"), dir)).rejects.toMatchObject({
        reason: "destination-denied",
      });
      await expect(
        assertWritableFile(path.join(dir, "kb", "x.mkv"), dir, [path.join(dir, "kb")]),
      ).rejects.toMatchObject({ reason: "destination-denied" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
