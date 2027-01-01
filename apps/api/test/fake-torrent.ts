import { mkdir, stat, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  InvalidTorrentError,
  type TorrentDownloadOptions,
  type TorrentEngine,
  TorrentEngineCrashedError,
  type TorrentMeta,
  type TorrentSource,
} from "../src/downloads/torrent/torrent-engine";

export interface FakeTorrent {
  name: string;
  files: { path: string[]; body: Buffer; padding?: boolean }[];
  metadata?: "ok" | "never" | "invalid" | "crash";
  download?: "ok" | "hold" | "stall" | "error" | "wrong-size";
  /** The next downloads crash the engine, each before or after new data arrived; used up in order. */
  crashes?: ("cold" | "after-data")[];
  /** How long the engine hashes the data on disk before its first `onProgress`. */
  hashMs?: number;
  /**
   * The check reports what it looked at: "moves" through `hashMs`, "stuck" never ends, "late" reports
   * once more after the first `onProgress`.
   */
  checking?: "moves" | "stuck" | "late";
}

const TICK_MS = 5;

/** Resolves with `work`, or rejects with the abort reason, whichever comes first. */
async function orAbort<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

function metaJson(infoHash: string, { name, files }: FakeTorrent): string {
  return JSON.stringify({
    infoHash,
    name,
    // One piece holds everything, unless a test needs otherwise.
    pieceLength: Math.max(
      1,
      files.reduce((sum, { body }) => sum + body.length, 0),
    ),
    files: files.map(({ path, body, padding = false }) => ({ path, length: body.length, padding })),
  });
}

/** A `.torrent` file for an upload: real bencode around what {@link FakeTorrentEngine.parse} reads. */
export function fakeTorrentFile(
  infoHash: string,
  t: FakeTorrent,
  { announce, isPrivate = false }: { announce?: string; isPrivate?: boolean } = {},
): Buffer {
  const text = (value: string) => `${Buffer.byteLength(value)}:${value}`;
  return Buffer.from(
    `d${announce ? `8:announce${text(announce)}` : ""}` +
      `4:infod4:fake${text(metaJson(infoHash, t))}${isPrivate ? "7:privatei1e" : ""}ee`,
  );
}

/** A swarm in memory; it writes real files, as the real engine does. */
export class FakeTorrentEngine implements TorrentEngine {
  /** "metadata <hash>", "download <hash>" */
  readonly calls: string[] = [];
  private readonly torrents = new Map<string, FakeTorrent>();
  private readonly gates = new Map<string, { opened: Promise<void>; open: () => void }>();

  add(infoHash: string, t: FakeTorrent): void {
    let open = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    this.torrents.set(infoHash, t);
    this.gates.set(infoHash, { opened, open });
  }

  /** Lets a "hold" finish: the running one and every later one. */
  release(infoHash: string): void {
    this.gates.get(infoHash)?.open();
  }

  async parse(torrentFile: Uint8Array): Promise<TorrentMeta> {
    try {
      const text = Buffer.from(torrentFile).toString("utf8");
      // The JSON alone, or inside the bencode of `fakeTorrentFile`.
      const { infoHash, name, pieceLength, files } = JSON.parse(
        text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1),
      ) as Omit<TorrentMeta, "torrentFile">;
      return { infoHash, name, pieceLength, files, torrentFile };
    } catch (error) {
      throw new InvalidTorrentError("invalid torrent file", { cause: error });
    }
  }

  async metadata({ infoHash }: TorrentSource, signal: AbortSignal): Promise<TorrentMeta> {
    this.calls.push(`metadata ${infoHash}`);
    signal.throwIfAborted();
    const t = this.torrents.get(infoHash);
    if (t?.metadata === "crash") throw new TorrentEngineCrashedError("the torrent engine crashed");
    if (t?.metadata === "invalid") throw new InvalidTorrentError("invalid torrent file");
    // Nobody in the swarm knows the hash.
    if (!t || t.metadata === "never") return orAbort(signal, new Promise<never>(() => {}));
    return this.parse(Buffer.from(metaJson(infoHash, t)));
  }

  async download({ infoHash }: TorrentSource, o: TorrentDownloadOptions): Promise<void> {
    this.calls.push(`download ${infoHash}`);
    o.signal.throwIfAborted();
    const meta = await this.parse(o.torrentFile);
    const t = this.torrents.get(infoHash);
    if (!t || meta.infoHash !== infoHash)
      throw new InvalidTorrentError("torrent does not match the infohash");
    if (o.paths.length !== t.files.length)
      throw new InvalidTorrentError("one path per file is required");
    const targets = o.paths.map((p) => path.join(o.dir, p));

    if (t.checking === "stuck") {
      o.onChecking?.(0);
      o.onChecking?.(1);
      return orAbort(o.signal, new Promise<never>(() => {}));
    }
    let looked = 0;
    const checking =
      t.checking === "moves" ? setInterval(() => o.onChecking?.(++looked), TICK_MS) : undefined;
    if (t.hashMs) {
      let timer: NodeJS.Timeout | undefined;
      const hashed = new Promise<void>((resolve) => (timer = setTimeout(resolve, t.hashMs)));
      await orAbort(o.signal, hashed).finally(() => {
        clearTimeout(timer);
        clearInterval(checking);
      });
    }
    clearInterval(checking);
    const chosen = new Set(o.files);
    // Padding is written too, as the real engine does, but never counted.
    const wanted = t.files.flatMap((file, i) =>
      chosen.has(i) || file.padding ? [{ ...file, target: targets[i] as string }] : [],
    );
    const real = wanted.filter((file) => !file.padding);
    let verified = 0;
    for (const { body, target } of real)
      verified += Math.min(
        body.length,
        await stat(target).then(
          (s) => s.size,
          () => 0,
        ),
      );
    o.onProgress({ verified, peers: 0 });
    if (t.checking === "late") o.onChecking?.(1);

    /**
     * Brings the first `upTo` bytes of the torrent to disk. Empty files are left out: they have no
     * piece, so whoever publishes must not count on them.
     */
    const receive = async (upTo: number, peers: number) => {
      let offset = 0;
      for (const { body, padding, target } of wanted) {
        const length = padding ? body.length : Math.min(Math.max(upTo - offset, 0), body.length);
        if (!padding) offset += body.length;
        if (length === 0) continue;
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, body.subarray(0, length));
      }
      verified = upTo;
      o.onProgress({ verified, peers });
    };
    const size = real.reduce((sum, { body }) => sum + body.length, 0);

    const crash = t.crashes?.shift();
    if (crash === "after-data") await receive(Math.min(verified + 1_000, size), 1);
    if (crash) throw new TorrentEngineCrashedError("the torrent engine crashed");
    if (t.download === "error") throw new Error("the fake swarm broke");
    if (t.download === "hold" || t.download === "stall") {
      const half = Math.floor(size / 2);
      if (verified < half) await receive(half, 1);
      // The real engine reports on a timer, also when nothing changed.
      const ticker = setInterval(() => o.onProgress({ verified, peers: 1 }), TICK_MS);
      const opened = this.gates.get(infoHash)?.opened;
      const wait = t.download === "hold" && opened ? opened : new Promise<void>(() => {});
      await orAbort(o.signal, wait).finally(() => clearInterval(ticker));
    }
    o.signal.throwIfAborted();
    await receive(size, 1);
    if (t.download === "wrong-size") {
      const first = real.find(({ body }) => body.length > 0);
      if (first) await truncate(first.target, first.body.length - 1);
    }
  }
}
