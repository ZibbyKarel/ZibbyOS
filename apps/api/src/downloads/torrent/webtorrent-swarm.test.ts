/** The real library, against a seeder and a tracker on loopback. */
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BITFIELD_FILE, type TorrentProgress } from "./torrent-engine";
import { planLayout } from "./torrent-layout";
import { planSelection } from "./torrent-selection";
import { type TorrentTransferOptions, transferTorrent } from "./torrent-transfer";

// See webtorrent-engine.test.ts: vitest's vm context has no loader for the ESM packages.
vi.stubGlobal("Function", function () {
  return (specifier: string) => import(/* @vite-ignore */ specifier);
});
const { WebTorrentEngine } = await import("./webtorrent-engine");
vi.unstubAllGlobals();

const PIECE = 16 * 1024;
// `a` ends and `c` begins inside a piece that `b` shares.
const FILES = { "a.bin": 400_000, "b.bin": 300_000, "c.bin": 500_000 };
const PUBLIC_NOWHERE = { dht: false };

interface Seeder {
  torrentPort: number;
  seed(
    folder: string,
    options: object,
    ready: (torrent: { infoHash: string; torrentFile: Uint8Array }) => void,
  ): void;
  throttleUpload(bytesPerSecond: number): void;
  destroy(done: () => void): void;
}

describe("WebTorrent on loopback", () => {
  let root: string;
  let seeder: Seeder;
  let tracker: http.Server;
  let torrentFile: Uint8Array;
  let infoHash: string;
  let trackers: string[];
  const bodies = new Map<string, Buffer>();
  const engine = new WebTorrentEngine(
    () => false,
    () => false,
    PUBLIC_NOWHERE,
  );

  beforeAll(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "swarm-")));
    const seed = path.join(root, "Pack");
    await mkdir(seed);
    for (const [name, length] of Object.entries(FILES)) {
      bodies.set(name, randomBytes(length));
      await writeFile(path.join(seed, name), bodies.get(name) as Buffer);
    }
    const { default: WebTorrent } = (await import("webtorrent" as string)) as {
      default: new (options: object) => Seeder;
    };
    seeder = new WebTorrent({
      dht: false,
      tracker: false,
      lsd: false,
      utp: false,
      natUpnp: false,
      natPmp: false,
    });
    const torrent = await new Promise<{ infoHash: string; torrentFile: Uint8Array }>((resolve) =>
      seeder.seed(seed, { pieceLength: PIECE, announce: [] }, resolve),
    );
    ({ infoHash, torrentFile } = torrent);
    tracker = http.createServer((_request, response) => {
      const peer = Buffer.from([127, 0, 0, 1, 0, 0]);
      peer.writeUInt16BE(seeder.torrentPort, 4);
      response.end(
        Buffer.concat([Buffer.from("d8:intervali60e5:peers6:"), peer, Buffer.from("e")]),
      );
    });
    await new Promise<void>((resolve) => tracker.listen(0, "127.0.0.1", resolve));
    trackers = [`http://127.0.0.1:${(tracker.address() as AddressInfo).port}/announce`];
  }, 30_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => seeder.destroy(resolve));
    tracker.close();
    await rm(root, { recursive: true, force: true });
  });

  async function transfer(
    name: string,
    over: Partial<TorrentTransferOptions> = {},
    selected?: number[],
  ) {
    const folder = path.join(root, name);
    await mkdir(folder, { recursive: true });
    const meta = await engine.parse(torrentFile);
    const parts: (string | null)[] = [];
    const progress: TorrentProgress[] = [];
    const run = (more: Partial<TorrentTransferOptions> = {}) =>
      transferTorrent({
        engine,
        source: { infoHash, trackers },
        meta,
        layout: planLayout(meta),
        files: planSelection(meta, selected).files,
        folder,
        home: root,
        partPath: parts.at(-1) ?? null,
        freeBytes: async () => 1e12,
        reservedBytes: 0,
        stallMs: 5_000,
        signal: new AbortController().signal,
        quarantine: async () => undefined,
        onPart: (p) => parts.push(p),
        onProgress: (p) => progress.push(p),
        ...over,
        ...more,
      });
    return { folder, meta, parts, progress, run };
  }

  const expectFiles = async (published: string, names: string[]) => {
    expect((await readdir(published)).sort()).toEqual(names);
    for (const name of names)
      expect((await readFile(path.join(published, name))).equals(bodies.get(name) as Buffer)).toBe(
        true,
      );
  };

  it("downloads only the chosen files, also with pieces shared with a skipped one", async () => {
    const { run, progress } = await transfer("selection", {}, [0, 2]);
    const result = await run();
    expect(result.size).toBe(900_000);
    expect(progress.at(-1)?.verified).toBe(900_000);
    await expectFiles(result.path, ["a.bin", "c.bin"]);
  }, 30_000);

  it("stops and resumes from the saved bitfield", async () => {
    seeder.throttleUpload(300_000);
    const stop = new AbortController();
    const { run, parts, progress } = await transfer("resume");
    let seen = 0;
    const first = run({
      signal: stop.signal,
      onProgress: ({ verified }) => {
        if (verified > 0 && ++seen === 3) stop.abort(new Error("stop"));
      },
    });
    await expect(first).rejects.toThrow();
    const bits = await readFile(path.join(parts.at(-1) as string, BITFIELD_FILE));
    expect(bits.some((byte) => byte !== 0)).toBe(true);
    seeder.throttleUpload(-1);

    const result = await run();
    expect(progress[0]?.verified).toBeGreaterThan(0);
    await expectFiles(result.path, Object.keys(FILES));
  }, 30_000);

  it("repairs a damaged piece the saved bitfield calls good", async () => {
    const { folder, meta, parts, progress, run } = await transfer("damaged");
    const staging = path.join(folder, "Pack.torrent.part");
    const content = path.join(staging, "content");
    await mkdir(content, { recursive: true });
    await writeFile(path.join(staging, "meta.torrent"), torrentFile);
    for (const [name, body] of bodies) await writeFile(path.join(content, name), body);
    // A whole piece in the middle of `c.bin`, which the library's sample does not read.
    const file = await open(path.join(content, "c.bin"), "r+");
    await file.write(Buffer.alloc(PIECE), 0, PIECE, 20 * PIECE - (700_000 % PIECE));
    await file.close();
    const pieces = Math.ceil(1_200_000 / meta.pieceLength);
    const bits = Buffer.alloc(Math.ceil(pieces / 8), 0xff);
    bits[bits.length - 1] = (0xff << (bits.length * 8 - pieces)) & 0xff;
    await writeFile(path.join(staging, BITFIELD_FILE), bits);
    parts.push(staging);

    const checks: number[] = [];
    const download = engine.download.bind(engine);
    const spy = vi.spyOn(engine, "download").mockImplementation((source, o) =>
      download(source, {
        ...o,
        onChecking: (checked) => {
          checks.push(checked);
          o.onChecking?.(checked);
        },
      }),
    );
    const result = await run();
    spy.mockRestore();
    // Both passes report; the counts stay within the torrent.
    expect(checks.filter((checked) => checked === 0)).toHaveLength(2);
    expect(Math.max(...checks)).toBeLessThanOrEqual(1_200_000);
    // The library believed the bits at first; the full check then found the bad piece.
    expect(progress[0]?.verified).toBe(1_200_000);
    expect(progress.some((p) => p.verified === 1_200_000 - PIECE)).toBe(true);
    await expectFiles(result.path, Object.keys(FILES));
  }, 30_000);
});
