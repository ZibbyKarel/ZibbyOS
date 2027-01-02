import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeTorrent, FakeTorrentEngine } from "../../../test/fake-torrent";
import { sanitizeFileName } from "../destination";
import { QUARANTINE_ATTRIBUTE } from "../quarantine";
import { FREE_SPACE_MARGIN } from "../transfer";
import type { TorrentDownloadOptions, TorrentSource } from "./torrent-engine";
import { planSelection } from "./torrent-selection";
import { planLayout } from "./torrent-layout";
import {
  TorrentStalledError,
  type TorrentTransferOptions,
  createStaging,
  planStaging,
  savedMeta,
  stableFileName,
  stageTorrent,
  transferTorrent,
} from "./torrent-transfer";

/** Lets a test act right before a rename, when the free name was already chosen. */
const hooks = vi.hoisted(() => ({
  beforeRename: undefined as ((from: string, to: string) => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    rename: async (from: string, to: string) => {
      await hooks.beforeRename?.(from, to);
      return real.rename(from, to);
    },
  };
});

const HASH = "a".repeat(40);
const SOURCE: TorrentSource = { infoHash: HASH, trackers: [] };
const A = Buffer.from("0123456789");
const B = Buffer.from("abcdefghijklmnopqrst");
const PACK: FakeTorrent = {
  name: "Pack",
  files: [
    { path: ["a.bin"], body: A },
    { path: ["sub", "b.bin"], body: B },
  ],
};
const SINGLE: FakeTorrent = { name: "film.mkv", files: [{ path: ["film.mkv"], body: A }] };

describe("transferTorrent", () => {
  let root: string;
  let home: string;
  let folder: string;
  let outside: string;
  let engine: FakeTorrentEngine;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "dl-torrent-")));
    home = path.join(root, "home");
    folder = path.join(home, "Downloads");
    outside = path.join(root, "outside");
    await mkdir(folder, { recursive: true });
    await mkdir(outside);
    engine = new FakeTorrentEngine();
  });
  afterEach(async () => {
    hooks.beforeRename = undefined;
    await rm(root, { recursive: true, force: true });
  });

  async function options(torrent: FakeTorrent, over: Partial<TorrentTransferOptions> = {}) {
    engine.add(HASH, torrent);
    const meta = await engine.metadata(SOURCE, new AbortController().signal);
    engine.calls.length = 0;
    const calls = {
      part: [] as (string | null)[],
      progress: [] as { verified: number; isNew: boolean }[],
    };
    const o: TorrentTransferOptions = {
      engine,
      source: SOURCE,
      meta,
      layout: planLayout(meta),
      files: planSelection(meta).files,
      folder,
      home,
      partPath: null,
      freeBytes: async () => 1e12,
      reservedBytes: 0,
      stallMs: 10_000,
      signal: new AbortController().signal,
      quarantine: async () => undefined,
      onPart: (p) => calls.part.push(p),
      onProgress: ({ verified, isNew }) => calls.progress.push({ verified, isNew }),
      ...over,
    };
    return { o, calls };
  }

  const at = (...segments: string[]) => path.join(folder, ...segments);

  /** Runs `act` once the engine is done, before anything is verified. */
  function afterDownload(act: () => Promise<void>): void {
    const download = engine.download.bind(engine);
    engine.download = async (source: TorrentSource, o: TorrentDownloadOptions) => {
      await download(source, o);
      await act();
    };
  }

  /** Starts a transfer that holds half-way and aborts it there; returns its staging folder. */
  async function interrupted(torrent: FakeTorrent): Promise<string> {
    const abort = new AbortController();
    const { o, calls } = await options({ ...torrent, download: "hold" }, { signal: abort.signal });
    o.onProgress = ({ isNew }) => isNew && abort.abort("operator");
    await expect(transferTorrent(o)).rejects.toThrow();
    const partPath = calls.part.at(-1);
    expect(partPath).toBeTypeOf("string");
    return partPath as string;
  }

  describe("publishing", () => {
    it("plans a staging path without creating it", async () => {
      await mkdir(at("Pack"));
      const planned = await planStaging({ folder, home, name: "Pack" });
      expect(planned).toBe(at("Pack (1).torrent.part"));
      expect(await readdir(folder)).toEqual(["Pack"]);
    });

    it("createStaging refuses an existing folder", async () => {
      await mkdir(at("Pack.torrent.part"));
      await expect(createStaging(at("Pack.torrent.part"), Buffer.from("x"))).rejects.toMatchObject({
        reason: "write-failed",
      });
      expect(await readdir(at("Pack.torrent.part"))).toEqual([]);
    });

    it.each([
      [true, 2],
      [false, 1],
    ])("checks a resume from saved bits with a second pass (bits: %s)", async (saved, passes) => {
      const { o } = await options(PACK);
      const staging = at("Pack.torrent.part");
      await mkdir(staging);
      if (saved) await writeFile(path.join(staging, "bitfield"), Buffer.from([0x80]));
      await transferTorrent({ ...o, partPath: staging });
      expect(engine.calls).toHaveLength(passes);
    });

    it("publishes only the selected files", async () => {
      const C = Buffer.from("xyz");
      const three = { name: "Pack", files: [...PACK.files, { path: ["c.bin"], body: C }] };
      const { o } = await options(three, { files: [0, 2] });
      // Bytes of the skipped file, as a piece shared with a chosen one leaves them.
      afterDownload(async () => {
        const skipped = path.join(folder, "Pack.torrent.part", "content", "sub");
        await mkdir(skipped, { recursive: true });
        await writeFile(path.join(skipped, "b.bin"), "ab");
      });

      const result = await transferTorrent(o);

      expect(result).toEqual({
        path: path.join(folder, "Pack"),
        size: A.length + C.length,
        files: ["a.bin", "c.bin"],
      });
      expect((await readdir(result.path)).sort()).toEqual(["a.bin", "c.bin"]);
    });

    it("publishes a multi-file torrent as a folder and removes staging", async () => {
      const { o, calls } = await options(PACK);
      const result = await transferTorrent(o);
      expect(result).toEqual({
        path: at("Pack"),
        size: A.length + B.length,
        files: ["a.bin", "sub/b.bin"],
      });
      expect(await readFile(at("Pack", "a.bin"))).toEqual(A);
      expect(await readFile(at("Pack", "sub", "b.bin"))).toEqual(B);
      expect(await readdir(folder)).toEqual(["Pack"]);
      expect(calls.part).toEqual([at("Pack.torrent.part"), null]);
    });

    it("publishes one file as a plain file", async () => {
      const { o, calls } = await options(SINGLE);
      const result = await transferTorrent(o);
      expect(result).toEqual({ path: at("film.mkv"), size: A.length });
      expect(await readFile(at("film.mkv"))).toEqual(A);
      expect(await readdir(folder)).toEqual(["film.mkv"]);
      expect(calls.part).toEqual([at("film.mkv.torrent.part"), null]);
    });

    it("creates empty files the engine did not write", async () => {
      const empty = (name: string) => ({ path: ["empty", name], body: Buffer.alloc(0) });
      const { o } = await options({
        name: "Pack",
        files: [empty("first"), PACK.files[0]!, empty("middle"), PACK.files[1]!, empty("last")],
      });
      await transferTorrent(o);
      for (const name of ["first", "middle", "last"])
        expect((await lstat(at("Pack", "empty", name))).size).toBe(0);
      expect(await readFile(at("Pack", "sub", "b.bin"))).toEqual(B);
    });

    it("leaves padding files out of the result", async () => {
      const { o } = await options({
        name: "Pack",
        files: [...PACK.files, { path: [".pad", "6"], body: Buffer.alloc(6), padding: true }],
      });
      const result = await transferTorrent(o);
      expect(result.size).toBe(A.length + B.length);
      expect((await readdir(at("Pack"))).sort()).toEqual(["a.bin", "sub"]);
      expect(await readdir(folder)).toEqual(["Pack"]);
    });

    it.each([PACK, SINGLE])(
      "never touches what is already there: file, folder and empty folder ($name)",
      async (torrent) => {
        const ext = path.extname(torrent.name);
        const base = path.basename(torrent.name, ext);
        const taken = [torrent.name, `${base} (1)${ext}`, `${base} (2)${ext}`] as const;
        await writeFile(at(taken[0]), "mine");
        await mkdir(at(taken[1]));
        await writeFile(at(taken[1], "keep"), "mine too");
        await mkdir(at(taken[2]));
        const { o } = await options(torrent);
        expect((await transferTorrent(o)).path).toBe(at(`${base} (3)${ext}`));
        expect(await readFile(at(taken[0]), "utf8")).toBe("mine");
        expect(await readdir(at(taken[1]))).toEqual(["keep"]);
        expect(await readdir(at(taken[2]))).toEqual([]);
      },
    );

    it.each([
      ["a file", (to: string) => writeFile(to, "mine")],
      [
        "a folder with content",
        async (to: string) => {
          await mkdir(to);
          await writeFile(path.join(to, "keep"), "mine");
        },
      ],
    ])("takes the next name when %s appears at the last moment", async (_label, occupy) => {
      hooks.beforeRename = async (_from, to) => {
        hooks.beforeRename = undefined;
        await occupy(to);
      };
      const { o } = await options(PACK);
      expect((await transferTorrent(o)).path).toBe(at("Pack (1)"));
      const survivor = (await lstat(at("Pack"))).isFile() ? at("Pack") : at("Pack", "keep");
      expect(await readFile(survivor, "utf8")).toBe("mine");
    });

    it.each([
      "e\u200b\u0301",
      `${"a".repeat(179)}.b.mkv`,
      `${"a".repeat(199)} x.${"y".repeat(30)}`,
    ])("publishes under a name a second clean-up leaves alone (%#)", async (raw) => {
      expect(sanitizeFileName(sanitizeFileName(raw))).not.toBe(sanitizeFileName(raw));
      for (const torrent of [
        { ...PACK, name: raw },
        { name: raw, files: [{ path: [raw], body: A }] },
      ]) {
        const { o } = await options(torrent);
        const published = path.basename((await transferTorrent(o)).path);
        expect(sanitizeFileName(published)).toBe(published);
        expect(published).toBe(stableFileName(o.layout.name));
        await rm(at(published), { recursive: true });
      }
    });

    it("a wrong size fails with size-mismatch", async () => {
      const { o } = await options({ ...PACK, download: "wrong-size" });
      await expect(transferTorrent(o)).rejects.toMatchObject({ reason: "size-mismatch" });
      expect(await readdir(folder)).toEqual(["Pack.torrent.part"]);
    });

    it("deletes every oversized file at once, so the next attempt repairs them", async () => {
      const partPath = await interrupted(PACK);
      const files = ["a.bin", path.join("sub", "b.bin")].map((f) =>
        path.join(partPath, "content", f),
      );
      const first = await options(PACK, { partPath });
      afterDownload(async () => {
        for (const file of files) await writeFile(file, Buffer.concat([A, A, B, B]));
      });
      await expect(transferTorrent(first.o)).rejects.toMatchObject({
        reason: "size-mismatch",
        retryable: true,
      });
      for (const file of files) await expect(lstat(file)).rejects.toMatchObject({ code: "ENOENT" });
      engine = new FakeTorrentEngine();
      const second = await options(PACK, { partPath });
      const published = (await transferTorrent(second.o)).path;
      expect(await readFile(path.join(published, "a.bin"))).toEqual(A);
      expect(await readFile(path.join(published, "sub", "b.bin"))).toEqual(B);
    });

    it("never publishes leftovers the torrent does not plan", async () => {
      const partPath = await interrupted(PACK);
      const content = path.join(partPath, "content");
      await writeFile(path.join(content, "id_rsa"), "key");
      await writeFile(path.join(content, "sub", "old.bin"), "old");
      await mkdir(path.join(content, "old", "deep"), { recursive: true });
      await writeFile(path.join(content, "old", "deep", "c.bin"), "old");
      const { o } = await options(PACK, { partPath });
      await transferTorrent(o);
      expect((await readdir(at("Pack"), { recursive: true })).sort()).toEqual([
        "a.bin",
        "sub",
        path.join("sub", "b.bin"),
      ]);
      expect(await readFile(at("Pack", "a.bin"))).toEqual(A);
    });

    it("keeps a planned file that the disk spells differently", async () => {
      const spelled = { name: "Pack", files: [{ path: ["\u00e9.bin"], body: A }, PACK.files[1]!] };
      const { o } = await options(spelled);
      const composed = at("Pack.torrent.part", "content", "\u00e9.bin");
      const decomposed = at("Pack.torrent.part", "content", "e\u0301.bin");
      // As HFS+ does: the name comes back decomposed.
      let sameOnThisDisk = false;
      afterDownload(async () => {
        await rename(composed, decomposed);
        sameOnThisDisk = await lstat(composed).then(
          () => true,
          () => false,
        );
      });
      const error: unknown = await transferTorrent(o).catch((e: unknown) => e);
      if (sameOnThisDisk) {
        expect(await readFile(at("Pack", "\u00e9.bin"))).toEqual(A);
      } else {
        // Linux tells the spellings apart: the planned file is missing, but the clean-up of
        // unplanned files still leaves the other spelling alone.
        expect(error).toMatchObject({ reason: "size-mismatch" });
        expect(await readFile(decomposed)).toEqual(A);
      }
    });

    it("an empty file that is not empty fails with size-mismatch", async () => {
      const { o } = await options({
        name: "Pack",
        files: [...PACK.files, { path: ["empty"], body: Buffer.alloc(0) }],
      });
      afterDownload(() => writeFile(at("Pack.torrent.part", "content", "empty"), "x"));
      await expect(transferTorrent(o)).rejects.toMatchObject({ reason: "size-mismatch" });
    });

    it("an abort that arrives as the engine finishes publishes nothing", async () => {
      const abort = new AbortController();
      const { o } = await options(PACK, { signal: abort.signal });
      afterDownload(async () => abort.abort("operator"));
      await expect(transferTorrent(o)).rejects.toThrow();
      expect(await readdir(folder)).toEqual(["Pack.torrent.part"]);
    });
  });

  describe("marking as downloaded", () => {
    it("marks the tree before it gets its final name", async () => {
      // Recorded, not asserted, in the spy: what it throws is only logged.
      const seen: unknown[] = [];
      const quarantine = vi.fn(async (file: string) => {
        seen.push(await readdir(folder), await readFile(path.join(file, "a.bin")));
      });
      const { o } = await options(PACK, { quarantine });
      await transferTorrent(o);
      expect(quarantine.mock.calls).toEqual([[at("Pack.torrent.part", "content")]]);
      expect(seen).toEqual([["Pack.torrent.part"], A]);
    });

    it("keeps the download when marking fails", async () => {
      const quarantine = async () => {
        throw new Error("xattr: no such tool");
      };
      const { o } = await options(PACK, { quarantine });
      expect(await readFile(path.join((await transferTorrent(o)).path, "a.bin"))).toEqual(A);
    });

    it.runIf(process.platform === "darwin").each([
      [PACK, ["Pack", "sub", "b.bin"]],
      [SINGLE, ["film.mkv"]],
    ])("sets the real attribute on every file by default", async (torrent, file) => {
      const { o } = await options(torrent, { quarantine: undefined });
      await transferTorrent(o);
      const { execFileSync } = await import("node:child_process");
      expect(
        execFileSync("/usr/bin/xattr", ["-p", QUARANTINE_ATTRIBUTE, at(...file)], {
          encoding: "utf8",
        }),
      ).toMatch(/^0081;[0-9a-f]+;ZibbyOS;/);
    });
  });

  describe("resuming", () => {
    it("resumes in the same staging folder", async () => {
      const partPath = await interrupted(PACK);
      const { o, calls } = await options(PACK, { partPath });
      const result = await transferTorrent(o);
      expect(calls.progress[0]).toEqual({ verified: 15, isNew: false });
      expect(calls.progress.at(-1)).toEqual({ verified: 30, isNew: true });
      expect(calls.part).toEqual([null]); // no new staging folder, only its removal
      expect(await readFile(path.join(result.path, "sub", "b.bin"))).toEqual(B);
      expect(await readdir(folder)).toEqual(["Pack"]);
    });

    it("an abort while the engine hashes keeps the data", async () => {
      const partPath = await interrupted(PACK);
      const abort = new AbortController();
      const { o, calls } = await options(
        { ...PACK, hashMs: 60_000 },
        { partPath, signal: abort.signal },
      );
      const running = transferTorrent(o);
      await vi.waitFor(() => expect(engine.calls).toEqual([`download ${HASH}`]));
      abort.abort("operator");
      await expect(running).rejects.toThrow();
      expect(calls.progress).toEqual([]);
      expect(await readFile(path.join(partPath, "content", "a.bin"))).toEqual(A);
    });

    it("savedMeta needs no engine.metadata call, and is null for another hash or a damaged file", async () => {
      const partPath = await interrupted(PACK);
      engine.calls.length = 0;
      expect(await savedMeta(engine, SOURCE, partPath)).toMatchObject({
        infoHash: HASH,
        name: "Pack",
      });
      expect(await savedMeta(engine, SOURCE, null)).toBeNull();
      expect(await savedMeta(engine, SOURCE, at("gone.torrent.part"))).toBeNull();
      const other = { ...SOURCE, infoHash: "b".repeat(40) };
      expect(await savedMeta(engine, other, partPath)).toBeNull();
      await writeFile(path.join(partPath, "meta.torrent"), "damaged");
      expect(await savedMeta(engine, SOURCE, partPath)).toBeNull();
      expect(engine.calls).toEqual([]);
    });

    it("stageTorrent leaves metadata savedMeta can read, under a free name", async () => {
      const { o } = await options(PACK);
      const stage = (into: string) =>
        stageTorrent({ folder: into, home, name: "Pack", torrentFile: o.meta.torrentFile });
      expect(await stage(folder)).toBe(at("Pack.torrent.part"));
      expect(await savedMeta(engine, SOURCE, at("Pack.torrent.part"))).toMatchObject({
        infoHash: HASH,
      });
      expect(await stage(folder)).toBe(at("Pack (1).torrent.part"));
      await symlink(outside, path.join(home, "linked"));
      await expect(stage(path.join(home, "linked"))).rejects.toMatchObject({
        reason: "destination-denied",
      });
      expect(await readdir(outside)).toEqual([]);
    });

    it("savedMeta reads no link", async () => {
      const partPath = await interrupted(PACK);
      const saved = path.join(partPath, "meta.torrent");
      await rename(saved, path.join(outside, "meta.torrent"));
      await symlink(path.join(outside, "meta.torrent"), saved);
      expect(await savedMeta(engine, SOURCE, partPath)).toBeNull();
      await symlink(outside, at("link.torrent.part"));
      expect(await savedMeta(engine, SOURCE, at("link.torrent.part"))).toBeNull();
    });

    it.each([
      ["lies elsewhere", async () => path.join(outside, "x.torrent.part")],
      ["has another suffix", async () => at("x.part")],
    ])("does not reuse a folder that %s, and leaves it alone", async (_label, where) => {
      const partPath = await where();
      await mkdir(partPath);
      await writeFile(path.join(partPath, "keep"), "mine");
      const { o, calls } = await options(PACK, { partPath });
      await transferTorrent(o);
      expect(calls.part[0]).toBe(at("Pack.torrent.part"));
      expect(await readdir(partPath)).toEqual(["keep"]);
    });

    it("never touches a link or another download's part file under its staging name", async () => {
      await symlink(outside, at("Pack.torrent.part"));
      await writeFile(at("Pack (1).torrent.part"), "half a file");
      const { o, calls } = await options(PACK, { partPath: at("Pack.torrent.part") });
      await transferTorrent(o);
      expect(calls.part[0]).toBe(at("Pack (2).torrent.part"));
      expect(await readdir(outside)).toEqual([]);
      expect(await readFile(at("Pack (1).torrent.part"), "utf8")).toBe("half a file");
    });
  });

  describe("refusals", () => {
    it("refuses a key file before any byte", async () => {
      const { o, calls } = await options({
        name: "Pack",
        files: [...PACK.files, { path: ["ssh", "id_rsa"], body: A }],
      });
      await expect(transferTorrent(o)).rejects.toMatchObject({ reason: "destination-denied" });
      expect(engine.calls).toEqual([]);
      expect(calls.part).toEqual([]);
      expect(await readdir(folder)).toEqual([]);
    });

    it("refuses a torrent whose folder would land in a denied root", async () => {
      const { o } = await options(PACK, { denied: [at("Pack")] });
      await expect(transferTorrent(o)).rejects.toMatchObject({ reason: "destination-denied" });
      expect(await readdir(folder)).toEqual([]);
    });

    it("refuses when the disk is too full, counting what is already there", async () => {
      const big = {
        name: "big.bin",
        files: [{ path: ["big.bin"], body: Buffer.alloc(1 << 20, 1) }],
      };
      const fresh = await options(big, {
        freeBytes: async () => FREE_SPACE_MARGIN + (1 << 20) - 1,
      });
      await expect(transferTorrent(fresh.o)).rejects.toMatchObject({ reason: "no-space" });
      expect(engine.calls).toEqual([]);

      const partPath = await interrupted(big);
      const { blocks } = await lstat(path.join(partPath, "content", "big.bin"));
      const missing = (1 << 20) - blocks * 512;
      expect(missing).toBeLessThan(1 << 20);
      const short = await options(big, {
        partPath,
        reservedBytes: 7,
        freeBytes: async () => FREE_SPACE_MARGIN + missing - 65_536,
      });
      await expect(transferTorrent(short.o)).rejects.toMatchObject({ reason: "no-space" });
      const enough = await options(big, {
        partPath,
        reservedBytes: 7,
        freeBytes: async () => FREE_SPACE_MARGIN + missing + 7,
      });
      await expect(transferTorrent(enough.o)).resolves.toMatchObject({ size: 1 << 20 });
    });

    it.each([
      ["a linked folder", (content: string) => symlink(outside, path.join(content, "sub"))],
      [
        "a linked file",
        (content: string) => symlink(path.join(outside, "victim"), path.join(content, "c.bin")),
      ],
      [
        "a hard link",
        (content: string) => link(path.join(outside, "victim"), path.join(content, "c.bin")),
      ],
    ])("refuses a link planted in staging: %s", async (_label, plant) => {
      await writeFile(path.join(outside, "victim"), "keep me");
      const torrent = {
        name: "Pack",
        files: [...PACK.files, { path: ["c.bin"], body: Buffer.from("keep me") }],
      };
      const partPath = await interrupted(torrent);
      await rm(path.join(partPath, "content", "sub"), { recursive: true });
      await plant(path.join(partPath, "content"));
      const { o } = await options(torrent, { partPath });
      await expect(transferTorrent(o)).rejects.toMatchObject({ reason: "write-failed" });
      expect(engine.calls).toEqual([]);
      expect(await readdir(outside)).toEqual(["victim"]);
      expect(await readFile(path.join(outside, "victim"), "utf8")).toBe("keep me");
      expect(await readdir(folder)).toEqual(["Pack.torrent.part"]);
    });

    it("refuses a link planted during the download, before it creates empty files", async () => {
      const { o } = await options({
        name: "Pack",
        files: [...PACK.files, { path: ["empty", "e"], body: Buffer.alloc(0) }],
      });
      afterDownload(() => symlink(outside, at("Pack.torrent.part", "content", "empty")));
      await expect(transferTorrent(o)).rejects.toMatchObject({ reason: "write-failed" });
      expect(await readdir(outside)).toEqual([]);
      expect(await readdir(folder)).toEqual(["Pack.torrent.part"]);
    });

    it.each([PACK, SINGLE])(
      "refuses a destination swapped for a link before publishing ($name)",
      async (torrent) => {
        // The link points at the very folder that holds staging: only its path is wrong.
        const swap = async () => {
          await rename(folder, `${folder}-real`);
          await symlink(`${folder}-real`, folder);
        };
        const { o } = await options(torrent, { quarantine: swap });
        await expect(transferTorrent(o)).rejects.toMatchObject({ reason: "destination-denied" });
        expect(await readdir(`${folder}-real`)).toEqual([`${torrent.name}.torrent.part`]);
      },
    );

    it("refuses a destination swapped for a link during the download", async () => {
      const { o } = await options(PACK);
      afterDownload(async () => {
        await rename(folder, `${folder}-real`);
        await symlink(outside, folder);
      });
      await expect(transferTorrent(o)).rejects.toMatchObject({ reason: "destination-denied" });
      expect(await readdir(outside)).toEqual([]);
    });

    it("a torrent the engine refuses is final", async () => {
      const { o } = await options(PACK, { source: { ...SOURCE, infoHash: "b".repeat(40) } });
      await expect(transferTorrent(o)).rejects.toMatchObject({
        reason: "invalid-torrent",
        retryable: false,
      });
    });

    it("another engine error can be tried again", async () => {
      const { o } = await options({ ...PACK, download: "error" });
      await expect(transferTorrent(o)).rejects.toMatchObject({
        reason: "network",
        retryable: true,
      });
    });
  });

  describe("stalls", () => {
    it("a check of the data on disk that stops is a stall", async () => {
      const partPath = await interrupted(PACK);
      const { o } = await options({ ...PACK, checking: "stuck" }, { partPath, stallMs: 60 });
      await expect(transferTorrent(o)).rejects.toThrow(
        new TorrentStalledError("the check of the data on disk stopped"),
      );
      expect(await readFile(at("Pack.torrent.part", "content", "a.bin"))).toBeDefined();
    });

    it("a check that keeps moving is not a stall", async () => {
      const partPath = await interrupted(PACK);
      const { o } = await options(
        { ...PACK, checking: "moves", hashMs: 300 },
        { partPath, stallMs: 100 },
      );
      await expect(transferTorrent(o)).resolves.toMatchObject({ path: at("Pack") });
    });

    it("checking after the first report changes nothing", async () => {
      const { o } = await options(
        { ...PACK, checking: "late", download: "stall" },
        { stallMs: 60 },
      );
      await expect(transferTorrent(o)).rejects.toThrow(
        new TorrentStalledError("no new data from the swarm"),
      );
    });

    it("a stall throws TorrentStalledError and keeps staging", async () => {
      const { o, calls } = await options({ ...PACK, download: "stall" }, { stallMs: 60 });
      await expect(transferTorrent(o)).rejects.toBeInstanceOf(TorrentStalledError);
      // The engine kept reporting the same number: that is no progress.
      expect(calls.progress.length).toBeGreaterThan(3);
      expect(calls.progress.filter((p) => p.isNew)).toEqual([{ verified: 15, isNew: true }]);
      expect(await readFile(at("Pack.torrent.part", "content", "a.bin"))).toEqual(A);
      expect(calls.part).toEqual([at("Pack.torrent.part")]);
    });

    it("a long re-hash is not a stall", async () => {
      const partPath = await interrupted(PACK);
      const { o } = await options({ ...PACK, hashMs: 300 }, { partPath, stallMs: 100 });
      await expect(transferTorrent(o)).resolves.toMatchObject({ path: at("Pack") });
    });
  });
});
