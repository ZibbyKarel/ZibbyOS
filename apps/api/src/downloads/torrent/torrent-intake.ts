import { type TorrentInspection } from "@zibby/contracts";
import { DownloadError } from "../download-error";
import { DownloadConflictError, DownloadInvalidError } from "../downloads.errors";
import { InvalidTorrentError, type TorrentEngine, type TorrentMeta } from "./torrent-engine";
import { readTorrentFile } from "./torrent-file";
import { type TorrentLayout, planLayout } from "./torrent-layout";
import { type TorrentSelection, planSelection } from "./torrent-selection";
import { stableFileName } from "./torrent-transfer";
import { magnetOf } from "./uploaded-torrent";

/* Taking in an uploaded `.torrent` file, before it is an item of the queue. */

export interface UploadedTorrent {
  magnet: string;
  name: string;
  torrentFile: Uint8Array;
  meta: TorrentMeta;
  layout: TorrentLayout;
  selection: TorrentSelection;
}

export async function readUploadedTorrent(
  engine: TorrentEngine,
  bytes: Uint8Array,
  selectedFiles: readonly number[] | undefined,
  isQueued: (magnet: string) => boolean,
): Promise<UploadedTorrent> {
  try {
    const { torrentFile, trackers, isPrivate } = readTorrentFile(bytes);
    // Private trackers count upload. This client never uploads, so they would ban the account.
    if (isPrivate)
      throw new DownloadInvalidError("Private torrents are not supported: ZIBBY never uploads");
    const meta = await engine.parse(torrentFile);
    const layout = planLayout(meta);
    const selection = planSelection(meta, selectedFiles);
    const name = stableFileName(layout.name);
    const magnet = magnetOf(meta, trackers);
    if (isQueued(magnet))
      throw new DownloadConflictError("This torrent is already in the download queue");
    return { magnet, name, torrentFile, meta, layout, selection };
  } catch (error) {
    if (error instanceof InvalidTorrentError || error instanceof DownloadError)
      throw new DownloadInvalidError(`Torrent not accepted: ${error.message}`);
    throw error;
  }
}

export function torrentInspection(read: UploadedTorrent): TorrentInspection {
  const { meta, layout, selection, name } = read;
  return {
    name,
    size: selection.size,
    files: selection.files.map((index) => ({
      index,
      // A single file is published by the name itself.
      path: layout.isFolder ? (layout.paths[index] as string).slice("content/".length) : name,
      length: meta.files[index]?.length ?? 0,
    })),
  };
}
