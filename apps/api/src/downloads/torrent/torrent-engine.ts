/**
 * The torrent engine as the download queue sees it. The API uses `child-torrent-engine.ts`, which
 * runs `webtorrent-engine.ts` in a child process.
 */

/** How often the engine's child says it is alive; here, so that the child loads no Nest code. */
/** In staging, beside `meta.torrent`: which pieces are verified, so a resume need not hash them all. */
export const BITFIELD_FILE = "bitfield";
export const BITFIELD_SAVE_MS = 5_000;

export const HEARTBEAT_MS = 10_000;

/** Files of one torrent, padding included; here for the same reason. */
export const MAX_ENTRIES = 10_000;

export interface TorrentSource {
  infoHash: string; // lowercase hex
  trackers: readonly string[];
}

export interface TorrentFileEntry {
  path: readonly string[];
  length: number;
  padding: boolean;
}

export interface TorrentMeta {
  infoHash: string;
  name: string; // raw remote text
  pieceLength: number;
  files: readonly TorrentFileEntry[]; // path excludes the torrent's root folder; [name] for a single-file torrent
  torrentFile: Uint8Array; // the .torrent bytes, to resume without the swarm
}

export interface TorrentProgress {
  verified: number;
  peers: number;
}

export interface TorrentDownloadOptions {
  torrentFile: Uint8Array;
  dir: string;
  /**
   * Relative to `dir`, one per meta.files entry, same order. Every segment must already be
   * sanitised: fs-chunk-store strips reserved characters from basenames, the loop that creates
   * zero-length files does not.
   */
  paths: readonly string[];
  /** Indexes into meta.files of the files to fetch, ascending, never padding. */
  files: readonly number[];
  signal: AbortSignal;
  onProgress(p: TorrentProgress): void;
  /**
   * Bytes of pieces the check of the data on disk has looked at so far, before the first
   * `onProgress`; only rises. At most the torrent's size, skipped files included.
   */
  onChecking?(checked: number): void;
}

export interface TorrentEngine {
  parse(torrentFile: Uint8Array): Promise<TorrentMeta>;
  metadata(source: TorrentSource, signal: AbortSignal): Promise<TorrentMeta>;
  download(source: TorrentSource, o: TorrentDownloadOptions): Promise<void>;
}

export class InvalidTorrentError extends Error {}

/** The engine's process died, broke off or talked nonsense: not an abort, a stall or a network error. */
export class TorrentEngineCrashedError extends Error {}

export const TORRENT_ENGINE = Symbol("TORRENT_ENGINE");
