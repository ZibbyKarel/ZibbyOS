#!/usr/bin/env node
// Proves the torrent engine works in the staged (packaged) API, under whatever Node runs this.
//   smoke-torrent.cjs <stageDir> local
//   smoke-torrent.cjs <stageDir> real <magnet> <outDir>
/* eslint-disable @typescript-eslint/no-require-imports -- run by plain node against a staged build */
"use strict";

const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { monitorEventLoopDelay } = require("node:perf_hooks");
const { setTimeout: wait } = require("node:timers/promises");
const { pathToFileURL } = require("node:url");

const [stageArg, mode, ...rest] = process.argv.slice(2);
const stage = path.resolve(stageArg);
const { WebTorrentEngine } = require(
  path.join(stage, "dist/downloads/torrent/webtorrent-engine.js"),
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
  const seeder = new WebTorrent({ ...off, uploadLimit: 1e6 });
  const seeded = await new Promise((resolve) => seeder.seed(pack, { announce: [] }, resolve));

  let peerPorts = [seeder.torrentPort];
  const tracker = http.createServer((_req, res) => {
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

  const engine = new WebTorrentEngine(() => false);
  let meta;
  let paths;
  const download = (dir, o = {}, using = engine) =>
    using.download(source, {
      torrentFile: meta.torrentFile,
      dir: path.join(tmp, dir),
      paths,
      signal: new AbortController().signal,
      onProgress: () => {},
      ...o,
    });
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
    const running = download(
      "blocked",
      { signal: stop.signal, onProgress: (p) => peers.push(p.peers) },
      new WebTorrentEngine(),
    );
    const rejected = assert.rejects(running, (error) => error === stop.signal.reason);
    await wait(5000);
    stop.abort(new Error("stop"));
    await rejected;
    assert.ok(peers.length >= 5, `${peers.length} reports`);
    assert.ok(
      peers.every((n) => n === 0),
      `peers ${peers}`,
    );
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

  tracker.closeAllConnections();
  tracker.close();
  await new Promise((resolve) => seeder.destroy(resolve));
}

const sourceOf = (magnet) => {
  const params = new URL(magnet).searchParams;
  return {
    infoHash: params.get("xt").replace("urn:btih:", "").toLowerCase(),
    trackers: params.getAll("tr"),
  };
};

/** One download process for `real`: reports to the parent, which kills the first one. */
async function child(magnet, outDir) {
  const engine = new WebTorrentEngine();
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
  await wait(100); // let the closed handles leave the list
  const handles = process.getActiveResourcesInfo().filter((r) => /TCP|UDP/.test(r));
  delay.disable();
  process.send({ done: { closeMs, handles, p99: delay.percentile(99) / 1e6 } });
  process.disconnect();
}

async function real(magnet, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  let meta;
  await check("metadata from the swarm", 95_000, async () => {
    meta = await new WebTorrentEngine().metadata(sourceOf(magnet), AbortSignal.timeout(90_000));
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
    assert.deepEqual(done.handles, []);
    return `${Math.round(done.closeMs)} ms, no TCP or UDP handle`;
  });
  await check("event loop delay", 5000, async () => {
    assert.ok(done.p99 <= 200, `p99 ${done.p99} ms`);
    return `p99 ${done.p99.toFixed(1)} ms`;
  });
}

const main = { local, real, child }[mode];
if (!main) fail(new Error("usage: smoke-torrent.cjs <stageDir> local | real <magnet> <outDir>"));
else main(...rest).then(() => mode !== "child" && process.exit(0), fail);
