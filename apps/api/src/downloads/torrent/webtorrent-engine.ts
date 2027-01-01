import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { isBlockedHost, isBlockedIp } from "../../shared/net/ssrf-guard";
import { announceHttp, announceLoop, clampAnnounce } from "./http-tracker";
import {
  BITFIELD_SAVE_MS,
  InvalidTorrentError,
  type TorrentDownloadOptions,
  type TorrentEngine,
  type TorrentMeta,
  type TorrentSource,
} from "./torrent-engine";
import { readBitfield, writeBitfield } from "./saved-bitfield";
import { readTorrentFile } from "./torrent-file";
import { pieceBytes, planSelection } from "./torrent-selection";

// tsc turns a plain import() into require() in CommonJS output; these packages are ESM with top-level await.
const importEsm = new Function("s", "return import(s)") as (s: string) => Promise<unknown>;

// Imported on first use only: a segfault in a native module cannot be caught.
async function load<T>(name: string): Promise<T> {
  return ((await importEsm(name)) as { default: T }).default;
}

const CLIENT_OPTIONS = {
  utp: false,
  natUpnp: false,
  natPmp: false,
  lsd: false,
  webSeeds: false,
  seedOutgoingConnections: false,
} as const;

const CLOSE_TIMEOUT_MS = 2000;
const POLL_MS = 500;

/** The library gets no other tracker: its HTTP client follows redirects and reads without a limit. */
const isUdp = (tracker: string) => tracker.startsWith("udp:");

// The slices of the untyped packages this adapter touches.
interface Tracker {
  /** A Node timer; `_repeat` is the interval it really runs with. */
  interval: { _repeat?: number } | null;
  setInterval(ms: number): void;
}

interface Torrent {
  _debug: () => void;
  destroyed: boolean;
  torrentFile: Uint8Array;
  files: { done: boolean; select(): void }[];
  pieces: unknown[];
  bitfield: {
    buffer: Uint8Array;
    get(i: number): boolean;
  };
  numPeers: number;
  addPeer(address: string): boolean;
  discovery: { tracker: { _trackers: Tracker[] } | null } | null;
  on(event: "wire", cb: (wire: { unchoke: () => void }) => void): void;
  on(event: "trackerAnnounce", cb: () => void): void;
  once(event: "metadata" | "ready", cb: () => void): void;
}

interface Client {
  destroyed: boolean;
  listening: boolean;
  peerId: string;
  /** Set once the client listens. */
  torrentPort: number;
  blocked: { contains(ip: string): boolean };
  once(event: "listening", cb: () => void): void;
  on(event: "error", cb: (error: unknown) => void): void;
  add(id: unknown, options: object): Torrent;
  destroy(cb: () => void): void;
}

type ClientConstructor = new (options: object) => Client;

interface ParsedTorrent {
  infoHash: string;
  name: string;
  announce: string[];
  urlList: string[];
  info?: {
    "piece length": number;
    pieces: Uint8Array;
    length?: number;
    files?: {
      length: number;
      path: Uint8Array[];
      "path.utf-8"?: Uint8Array[];
      attr?: Uint8Array;
    }[];
  };
}

type ChunkCallback = (error: Error | null, bytes?: Uint8Array) => void;

interface ChunkStore {
  get(index: number, options?: object | ChunkCallback, cb?: ChunkCallback): void;
}

type ChunkStoreConstructor = new (chunkLength: number, options: object) => ChunkStore;

/** Metadata only: nothing reaches disk or memory. */
class NullStore {
  constructor(readonly chunkLength: number) {}
  put(_index: number, _buf: Uint8Array, cb?: (error: Error | null) => void): void {
    cb?.(null);
  }
  get(_index: number, options: unknown, cb?: (error: Error) => void): void {
    const done = typeof options === "function" ? (options as (error: Error) => void) : cb;
    done?.(new Error("nothing is stored"));
  }
  close(cb?: (error: Error | null) => void): void {
    cb?.(null);
  }
  destroy(cb?: (error: Error | null) => void): void {
    cb?.(null);
  }
}

/** Runs WebTorrent in this process, where a hostile peer can crash it: only `torrent-child.ts` does so. */
export class WebTorrentEngine implements TorrentEngine {
  constructor(
    private readonly isBlockedPeer: (ip: string) => boolean = isBlockedIp,
    private readonly isBlockedTracker: (host: string) => boolean = isBlockedHost,
    /** A test on loopback turns the DHT off here. */
    private readonly clientOptions: object = {},
  ) {}

  async parse(torrentFile: Uint8Array): Promise<TorrentMeta> {
    return (await this.decode(torrentFile)).meta;
  }

