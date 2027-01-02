import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { Logger } from "@nestjs/common";
import { assertWritableFile, numberedName, prepareFolder, sanitizeFileName } from "../destination";
import { DownloadError } from "../download-error";
import { type Quarantine, quarantineTree } from "../quarantine";
import {
  type FreeBytes,
  MAX_NAME_TRIES,
  TORRENT_PART_SUFFIX,
  assertSpace,
  exists,
  publish,
  removePart,
  toWriteError,
} from "../transfer";
import {
  BITFIELD_FILE,
  InvalidTorrentError,
  type TorrentEngine,
  TorrentEngineCrashedError,
  type TorrentMeta,
  type TorrentProgress,
  type TorrentSource,
} from "./torrent-engine";
import type { TorrentLayout } from "./torrent-layout";
import { planSelection } from "./torrent-selection";

export { TORRENT_PART_SUFFIX };

const logger = new Logger("TorrentTransfer");

const META_FILE = "meta.torrent";
const MAX_META_BYTES = 64 * 1024 * 1024;
const MAX_SANITIZE_PASSES = 10;

/** No new verified byte for `stallMs`. Staging is kept: a later attempt continues from it. */
export class TorrentStalledError extends Error {}

export interface TorrentTransferOptions {
  engine: TorrentEngine;
  source: TorrentSource;
  meta: TorrentMeta;
  layout: TorrentLayout;
  /** Indexes into meta.files of the files to download and publish ({@link planSelection}). */
  files: readonly number[];
  /** Real path of the destination folder. */
  folder: string;
  home: string;
  /** Extra roots the folder may not lie in (knowledge bases). */
  denied?: readonly string[];
  /** Staging folder this item already owns. */
  partPath: string | null;
  freeBytes: FreeBytes;
  /** Bytes other running transfers still have to write. */
  reservedBytes: number;
  stallMs: number;
  signal: AbortSignal;
  /** Marks everything as downloaded from the internet; failing to do so is only logged. */
  quarantine?: Quarantine;
  onPart(partPath: string | null): void;
  /**
   * `isNew` = more verified bytes than ever in this call. The first report only counts what was
   * already on disk, so it is never new.
   */
  onProgress(p: TorrentProgress & { isNew: boolean }): void;
}

/**
 * `sanitizeFileName` can change its own result (a cut leaves a trailing space or two dots), and the
 * queue refuses a stored name that is not stable. Store this one as the item's name.
 */
export function stableFileName(name: string): string {
  let current = name;
  for (let pass = 0; pass < MAX_SANITIZE_PASSES; pass++) {
    const next = sanitizeFileName(current);
    if (next === current) return current;
    current = next;
  }
  return "download";
}

/** A real staging folder: not a link, and not reached through one. */
async function isStaging(partPath: string): Promise<boolean> {
  if (!partPath.endsWith(TORRENT_PART_SUFFIX)) return false;
  const stat = await lstat(partPath).catch(() => null);
  return !!stat?.isDirectory() && (await realpath(partPath).catch(() => null)) === partPath;
}

