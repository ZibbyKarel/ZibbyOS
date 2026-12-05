import { promises as fs } from "node:fs";
import { Logger } from "@nestjs/common";

const logger = new Logger("tailFile");

/** `endOffset` is the byte offset just past the line's `\n` (EOF for a drained unterminated line). */
export type TailLineHandler = (line: string, endOffset: number) => void;

const DEFAULT_MAX_READ_BYTES = 1024 * 1024;

/**
 * Tails an append-only file, emitting whole lines in order from byte 0 (or `fromOffset`,
 * which must sit on a line boundary). A trailing partial line is held until its `\n`;
 * `drain()` reads to EOF and flushes it. The file may not exist yet — it is picked up
 * once created. Lines are split on the raw `0x0A` byte and decoded whole, so offsets are
 * byte-exact and a multi-byte character can never straddle a split. Each read is bounded
 * by `maxReadBytes`.
 */
export function tailFile(
  file: string,
  onLine: TailLineHandler,
  opts: { pollMs?: number; fromOffset?: number; maxReadBytes?: number } = {},
): { stop(): Promise<void>; drain(): Promise<void> } {
  const pollMs = opts.pollMs ?? 150;
  const maxReadBytes = Math.max(1, opts.maxReadBytes ?? DEFAULT_MAX_READ_BYTES);
  /** Bytes of the file consumed so far (read position). */
  let offset = opts.fromOffset ?? 0;
  /** Unemitted bytes; they end at `offset`. */
  let pending: Buffer = Buffer.alloc(0);
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let inflight: Promise<void> = Promise.resolve();

  const emit = (line: string, endOffset: number): void => {
    if (stopped) return;
    try {
      onLine(line, endOffset);
    } catch (err) {
      logger.warn(`onLine handler threw: ${(err as Error).message}`);
    }
  };

  const emitCompleteLines = (): void => {
    let start = 0;
    let nl = pending.indexOf(0x0a, start);
    const base = offset - pending.length;
    while (nl !== -1) {
      emit(pending.toString("utf8", start, nl), base + nl + 1);
      start = nl + 1;
      nl = pending.indexOf(0x0a, start);
    }
    if (start > 0) pending = pending.subarray(start);
  };

  const readAppended = async (): Promise<void> => {
    let handle: fs.FileHandle | undefined;
    try {
      handle = await fs.open(file, "r");
      const { size } = await handle.stat();
      while (offset < size) {
        const chunk = Buffer.alloc(Math.min(size - offset, maxReadBytes));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
        pending = Buffer.concat([pending, chunk.subarray(0, bytesRead)]);
        emitCompleteLines();
      }
    } catch {
      // file not there yet / transient read error — retry next poll
    } finally {
      await handle?.close().catch(() => undefined);
    }
  };

  /** Serialise reads so two polls never overlap. */
  const enqueue = (): Promise<void> => {
    inflight = inflight.then(readAppended);
    return inflight;
  };

  const schedule = (): void => {
    timer = setTimeout(() => {
      void enqueue().then(() => {
        if (!stopped) schedule();
      });
    }, pollMs);
  };
  schedule();

  return {
    async drain() {
      await enqueue();
      if (pending.length > 0) {
        const rest = pending.toString("utf8");
        pending = Buffer.alloc(0);
        emit(rest, offset);
      }
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await inflight;
    },
  };
}
