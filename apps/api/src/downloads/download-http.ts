import type { IncomingHttpHeaders } from "node:http";
import * as https from "node:https";
import type { Readable } from "node:stream";
import {
  type DnsLookup,
  guardedLookup,
  isBlockedAddressError,
  isBlockedHost,
  systemLookup,
} from "../shared/net/ssrf-guard";
import { DownloadError } from "./download-error";

/** A connection silent for this long is dead. */
const IDLE_TIMEOUT_MS = 60_000;
const API_TIMEOUT_MS = 20_000;
const API_MAX_BYTES = 2 * 1024 * 1024;
const USER_AGENT = "Mozilla/5.0 (compatible; download-manager)";

export interface TransportRequest {
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}
export interface TransportResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Readable;
}
/** Opens one connection, never follows a redirect. Runs only after {@link DownloadHttp}'s URL checks. */
export type DownloadTransport = (url: URL, req: TransportRequest) => Promise<TransportResponse>;

/**
 * DI token of the transport. There is deliberately no env var or setting that swaps it: tests
 * override the provider, and the URL checks in {@link DownloadHttp} run before it either way.
 */
export const DOWNLOAD_TRANSPORT = Symbol("DOWNLOAD_TRANSPORT");

/** `node:https` rather than `fetch`: only here can the socket's DNS lookup be guarded. */
export const httpsTransport =
  (lookup: DnsLookup = systemLookup): DownloadTransport =>
  (url, { method, headers, body, signal }) =>
    new Promise((resolve, reject) => {
      const req = https.request(
        url,
        {
          method,
          headers,
          signal,
          lookup: guardedLookup(lookup),
          // No pooling: a hoster counts an open connection as a running download.
          agent: false,
          timeout: IDLE_TIMEOUT_MS,
        },
        (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res }),
      );
      req.on("timeout", () => req.destroy(new Error("connection timed out")));
      req.on("error", reject);
      req.end(body);
    });

export interface DownloadRequest {
  /** Anchored patterns of the host names this request may go to. */
  hosts: readonly RegExp[];
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/** A small text reply; redirects are reported, not followed. */
export interface PageResponse {
  status: number;
  /** Absolute address of a redirect. */
  location: string | null;
  setCookie: string[];
  text: string;
}

/** The only way downloads reach the network: HTTPS, allow-listed hosts, guarded addresses. */
export class DownloadHttp {
  constructor(private readonly transport: DownloadTransport) {}

  async get(url: string, req: DownloadRequest): Promise<TransportResponse> {
    return this.send(url, "GET", req);
  }

  /** POST a form and read the (small, text) reply. Anything but a 200 is an error. */
  async postForm(url: string, form: Record<string, string>, req: DownloadRequest): Promise<string> {
    const { status, text } = await this.page(url, req, form);
    if (status !== 200)
      throw new DownloadError("provider-error", `provider answered HTTP ${status}`, true);
    return text;
  }

  /** GET a page, or POST `form` to it, and read the reply whatever its status. */
  async page(
    url: string,
    req: DownloadRequest,
    form?: Record<string, string>,
  ): Promise<PageResponse> {
    const timeout = AbortSignal.timeout(API_TIMEOUT_MS);
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
    const res = form
      ? await this.send(
          url,
          "POST",
          {
            ...req,
            signal,
            headers: {
              ...req.headers,
              "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
            },
          },
          new URLSearchParams(form).toString(),
        )
      : await this.send(url, "GET", { ...req, signal });
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of res.body as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > API_MAX_BYTES)
          throw new DownloadError("provider-error", "provider reply is too large", false);
        chunks.push(chunk);
      }
    } catch (error) {
      throw toNetworkError(error);
    }
    const { location } = res.headers;
    return {
      status: res.status,
      location: location && URL.canParse(location, url) ? new URL(location, url).href : null,
      setCookie: res.headers["set-cookie"] ?? [],
      text: Buffer.concat(chunks).toString("utf8"),
    };
  }

  private async send(
    rawUrl: string,
    method: "GET" | "POST",
    { hosts, headers, signal }: DownloadRequest,
    body?: string,
  ): Promise<TransportResponse> {
    const url = assertAllowedUrl(rawUrl, hosts);
    try {
      const res = await this.transport(url, {
        method,
        headers: {
          accept: "*/*",
          "user-agent": USER_AGENT,
          ...headers,
          ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }),
        },
        signal: signal ?? new AbortController().signal,
        ...(body === undefined ? {} : { body }),
      });
      // An abort before anyone reads the body must not surface as an unhandled stream error.
      res.body.on("error", () => undefined);
      return res;
    } catch (error) {
      throw toNetworkError(error);
    }
  }
}

/** Throws unless `rawUrl` is plain HTTPS (default port, no credentials) to an allowed host. */
export function assertAllowedUrl(rawUrl: string, hosts: readonly RegExp[]): URL {
  const refuse = (why: string) => new DownloadError("host-not-allowed", why, false);
  if (!URL.canParse(rawUrl)) throw refuse("the provider returned an invalid address");
  const url = new URL(rawUrl);
  if (url.protocol !== "https:") throw refuse("only HTTPS addresses are allowed");
  if (url.username || url.password || url.port) throw refuse("unexpected port or credentials");
  if (isBlockedHost(url.hostname) || !hosts.some((h) => h.test(url.hostname)))
    throw refuse("the host is not on the provider's allow-list");
  return url;
}

export function toNetworkError(error: unknown): DownloadError {
  if (error instanceof DownloadError) return error;
  if (isBlockedAddressError(error))
    return new DownloadError("host-not-allowed", "the host resolves to a blocked address", false);
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  const detail =
    typeof code === "string"
      ? code
      : typeof message === "string"
        ? message
            .replace(/https?:\/\/\S+/g, "<url>")
            .trim()
            .slice(0, 120)
        : "";
  return new DownloadError("network", `connection failed${detail ? ` (${detail})` : ""}`, true);
}
