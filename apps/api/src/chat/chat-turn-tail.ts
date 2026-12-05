import { promises as fs } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { Logger } from "@nestjs/common";

const logger = new Logger("tailFile");

/**
 * Tails an append-only file, emitting whole lines in order from byte 0 (or `fromOffset`,
 * which must sit on a line boundary). A trailing
 * partial line is held until its `\n`; `drain()` reads to EOF and flushes it.
 * The file may not exist yet — it is picked up once created.
 */
export function tailFile(
  file: string,
  onLine: (line: string) => void,
  opts: { pollMs?: number; fromOffset?: number } = {},
): { stop(): Promise<void>; drain(): Promise<void> } {
  const pollMs = opts.pollMs ?? 150;
  let offset = opts.fromOffset ?? 0;
  let buffer = "";
  const decoder = new StringDecoder("utf8");

  const emit = (line: string): void => {
    if (stopped) return;
    try {
      onLine(line);
    } catch (err) {
      logger.warn(`onLine handler threw: ${(err as Error).message}`);
    }
  };
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let inflight: Promise<void> = Promise.resolve();

  const readAppended = async (): Promise<void> => {
    let handle: fs.FileHandle | undefined;
    try {
      handle = await fs.open(file, "r");
      const { size } = await handle.stat();
      if (size <= offset) return;
      const chunk = Buffer.alloc(size - offset);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
      offset += bytesRead;
      buffer += decoder.write(chunk.subarray(0, bytesRead));
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        emit(line);
        nl = buffer.indexOf("\n");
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
      buffer += decoder.end();
      if (buffer.length > 0) {
        const rest = buffer;
        buffer = "";
        emit(rest);
      }
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await inflight;
    },
  };
}
