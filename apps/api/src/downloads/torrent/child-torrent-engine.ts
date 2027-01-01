import { spawn } from "node:child_process";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Logger } from "@nestjs/common";
import { z } from "zod";
import {
  HEARTBEAT_MS,
  InvalidTorrentError,
  type TorrentDownloadOptions,
  type TorrentEngine,
  TorrentEngineCrashedError,
  type TorrentMeta,
  type TorrentSource,
} from "./torrent-engine";
import { planSelection } from "./torrent-selection";
import { WebTorrentEngine } from "./webtorrent-engine";

const logger = new Logger("TorrentEngine");

/**
 * Measured: 24 MB of heap for 25,000 pieces, 224 MB for the 480,000 that fit in the largest
 * metadata. The rest is room for peers; a runaway dies early.
 */
const HEAP_MB = 384;
/** The library takes at most 10 MB of metadata from a peer; base64 adds a third. */
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
/** The start of what a dying process prints: the error; the rest is stack. */
const MAX_STDERR_CHARS = 1000;
const CLOSE_TIMEOUT_MS = 2000;
/**
 * A child silent for this many heartbeats is hung. Counted in ticks, not in time, so a Mac waking
 * from sleep costs one of them.
 */
const MAX_SILENT_BEATS = 6;

export type ChildRequest =
  | { kind: "metadata"; source: TorrentSource }
  | {
      kind: "download";
      source: TorrentSource;
      torrentFile: string; // base64
      dir: string;
      paths: readonly string[];
      files: readonly number[];
    };

const Count = z.number().int().nonnegative().safe();
const ChildMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("metadata"), torrentFile: z.string() }), // base64
  z.object({ type: z.literal("progress"), verified: Count, peers: Count }),
  z.object({ type: z.literal("checking"), checked: Count }),
  z.object({ type: z.literal("done") }),
  z.object({ type: z.literal("alive") }),
  z.object({
    type: z.literal("error"),
    invalid: z.boolean(),
    code: z
      .string()
      .regex(/^[A-Z0-9_]{1,40}$/)
      .optional()
      .catch(undefined),
    message: z.string().max(500),
  }),
]);
export type ChildMessage = z.infer<typeof ChildMessageSchema>;

/**
 * The torrent engine in a process of its own, one per call. WebTorrent throws (or exhausts the
 * heap) on what any peer of a swarm may send, and nothing in the same process can catch that.
 * Aborting kills the process: the files on disk are the state. All it says is untrusted.
 */
export class ChildTorrentEngine implements TorrentEngine {
  private readonly parser = new WebTorrentEngine(); // only parses: no network, no native module

  /** `entry` stands next to this file in the build (`.js`) and in development (`.ts`). */
  constructor(
    private readonly entry = path.join(__dirname, `torrent-child${path.extname(__filename)}`),
    private readonly heartbeatMs = HEARTBEAT_MS,
  ) {}

  parse(torrentFile: Uint8Array): Promise<TorrentMeta> {
    return this.parser.parse(torrentFile);
  }

  async metadata(source: TorrentSource, signal: AbortSignal): Promise<TorrentMeta> {
    const bytes = await this.run(tmpdir(), { kind: "metadata", source }, signal, (message) => {
      if (message.type !== "metadata") throw new TorrentEngineCrashedError("sent a wrong message");
      return { value: new Uint8Array(Buffer.from(message.torrentFile, "base64")) };
    });
    const meta = await this.parse(bytes);
    if (meta.infoHash !== source.infoHash)
      throw new TorrentEngineCrashedError("the torrent engine sent another torrent's metadata");
    return meta;
  }

  async download(source: TorrentSource, o: TorrentDownloadOptions): Promise<void> {
    const meta = await this.parse(o.torrentFile);
    const { size } = planSelection(meta, o.files);
    // The check of the data on disk reads every piece, skipped files included.
    const total = meta.files.reduce((sum, file) => sum + file.length, 0);
    const request: ChildRequest = {
      kind: "download",
      source,
      torrentFile: Buffer.from(o.torrentFile).toString("base64"),
      dir: o.dir,
      paths: o.paths,
      files: o.files,
    };
    let verified = 0;
    await this.run(o.dir, request, o.signal, (message) => {
      if (message.type === "done") {
        // The files are sparse, so later checks of their length would not notice missing data.
        if (verified === size) return { value: undefined };
        throw new TorrentEngineCrashedError("finished without all verified bytes");
      }
      if (message.type === "checking" && message.checked <= total) {
        o.onChecking?.(message.checked);
        return null;
      }
      if (message.type !== "progress" || message.verified > size)
        throw new TorrentEngineCrashedError("sent a wrong message");
      verified = message.verified;
      o.onProgress({ verified: message.verified, peers: message.peers });
      return null;
    });
  }

