import type { DownloadHttp, TransportResponse } from "./download-http";
import type { ProviderFailure } from "./providers/provider";
import { capRemoteName, cutBytes } from "./remote-name";

const MAX_REDIRECTS = 5;
/** For the whole chain of redirects. */
const LOOKUP_TIMEOUT_MS = 20_000;
/** Leaves room for the quality marker within the 200 bytes a saved name may have. */
const MAX_TITLE_BYTES = 160;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Messages reach agents outside the untrusted-data envelope: never put remote text into one. */
const failed = (
  reason: ProviderFailure["reason"],
  message: string,
  retryable = false,
): ProviderFailure => ({ kind: "failed", reason, message, retryable });

export interface RemoteFile {
  kind: "remote";
  /** The address after the last redirect. */
  url: string;
  size: number;
  /** The server answered the Range request with a 206. */
  resumable: boolean;
  disposition: string | null;
}

/**
 * Find the file behind `url` without downloading it: one GET of its first byte, which also proves
 * whether the server can resume. Every redirect goes through {@link DownloadHttp}'s checks again
 * and throws its `DownloadError` when refused; no cookie is sent. Bodies are never read.
 */
export async function openRemoteFile(
  http: DownloadHttp,
  url: string,
  hosts: readonly RegExp[],
  signal?: AbortSignal,
): Promise<RemoteFile | ProviderFailure> {
  const timeout = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const either = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let current = url;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const res = await http.get(current, {
      hosts,
      headers: { range: "bytes=0-0", "accept-encoding": "identity" },
      signal: either,
    });
    res.body.destroy();
    const { location } = res.headers;
    if (!REDIRECTS.has(res.status) || location === undefined) return describe(res, current);
    if (!URL.canParse(location, current))
      return failed("bad-response", "the server redirected to an invalid address");
    current = new URL(location, current).href;
  }
  return failed("bad-response", "the server redirected too many times");
}

/** The file a final (not redirected) reply stands for. */
function describe(
  { status, headers }: TransportResponse,
  url: string,
): RemoteFile | ProviderFailure {
  const disposition = headers["content-disposition"] ?? null;
  const total = /^bytes (?:\d+-\d+|\*)\/(\d{1,15})$/i.exec(headers["content-range"] ?? "")?.[1];
  // The first byte of an empty file does not exist.
  if (status === 416 && total === "0")
    return { kind: "remote", url, size: 0, resumable: false, disposition };
  if (status === 404 || status === 410) return failed("not-found", "the file does not exist");
  if (status === 401 || status === 403) return failed("not-public", "the file is not public");
  if (status === 429 || status >= 500)
    return failed("provider-error", `the server answered HTTP ${status}`, true);
  if (status !== 200 && status !== 206)
    return failed("bad-response", `the server answered HTTP ${status}`);
  if (/^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(headers["content-type"] ?? ""))
    return failed("bad-response", "the server sent a web page instead of a file");
  const encoding = headers["content-encoding"];
  if (encoding !== undefined && encoding !== "identity")
    return failed("bad-response", "unexpected content encoding");
  // The length of a partial reply is that of the part.
  const size = status === 206 ? total : headers["content-length"];
  if (size === undefined || !/^\d{1,15}$/.test(size))
    return failed("bad-response", "the server did not announce a size");
  return { kind: "remote", url, size: Number(size), resumable: status === 206, disposition };
}

function decode(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/** Node hands header bytes over as latin1; a server that sent raw UTF-8 gets it back. */
function fromLatin1(text: string): string {
  if (/[^\x00-\xff]/.test(text)) return text;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(text, "latin1"));
  } catch {
    return text;
  }
}

/** The file name of a `Content-Disposition`: `filename*` first, then `filename`; null when there is none. */
export function dispositionName(header: string | null): string | null {
  if (header === null) return null;
  const encoded = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;\s]+)/i.exec(header)?.[1];
  const plain = /(?:^|;)\s*filename\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;"]+))/i.exec(header);
  const raw = plain?.[1]?.replace(/\\(.)/g, "$1") ?? plain?.[2];
  const name = (encoded && decode(encoded)) || (raw && fromLatin1(raw).trim());
  return name ? capRemoteName(name) : null;
}

/** The last path segment of an address, decoded; its host when the path is empty. */
export function urlFileName(url: string): string {
  const { pathname, hostname } = new URL(url);
  const last = pathname.split("/").filter(Boolean).at(-1);
  return capRemoteName(last === undefined ? hostname : (decode(last) ?? last));
}

/** The name of a re-encoded stream of a video: `("a.avi", 1080)` -> `a [1080p].mp4`. */
export function streamName(title: string, height: number): string {
  const base = title.replace(/\.(?:avi|mkv|mp4|m4v|mov|wmv|webm|mpg|mpeg|ts|flv)$/i, "");
  // Cut here, not by the sanitiser later: it shortens from the end and would take the marker.
  return `${cutBytes(base, MAX_TITLE_BYTES).trimEnd()} [${height}p].mp4`;
}
