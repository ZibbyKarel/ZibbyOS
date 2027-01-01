/** Which files of a torrent are fetched. Loaded by the engine's child too: no Nest code here. */
import { InvalidTorrentError, type TorrentMeta } from "./torrent-engine";

export interface TorrentSelection {
  /** Indexes into `meta.files`, ascending, never padding. */
  files: number[];
  size: number;
  fileCount: number;
}

/** `selected` absent = every non-padding file. Throws InvalidTorrentError("bad file selection"). */
export function planSelection(meta: TorrentMeta, selected?: readonly number[]): TorrentSelection {
  const files = selected
    ? [...selected].sort((a, b) => a - b)
    : meta.files.flatMap((file, index) => (file.padding ? [] : [index]));
  let size = 0;
  for (const [n, index] of files.entries()) {
    const file = meta.files[index];
    if (!file || file.padding || files[n - 1] === index)
      throw new InvalidTorrentError("bad file selection");
    size += file.length;
  }
  // Also an empty selection: a download of nothing has no pieces to finish with.
  if (size === 0) throw new InvalidTorrentError("bad file selection");
  return { files, size, fileCount: files.length };
}

/** Per piece: how many bytes of the chosen files it holds. Length = piece count. */
export function pieceBytes(meta: TorrentMeta, files: readonly number[]): Float64Array {
  const { pieceLength } = meta;
  const total = meta.files.reduce((sum, file) => sum + file.length, 0);
  const bytes = new Float64Array(Math.ceil(total / pieceLength));
  const chosen = new Set(files);
  let offset = 0;
  for (const [index, { length }] of meta.files.entries()) {
    const end = offset + length;
    if (chosen.has(index))
      for (let i = Math.floor(offset / pieceLength); i * pieceLength < end; i++)
        bytes[i] =
          (bytes[i] ?? 0) +
          Math.min(end, (i + 1) * pieceLength) -
          Math.max(offset, i * pieceLength);
    offset = end;
  }
  return bytes;
}
