import { numberedName, sanitizeFileName } from "../destination";
import { DownloadError } from "../download-error";
import type { TorrentMeta } from "./torrent-engine";

const MAX_FILES = 5000; // real files
const MAX_ENTRIES = 10_000; // padding included
const MAX_DEPTH = 16;
const MAX_PATH_BYTES = 800;

export interface TorrentLayout {
  name: string; // safe final name of the file or folder
  isFolder: boolean;
  size: number; // all bytes the engine fetches, padding included
  fileCount: number; // without padding
  paths: string[]; // relative to staging, aligned with meta.files: "content/…" or "pad/<index>"
}

const invalid = (why: string) => new DownloadError("invalid-torrent", why, false);

/**
 * Collision key, at least as coarse as the case- and normalisation-insensitive macOS fs: "é" equals
 * its decomposed form, and "ẞ", "ß" and "SS" are all one (hence lower before upper).
 */
const fold = (text: string) => text.normalize("NFD").toLowerCase().toUpperCase().toLowerCase();

/** Hands out paths so that no two entries share a name on a case-insensitive file system. */
function pathClaimer() {
  const taken = new Set<string>();
  const folders = new Map<string, string>(); // requested folder -> the path it got
  const next = new Map<string, number>(); // requested path -> first number not tried yet

  const claim = (parent: string, name: string): string => {
    const wanted = fold(`${parent}/${name}`);
    let n = next.get(wanted) ?? 0;
    let claimed = `${parent}/${numberedName(name, n)}`;
    while (taken.has(fold(claimed))) claimed = `${parent}/${numberedName(name, ++n)}`;
    taken.add(fold(claimed));
    next.set(wanted, n + 1);
    return claimed;
  };

  return (segments: readonly string[]): string => {
    let at = "content";
    for (const [i, segment] of segments.entries()) {
      if (i === segments.length - 1) return claim(at, segment);
      const wanted = fold(`${at}/${segment}`);
      let folder = folders.get(wanted);
      if (folder === undefined) folders.set(wanted, (folder = claim(at, segment)));
      at = folder;
    }
    return at;
  };
}

/**
 * Turn a torrent's untrusted file list into safe on-disk paths. Every segment goes through
 * `sanitizeFileName`, so the store finds nothing left to strip.
 */
export function planLayout(meta: TorrentMeta): TorrentLayout {
  const { files } = meta;
  if (files.length > MAX_ENTRIES) throw invalid("too many entries");
  const real = files.filter((file) => !file.padding);
  if (real.length === 0) throw invalid("no files");
  if (real.length > MAX_FILES) throw invalid("too many files");
  let size = 0;
  for (const { length } of files) {
    size += length;
    if (!Number.isSafeInteger(length) || length < 0 || !Number.isSafeInteger(size))
      throw invalid("bad file size");
  }
  if (size === 0) throw invalid("nothing to download");
  if (real.some(({ path }) => path.length === 0 || path.length > MAX_DEPTH))
    throw invalid("bad path depth");

  const isFolder = real.length > 1;
  const claim = pathClaimer();
  let name = sanitizeFileName(meta.name);
  const paths = files.map((file, index) => {
    if (file.padding) return `pad/${index}`;
    // A single file is published by its own name, whatever folders the torrent wraps it in.
    const segments = (isFolder ? file.path : file.path.slice(-1)).map(sanitizeFileName);
    const planned = claim(segments);
    if (Buffer.byteLength(planned.slice("content/".length)) > MAX_PATH_BYTES)
      throw invalid("path too long");
    if (!isFolder) name = segments[0] as string;
    return planned;
  });
  return { name, isFolder, size, fileCount: real.length, paths };
}