  async metadata(source: TorrentSource, signal: AbortSignal): Promise<TorrentMeta> {
    await load("webtorrent"); // here, so that a broken install is not blamed on the torrent
    const bytes = await this.withClient(signal, (client, closing) => {
      return new Promise<Uint8Array>((resolve) => {
        const torrent = this.add(client, `magnet:?xt=urn:btih:${source.infoHash}`, {
          announce: source.trackers.filter(isUdp),
          deselect: true,
          store: NullStore,
        });
        this.announce(client, torrent, source, () => 1, closing);
        torrent.once("metadata", () => resolve(new Uint8Array(torrent.torrentFile)));
      });
    }).catch((error: unknown) => {
      // A failed system call (no free descriptor or port) says nothing about the torrent. Not
      // `code`: the TypeErrors that malformed metadata causes have one too.
      if (signal.aborted || typeof (error as { syscall?: unknown } | null)?.syscall === "string")
        throw error;
      // Malformed metadata reaches the client's "error" event as whatever the library tripped over.
      throw new InvalidTorrentError("the torrent's metadata is invalid", { cause: error });
    });
    return this.parse(bytes);
  }

  async download(source: TorrentSource, o: TorrentDownloadOptions): Promise<void> {
    const { parsed, meta } = await this.decode(o.torrentFile);
    if (meta.infoHash !== source.infoHash)
      throw new InvalidTorrentError("torrent does not match the infohash");
    if (o.paths.length !== meta.files.length)
      throw new InvalidTorrentError("one path per file is required");
    const selection = planSelection(meta, o.files);
    const weights = pieceBytes(meta, selection.files);
    const FSChunkStore = await load<ChunkStoreConstructor>("fs-chunk-store");

    // Only the accepted trackers: a tampered file adds no address.
    parsed.announce = source.trackers.filter(isUdp);
    parsed.urlList = [];

    // What the library's check of the data on disk has read, until the torrent is ready. It is the
    // sign of life of a long check; a piece read twice counts once.
    let ready = false;
    let checked = 0;
    const seen = new Set<number>();
    const size = meta.files.reduce((sum, file) => sum + file.length, 0);
    const count = (index: number) => {
      if (ready || seen.has(index)) return;
      seen.add(index);
      checked = Math.min(size, checked + meta.pieceLength);
    };

    // WebTorrent calls this with `new`, so it must stay a `function`.
    function store(
      chunkLength: number,
      s: { length: number; files: { length: number; offset: number }[] },
    ) {
      const chunks = new FSChunkStore(chunkLength, {
        path: o.dir,
        length: s.length,
        files: s.files.map((f, i) => ({ path: o.paths[i], length: f.length, offset: f.offset })),
      });
      const get = chunks.get.bind(chunks);
      chunks.get = (index, options, cb) => {
        const done = typeof options === "function" ? options : cb;
        get(index, typeof options === "function" ? {} : options, (...result) => {
          count(index);
          done?.(...result);
        });
      };
      return chunks;
    }

    // A zero-length file has no piece, so the store may never create it.
    for (const i of selection.files) {
      if (meta.files[i]?.length !== 0) continue;
      o.signal.throwIfAborted();
      const target = path.join(o.dir, o.paths[i] as string);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, "", { flag: "a" });
    }

