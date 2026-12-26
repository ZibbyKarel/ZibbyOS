/** The torrent engine as the download queue sees it. Implemented by `webtorrent-engine.ts`. */

export interface TorrentSource {
  infoHash: string;
  trackers: readonly string[];
} // lowercase hex

export interface TorrentFileEntry {
  path: readonly string[];
  length: number;
  padding: boolean;
}

export interface TorrentMeta {
  infoHash: string;
  name: string; // raw remote text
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
  paths: readonly string[]; // relative to dir, one per meta.files entry, same order
  signal: AbortSignal;
  onProgress(p: TorrentProgress): void;
}

export interface TorrentEngine {
  parse(torrentFile: Uint8Array): Promise<TorrentMeta>;
  metadata(source: TorrentSource, signal: AbortSignal): Promise<TorrentMeta>;
  download(source: TorrentSource, o: TorrentDownloadOptions): Promise<void>;
}

export class InvalidTorrentError extends Error {}

export const TORRENT_ENGINE = Symbol("TORRENT_ENGINE");