/** The metadata an earlier attempt stored, or `null` when it is missing, damaged or another's. */
export async function savedMeta(
  engine: TorrentEngine,
  source: TorrentSource,
  partPath: string | null,
): Promise<TorrentMeta | null> {
  if (partPath === null || !(await isStaging(partPath))) return null;
  try {
    // Not blocking: a planted pipe would hang the open.
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const handle = await open(path.join(partPath, META_FILE), flags);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_META_BYTES) return null;
      const meta = await engine.parse(new Uint8Array(await handle.readFile()));
      return meta.infoHash === source.infoHash ? meta : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/**
 * Download into `<name>.torrent.part/`, verify every file, then give the result its final name.
 * Staging survives every failure; whoever owns `partPath` decides whether to delete it.
 */
export async function transferTorrent(
  o: TorrentTransferOptions,
): Promise<{ path: string; size: number; files?: string[] }> {
  try {
    return await run(o);
  } catch (error) {
    if (error instanceof TorrentStalledError || error instanceof TorrentEngineCrashedError)
      throw error;
    if (error instanceof InvalidTorrentError)
      throw new DownloadError("invalid-torrent", error.message, false);
    throw toWriteError(error);
  }
}

async function run(
  o: TorrentTransferOptions,
): Promise<{ path: string; size: number; files?: string[] }> {
  const { layout, meta } = o;
  const name = stableFileName(layout.name);
  const { size } = planSelection(meta, o.files);
  const real = o.files.map((i) => layout.paths[i] as string);

  await prepareFolder(o.folder, o.home, o.denied);
  for (const planned of real) {
    const final = layout.isFolder ? path.join(name, path.relative("content", planned)) : name;
    await assertWritableFile(path.join(o.folder, final), o.home, o.denied);
  }

  let staging = o.partPath;
  let allocated = 0;
  if (staging === null || path.dirname(staging) !== o.folder || !(await isStaging(staging))) {
    staging = await stageTorrent({ ...o, name, torrentFile: meta.torrentFile });
    o.onPart(staging);
  } else {
    allocated = await inspectStaging(staging);
    await rm(path.join(staging, META_FILE), { recursive: true, force: true });
    await writeMeta(staging, meta.torrentFile);
  }
  // The files are sparse: their length says nothing about the space they already take.
  await assertSpace(o, Math.max(0, size - allocated));

  const bitfield = path.join(staging, BITFIELD_FILE);
  const resumed = await exists(bitfield);
  await download(o, staging);
  // Saved bits can be ahead of the disk (power loss, a full disk), the library hashes only a sample
  // of them and `verify` sees sizes only. Without them it hashes every piece and fetches the bad
  // ones. A crash in between is safe: the next attempt finds the bits, or none and hashes all.
  if (resumed) {
    await rm(bitfield, { recursive: true, force: true });
    await inspectStaging(staging);
    await download(o, staging);
  }

  await inspectStaging(staging);
  await removeUnplanned(path.join(staging, "content"), real);
  await verify(o, staging);
  await inspectStaging(staging);
  o.signal.throwIfAborted();

  const content = path.join(staging, "content");
  await (o.quarantine ?? quarantineTree)(content).catch((error: unknown) =>
    logger.warn(`Could not mark ${name} as downloaded: ${String(error)}`),
  );
  o.signal.throwIfAborted();
  const target = layout.isFolder
    ? await publishFolder(content, name, o)
    : await publish(path.join(staging, real[0] as string), {
        folder: o.folder,
        home: o.home,
        denied: o.denied,
        name,
        quarantine: async () => undefined, // done above, before the file got its name
      });
  // The download is delivered: leftovers are no reason to fail it.
  await removePart(staging, { folder: true }).catch((error: unknown) =>
    logger.warn(`Could not remove the staging folder of ${name}: ${String(error)}`),
  );
  o.onPart(null);
  if (!layout.isFolder) return { path: target, size };
  return { path: target, size, files: real.map((file) => path.relative("content", file)) };
}

const writeMeta = (staging: string, torrentFile: Uint8Array) =>
  writeFile(path.join(staging, META_FILE), torrentFile, { flag: "wx" });

/**
 * First `<folder>/<name(n)>.torrent.part` whose final name and staging folder are both free. Creates
 * nothing but the destination folder, so the path can be stored before the staging folder exists.
 */
export async function planStaging(o: {
  /** Real path of the destination folder. */
  folder: string;
  home: string;
  denied?: readonly string[];
  /** Final name, already stable ({@link stableFileName}). */
  name: string;
}): Promise<string> {
  await prepareFolder(o.folder, o.home, o.denied);
  for (let n = 0; n < MAX_NAME_TRIES; n++) {
    const target = path.join(o.folder, numberedName(o.name, n));
    const staging = `${target}${TORRENT_PART_SUFFIX}`;
    if (!(await exists(target)) && !(await exists(staging))) return staging;
  }
  throw new DownloadError("write-failed", "no free file name found", false);
}

/**
 * Creates the planned staging folder and puts the metadata into it, where `savedMeta` finds it: an
 * attempt then needs no swarm for the metadata. Leaves nothing behind when it fails.
 */
export async function createStaging(staging: string, torrentFile: Uint8Array): Promise<void> {
  await mkdir(staging).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
    throw new DownloadError("write-failed", "the staging folder already exists", false);
  });
  // The folder may have been swapped for a link since the check.
  if (!(await isStaging(staging))) {
    await rmdir(staging).catch(() => undefined);
    throw new DownloadError("destination-denied", "the folder is a link", false);
  }
  try {
    await writeMeta(staging, torrentFile);
  } catch (error) {
    await removePart(staging, { folder: true }).catch(() => undefined);
    throw error;
  }
}

/** {@link planStaging} and {@link createStaging} in one step. */
export async function stageTorrent(
  o: Parameters<typeof planStaging>[0] & { torrentFile: Uint8Array },
): Promise<string> {
  const staging = await planStaging(o);
  await createStaging(staging, o.torrentFile);
  return staging;
}

/**
 * Throws unless staging holds only plain files and folders: a planted link would send writes, or
 * the publishing, somewhere else. Returns the bytes its files take on the disk.
 */
