import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DnsLookup } from "../../shared/net/ssrf-guard";
import {
  type AnnounceRequest,
  type AnnounceResult,
  type HttpTrackerOptions,
  announceHttp,
  announceLoop,
} from "./http-tracker";

const HASH = `ff00${"7f80".repeat(9)}`;
const REQUEST: AnnounceRequest = {
  infoHash: HASH,
  peerId: "2d".repeat(20),
  port: 6881,
  left: 5,
  started: true,
};
const encoded = (hex: string) => hex.replace(/../g, "%$&");

describe("announceHttp", () => {
  const servers: http.Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      server.close();
    }
  });

  /** A tracker on loopback; `seen` holds what it was asked. */
  async function tracker(answer: http.RequestListener | string | Buffer) {
    const seen: http.IncomingMessage[] = [];
    const server = http.createServer((req, res) => {
      seen.push(req);
      if (typeof answer === "function") answer(req, res);
      else res.end(answer);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return { seen, port, url: `http://127.0.0.1:${port}/announce` };
  }
  const announce = (
    url: string,
    o: Partial<HttpTrackerOptions> = {},
    r: Partial<AnnounceRequest> = {},
  ) =>
    announceHttp(
      url,
      { ...REQUEST, ...r },
      { isBlocked: () => false, signal: new AbortController().signal, ...o },
    );
  const peersOf = async (body: string | Buffer) =>
    (await announce((await tracker(body)).url)).peers;

  it("sends raw ids and keeps the tracker's own query", async () => {
    const { seen, url } = await tracker("de");
    await announce(`${url}?key=1`);
    await announce(url, {}, { started: false });
    const rest = "port=6881&uploaded=0&downloaded=0&left=5&compact=1&numwant=50";
    const ids = `info_hash=${encoded(HASH)}&peer_id=${encoded(REQUEST.peerId)}`;
    expect(seen.map((req) => req.url)).toEqual([
      `/announce?key=1&${ids}&${rest}&event=started`,
      `/announce?${ids}&${rest}`,
    ]);
    expect(seen[0]?.headers["accept-encoding"]).toBe("identity");
  });

  it("reads compact peers of both kinds", async () => {
    const v4 = Buffer.from([1, 2, 3, 4, 0x1a, 0xe1, 5, 6, 7, 8, 0, 0]); // the second has port 0
    const v6 = Buffer.from(`26064700${"00".repeat(11)}111ae1`, "hex");
    const body = Buffer.concat([Buffer.from("d5:peers12:"), v4, Buffer.from("6:peers618:"), v6]);
    expect(await peersOf(Buffer.concat([body, Buffer.from("e")]))).toEqual([
      "1.2.3.4:6881",
      "[2606:4700::11]:6881",
    ]);
  });

  it("reads a list of peers and skips what is no address", async () => {
    const peer = (ip: string, port: string) => `d2:ip${ip.length}:${ip}4:port${port}e`;
    const list = [
      peer("1.2.3.4", "i80e"),
      peer("::1", "i5e"),
      peer("peer.example", "i80e"),
      peer("fe80::1%en0", "i80e"),
      peer("1.2.3.4", "i70000e"),
      peer("1.2.3.4", "2:80"),
      "i1e",
    ].join("");
    expect(await peersOf(`d5:peersl${list}ee`)).toEqual(["1.2.3.4:80", "[::1]:5"]);
  });

  it("takes at most 200 peers", async () => {
    const peers = Buffer.alloc(201 * 6, 1);
    expect(
      await peersOf(Buffer.concat([Buffer.from("d5:peers1206:"), peers, Buffer.from("e")])),
    ).toHaveLength(200);
  });

  it.each([
    ["d8:intervali1ee", 60_000],
    ["d8:intervali-5ee", 60_000],
    ["de", 60_000],
    ["d8:intervali1800ee", 1_800_000],
    [`d8:intervali${10 ** 12}ee`, 3_600_000],
  ])("clamps the interval of %s", async (body, expected) => {
    expect((await announce((await tracker(body)).url)).intervalMs).toBe(expected);
  });

  it("follows no redirect", async () => {
    const target = await tracker("de");
    const { url } = await tracker((_req, res) =>
      res.writeHead(302, { location: target.url }).end(),
    );
    await expect(announce(url)).rejects.toThrow("302");
    expect(target.seen).toEqual([]);
  });

  it.each<[string, http.RequestListener | string]>([
    ["a server error", (_req, res) => res.writeHead(500).end("de")],
    ["a body over 64 KB", `d1:a65536:${"a".repeat(65536)}e`],
    [
      "a compressed body",
      (_req, res) => res.writeHead(200, { "content-encoding": "gzip" }).end("de"),
    ],
    ["a refusal", "d14:failure reason4:nopee"],
    ["a negative length", "l-3:"],
    ["no dictionary", "le"],
    ["an empty body", ""],
    [
      "a connection that breaks off",
      (_req, res) => {
        res.writeHead(200, { "content-length": "100" });
        res.write("de", () => res.destroy());
      },
    ],
  ])("rejects %s", async (_name, answer) => {
    await expect(announce((await tracker(answer)).url)).rejects.toThrow();
  });

  it("stops reading a body without end", async () => {
    let closed = false;
    const { url } = await tracker((_req, res) => {
      const timer = setInterval(() => res.write(Buffer.alloc(16_384)), 1);
      res.on("close", () => {
        clearInterval(timer);
        closed = true;
      });
    });
    await expect(announce(url)).rejects.toThrow("large");
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("the time limit covers a body that trickles in", async () => {
    const { url } = await tracker((_req, res) => {
      const timer = setInterval(() => res.write("d"), 10);
      res.on("close", () => clearInterval(timer));
    });
    const start = performance.now();
    await expect(announce(url, { timeoutMs: 150 })).rejects.toMatchObject({ name: "TimeoutError" });
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("an abort ends it", async () => {
    const abort = new AbortController();
    const { url } = await tracker(() => abort.abort(new Error("stop")));
    await expect(announce(url, { signal: abort.signal })).rejects.toThrow("stop");
    await expect(announce(url, { signal: abort.signal })).rejects.toThrow("stop");
  });

  it.each(["127.0.0.1", "[::1]", "localhost", "localhost.", "[::ffff:127.0.0.1]"])(
    "never asks %s",
    async (host) => {
      const { seen, port } = await tracker("de");
      await expect(
        announce(`http://${host}:${port}/announce`, { isBlocked: undefined }),
      ).rejects.toThrow("blocked");
      expect(seen).toEqual([]);
    },
  );

  it("never asks a name that resolves to a private address", async () => {
    const { seen, port } = await tracker("de");
    const lookup: DnsLookup = (_host, _o, cb) => cb(null, [{ address: "127.0.0.1", family: 4 }]);
    await expect(
      announce(`http://t.example:${port}/announce`, { isBlocked: undefined, lookup }),
    ).rejects.toMatchObject({ code: "EBLOCKED" });
    expect(seen).toEqual([]);
  });

  it("checks the address again on every announce", async () => {
    const { seen, port } = await tracker("de");
    const first = new AbortController();
    const asked: string[] = [];
    const lookup: DnsLookup = (host, _o, cb) => {
      asked.push(host);
      const address = asked.length > 1 ? "127.0.0.1" : "93.184.216.34";
      setImmediate(() => {
        first.abort(new Error("stop")); // before the socket has an address: nothing is sent
        cb(null, [{ address, family: 4 }]);
      });
    };
    const url = `http://t.example:${port}/announce`;
    const o = { isBlocked: undefined, lookup };
    await expect(announce(url, { ...o, signal: first.signal })).rejects.toThrow("stop");
    await expect(announce(url, o)).rejects.toMatchObject({ code: "EBLOCKED" });
    expect(asked).toEqual(["t.example", "t.example"]);
    expect(seen).toEqual([]);
  });
});

describe("announceLoop", () => {
  const ok = (peers: string[] = [], intervalMs = 60_000) => ({ peers, intervalMs });
  const fail = new Error("down");

  /** Runs the loop over `answers` and stops it in the wait after the last one. */
  async function run(answers: (AnnounceResult | Error)[]) {
    const closing = new AbortController();
    const started: boolean[] = [];
    const waits: number[] = [];
    const peers: string[] = [];
    await announceLoop({
      closing: closing.signal,
      announce: async (first) => {
        const answer = answers[started.push(first) - 1];
        if (!answer || answer instanceof Error) throw answer ?? fail;
        return answer;
      },
      onPeers: (found) => peers.push(...found),
      sleep: async (ms) => {
        if (waits.push(ms) === answers.length) closing.abort();
      },
    });
    return { started, waits, peers };
  }

  it("says started until an announce succeeds", async () => {
    const { started } = await run([fail, fail, ok(), ok()]);
    expect(started).toEqual([true, true, true, false]);
  });

  it("backs off from 60 s, doubling, capped at an hour", async () => {
    const { waits } = await run(Array.from({ length: 8 }, () => fail));
    expect(waits).toEqual([
      60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000, 3_600_000, 3_600_000,
    ]);
  });

  it("waits the tracker's interval after a success and resets the backoff", async () => {
    const { waits } = await run([fail, ok([], 900_000), fail]);
    expect(waits).toEqual([60_000, 900_000, 60_000]);
  });

  it("hands over the peers of each success", async () => {
    const { peers } = await run([ok(["1.2.3.4:5"]), fail, ok(["5.6.7.8:9"])]);
    expect(peers).toEqual(["1.2.3.4:5", "5.6.7.8:9"]);
  });

  it("stops when closing aborts, also in the middle of a wait", async () => {
    const closing = new AbortController();
    const announce = vi.fn(async () => ok());
    // The real sleep: it has to end with the abort, not after the minute.
    const loop = announceLoop({ closing: closing.signal, announce, onPeers: () => undefined });
    await vi.waitFor(() => expect(announce).toHaveBeenCalled());
    closing.abort();
    await loop;
    expect(announce).toHaveBeenCalledTimes(1);
  });
});
