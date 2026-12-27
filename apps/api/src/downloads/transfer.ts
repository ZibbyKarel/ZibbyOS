import { constants } from "node:fs";
import { type FileHandle, lstat, open, realpath, rename, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Logger } from "@nestjs/common";
import { DownloadItemSchema } from "@zibby/contracts";
import { assertWritableFile, numberedName, prepareFolder } from "./destination";
import { DownloadError } from "./download-error";
import { type DownloadHttp, type TransportResponse, toNetworkError } from "./download-http";
import { type Quarantine, quarantineFile } from "./quarantine";

const logger = new Logger("DownloadTransfer");

/**
 * The server did not continue a partial file. The part is gone, so the next attempt (it needs a
 * fresh link anyway) starts from byte 0.
 */
export class ResumeRejectedError extends DownloadError {
  constructor(why: string) {
    super("bad-response", `the download could not be continued: ${why}`, true);
  }
}

/** Never fill the disk to the last byte. */
export const FREE_SPACE_MARGIN = 256 * 1024 * 1024;
export const MAX_NAME_TRIES = 1000;
/** A torrent's staging folder; the only partial download that is a folder. */
export const TORRENT_PART_SUFFIX = ".torrent.part";

/** A transfer slower than this over the window is as good as dead: about 1 kB/s. */
const MIN_SPEED = { bytes: 300_000, windowMs: 300_000 };

/** Free bytes for a normal user on the volume of `dir`. */
export type FreeBytes = (dir: string) => Promise<number>;
export const diskFreeBytes: FreeBytes = async (dir) => {
  const fs = await statfs(dir);
  return fs.bavail * fs.bsize;
};

export interface TransferOptions {
  http: DownloadHttp;
  url: string;
  headers: Record<string, string>;
  hosts: readonly RegExp[];
  resumable: boolean;
  /** Size the provider announced; the file must have exactly this many bytes. */
  size: number | null;
  /** Real path of the destination folder. */
  folder: string;
  home: string;
  /** Extra roots the folder may not lie in (knowledge bases). */
  denied?: readonly string[];
  name: string;
  /** Partial file this item already owns. */
  partPath: string | null;
  /** Strong ETag the part was started with; sent as `If-Range`. */
  etag?: string;
  /** Fewer bytes than this within one window ends the transfer. */
  minSpeed?: { bytes: number; windowMs: number };
  freeBytes: FreeBytes;
  /** Marks the finished file as downloaded from the internet; failing to do so is only logged. */
  quarantine?: Quarantine;
  /** Bytes other running transfers still have to write. */
  reservedBytes: number;
  signal: AbortSignal;
  onPart(partPath: string | null, etag?: string): void;
  onBytes(received: number): void;
  /** The size the server announced, for a provider that did not know it before. */
  onSize(size: number): void;
  /** A partial file was continued to the end (`true`) or the server refused to (`false`). */
  onResume(worked: boolean): void;
  /**
   * The transfer writes from byte 0 again although it owned a part: the link cannot resume
   * (`resume-unavailable`, no range was sent) or the server ignored the range (`range-ignored`).
   * `resumeAttempted` is true only when a Range header was actually sent.
   */
  onRestart(reason: "range-ignored" | "resume-unavailable", resumeAttempted: boolean): void;
}

/**
 * Delete a partial download. A folder goes only when the caller says it owns one (a torrent's
 * staging) and it is named like one: the path comes from a file a human can edit, and a file's
 * old part name may belong to a torrent by now. A link is removed, never followed.
 */
export async function removePart(
  partPath: string,
  { folder = false }: { folder?: boolean } = {},
): Promise<void> {
  if (!partPath.endsWith(".part")) return;
  const isFolder = (await lstat(partPath).catch(() => null))?.isDirectory() ?? false;
  if (isFolder && !(folder && partPath.endsWith(TORRENT_PART_SUFFIX))) return;
  await rm(partPath, { force: true, recursive: isFolder });
}

