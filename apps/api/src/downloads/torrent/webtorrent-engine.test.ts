import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InvalidTorrentError } from "./torrent-engine";
import { planSelection } from "./torrent-selection";

// The engine loads ESM packages through `new Function("s", "return import(s)")`, and vitest's vm
// context gives that no loader. Hand it a plain import() while the module is evaluated.
vi.stubGlobal("Function", function () {
  return (specifier: string) => import(/* @vite-ignore */ specifier);
});
const { WebTorrentEngine } = await import("./webtorrent-engine");
vi.unstubAllGlobals();

type Value = number | string | Value[] | { [key: string]: Value };

/** Just enough bencode to craft a .torrent; keys must be written in sorted order. */
function bencode(value: Value): string {
  if (typeof value === "number") return `i${value}e`;
  if (typeof value === "string") return `${value.length}:${value}`;
  if (Array.isArray(value)) return `l${value.map(bencode).join("")}e`;
  return `d${Object.entries(value)
    .map(([k, v]) => bencode(k) + bencode(v))
    .join("")}e`;
}

const torrent = (info: { [key: string]: Value }) => Buffer.from(bencode({ info }));
const hashes = (count: number) => "x".repeat(20 * count);
const single = (length: Value, pieceLength: Value, pieces: string) =>
  torrent({ length, name: "a", "piece length": pieceLength, pieces });

describe("WebTorrentEngine.parse", () => {
  const engine = new WebTorrentEngine();

  it("accepts consistent metadata", async () => {
    await expect(engine.parse(single(5, 4, hashes(2)))).resolves.toMatchObject({
      name: "a",
      files: [{ path: ["a"], length: 5, padding: false }],
    });
  });

  it("refuses a negative string length at once: the parser would never end", async () => {
    await expect(engine.parse(Buffer.from("l-3:"))).rejects.toBeInstanceOf(InvalidTorrentError);
  });

  it.each([
    ["a string piece length", single(5, "4", hashes(2))],
    ["a zero piece length", single(5, 0, hashes(2))],
    ["a negative piece length", single(5, -4, hashes(2))],
    ["an unsafe piece length", single(5, 2 ** 53, hashes(1))],
    ["a negative length", single(-5, 4, hashes(0))],
    ["an unsafe length", single(2 ** 53, 2 ** 52, hashes(2))],
    [
      "a negative length in a pack",
      torrent({
        files: [
          { length: 8, path: ["a"] },
          { length: -4, path: ["b"] },
        ],
        name: "p",
        "piece length": 4,
        pieces: hashes(1),
      }),
    ],
    ["too few pieces", single(5, 4, hashes(1))],
    ["too many pieces", single(5, 4, hashes(3))],
    ["a truncated piece hash", single(5, 4, hashes(2).slice(1))],
  ])("rejects %s", async (_name, bytes) => {
    await expect(engine.parse(bytes)).rejects.toBeInstanceOf(InvalidTorrentError);
  });
});

describe("WebTorrentEngine.metadata", () => {
  const failingWith = async (error: Error) => {
    const listen = vi.spyOn(Server.prototype, "listen").mockImplementation(function (this: Server) {
      process.nextTick(() => this.emit("error", error));
      return this;
    });
    try {
      return await new WebTorrentEngine()
        .metadata({ infoHash: "a".repeat(40), trackers: [] }, new AbortController().signal)
        .catch((caught: unknown) => caught);
    } finally {
      listen.mockRestore();
    }
  };

  it("passes on an error of this machine: it says nothing about the torrent", async () => {
    const error = Object.assign(new Error("listen EMFILE"), { code: "EMFILE", syscall: "listen" });
    expect(await failingWith(error)).toBe(error);
  });

  it("blames the torrent for what the library trips over, even with an error code", async () => {
    const error = Object.assign(new TypeError("bad argument"), { code: "ERR_INVALID_ARG_TYPE" });
    expect(await failingWith(error)).toBeInstanceOf(InvalidTorrentError);
  });
});

