#!/usr/bin/env node
// Proves the torrent engine works in the staged (packaged) API, under whatever Node runs this.
//   smoke-torrent.cjs <stageDir> local
//   smoke-torrent.cjs <stageDir> real <magnet> <outDir>
/* eslint-disable @typescript-eslint/no-require-imports -- run by plain node against a staged build */
"use strict";

const assert = require("node:assert/strict");
const { execFileSync, fork } = require("node:child_process");
const crypto = require("node:crypto");
const dgram = require("node:dgram");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { monitorEventLoopDelay } = require("node:perf_hooks");
const { setTimeout: wait } = require("node:timers/promises");
const { pathToFileURL } = require("node:url");

const [stageArg, mode, ...rest] = process.argv.slice(2);
const stage = path.resolve(stageArg);
const built = path.join(stage, "dist/downloads/torrent");
const { ChildTorrentEngine } = require(path.join(built, "child-torrent-engine.js"));
const { InvalidTorrentError, TorrentEngineCrashedError } = require(
  path.join(built, "torrent-engine.js"),
);

function fail(error) {
  console.error("FAIL", error);
  process.exit(1);
}
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);

async function check(name, timeoutMs, fn) {
  const timer = setTimeout(
    () => fail(new Error(`${name}: timed out after ${timeoutMs} ms`)),
    timeoutMs,
  );
  const detail = await fn();
  clearTimeout(timer);
  console.log(`ok ${name}${detail ? ` (${detail})` : ""}`);
}

const sha256 = (file) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });

/** Running engine processes of this stage (never those of an installed app). */
const engineProcesses = (entry = path.join(built, "torrent-child.js")) => {
  try {
    return execFileSync("pgrep", ["-f", entry], { encoding: "utf8" }).trim().split("\n");
  } catch {
    return []; // pgrep exits with 1 when nothing matches
  }
};

const listFiles = (dir) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(dir, path.join(e.parentPath ?? e.path, e.name)))
    .sort();

