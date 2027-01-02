import { Socket } from "node:net";
import type { ChildMessage, ChildRequest } from "./child-torrent-engine";
import { HEARTBEAT_MS, InvalidTorrentError, type TorrentEngine } from "./torrent-engine";
import { WebTorrentEngine } from "./webtorrent-engine";

/**
 * The process `ChildTorrentEngine` starts for one engine call. File descriptor 3 is the channel:
 * one JSON line in (the request), JSON lines out. The parent ends this process, by a kill or by
 * closing the channel, which also happens when the API dies.
 */
export function serve(engine: TorrentEngine): void {
  const channel = new Socket({ fd: 3 });
  const send = (message: ChildMessage) => void channel.write(`${JSON.stringify(message)}\n`);
  // Only says that the event loop still turns, not that the download moves.
  setInterval(() => send({ type: "alive" }), HEARTBEAT_MS);
  let input = "";
  channel.setEncoding("utf8");
  channel.on("data", (chunk: string) => {
    input += chunk;
    if (!input.endsWith("\n")) return;
    run(engine, JSON.parse(input) as ChildRequest, send).catch((error: unknown) => {
      const { code } = error as { code?: unknown };
      send({
        type: "error",
        invalid: error instanceof InvalidTorrentError,
        code: typeof code === "string" ? code : undefined,
        message: String(error instanceof Error ? error.message : error).slice(0, 500),
      });
    });
  });
  channel.on("error", () => process.exit());
  channel.on("close", () => process.exit());
}

async function run(
  engine: TorrentEngine,
  request: ChildRequest,
  send: (message: ChildMessage) => void,
): Promise<void> {
  const { signal } = new AbortController(); // never aborted: the parent kills this process instead
  if (request.kind === "metadata") {
    const { torrentFile } = await engine.metadata(request.source, signal);
    return send({ type: "metadata", torrentFile: Buffer.from(torrentFile).toString("base64") });
  }
  await engine.download(request.source, {
    torrentFile: new Uint8Array(Buffer.from(request.torrentFile, "base64")),
    dir: request.dir,
    paths: request.paths,
    files: request.files,
    signal,
    onProgress: ({ verified, peers }) => send({ type: "progress", verified, peers }),
    onChecking: (checked) => send({ type: "checking", checked }),
  });
  send({ type: "done" });
}

if (require.main === module) serve(new WebTorrentEngine());