async function inspectStaging(staging: string): Promise<number> {
  if (!(await isStaging(staging))) {
    const folder = path.dirname(staging);
    if ((await realpath(folder).catch(() => null)) !== folder)
      throw new DownloadError("destination-denied", "the folder is a link", false);
    throw new DownloadError("write-failed", "the staging folder is gone or a link", false);
  }
  let allocated = 0;
  const folders = [staging];
  for (let dir = folders.pop(); dir !== undefined; dir = folders.pop()) {
    for (const entry of await readdir(dir)) {
      const file = path.join(dir, entry);
      const stat = await lstat(file);
      if (stat.isDirectory()) folders.push(file);
      // A second hard link is someone else's file under our name.
      else if (stat.isFile() && stat.nlink === 1) allocated += stat.blocks * 512;
      else
        throw new DownloadError("write-failed", "the staging folder holds a foreign entry", false);
    }
  }
  return allocated;
}

/** Run the engine; without a new verified byte for `stallMs` it is stopped. */
async function download(o: TorrentTransferOptions, staging: string): Promise<void> {
  const stall = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let best: number | null = null;
  let checked: number | null = null;
  const armStall = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stall.abort(), o.stallMs);
  };
  try {
    await o.engine.download(o.source, {
      torrentFile: o.meta.torrentFile,
      dir: staging,
      paths: o.layout.paths,
      files: o.files,
      signal: AbortSignal.any([o.signal, stall.signal]),
      onChecking: (bytes) => {
        if (best !== null || (checked !== null && bytes <= checked)) return;
        checked = bytes;
        armStall();
      },
      onProgress: (p) => {
        const isNew = best !== null && p.verified > best;
        // The check of the data on disk ends with the first report. Until then it has a clock of its
        // own, which runs only while the engine reports what it checked.
        if (best === null || isNew) {
          best = p.verified;
          armStall();
        }
        o.onProgress({ ...p, isNew });
      },
    });
  } catch (error) {
    if (stall.signal.aborted && !o.signal.aborted)
      throw new TorrentStalledError(
        best === null ? "the check of the data on disk stopped" : "no new data from the swarm",
        { cause: error },
      );
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The disk may return a name in another case or Unicode form than the one it was given. Folds like
 * the planner does.
 */
const sameOnDisk = (file: string) =>
  file.normalize("NFD").toLowerCase().toUpperCase().toLowerCase();

/**
 * Delete what an earlier attempt (or someone else) left in `content`: it would be published with
 * the folder although no name check ever saw it. Runs before `verify`, on an inspected tree.
 */
async function removeUnplanned(content: string, planned: readonly string[]): Promise<void> {
  const keep = new Set<string>();
  for (let file of planned)
    for (; file !== "."; file = path.dirname(file)) keep.add(sameOnDisk(file));
  const root = path.dirname(content);
  const folders = [content];
  for (let dir = folders.pop(); dir !== undefined; dir = folders.pop()) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return []; // nothing downloaded: `verify` decides
        throw error;
      },
    );
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (!keep.has(sameOnDisk(path.relative(root, file))))
        await rm(file, { recursive: true, force: true });
      else if (entry.isDirectory()) folders.push(file);
    }
  }
}

/** Every chosen file is there with its exact length; missing empty ones are created. */
async function verify(
  { layout, meta, files }: TorrentTransferOptions,
  staging: string,
): Promise<void> {
  let broken = false;
  for (const i of files) {
    const planned = layout.paths[i] as string;
    const file = path.join(staging, planned);
    const length = meta.files[i]?.length;
    if (length === 0 && !(await exists(file))) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "", { flag: "wx" });
    }
    const stat = await lstat(file).catch(() => null);
    if (stat?.isFile() && stat.size === length) continue;
    // The engine completes a short file, but nothing would ever cut a long one.
    if (stat && length !== undefined && (!stat.isFile() || stat.size > length))
      await rm(file, { recursive: true, force: true });
    broken = true;
  }
  if (broken)
    throw new DownloadError("size-mismatch", "a saved file is missing or has a wrong size", true);
}

const TAKEN_CODES = new Set(["ENOTEMPTY", "EEXIST", "ENOTDIR"]);

/** Move the folder to the first free final name; never replaces anything that was there. */
async function publishFolder(
  content: string,
  name: string,
  o: TorrentTransferOptions,
): Promise<string> {
  await prepareFolder(o.folder, o.home, o.denied);
  for (let n = 0; n < MAX_NAME_TRIES; n++) {
    const target = path.join(o.folder, numberedName(name, n));
    // `rename` would silently replace an empty folder.
    if (await exists(target)) continue;
    try {
      await rename(content, target);
      return target;
    } catch (error) {
      if (!TAKEN_CODES.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  throw new DownloadError("write-failed", "no free file name found", false);
}