async function local() {
  const WebTorrent = (
    await import(pathToFileURL(path.join(stage, "node_modules/webtorrent/index.js")).href)
  ).default;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zibby-torrent-smoke-"));
  process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

  const pack = path.join(tmp, "seed/pack");
  fs.mkdirSync(path.join(pack, "sub"), { recursive: true });
  fs.writeFileSync(path.join(pack, "a.bin"), crypto.randomBytes(3_000_000));
  fs.writeFileSync(path.join(pack, "empty.txt"), "");
  fs.writeFileSync(path.join(pack, "sub/b.bin"), crypto.randomBytes(5_000_000));
  const total = 8_000_000;

  const off = {
    dht: false,
    tracker: false,
    lsd: false,
    natUpnp: false,
    natPmp: false,
    utp: false,
    webSeeds: false,
    seedOutgoingConnections: false,
    utPex: false,
  };
  const entry = (name, args) => {
    const file = path.join(tmp, name);
    fs.writeFileSync(
      file,
      `const built = ${JSON.stringify(built)};
const { WebTorrentEngine } = require(built + "/webtorrent-engine.js");
require(built + "/torrent-child.js").serve(new WebTorrentEngine(${args}));
`,
    );
    return file;
  };
  // The real entry with the peer and tracker blocks off: every honest peer here is on loopback.
  const loopbackEntry = entry("loopback-child.cjs", "() => false, () => false");
  // Only the tracker block off: the real entry would never ask a tracker on loopback.
  const trackerEntry = entry("tracker-child.cjs", "undefined, () => false");
  const seeder = new WebTorrent({ ...off, uploadLimit: 1e6 });
  const seeded = await new Promise((resolve) => seeder.seed(pack, { announce: [] }, resolve));

  let peerPorts = [seeder.torrentPort];
  const asked = []; // the headers of each announce
  const tracker = http.createServer((req, res) => {
    asked.push(req.headers);
    const peers = Buffer.concat(peerPorts.map((p) => Buffer.from([127, 0, 0, 1, p >> 8, p & 255])));
    res.end(
      Buffer.concat([
        Buffer.from(`d8:intervali60e5:peers${peers.length}:`),
        peers,
        Buffer.from("e"),
      ]),
    );
  });
  await new Promise((resolve) => tracker.listen(0, "127.0.0.1", resolve));
  const source = {
    infoHash: seeded.infoHash,
    trackers: [`http://127.0.0.1:${tracker.address().port}/announce`],
  };

  const engine = new ChildTorrentEngine(loopbackEntry);
  let meta;
  let paths;
  const download = async (dir, o = {}, using = engine) => {
    fs.mkdirSync(path.join(tmp, dir), { recursive: true });
    await using.download(source, {
      torrentFile: meta.torrentFile,
      dir: path.join(tmp, dir),
      paths,
      signal: new AbortController().signal,
      onProgress: () => {},
      ...o,
    });
  };
  const assertIdentical = async (dir) => {
    for (const [i, file] of meta.files.entries()) {
      assert.equal(
        await sha256(path.join(tmp, dir, paths[i])),
        await sha256(path.join(pack, ...file.path)),
      );
    }
    assert.deepEqual(listFiles(path.join(tmp, dir)), [...paths].sort());
  };

  await check("native dependency versions", 5000, async () => {
    const version = (name) =>
      JSON.parse(fs.readFileSync(path.join(stage, "node_modules", name, "package.json"))).version;
    assert.equal(version("node-datachannel"), "0.33.7");
    assert.equal(version("fs-native-extensions"), "1.4.5");
  });

  await check("metadata of a pack", 30_000, async () => {
    meta = await engine.metadata(source, AbortSignal.timeout(20_000));
    assert.equal(meta.name, "pack");
    assert.equal(meta.infoHash, seeded.infoHash);
    assert.deepEqual(
      meta.files.map((f) => [f.path, f.length, f.padding]),
      [
        [["a.bin"], 3_000_000, false],
        [["empty.txt"], 0, false],
        [["sub", "b.bin"], 5_000_000, false],
      ],
    );
    paths = ["out/0.bin", "out/1.txt", "out/deep/2.bin"];
  });

  await check("download into caller paths", 60_000, async () => {
    await download("full");
    await assertIdentical("full");
  });

  await check("http tracker, own client only", 60_000, async () => {
    asked.length = 0;
    await download("own");
    // The library's client uses fetch, which asks for gzip.
    assert.ok(asked.length > 0, "the tracker was asked");
    for (const headers of asked) assert.equal(headers["accept-encoding"], "identity");
    return `${asked.length} request(s)`;
  });

  await check("resume after abort", 60_000, async () => {
    const stop = new AbortController();
    let atAbort = 0;
    await assert.rejects(
      download("resume", {
        signal: stop.signal,
        onProgress: ({ verified }) => {
          if (verified < total * 0.25 || stop.signal.aborted) return;
          atAbort = verified;
          stop.abort(new Error("stop"));
        },
      }),
      (error) => error === stop.signal.reason,
    );
    assert.ok(atAbort < total, "aborted before the end");
    let first;
    await download("resume", { onProgress: ({ verified }) => (first ??= verified) });
    assert.ok(first > 0, `first progress ${first}`);
    await assertIdentical("resume");
    return `aborted at ${atAbort}, resumed from ${first}`;
  });

  await check("no upload", 60_000, async () => {
    const third = new WebTorrent(off);
    const other = third.add(Buffer.from(meta.torrentFile), { path: path.join(tmp, "third") });
    await new Promise((resolve) => other.once("ready", resolve));
    peerPorts = [seeder.torrentPort, third.torrentPort];
    let mid;
    await download("noupload", {
      onProgress: ({ verified }) => {
        if (mid || verified <= total / 2 || verified === total) return;
        mid = {
          wires: other.wires.length,
          interested: other.wires[0]?.amInterested,
          downloaded: other.downloaded,
        };
      },
    });
    assert.deepEqual(mid, { wires: 1, interested: true, downloaded: 0 });
    assert.equal(other.downloaded, 0);
    await new Promise((resolve) => third.destroy(resolve));
    peerPorts = [seeder.torrentPort];
  });

  await check("private peers refused", 30_000, async () => {
    const stop = new AbortController();
    const peers = [];
    asked.length = 0;
    const running = download(
      "blocked",
      { signal: stop.signal, onProgress: (p) => peers.push(p.peers) },
      new ChildTorrentEngine(trackerEntry),
    );
    const rejected = assert.rejects(running, (error) => error === stop.signal.reason);
    await wait(5000);
    stop.abort(new Error("stop"));
    await rejected;
    assert.ok(asked.length > 0, "the tracker was asked");
    assert.ok(peers.length >= 5, `${peers.length} reports`);
    assert.ok(
      peers.every((n) => n === 0),
      `peers ${peers}`,
    );
  });

  await check("private tracker refused", 20_000, async () => {
    asked.length = 0;
    const signal = AbortSignal.timeout(4000);
    await assert.rejects(
      new ChildTorrentEngine().metadata(source, signal),
      (error) => error === signal.reason,
    );
    assert.equal(asked.length, 0);
  });

  await check("60 aborts", 180_000, async () => {
    let slowest = 0;
    for (let k = 0; k < 60; k++) {
      const stop = new AbortController();
      const running =
        k % 2 ? download("aborts", { signal: stop.signal }) : engine.metadata(source, stop.signal);
      // A run that finishes before its abort is fine; any other rejection is not.
      const settled = running.catch((error) => assert.equal(error, stop.signal.reason));
      await wait(k * 2);
      const start = performance.now();
      stop.abort(new Error("stop"));
      await settled;
      slowest = Math.max(slowest, performance.now() - start);
    }
    await wait(1500); // late uncaught errors
    assert.ok(slowest < 2000, `slowest close ${slowest} ms`);
    return `slowest close ${Math.round(slowest)} ms`;
  });

  await hostile(loopbackEntry, trackerEntry, tmp);

  await check("no engine process left", 5000, async () => {
    assert.deepEqual(
      [undefined, loopbackEntry, trackerEntry].flatMap((e) => engineProcesses(e)),
      [],
    );
  });

  tracker.closeAllConnections();
  tracker.close();
  await new Promise((resolve) => seeder.destroy(resolve));
}

