import { type Bencoded, decodeBencode } from "./bencode";
import { InvalidTorrentError, MAX_ENTRIES } from "./torrent-engine";

const LIMITS = { maxItems: 200_000, maxDepth: 64 };
/** `parse-torrent` puts the name in front of every path: a huge one times 10,000 files is gigabytes. */
const MAX_NAME_BYTES = 1024;
const MAX_FILE_TRACKERS = 20;
/** A longer one would not fit into a link. */
const MAX_TRACKER_BYTES = 8192;

const wrapInfo = (info: Uint8Array) =>
  new Uint8Array(Buffer.concat([Buffer.from("d4:info"), info, Buffer.from("e")]));

/** `announce` and `announce-list` as text, without duplicates; other shapes are ignored. */
function trackersOf(root: Map<string, Bencoded>): string[] {
  const list = root.get("announce-list");
  const found = new Set<string>();
  for (const value of [root.get("announce"), ...(Array.isArray(list) ? list.flat() : [])]) {
    if (found.size === MAX_FILE_TRACKERS) break;
    if (Buffer.isBuffer(value) && value.length > 0 && value.length <= MAX_TRACKER_BYTES)
      found.add(value.toString("latin1"));
  }
  return [...found];
}

/**
 * Reads an untrusted `.torrent` file and keeps only its `info` dictionary, byte for byte, because
 * the info hash is the hash of those bytes. This is the guard in front of `parse-torrent`, which
 * loops or runs out of memory on hostile bytes: nothing may reach that package another way.
 * Throws `InvalidTorrentError`.
 */
export function readTorrentFile(bytes: Uint8Array): {
  torrentFile: Uint8Array;
  trackers: string[];
  isPrivate: boolean;
} {
  try {
    let torrentFile: Uint8Array | undefined;
    const root = decodeBencode(bytes, LIMITS, (key, start, end) => {
      if (key === "info") torrentFile = wrapInfo(bytes.subarray(start, end));
    });
    const info = root instanceof Map ? root.get("info") : undefined;
    if (!(root instanceof Map) || !(info instanceof Map) || !torrentFile)
      throw new Error("not a .torrent file");
    // The package decodes into plain objects and drops a byte order mark: such a key could be a
    // `files` or `name` that the checks below do not see.
    for (const key of info.keys())
      if (key === "__proto__" || !/^[\x20-\x7e]*$/.test(key)) throw new Error("bad key");
    const files = info.get("files");
    if (Array.isArray(files) && files.length > MAX_ENTRIES) throw new Error("too many entries");
    for (const key of ["name", "name.utf-8"]) {
      const name = info.get(key);
      if (name !== undefined && !(Buffer.isBuffer(name) && name.length <= MAX_NAME_BYTES))
        throw new Error("bad name");
    }
    const flag = info.get("private");
    return {
      torrentFile,
      trackers: trackersOf(root),
      isPrivate: flag !== undefined && flag !== 0,
    };
  } catch (error) {
    throw new InvalidTorrentError("invalid torrent file", { cause: error });
  }
}