/** A stand-in for the library: one torrent that only records what is asked of it. */
function fakeWebTorrent(files: number, pieces: number) {
  const bits = new Uint8Array(Math.ceil(pieces / 8));
  const torrent = {
    destroyed: false,
    numPeers: 0,
    files: Array.from({ length: files }, () => ({ done: false, select: vi.fn() })),
    pieces: Array.from({ length: pieces }, () => null),
    bitfield: {
      buffer: bits,
      get: (i: number) => ((bits[i >> 3] ?? 0) & (0x80 >> (i % 8))) !== 0,
    },
    verify(i: number) {
      bits[i >> 3] = (bits[i >> 3] ?? 0) | (0x80 >> (i % 8));
    },
    on: vi.fn(),
    addPeer: vi.fn(),
    once: vi.fn((event: string, cb: () => void) => {
      if (event === "ready") setImmediate(cb);
    }),
  };
  const added: Record<string, unknown>[] = [];
  class Client {
    destroyed = false;
    listening = true;
    peerId = "p";
    torrentPort = 1;
    blocked = {};
    on() {}
    once() {}
    add(_id: unknown, options: Record<string, unknown>) {
      added.push(options);
      return torrent;
    }
    destroy(cb: () => void) {
      cb();
    }
  }
  vi.doMock("webtorrent", () => ({ default: Client }));
  vi.doMock("fs-chunk-store", () => ({ default: class {} }));
  return { torrent, added };
}

describe("WebTorrentEngine.download", () => {
  afterEach(() => {
    vi.doUnmock("webtorrent");
    vi.doUnmock("fs-chunk-store");
    vi.useRealTimers();
  });

  /** Two files of 6 and 3 bytes in pieces of 4. */
  const pack = torrent({
    files: [
      { length: 6, path: ["a"] },
      { length: 3, path: ["b"] },
    ],
    name: "p",
    "piece length": 4,
    pieces: hashes(3),
  });

  async function start(files: number[], dir = "/nowhere") {
    const fake = fakeWebTorrent(2, 3);
    const engine = new WebTorrentEngine();
    const { infoHash } = await engine.parse(pack);
    const onProgress = vi.fn();
    const done = engine.download(
      { infoHash, trackers: [] },
      {
        torrentFile: pack,
        dir,
        paths: ["a", "b"],
        files,
        signal: new AbortController().signal,
        onProgress,
      },
    );
    await vi.waitFor(() => expect(onProgress).toHaveBeenCalled());
    return { ...fake, done, onProgress, meta: await engine.parse(pack) };
  }

  const staging = () => mkdtemp(path.join(tmpdir(), "engine-"));

  it("hands the saved bitfield to the library", async () => {
    const dir = await staging();
    await writeFile(path.join(dir, "bitfield"), new Uint8Array([0b10000000]));
    const { added, torrent: t, done } = await start([0], dir);
    expect(added[0]?.bitfield).toEqual(new Uint8Array([0b10000000]));
    (t.files[0] as { done: boolean }).done = true;
    await done;
    await rm(dir, { recursive: true, force: true });
  });

  it("saves the bitfield while it downloads", async () => {
    const dir = await staging();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const { added, torrent: t, done } = await start([0], dir);
    expect(added[0]).not.toHaveProperty("bitfield");
    t.verify(0);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(async () =>
      expect([...(await readFile(path.join(dir, "bitfield")))]).toEqual([0b10000000]),
    );
    (t.files[0] as { done: boolean }).done = true;
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    await rm(dir, { recursive: true, force: true });
  });

  it("selects only the chosen files and ends when they are done", async () => {
    const { torrent: t, done, onProgress, meta } = await start([0]);
    expect(t.files.map((f) => f.select.mock.calls.length)).toEqual([1, 0]);
    t.verify(0);
    t.verify(1);
    (t.files[0] as { done: boolean }).done = true;
    await done;
    expect(onProgress).toHaveBeenLastCalledWith({
      verified: planSelection(meta, [0]).size,
      peers: 0,
    });
  });
});