function bencode(v) {
  if (Buffer.isBuffer(v)) return Buffer.concat([Buffer.from(`${v.length}:`), v]);
  if (typeof v === "string") return bencode(Buffer.from(v));
  if (typeof v === "number") return Buffer.from(`i${v}e`);
  const parts = Array.isArray(v)
    ? ["l", ...v.map(bencode)]
    : [
        "d",
        ...Object.keys(v)
          .sort()
          .flatMap((k) => [bencode(k), bencode(v[k])]),
      ];
  return Buffer.concat([...parts, "e"].map((part) => Buffer.from(part)));
}

/** Peers and trackers that send what stops the engine; this process must only see an error. */
async function hostile(loopbackEntry, trackerEntry, tmp) {
  const uint32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const message = (id, payload = Buffer.alloc(0)) =>
    Buffer.concat([uint32(payload.length + 1), Buffer.from([id]), payload]);
  const extended = (id, payload) => message(20, Buffer.concat([Buffer.from([id]), payload]));
  const pack = { name: "x", length: 100, "piece length": 16384, pieces: Buffer.alloc(20) };
  const metadataSize = (info) =>
    extended(0, bencode({ m: { ut_metadata: 3 }, metadata_size: info.length }));

  /** One engine call against a peer that sends `messages(info)`, 300 ms apart. */
  async function attack({ info = pack, messages, download = false, dialled = false }) {
    const bytes = bencode(info);
    const infoHash = crypto.createHash("sha1").update(bytes).digest();
    const strike = async (socket) => {
      socket.on("error", () => {});
      const reserved = Buffer.from([0, 0, 0, 0, 0, 0x10, 0, 0x04]); // extensions, fast
      socket.write(
        Buffer.concat([
          Buffer.from("\x13BitTorrent protocol"),
          reserved,
          infoHash,
          crypto.randomBytes(20),
        ]),
      );
      for (const part of messages(bytes)) {
        await wait(300);
        socket.write(part);
      }
    };
    const peer = net.createServer(strike);
    await new Promise((resolve) => peer.listen(0, "127.0.0.1", resolve));
    let struck = false;
    const tracker = http.createServer((req, res) => {
      const { port } = peer.address();
      const peers = dialled ? Buffer.from([127, 0, 0, 1, port >> 8, port & 255]) : Buffer.alloc(0);
      res.end(bencode({ interval: 60, peers }));
      if (dialled || struck) return;
      struck = true;
      const enginePort = Number(new URL(req.url, "http://x").searchParams.get("port"));
      const socket = net.connect(enginePort, "127.0.0.1", () => strike(socket));
    });
    await new Promise((resolve) => tracker.listen(0, "127.0.0.1", resolve));
    const source = {
      infoHash: infoHash.toString("hex"),
      trackers: [`http://127.0.0.1:${tracker.address().port}/announce`],
    };
    const engine = new ChildTorrentEngine(dialled ? loopbackEntry : trackerEntry);
    const signal = AbortSignal.timeout(30_000);
    const started = performance.now();
    try {
      const error = await (
        download
          ? engine.download(source, {
              torrentFile: new Uint8Array(bencode({ info })),
              dir: fs.mkdtempSync(path.join(tmp, "hostile-")),
              paths: ["x"],
              signal,
              onProgress: () => {},
            })
          : engine.metadata(source, signal)
      ).then(
        () => assert.fail("the engine survived"),
        (e) => e,
      );
      return { error, ms: Math.round(performance.now() - started) };
    } finally {
      peer.close();
      tracker.closeAllConnections();
      tracker.close();
    }
  }

  const haveThenBitfield = (index) => () => [
    message(4, uint32(index)),
    message(5, Buffer.from([0x80])),
  ];
  const crashes = {
    "empty ut_metadata": { messages: () => [extended(1, Buffer.alloc(0))] },
    "empty ut_metadata from a dialled peer": {
      messages: () => [extended(1, Buffer.alloc(0))],
      dialled: true,
    },
    "metadata piece 99999": {
      messages: (info) => [
        metadataSize(info),
        extended(1, bencode({ msg_type: 1, piece: 99999, total_size: info.length })),
      ],
    },
    "have-all, then allowed-fast 9": {
      messages: () => [message(14), message(17, uint32(9))],
      download: true,
    },
    "have 100,000,000, then a bitfield": { messages: haveThenBitfield(1e8), download: true },
    "have 1,000,000,000, then a bitfield (heap)": {
      messages: haveThenBitfield(1e9),
      download: true,
    },
  };
  for (const [name, o] of Object.entries(crashes)) {
    await check(`survives: ${name}`, 40_000, async () => {
      const { error, ms } = await attack(o);
      assert.ok(error instanceof TorrentEngineCrashedError, `got ${error}`);
      return `${error.message}, ${ms} ms`;
    });
  }

  const invalid = {
    "files as a dictionary": { ...pack, files: { a: 1 }, length: undefined },
    "no files": { ...pack, files: [], length: undefined },
  };
  for (const [name, broken] of Object.entries(invalid)) {
    await check(`invalid torrent: ${name}`, 40_000, async () => {
      const info = Object.fromEntries(Object.entries(broken).filter(([, v]) => v !== undefined));
      const { error } = await attack({
        info,
        messages: (bytes) => [
          metadataSize(bytes),
          extended(
            1,
            Buffer.concat([bencode({ msg_type: 1, piece: 0, total_size: bytes.length }), bytes]),
          ),
        ],
      });
      assert.ok(error instanceof InvalidTorrentError, `got ${error}`);
      return error.message;
    });
  }

  await check("a tracker cannot ask for a flood", 20_000, async () => {
    let packets = 0;
    const socket = dgram.createSocket("udp4");
    socket.on("message", (request, from) => {
      packets++;
      const connect = request.readUInt32BE(8) === 0;
      // Announce: peers none, the interval as long as the field can say.
      const reply = Buffer.alloc(connect ? 16 : 20);
      reply.writeUInt32BE(connect ? 0 : 1, 0);
      request.copy(reply, 4, 12, 16);
      if (!connect) reply.writeUInt32BE(0xffffffff, 8);
      socket.send(reply, from.port, from.address);
    });
    await new Promise((resolve) => socket.bind(0, "127.0.0.1", resolve));
    const signal = AbortSignal.timeout(8000);
    await assert.rejects(
      new ChildTorrentEngine().metadata(
        { infoHash: "a".repeat(40), trackers: [`udp://127.0.0.1:${socket.address().port}/a`] },
        signal,
      ),
      (error) => error === signal.reason,
    );
    socket.close();
    assert.ok(packets >= 2 && packets < 10, `${packets} packets`);
    return `${packets} packets in 8 s`;
  });
}

