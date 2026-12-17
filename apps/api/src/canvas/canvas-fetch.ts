import * as https from "node:https";
import {
  type DnsLookup,
  guardedLookup,
  isBlockedAddressError,
  isBlockedHost,
  systemLookup,
} from "../shared/net/ssrf-guard";

export type CanvasFetchErrorCode = "not-allowed" | "needs-grant" | "blocked" | "bad-gateway";

/** A refused or failed proxy fetch; the first three map to 403, `bad-gateway` to 502. */
export class CanvasFetchError extends Error {
  constructor(
    readonly code: CanvasFetchErrorCode,
    readonly origin: string,
    message: string,
  ) {
    super(message);
  }
}

export type CanvasLookup = DnsLookup;

export interface HopResult {
  status: number;
  location?: string;
  contentType: string;
  body: string;
}
/** One HTTP GET without redirects; injectable so tests need no TLS server. */
export type CanvasHop = (
  url: URL,
  ctx: { lookup: CanvasLookup; signal: AbortSignal; maxBytes: number },
) => Promise<HopResult>;

export interface CanvasFetchOptions {
  /** Origins of the CURRENT code version's manifest `net`. */
  allowedOrigins: string[];
  /** Origins the operator granted to this canvas. */
  granted: string[];
  lookup?: CanvasLookup;
  hop?: CanvasHop;
  timeoutMs?: number;
  maxBytes?: number;
}

const TEXT_TYPE =
  /^(text\/|application\/(json|xml|javascript|x-javascript|ecmascript)\b|[^;]*\+(json|xml)\b)/i;

const defaultHop: CanvasHop = (url, { lookup, signal, maxBytes }) =>
  new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: "GET",
        headers: { accept: "*/*", "user-agent": "ZibbyOS-canvas" },
        lookup: guardedLookup(lookup),
        signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const header = (n: string) => {
          const v = res.headers[n];
          return (Array.isArray(v) ? v[0] : v) ?? "";
        };
        if (status >= 300 && status < 400 && header("location")) {
          res.destroy();
          return resolve({ status, location: header("location"), contentType: "", body: "" });
        }
        const contentType = header("content-type");
        if (!TEXT_TYPE.test(contentType)) {
          res.destroy();
          return reject(
            new CanvasFetchError("bad-gateway", url.origin, "unsupported content type"),
          );
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            res.destroy();
            reject(new CanvasFetchError("bad-gateway", url.origin, "response too large"));
          } else chunks.push(c);
        });
        res.on("end", () =>
          resolve({ status, contentType, body: Buffer.concat(chunks).toString("utf8") }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });

/** Fetch `rawUrl` as text for a canvas: allow-list, grant, SSRF guards, redirect re-checks. */
export async function canvasFetch(
  rawUrl: string,
  opts: CanvasFetchOptions,
): Promise<{ status: number; contentType: string; body: string }> {
  const lookup = opts.lookup ?? systemLookup;
  const hop = opts.hop ?? defaultHop;
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), opts.timeoutMs ?? 10_000);
  try {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new CanvasFetchError("not-allowed", "", "invalid url");
    }
    for (let hops = 0; ; hops++) {
      if (url.protocol !== "https:")
        throw new CanvasFetchError("not-allowed", url.origin, "https only");
      if (!opts.allowedOrigins.includes(url.origin))
        throw new CanvasFetchError("not-allowed", url.origin, "origin not in manifest net");
      if (!opts.granted.includes(url.origin))
        throw new CanvasFetchError("needs-grant", url.origin, "origin not granted");
      if (isBlockedHost(url.hostname))
        throw new CanvasFetchError("blocked", url.origin, "host is blocked");

      let res: HopResult;
      try {
        res = await hop(url, { lookup, signal: ac.signal, maxBytes });
      } catch (e) {
        if (e instanceof CanvasFetchError) throw e;
        if (isBlockedAddressError(e))
          throw new CanvasFetchError("blocked", url.origin, "address is blocked");
        throw new CanvasFetchError(
          "bad-gateway",
          url.origin,
          ac.signal.aborted ? "timeout" : `fetch failed: ${(e as Error).message}`,
        );
      }
      if (res.status >= 300 && res.status < 400 && res.location) {
        if (hops >= 3) throw new CanvasFetchError("bad-gateway", url.origin, "too many redirects");
        try {
          url = new URL(res.location, url);
        } catch {
          throw new CanvasFetchError("bad-gateway", url.origin, "bad redirect location");
        }
        continue;
      }
      if (!TEXT_TYPE.test(res.contentType))
        throw new CanvasFetchError("bad-gateway", url.origin, "unsupported content type");
      return { status: res.status, contentType: res.contentType, body: res.body };
    }
  } finally {
    clearTimeout(timer);
  }
}
