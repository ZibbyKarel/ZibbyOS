import { mkdir, mkdtemp, realpath, rm, stat, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertWritableFile,
  downloadRoot,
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

  it.each(["~", "/etc", "~/../outside", "~/.ssh", "~/Library/x", "~/a/.hidden/b", "relative"])(
    "refuses %s",
    async (folder) => {
      await expect(resolveFolder(folder, home)).rejects.toMatchObject({
        reason: "destination-denied",
      });
    },
  );

  it("refuses links that leave home, also below a missing folder", async () => {
    await symlink(path.join(root, "outside"), path.join(home, "link"));
    await symlink(path.join(root, "nowhere"), path.join(home, "dangling"));
    for (const folder of ["~/link", "~/link/new", "~/dangling", "~/dangling/new"])
      await expect(resolveFolder(folder, home), folder).rejects.toMatchObject({
        reason: "destination-denied",
      });
  });

  it("refuses the Obsidian vault and the extra denied roots, also below them", async () => {
    await mkdir(path.join(home, "vault"));
    await mkdir(path.join(home, "kb"));
    vi.stubEnv("VAULT_DIR", path.join(home, "vault"));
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

describe("downloadRoot", () => {
  it("uses the volumes root strictly inside it, the home otherwise", () => {
    expect(downloadRoot("/Volumes/home/Downloads", "/Users/me")).toBe("/Volumes");
    expect(downloadRoot("/Volumes/home", "/Users/me")).toBe("/Volumes");
    expect(downloadRoot("/Volumes", "/Users/me")).toBe("/Users/me");
    expect(downloadRoot("/VolumesX/home", "/Users/me")).toBe("/Users/me");
    expect(downloadRoot("/Users/me/x", "/Users/me")).toBe("/Users/me");
    expect(downloadRoot("/", "/Users/me")).toBe("/Users/me");
    expect(downloadRoot("/tmp/vols/a", "/h", "/tmp/vols")).toBe("/tmp/vols");
  });
});

describe("destinations on a mounted volume", () => {
  let root: string;
  let home: string;
  let volumes: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "zibby-dest-vol-")));
    home = path.join(root, "home");
    volumes = path.join(root, "Volumes");
    await mkdir(home);
    await mkdir(path.join(volumes, "nas", "Downloads"), { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("accepts the volume, a folder in it and a new folder below it", async () => {
    for (const folder of [
      path.join(volumes, "nas"),
      path.join(volumes, "nas", "Downloads"),
      path.join(volumes, "nas", "Downloads", "new", "deep"),
    ]) {
      await expect(resolveFolder(folder, home, [], volumes), folder).resolves.toBe(folder);
    }
    const folder = path.join(volumes, "nas", "Downloads", "new");
    await prepareFolder(folder, home, [], volumes);
    expect((await stat(folder)).isDirectory()).toBe(true);
  });

  it("never accepts the volumes root itself or a link out of it", async () => {
    await mkdir(path.join(root, "outside"));
    await symlink(path.join(root, "outside"), path.join(volumes, "nas", "escape"));
    for (const folder of [volumes, path.join(volumes, "nas", "escape")])
      await expect(resolveFolder(folder, home, [], volumes), folder).rejects.toMatchObject({
        reason: "destination-denied",
      });
  });

  it("refuses the boot volume link, which resolves outside every allowed root", async () => {
    await symlink(path.parse(root).root, path.join(volumes, "Macintosh HD"));
    for (const folder of [
      path.join(volumes, "Macintosh HD"),
      path.join(volumes, "Macintosh HD", "etc"),
    ])
      await expect(resolveFolder(folder, home, [], volumes), folder).rejects.toMatchObject({
        reason: "destination-denied",
      });
  });

  it("applies the other rules on a volume too", async () => {
    await mkdir(path.join(volumes, "nas", ".hidden"));
    await mkdir(path.join(volumes, "nas", "kb"));
    for (const folder of [
      path.join(volumes, "nas", ".hidden"),
      path.join(volumes, "nas", "a", ".b"),
      path.join(volumes, "nas", "secrets"),
      path.join(volumes, "nas", "kb", "docs"),
    ])
      await expect(
        resolveFolder(folder, home, [path.join(volumes, "nas", "kb")], volumes),
        folder,
      ).rejects.toMatchObject({ reason: "destination-denied" });
  });

  it("checks a new file on a volume, allowing a secret word but not a key file", async () => {
    const dir = path.join(volumes, "nas", "Downloads");
    await expect(
      assertWritableFile(path.join(dir, "The Secret.mkv"), home, [], volumes),
    ).resolves.toBeUndefined();
    await expect(
      assertWritableFile(path.join(dir, "id_rsa"), home, [], volumes),
    ).rejects.toMatchObject({ reason: "destination-denied" });
    await expect(
      assertWritableFile(path.join(root, "outside.mkv"), home, [], volumes),
    ).rejects.toMatchObject({ reason: "destination-denied" });
  });
});