    const total = selection.size;
    let left = total;
    let timer: NodeJS.Timeout | undefined;
    let checking: NodeJS.Timeout | undefined;
    // With it the library trusts the set pieces and hashes only a sample of them.
    const bitfield = await readBitfield(o.dir, weights.length);
    let saving: Promise<void> | undefined;
    try {
      await this.withClient(o.signal, (client, closing) => {
        return new Promise<void>((resolve, reject) => {
          const torrent = this.add(client, parsed, {
            path: o.dir,
            deselect: true,
            store,
            ...(bitfield && { bitfield }),
          });
          this.announce(client, torrent, source, () => Math.max(left, 1), closing);
          let reported = 0;
          o.onChecking?.(0);
          checking = setInterval(() => {
            if (checked === reported || o.signal.aborted) return;
            reported = checked;
            o.onChecking?.(checked);
          }, POLL_MS);
          torrent.once("ready", () => {
            ready = true;
            clearInterval(checking);
            // Kept here: a destroyed torrent empties `torrent.files`.
            const files = torrent.files;
            const report = () => {
              let verified = 0;
              for (let i = 0; i < torrent.pieces.length; i++)
                if (torrent.bitfield.get(i)) verified += weights[i] ?? 0;
              left = total - verified;
              o.onProgress({ verified, peers: torrent.numPeers });
              return verified;
            };
            let saved = 0;
            let savedAt = 0;
            const save = (verified: number) => {
              if (saving || verified <= saved || Date.now() - savedAt < BITFIELD_SAVE_MS) return;
              saved = verified;
              savedAt = Date.now();
              // A lost save only costs a re-download of the newest pieces.
              saving = writeBitfield(o.dir, new Uint8Array(torrent.bitfield.buffer))
                .catch(() => {})
                .finally(() => (saving = undefined));
            };
            const tick = () => {
              if (torrent.destroyed || o.signal.aborted) return;
              try {
                save(report());
                if (selection.files.every((i) => files[i]?.done)) resolve();
              } catch (error) {
                reject(error);
              }
            };
            try {
              saved = report(); // the bytes already on disk
              for (const i of selection.files) files[i]?.select();
              timer = setInterval(tick, POLL_MS);
            } catch (error) {
              reject(error);
            }
          });
        });
      });
    } finally {
      clearInterval(timer);
      clearInterval(checking);
      await saving; // nothing is written into staging once the call is over
    }
  }

  /** The only way to `parse-torrent`: what the swarm, the child, staging or the operator hands in. */
  private async decode(
    torrentFile: Uint8Array,
  ): Promise<{ parsed: ParsedTorrent; meta: TorrentMeta }> {
    const parseTorrent = await load<(bytes: Uint8Array) => Promise<ParsedTorrent>>("parse-torrent");
    try {
      // The package loops or exhausts the heap on hostile bytes: it only gets what the guard passed.
      const guarded = readTorrentFile(torrentFile).torrentFile;
      const parsed = await parseTorrent(guarded);
      const info = parsed.info;
      if (!info) throw new Error("not a .torrent file");
      // The package hashes `info` as it writes it again. Unsorted or odd keys give another hash than
      // the swarm's, and what it read may not be what the guard saw.
      const infoBytes = guarded.subarray("d4:info".length, -1);
      if (createHash("sha1").update(infoBytes).digest("hex") !== parsed.infoHash)
        throw new Error("the info dictionary is not in canonical form");
      const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8");
      const files = info.files
        ? info.files.map((file) => {
            const segments = (file["path.utf-8"] ?? file.path).map(text);
            const padding =
              (file.attr !== undefined && text(file.attr).includes("p")) || segments[0] === ".pad";
            return { path: segments, length: file.length, padding };
          })
        : [{ path: [parsed.name], length: info.length as number, padding: false }];
      // Remote numbers: WebTorrent throws on bad ones in an async path nobody can catch.
      const pieceLength = info["piece length"];
      const total = files.reduce((sum, file) => sum + file.length, 0);
      if (
        !Number.isSafeInteger(pieceLength) ||
        pieceLength <= 0 ||
        !files.every((file) => Number.isSafeInteger(file.length) && file.length >= 0) ||
        !Number.isSafeInteger(total) ||
        info.pieces.byteLength !== Math.ceil(total / pieceLength) * 20
      )
        throw new Error("inconsistent file or piece sizes");
      return {
        parsed,
        meta: { infoHash: parsed.infoHash, name: parsed.name, pieceLength, files, torrentFile },
      };
    } catch (error) {
      throw new InvalidTorrentError("invalid torrent file", { cause: error });
    }
  }

  private add(client: Client, id: unknown, options: object): Torrent {
    const torrent = client.add(id, options);
    // WebTorrent's `_debug` reads `this.client`, which `destroy()` sets to null: without this,
    // any abort during metadata or re-hash throws an uncaught TypeError.
    torrent._debug = () => {};
    // No seeding: never unchoke, so no peer can request a block.
    torrent.on("wire", (wire) => {
      wire.unchoke = () => {};
    });
    // The library trusts the interval a tracker asks for, and a huge one overflows the timer to
    // 1 ms, with a new socket on every tick. Emitted right after the timer was set.
    torrent.on("trackerAnnounce", () => {
      for (const tracker of torrent.discovery?.tracker?._trackers ?? []) {
        const asked = tracker.interval?._repeat ?? 0;
        const interval = clampAnnounce(asked);
        if (interval !== asked) tracker.setInterval(interval);
      }
    });
    return torrent;
  }

  /** Asks the `http(s)` trackers for peers, each on its own schedule, until `closing`. */
  private announce(
    client: Client,
    torrent: Torrent,
    source: TorrentSource,
    left: () => number,
    closing: AbortSignal,
  ): void {
    const loop = (tracker: string) =>
      announceLoop({
        closing,
        announce: (started, signal) =>
          announceHttp(
            tracker,
            {
              infoHash: source.infoHash,
              peerId: client.peerId,
              port: client.torrentPort,
              left: left(),
              started,
            },
            { isBlocked: this.isBlockedTracker, signal },
          ),
        // `addPeer` applies `client.blocked`, and throws on a destroyed torrent.
        onPeers: (peers) => {
          for (const peer of peers) if (!torrent.destroyed) torrent.addPeer(peer);
        },
      });
    const start = () => {
      for (const tracker of source.trackers) if (!isUdp(tracker)) void loop(tracker);
    };
    if (client.listening) start();
    else client.once("listening", start);
  }

  /** One client per call; the returned promise settles only after the client is closed. */
  private async withClient<T>(
    signal: AbortSignal,
    run: (client: Client, closing: AbortSignal) => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted();
    const WebTorrent = await load<ClientConstructor>("webtorrent");
    signal.throwIfAborted();
    const client = new WebTorrent({ ...CLIENT_OPTIONS, ...this.clientOptions });
    let fail: (error: unknown) => void = () => {};
    const failed = new Promise<never>((_, reject) => {
      fail = reject;
    });
    client.on("error", (error) => fail(error));
    client.blocked = { contains: this.isBlockedPeer };
    const closing = new AbortController();
    const abort = () => fail(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      return await Promise.race([failed, run(client, closing.signal)]);
    } finally {
      closing.abort();
      signal.removeEventListener("abort", abort);
      await close(client);
    }
  }
}

async function close(client: Client): Promise<void> {
  if (client.destroyed) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    new Promise<void>((resolve) => client.destroy(() => resolve())),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
}
