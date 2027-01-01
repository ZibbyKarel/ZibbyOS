import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { type DnsLookup, guardedLookup, isBlockedHost } from "../../shared/net/ssrf-guard";
import { decodeBencode } from "./bencode";

const TIMEOUT_MS = 15_000;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_PEERS = 200;
const LIMITS = { maxItems: 10_000, maxDepth: 8 };
export const MIN_ANNOUNCE_MS = 60_000;
export const MAX_ANNOUNCE_MS = 60 * 60_000;

/** The wait a tracker asks for, within what is allowed. */
export const clampAnnounce = (ms: number): number =>
  Math.min(Math.max(ms, MIN_ANNOUNCE_MS), MAX_ANNOUNCE_MS);

export interface AnnounceRequest {
  infoHash: string; // hex
  peerId: string; // hex
  port: number;
  left: number;
  /** The first announce of this download. */
  started: boolean;
}

export interface AnnounceResult {
  /** "1.2.3.4:5" or "[::1]:5"; private addresses are not filtered here. */
  peers: string[];
  intervalMs: number;
}

export interface HttpTrackerOptions {
  isBlocked?: (host: string) => boolean;
  lookup?: DnsLookup;
  /** For the whole exchange, body included. */
  timeoutMs?: number;
  signal: AbortSignal;
}

/** Raw bytes; `URLSearchParams` would write them as UTF-8. */
const percentEncode = (hex: string) =>
  [...Buffer.from(hex, "hex")].map((b) => `%${b.toString(16).padStart(2, "0")}`).join("");

function peerAt(ip: string, port: unknown): string | null {
  if (typeof port !== "number" || port < 1 || port > 65_535) return null;
  const family = isIP(ip);
  if (family === 4) return `${ip}:${port}`;
  const url = `http://[${ip}]`; // one spelling, and no zone
  return family === 6 && URL.canParse(url) ? `${new URL(url).hostname}:${port}` : null;
}

function* compactPeers(bytes: Buffer, ipBytes: 4 | 16): Generator<string | null> {
  for (let at = 0; at + ipBytes + 2 <= bytes.length; at += ipBytes + 2) {
    const ip = bytes.subarray(at, at + ipBytes);
    const text = ipBytes === 4 ? ip.join(".") : (ip.toString("hex").match(/.{4}/g) ?? []).join(":");
    yield peerAt(text, bytes.readUInt16BE(at + ipBytes));
  }
}

function readAnswer(body: Buffer): AnnounceResult {
  const answer = decodeBencode(body, LIMITS);
  if (!(answer instanceof Map)) throw new Error("the tracker's answer is no dictionary");
  if (answer.has("failure reason")) throw new Error("the tracker refused");
  const peers: string[] = [];
  const add = (found: Iterable<string | null>) => {
    for (const peer of found) {
      if (peers.length === MAX_PEERS) return;
      if (peer !== null) peers.push(peer);
    }
  };
  const list = answer.get("peers");
  if (Buffer.isBuffer(list)) add(compactPeers(list, 4));
  else if (Array.isArray(list))
    add(
      list.map((peer) => {
        const ip = peer instanceof Map ? peer.get("ip") : undefined;
        return peer instanceof Map && Buffer.isBuffer(ip)
          ? peerAt(ip.toString("latin1"), peer.get("port"))
          : null;
      }),
    );
  const v6 = answer.get("peers6");
  if (Buffer.isBuffer(v6)) add(compactPeers(v6, 16));
  const interval = answer.get("interval");
  return {
    peers,
    intervalMs: clampAnnounce(typeof interval === "number" ? interval * 1000 : 0),
  };
}

/**
 * Asks an untrusted `http(s)` tracker for peers. The library's own client follows redirects, reads
 * a body of any size and hangs on hostile bencode, so it never gets such a tracker. Runs in the
 * engine's process. Rejects on anything but a plain 200 with a small, well-formed answer.
 */
export function announceHttp(
  tracker: string,
  r: AnnounceRequest,
  { isBlocked = isBlockedHost, lookup, timeoutMs = TIMEOUT_MS, signal }: HttpTrackerOptions,
): Promise<AnnounceResult> {
  return new Promise((resolve, reject) => {
    const url = new URL(tracker);
    // Node skips `lookup` for an IP literal.
    if (isBlocked(url.hostname)) throw new Error("blocked tracker host");
    const stop = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    stop.throwIfAborted();
    const query =
      `info_hash=${percentEncode(r.infoHash)}&peer_id=${percentEncode(r.peerId)}&port=${r.port}` +
      `&uploaded=0&downloaded=0&left=${r.left}&compact=1&numwant=50` +
      (r.started ? "&event=started" : "");
    const { get } = url.protocol === "https:" ? https : http;
    const request = get(
      url,
      {
        path: `${url.pathname}${url.search ? `${url.search}&` : "?"}${query}`,
        agent: false,
        // Checks the very address the socket then connects to.
        lookup: guardedLookup(lookup),
        headers: { "accept-encoding": "identity" },
      },
      (response) => {
        const encoding = response.headers["content-encoding"] ?? "identity";
        if (response.statusCode !== 200) return fail(new Error(`status ${response.statusCode}`));
        if (encoding !== "identity") return fail(new Error("compressed answer"));
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("error", fail);
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) return fail(new Error("answer too large"));
          chunks.push(chunk);
        });
        response.on("end", () => {
          stop.removeEventListener("abort", onAbort);
          try {
            resolve(readAnswer(Buffer.concat(chunks)));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    const fail = (error: unknown) => {
      stop.removeEventListener("abort", onAbort);
      reject(error);
      request.destroy();
    };
    const onAbort = () => fail(stop.reason);
    stop.addEventListener("abort", onAbort);
    if (stop.aborted) onAbort(); // while the request was being set up
    request.on("error", fail);
  });
}

export interface AnnounceLoopOptions {
  /** One announce; `started` is true until one succeeded. */
  announce(started: boolean, signal: AbortSignal): Promise<AnnounceResult>;
  onPeers(peers: readonly string[]): void;
  closing: AbortSignal;
  /** Resolves after `ms` or when `signal` aborts; never rejects. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const pause = (ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal }).catch(() => {});

/** Asks one tracker again and again, on its interval or with a growing backoff, until `closing`. */
export async function announceLoop(o: AnnounceLoopOptions): Promise<void> {
  const { closing } = o;
  let started = true;
  let retry = MIN_ANNOUNCE_MS;
  while (!closing.aborted) {
    let wait: number;
    try {
      const { peers, intervalMs } = await o.announce(started, closing);
      o.onPeers(peers);
      started = false;
      retry = MIN_ANNOUNCE_MS;
      wait = intervalMs;
    } catch {
      wait = retry;
      retry = Math.min(retry * 2, MAX_ANNOUNCE_MS);
    }
    await (o.sleep ?? pause)(wait, closing);
  }
}
