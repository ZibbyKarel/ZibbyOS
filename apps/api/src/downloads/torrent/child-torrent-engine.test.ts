import { ChildProcess } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InvalidTorrentError,
  type TorrentDownloadOptions,
  TorrentEngineCrashedError,
} from "./torrent-engine";

// See webtorrent-engine.test.ts: vitest's vm context has no loader for the ESM packages.
vi.stubGlobal("Function", function () {
  return (specifier: string) => import(/* @vite-ignore */ specifier);
});
const { ChildTorrentEngine } = await import("./child-torrent-engine");
vi.unstubAllGlobals();

const torrentFile = Buffer.from(
  `d4:infod6:lengthi5e4:name1:a12:piece lengthi4e6:pieces40:${"x".repeat(40)}ee`,
);

describe("ChildTorrentEngine", () => {
  let dir: string;
  let hash: string;
  const warn = vi.spyOn(Logger.prototype, "warn");

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(tmpdir(), "child-engine-")));
    hash = (await new ChildTorrentEngine().parse(torrentFile)).infoHash;
    warn.mockReset();
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  /** An engine whose child runs `body` once it has the request. */
  async function childRunning(body: string, heartbeatMs?: number) {
    const entry = path.join(dir, "child.cjs");
    await writeFile(
      entry,
      `const channel = new (require("node:net").Socket)({ fd: 3 });
require("node:fs").writeFileSync(__dirname + "/pid", String(process.pid));
const send = (m) => channel.write(JSON.stringify(m) + "\\n");
channel.once("data", (request) => { ${body} });`,
    );
    return new ChildTorrentEngine(entry, heartbeatMs);
  }
  const download = async (
    body: string,
    o: Partial<TorrentDownloadOptions> = {},
    heartbeatMs?: number,
  ) =>
    (await childRunning(body, heartbeatMs)).download(
      { infoHash: hash, trackers: [] },
      {
        torrentFile,
        dir,
        paths: ["a"],
        files: [0],
        signal: new AbortController().signal,
        onProgress: () => undefined,
        ...o,
      },
    );
  const childIsGone = async () => {
    const pid = Number(await readFile(path.join(dir, "pid"), "utf8"));
    expect(() => process.kill(pid, 0)).toThrow("ESRCH");
  };

  it("passes the check's progress on", async () => {
    const onChecking = vi.fn();
    await download(
      `send({ type: "checking", checked: 0 }); send({ type: "checking", checked: 1 });
       send({ type: "progress", verified: 5, peers: 0 }); send({ type: "done" });`,
      { onChecking },
    );
    expect(onChecking.mock.calls).toEqual([[0], [1]]);
  });

  it("a checked count above the torrent's size is a crash", async () => {
    await expect(download(`send({ type: "checking", checked: 1e12 })`)).rejects.toThrow(
      TorrentEngineCrashedError,
    );
  });

  it("a check reported during a metadata call is a crash", async () => {
    const engine = await childRunning(`send({ type: "checking", checked: 0 })`);
    await expect(
      engine.metadata({ infoHash: hash, trackers: [] }, new AbortController().signal),
    ).rejects.toThrow(TorrentEngineCrashedError);
  });

  it("finishes at the selected size, not the torrent's", async () => {
    const pack = Buffer.from(
      "d4:infod5:filesld6:lengthi5e4:pathl1:aeed6:lengthi3e4:pathl1:beee4:name1:p" +
        `12:piece lengthi4e6:pieces40:${"x".repeat(40)}ee`,
    );
    const infoHash = (await new ChildTorrentEngine().parse(pack)).infoHash;
    const run = async (body: string) =>
      (await childRunning(body)).download(
        { infoHash, trackers: [] },
        {
          torrentFile: pack,
          dir,
          paths: ["a", "b"],
          files: [1],
          signal: new AbortController().signal,
          onProgress: () => undefined,
        },
      );
    await run(
      `require("node:fs").writeFileSync(__dirname + "/request", request);
       send({ type: "progress", verified: 3, peers: 0 }); send({ type: "done" });`,
    );
    expect(JSON.parse(await readFile(path.join(dir, "request"), "utf8"))).toMatchObject({
      files: [1],
    });
    await expect(run(`send({ type: "progress", verified: 8, peers: 0 });`)).rejects.toBeInstanceOf(
      TorrentEngineCrashedError,
    );
  });

  it("passes the progress on and ends the child", async () => {
    const onProgress = vi.fn();
    await download(`send({ type: "progress", verified: 5, peers: 2 }); send({ type: "done" });`, {
      onProgress,
    });
    expect(onProgress.mock.calls).toEqual([[{ verified: 5, peers: 2 }]]);
    await childIsGone();
    expect(warn).not.toHaveBeenCalled();
  });

  it("gives the child the staging folder and none of the API's environment", async () => {
    vi.stubEnv("ZIBBY_OPERATOR_TOKEN", "secret");
    await download(
      `require("node:fs").writeFileSync(__dirname + "/seen", JSON.stringify([process.cwd(), Object.keys(process.env)]));
       send({ type: "progress", verified: 5, peers: 0 }); send({ type: "done" });`,
    ).finally(() => vi.unstubAllEnvs());
    const [cwd, env] = JSON.parse(await readFile(path.join(dir, "seen"), "utf8")) as [
      string,
      string[],
    ];
    expect(cwd).toBe(dir);
    // macOS adds the second one itself.
    expect(env.filter((key) => key !== "__CF_USER_TEXT_ENCODING")).toEqual([
      "ELECTRON_RUN_AS_NODE",
    ]);
  });

  it.each([
    ["an uncaught error", `throw new Error("bad peer")`],
    ["a signal", `process.kill(process.pid, "SIGKILL")`],
    ["an exit without a result", `process.exit(0)`],
    ["a closed channel", `channel.destroy(); setInterval(() => {}, 1000)`],
    [
      "an exit during progress",
      `send({ type: "progress", verified: 4, peers: 1 }); channel.end(() => process.exit(1))`,
    ],
    ["garbage", `channel.write("garbage\\n")`],
    ["JSON that is no object", `channel.write("null\\n")`],
    ["an unknown message", `send({ type: "exec" })`],
    ["a wrong shape", `send({ type: "progress", verified: -1, peers: "2" })`],
    ["more bytes than the torrent has", `send({ type: "progress", verified: 6, peers: 1 })`],
    ["a result without any verified byte", `send({ type: "done" })`],
    [
      "a result before all bytes are verified",
      `send({ type: "progress", verified: 4, peers: 1 }); send({ type: "done" })`,
    ],
    [
      "a result after verified bytes were lost",
      `send({ type: "progress", verified: 5, peers: 1 }); send({ type: "progress", verified: 4, peers: 1 }); send({ type: "done" })`,
    ],
    ["a reply to another request", `send({ type: "metadata", torrentFile: "" })`],
    [
      "a message without an end",
      `const flood = () => { while (channel.write(Buffer.alloc(65536, "a"))); }; channel.on("drain", flood); channel.on("error", () => {}); flood();`,
    ],
  ])("reports %s as a crash", async (_name, body) => {
    await expect(download(body)).rejects.toBeInstanceOf(TorrentEngineCrashedError);
    await childIsGone();
  });

  it("kills a child whose event loop stopped turning", async () => {
    await expect(download(`while (true) {}`, {}, 100)).rejects.toThrow("stopped responding");
    await childIsGone();
  });

  it("keeps a child that only says it is alive for a long time", async () => {
    await expect(
      download(
        `const t = setInterval(() => send({ type: "alive" }), 10);
         setTimeout(() => { clearInterval(t); send({ type: "progress", verified: 5, peers: 0 }); send({ type: "done" }); }, 1500);`,
        {},
        100,
      ),
    ).resolves.toBeUndefined();
  });

  it("the real torrent child says it is alive while its engine is silent", async () => {
    const tsconfig = path.join(__dirname, "../../../tsconfig.json");
    const childSource = path.join(__dirname, "torrent-child.ts");
    const entry = path.join(dir, "real-child.cjs");
    // The real `serve`, with beats 100x faster and an engine silent for longer than 6 parent beats.
    await writeFile(
      entry,
      `require(${JSON.stringify(require.resolve("ts-node"))}).register({ transpileOnly: true, project: ${JSON.stringify(tsconfig)} });
const real = setInterval;
global.setInterval = (f, ms) => real(f, ms / 100);
require(${JSON.stringify(childSource)}).serve({
  download: (source, o) => new Promise((done) => setTimeout(() => { o.onProgress({ verified: 5, peers: 0 }); done(); }, 4500)),
});`,
    );
    await expect(
      new ChildTorrentEngine(entry, 500).download(
        { infoHash: hash, trackers: [] },
        {
          torrentFile,
          dir,
          paths: ["a"],
          files: [0],
          signal: new AbortController().signal,
          onProgress: () => undefined,
        },
      ),
    ).resolves.toBeUndefined();
  }, 30_000);

  it("logs what the dying child printed", async () => {
    await expect(download(`throw new Error("bad peer")`)).rejects.toThrow("exit code 1");
    expect(warn.mock.calls[0]?.[0]).toContain("bad peer");
  });

  it("logs what still arrives on stderr after the child's exit", async () => {
    // A helper that inherits stderr prints after the child itself is gone.
    await expect(
      download(
        `require("node:child_process").spawn("/bin/sh", ["-c", "sleep 0.3; echo late >&2"], { stdio: ["ignore", "ignore", 2] });
         process.kill(process.pid, "SIGKILL");`,
      ),
    ).rejects.toBeInstanceOf(TorrentEngineCrashedError);
    expect(warn.mock.calls[0]?.[0]).toContain("late");
  });

  it("does not trust a result while the child is still running", async () => {
    const kill = vi.spyOn(ChildProcess.prototype, "kill").mockReturnValue(true);
    try {
      await expect(
        download(
          `channel.on("error", () => {}); setInterval(() => {}, 1000);
           send({ type: "progress", verified: 5, peers: 1 }); send({ type: "done" });`,
        ),
      ).rejects.toBeInstanceOf(TorrentEngineCrashedError);
    } finally {
      kill.mockRestore();
      process.kill(Number(await readFile(path.join(dir, "pid"), "utf8")), "SIGKILL");
    }
  });

  it("an abort kills a silent child and rejects with its own reason", async () => {
    const stop = new AbortController();
    const reason = new Error("stop");
    const running = download(`setInterval(() => {}, 1000)`, { signal: stop.signal });
    const rejected = expect(running).rejects.toBe(reason);
    await vi.waitFor(() => readFile(path.join(dir, "pid")));
    stop.abort(reason);
    await rejected;
    await childIsGone();
  });

  it("an abort wins over a crash at the same moment", async () => {
    const stop = new AbortController();
    const reason = new Error("stop");
    await expect(
      download(`send({ type: "progress", verified: 0, peers: 0 }); channel.write("garbage\\n")`, {
        signal: stop.signal,
        onProgress: () => stop.abort(reason),
      }),
    ).rejects.toBe(reason);
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not start a child once aborted", async () => {
    await expect(download("", { signal: AbortSignal.abort("stop") })).rejects.toBe("stop");
    await expect(readFile(path.join(dir, "pid"))).rejects.toThrow("ENOENT");
  });

  it("an error in onProgress rejects the download", async () => {
    const error = new Error("mine");
    await expect(
      download(`send({ type: "progress", verified: 0, peers: 0 })`, {
        onProgress: () => {
          throw error;
        },
      }),
    ).rejects.toBe(error);
    await childIsGone();
  });

  it("a child that cannot start is no crash of the engine", async () => {
    const running = download("", { dir: path.join(dir, "missing") });
    await expect(running).rejects.toThrow("the torrent engine could not start");
    await expect(running).rejects.not.toBeInstanceOf(TorrentEngineCrashedError);
  });

  it("keeps the kind and the code of an error the child reports, and only logs its text", async () => {
    const invalid = download(`send({ type: "error", invalid: true, message: "evil\\ntext" })`);
    await expect(invalid).rejects.toEqual(
      new InvalidTorrentError("the torrent engine refused the torrent"),
    );
    await expect(invalid).rejects.toBeInstanceOf(InvalidTorrentError);
    expect(warn.mock.calls[0]?.[0]).toContain(JSON.stringify("evil\ntext"));
    await expect(
      download(`send({ type: "error", invalid: false, code: "ENOSPC", message: "evil" })`),
    ).rejects.toMatchObject({ code: "ENOSPC", message: "the torrent engine reported an error" });
  });

  describe("metadata", () => {
    const metadata = async (bytes: Buffer, wanted: string) => {
      const engine = await childRunning(
        `send({ type: "metadata", torrentFile: "${bytes.toString("base64")}" })`,
      );
      return engine.metadata({ infoHash: wanted, trackers: [] }, new AbortController().signal);
    };

    it("parses the child's bytes itself", async () => {
      await expect(metadata(torrentFile, hash)).resolves.toMatchObject({
        infoHash: hash,
        name: "a",
      });
      await expect(metadata(Buffer.from("junk"), hash)).rejects.toBeInstanceOf(InvalidTorrentError);
    });

    it("refuses another torrent's metadata", async () => {
      await expect(metadata(torrentFile, "a".repeat(40))).rejects.toBeInstanceOf(
        TorrentEngineCrashedError,
      );
    });
  });
});