const sourceOf = (magnet) => {
  const params = new URL(magnet).searchParams;
  return {
    infoHash: params.get("xt").replace("urn:btih:", "").toLowerCase(),
    trackers: params.getAll("tr"),
  };
};

/** Stands in for the API in `real`: reports to the parent, which kills the first one. */
async function child(magnet, outDir) {
  const engine = new ChildTorrentEngine();
  const meta = await engine.parse(fs.readFileSync(path.join(outDir, "meta.torrent")));
  const delay = monitorEventLoopDelay();
  delay.enable();
  let last = 0;
  let logged = 0;
  await engine.download(sourceOf(magnet), {
    torrentFile: meta.torrentFile,
    dir: path.join(outDir, "content"),
    paths: meta.files.map((f) => path.join(...f.path)),
    signal: new AbortController().signal,
    onProgress: ({ verified, peers }) => {
      last = performance.now();
      process.send({ verified });
      if (last - logged < 5000) return;
      logged = last;
      console.log(`  verified ${verified} peers ${peers}`);
    },
  });
  const closeMs = performance.now() - last;
  const left = engineProcesses();
  delay.disable();
  process.send({ done: { closeMs, left, p99: delay.percentile(99) / 1e6 } });
  process.disconnect();
}

async function real(magnet, outDir) {
  fs.mkdirSync(path.join(outDir, "content"), { recursive: true });
  let meta;
  await check("metadata from the swarm", 95_000, async () => {
    meta = await new ChildTorrentEngine().metadata(sourceOf(magnet), AbortSignal.timeout(90_000));
    fs.writeFileSync(path.join(outDir, "meta.torrent"), meta.torrentFile);
    return `${meta.name}, ${meta.files.length} files`;
  });
  const total = meta.files.reduce((n, f) => n + f.length, 0);
  const run = (onMessage) => {
    const proc = fork(__filename, [stage, "child", magnet, outDir]);
    process.once("exit", () => proc.kill("SIGKILL"));
    proc.on("message", (m) => onMessage(m, proc));
    return new Promise((resolve) => proc.on("exit", (code, signal) => resolve({ code, signal })));
  };

  let killedAt = 0;
  let resumedAt;
  let done;
  await check("killed and resumed", 20 * 60_000, async () => {
    const first = await run(({ verified }, proc) => {
      if (killedAt || verified === undefined || verified < total * 0.3) return;
      killedAt = verified;
      proc.kill("SIGKILL");
    });
    assert.equal(first.signal, "SIGKILL", `first process exit ${first.code}`);
    await wait(1000); // the engine must notice that the API is gone
    assert.deepEqual(engineProcesses(), [], "orphaned engine");
    await new Promise((resolve) => {
      run((m) => {
        if (m.done) done = m.done;
        if (resumedAt !== undefined || m.verified === undefined) return;
        resumedAt = m.verified;
        resolve();
      }).then((exit) => {
        if (exit.code !== 0) fail(new Error(`second process exit ${exit.code} ${exit.signal}`));
      });
    });
    assert.ok(resumedAt >= killedAt / 2, `killed at ${killedAt}, resumed from ${resumedAt}`);
    return `killed at ${killedAt}/${total}, resumed from ${resumedAt}`;
  });

  await check("download completes", 20 * 60_000, async () => {
    while (!done) await wait(200);
    for (const file of meta.files) {
      const target = path.join(outDir, "content", ...file.path);
      assert.equal(fs.statSync(target).size, file.length);
      console.log(`  sha256 ${await sha256(target)}  ${file.path.join("/")}`);
    }
  });
  await check("close", 5000, async () => {
    assert.ok(done.closeMs < 2000, `close ${done.closeMs} ms`);
    assert.deepEqual(done.left, []);
    return `${Math.round(done.closeMs)} ms, no engine process left`;
  });
  await check("event loop delay", 5000, async () => {
    assert.ok(done.p99 <= 200, `p99 ${done.p99} ms`);
    return `p99 ${done.p99.toFixed(1)} ms`;
  });
}

const main = { local, real, child }[mode];
if (!main) fail(new Error("usage: smoke-torrent.cjs <stageDir> local | real <magnet> <outDir>"));
else main(...rest).then(() => mode !== "child" && process.exit(0), fail);