/** Download into `<name>.part`, verify the size, then give the file its final name. */
export async function transfer(o: TransferOptions): Promise<{ path: string; size: number }> {
  await prepareFolder(o.folder, o.home, o.denied);
  let offset = await resumeOffset(o);
  let partPath = o.partPath;
  const dropPart = async () => {
    if (partPath === null) return;
    await removePart(partPath);
    partPath = null;
    o.onPart(null);
  };
  if (offset === 0) {
    if (partPath !== null) o.onRestart("resume-unavailable", false);
    await dropPart();
  }
  if (o.size !== null) await assertSpace(o, o.size - offset);

  const res = await o.http.get(o.url, {
    hosts: o.hosts,
    headers: {
      ...o.headers,
      "accept-encoding": "identity",
      ...(offset > 0 ? { range: `bytes=${offset}-` } : {}),
      ...(offset > 0 && o.etag ? { "if-range": o.etag } : {}),
    },
    signal: o.signal,
  });
  let handle: FileHandle | null = null;
  try {
    const resumed = offset > 0 && res.status !== 200;
    if (offset > 0 && !resumed) {
      // The server ignored the range and sends the whole file.
      o.onResume(false);
      o.onRestart("range-ignored", true);
      offset = 0;
    }
    let length: number;
    try {
      const { etag } = res.headers;
      if (resumed && res.status === 206 && o.etag && etag !== undefined && etag !== o.etag)
        throw new DownloadError("bad-response", "the file on the server changed", true);
      length = checkResponse(res, offset, o.size);
    } catch (error) {
      if (!resumed) throw error;
      // A passing server error is no reason to throw the valid part away.
      if (res.status >= 500 || res.status === 429)
        throw new DownloadError("bad-response", `the server answered HTTP ${res.status}`, true);
      await dropPart();
      o.onResume(false);
      throw new ResumeRejectedError((error as Error).message);
    }
    const size = offset + length;
    if (o.size === null) {
      await assertSpace(o, length);
      o.onSize(size);
    }

    if (partPath !== null && offset > 0) {
      handle = await open(partPath, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
    } else {
      await dropPart();
      ({ handle, partPath } = await claimPart(o));
      o.onPart(partPath, strongEtag(res.headers.etag));
    }
    await receive(res, handle, offset, size, o);
    handle = null;
    if ((await stat(partPath)).size !== size)
      throw new DownloadError("size-mismatch", "the saved file has a wrong size", true);
    const finalPath = await publish(partPath, o);
    o.onPart(null);
    if (resumed) o.onResume(true);
    return { path: finalPath, size };
  } catch (error) {
    throw toWriteError(error);
  } finally {
    res.body.destroy();
    await handle?.close().catch(() => undefined);
  }
}

async function resumeOffset(o: TransferOptions): Promise<number> {
  if (!o.resumable || o.partPath === null || o.size === null) return 0;
  if (path.dirname(o.partPath) !== o.folder) return 0;
  const part = await lstat(o.partPath).catch(() => null);
  return part?.isFile() && part.size < o.size ? part.size : 0;
}

/** The header if it is a strong ETag that may be stored and sent back, else nothing. */
function strongEtag(value: string | undefined): string | undefined {
  return DownloadItemSchema.shape.etag.parse(value);
}

export async function assertSpace(
  o: Pick<TransferOptions, "folder" | "freeBytes" | "reservedBytes">,
  needed: number,
): Promise<void> {
  if ((await o.freeBytes(o.folder)) < needed + o.reservedBytes + FREE_SPACE_MARGIN)
    throw new DownloadError("no-space", "not enough free disk space", false);
}

/** The number of body bytes to expect; throws unless the reply is the file (or its tail). */
function checkResponse(res: TransportResponse, offset: number, size: number | null): number {
  const bad = (why: string) => new DownloadError("bad-response", why, true);
  if (res.status >= 300 && res.status < 400)
    throw bad(`the server redirected instead of sending the file (HTTP ${res.status})`);
  if (res.status !== (offset > 0 ? 206 : 200)) throw bad(`the server answered HTTP ${res.status}`);
  const raw = res.headers["content-length"];
  if (raw === undefined || !/^\d{1,15}$/.test(raw)) throw bad("the server did not announce a size");
  const encoding = res.headers["content-encoding"];
  if (encoding !== undefined && encoding !== "identity") throw bad("unexpected content encoding");
  const length = Number(raw);
  const isPage = /^text\/html\b/i.test(res.headers["content-type"] ?? "");
  // Without a known size nothing else would tell an error page from the file.
  if (size === null && isPage) throw bad("the server sent a web page instead of the file");
  if (
    offset > 0 &&
    res.headers["content-range"] !== `bytes ${offset}-${offset + length - 1}/${size}`
  )
    throw bad("the server sent a different part of the file");
  if (size !== null && offset + length !== size) {
    // An HTML file of the right size is a legitimate download; an error page never has it.
    if (isPage) throw bad("the server sent a web page instead of the file");
    throw new DownloadError(
      "size-mismatch",
      `the server announced ${offset + length} bytes, expected ${size}`,
      true,
    );
  }
  return length;
}

export async function exists(file: string): Promise<boolean> {
  return (await lstat(file).catch(() => null)) !== null;
}

/** Create a fresh `<name>.part` whose final name is free too. */
async function claimPart(o: TransferOptions): Promise<{ handle: FileHandle; partPath: string }> {
  await assertWritableFile(path.join(o.folder, o.name), o.home, o.denied);
  for (let n = 0; n < MAX_NAME_TRIES; n++) {
    const target = path.join(o.folder, numberedName(o.name, n));
    if (await exists(target)) continue;
    const partPath = `${target}.part`;
    const handle = await open(partPath, "wx").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return null;
      throw error;
    });
    if (!handle) continue;
    // The folder may have been swapped for a link since the check.
    if ((await realpath(partPath).catch(() => null)) === partPath) return { handle, partPath };
    await removeIfSame(partPath, handle);
    await handle.close();
    throw new DownloadError("destination-denied", "the folder is a link", false);
  }
  throw new DownloadError("write-failed", "no free file name found", false);
}