  /**
   * Settles once the process is gone, or `CLOSE_TIMEOUT_MS` after the kill. Succeeds only if it is
   * gone, so nothing writes to `cwd` any more.
   */
  private async run<T>(
    cwd: string,
    request: ChildRequest,
    signal: AbortSignal,
    onMessage: (message: Exclude<ChildMessage, { type: "alive" }>) => { value: T } | null,
  ): Promise<T> {
    signal.throwIfAborted();
    const typescript = this.entry.endsWith(".ts");
    // Nothing of the API's own environment: it holds tokens. In the desktop app `execPath` is
    // Electron, which needs the flag to be a plain Node.
    const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: "1" };
    if (typescript) env.TS_NODE_PROJECT = path.join(__dirname, "../../../tsconfig.json");
    const child = spawn(
      process.execPath,
      [
        `--max-old-space-size=${HEAP_MB}`,
        ...(typescript ? ["-r", require.resolve("ts-node/register/transpile-only")] : []),
        this.entry,
      ],
      {
        cwd,
        env: env as NodeJS.ProcessEnv,
        // A pipe of our own instead of Node's IPC, which would buffer a message of any size.
        stdio: ["ignore", "ignore", "pipe", "pipe"],
      },
    );
    // Not "exit": what it printed last may still be in the pipe then.
    const closed = new Promise<void>((resolve) => {
      child.once("close", () => resolve());
      child.once("error", () => resolve());
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(0, MAX_STDERR_CHARS);
    });
    // Missing when the process could not start; "error" follows then.
    const channel = child.stdio?.[3] as Socket | undefined;
    let abort = () => {};
    let beat: NodeJS.Timeout | undefined;

    const outcome = await new Promise<{ value: T }>((resolve, reject) => {
      child.on("error", (cause) =>
        reject(new Error("the torrent engine could not start", { cause })),
      );
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      channel?.on("error", () => undefined); // "close" follows
      channel?.once("close", () => reject(new TorrentEngineCrashedError("ended")));
      let silent = 0;
      beat = setInterval(() => {
        if (++silent > MAX_SILENT_BEATS)
          reject(new TorrentEngineCrashedError("stopped responding"));
      }, this.heartbeatMs);
      channel?.on(
        "data",
        lines((line) => {
          if (signal.aborted) return false;
          try {
            const message = read(line);
            silent = 0;
            if (message.type === "alive") return true;
            const result = onMessage(message);
            if (result) resolve(result);
            return result === null;
          } catch (error) {
            reject(error);
            return false;
          }
        }),
      );
      channel?.write(`${JSON.stringify(request)}\n`);
    }).catch((error: unknown) => ({ error }));

    signal.removeEventListener("abort", abort);
    clearInterval(beat);
    child.kill("SIGKILL");
    channel?.destroy();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      closed,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);

    // An abort wins over whatever else happened meanwhile.
    signal.throwIfAborted();
    const running = child.exitCode === null && child.signalCode === null;
    if ("value" in outcome && !running) return outcome.value;
    const error =
      "error" in outcome
        ? outcome.error
        : new TorrentEngineCrashedError("finished, but did not exit");
    if (!(error instanceof TorrentEngineCrashedError)) throw error;
    const end = running ? "still running" : (child.signalCode ?? `exit code ${child.exitCode}`);
    const how = `${error.message}, ${end}`;
    logger.warn(`The torrent engine crashed (${how}): ${JSON.stringify(stderr)}`);
    throw new TorrentEngineCrashedError(`the torrent engine crashed (${how})`);
  }
}

/** The message in `line`; throws what it reports or, when it makes no sense, a crash. */
function read(line: string | null): ChildMessage {
  if (line === null) throw new TorrentEngineCrashedError("sent an oversized message");
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    // checked below
  }
  const { data } = ChildMessageSchema.safeParse(json);
  if (!data) throw new TorrentEngineCrashedError("sent an invalid message");
  if (data.type !== "error") return data;
  // Its text is for the log only: the operator would read it as ours.
  logger.warn(`The torrent engine reported an error: ${JSON.stringify(data.message)}`);
  if (data.invalid) throw new InvalidTorrentError("the torrent engine refused the torrent");
  throw Object.assign(
    new Error("the torrent engine reported an error"),
    data.code !== undefined && { code: data.code },
  );
}

/** Splits a stream into lines (`null` = one too long) until `onLine` returns false. */
function lines(onLine: (line: string | null) => boolean): (chunk: Buffer) => void {
  let open = true;
  let parts: Buffer[] = [];
  let size = 0;
  return (chunk) => {
    let rest = chunk;
    while (open && rest.length > 0) {
      const end = rest.indexOf("\n");
      const part = end < 0 ? rest : rest.subarray(0, end);
      parts.push(part);
      size += part.length;
      if (size > MAX_MESSAGE_BYTES) {
        open = onLine(null);
        return;
      }
      if (end < 0) return;
      const line = Buffer.concat(parts).toString("utf8");
      parts = [];
      size = 0;
      rest = rest.subarray(end + 1);
      open = onLine(line);
    }
  };
}