/** Delete `file` only if it is still the very file `handle` created (never a stranger's). */
async function removeIfSame(file: string, handle: FileHandle): Promise<void> {
  const [ours, now] = await Promise.all([handle.stat(), lstat(file).catch(() => null)]);
  if (now?.ino === ours.ino && now.dev === ours.dev) await rm(file, { force: true });
}

async function receive(
  res: TransportResponse,
  handle: FileHandle,
  offset: number,
  size: number,
  o: TransferOptions,
): Promise<void> {
  let received = offset;
  const tooLong = new DownloadError("size-mismatch", "the server sent more than announced", true);
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.length;
      if (received > size) return done(tooLong);
      o.onBytes(received);
      done(null, chunk);
    },
  });
  const { bytes, windowMs } = o.minSpeed ?? MIN_SPEED;
  let atLastTick = received;
  const watch = setInterval(() => {
    if (received - atLastTick < bytes)
      counter.destroy(new DownloadError("network", "the transfer is too slow", true));
    atLastTick = received;
  }, windowMs);
  try {
    // The write stream owns the handle from here and closes it, also on error.
    await pipeline(res.body, counter, handle.createWriteStream(), { signal: o.signal });
  } finally {
    clearInterval(watch);
  }
}

/** Move the part to the first free final name; never replaces an existing file. */
export async function publish(
  partPath: string,
  o: Pick<TransferOptions, "folder" | "home" | "denied" | "name" | "quarantine">,
): Promise<string> {
  await prepareFolder(o.folder, o.home, o.denied);
  for (let n = 0; n < MAX_NAME_TRIES; n++) {
    const target = path.join(o.folder, numberedName(o.name, n));
    // `rename` would overwrite, so take the name with an exclusive empty file first.
    const placeholder = await open(target, "wx").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return null;
      throw error;
    });
    if (!placeholder) continue;
    // The folder may have been swapped for a link since the check above: then the name was taken
    // in the wrong place, and the part must not follow it.
    if ((await realpath(o.folder).catch(() => null)) !== o.folder) {
      await removeIfSame(target, placeholder).catch(() => undefined);
      await placeholder.close();
      throw new DownloadError("destination-denied", "the folder is a link", false);
    }
    await placeholder.close();
    try {
      await rename(partPath, target);
    } catch (error) {
      await rm(target, { force: true });
      throw error;
    }
    await (o.quarantine ?? quarantineFile)(target).catch((error: unknown) =>
      logger.warn(`Could not mark ${path.basename(target)} as downloaded: ${String(error)}`),
    );
    return target;
  }
  throw new DownloadError("write-failed", "no free file name found", false);
}

const DISK_CODES = new Set([
  "EACCES",
  "EPERM",
  "EROFS",
  "EIO",
  "ENOENT",
  "ENOTDIR",
  "EISDIR",
  "ELOOP",
  "ENAMETOOLONG",
]);

export function toWriteError(error: unknown): DownloadError {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ENOSPC" || code === "EDQUOT")
    return new DownloadError("no-space", "the disk is full", false);
  if (typeof code === "string" && DISK_CODES.has(code))
    return new DownloadError("write-failed", `the file cannot be written (${code})`, false);
  return toNetworkError(error);
}
