/** What ZIBBY reads from a magnet link. No Node APIs here: the web bundles this file. */
export interface MagnetLink {
  /** BitTorrent v1 info hash: 40 lowercase hex characters. */
  infoHash: string;
  /** `dn`: remote, untrusted and unverified text. */
  name: string | null;
  /** `tr` values as written: unfiltered, the caller decides which are safe to contact. */
  trackers: string[];
}

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** 32 base32 characters are the same 160 bits as 40 hex ones. */
function base32ToHex(hash: string): string {
  let bits = 0;
  let count = 0;
  let hex = "";
  for (const char of hash) {
    bits = ((bits << 5) | BASE32.indexOf(char)) & 0xfff;
    count += 5;
    while (count >= 4) {
      count -= 4;
      hex += ((bits >> count) & 0xf).toString(16);
    }
  }
  return hex;
}

/**
 * `null` = not a magnet with a v1 (`btih`) hash. Web seeds and peer addresses (`ws`, `as`, `xs`,
 * `x.pe`) are deliberately not read.
 */
export function parseMagnet(raw: string): MagnetLink | null {
  const query = /^magnet:\?(.*)$/i.exec(raw.trim())?.[1];
  if (query === undefined) return null;
  let infoHash: string | null = null;
  let name: string | null = null;
  const trackers: string[] = [];
  // `&amp;`: a link copied from HTML source.
  for (const [key, value] of new URLSearchParams(query.replaceAll("&amp;", "&"))) {
    const param = key.toLowerCase();
    if (/^xt(\.\d+)?$/.test(param)) {
      const hash = /^urn:btih:([0-9a-f]{40}|[a-z2-7]{32})$/i.exec(value)?.[1]?.toLowerCase();
      if (hash) infoHash ??= hash.length === 40 ? hash : base32ToHex(hash);
    } else if (param === "dn") {
      name ??= value.trim() || null;
    } else if (/^tr(\.\d+)?$/.test(param) && value) {
      trackers.push(value);
    }
  }
  return infoHash ? { infoHash, name, trackers } : null;
}

/** How many trackers of one link ZIBBY looks at; the rest are never contacted. */
export const MAX_TRACKERS = 20;

/** A `udp`, `http` or `https` tracker as a URL, or `null`. */
function readTracker(raw: string): { url: URL; scheme: string } | null {
  const text = raw.trim();
  const scheme = /^(udp|https?):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (!scheme) return null;
  // The engine reads `udp:` as `http:` too, so `\` ends the host here as well.
  const readAs = text.replace(/^udp:/i, "http:");
  return URL.canParse(readAs) ? { url: new URL(readAs), scheme } : null;
}

/** Every readable tracker once, in the link's order. */
function uniqueTrackers(trackers: readonly string[]) {
  const found = new Map<string, { raw: string; url: URL; scheme: string }>();
  for (const raw of trackers) {
    const tracker = readTracker(raw);
    if (!tracker) continue;
    const key = `${tracker.scheme}${tracker.url.href.slice(tracker.url.protocol.length - 1)}`;
    if (!found.has(key)) found.set(key, { raw, ...tracker });
  }
  return [...found.values()];
}

/**
 * The trackers ZIBBY may contact: the first {@link MAX_TRACKERS} readable, unique ones. What the
 * approval names and what the engine filters both start here.
 */
export function trackerCandidates(trackers: readonly string[]): string[] {
  return uniqueTrackers(trackers)
    .slice(0, MAX_TRACKERS)
    .map((tracker) => tracker.raw);
}

/**
 * `host:port` of each tracker ZIBBY may contact, unique (blocked ones included), and the count of
 * the other hosts of the link, which are never contacted. Remote text: render as text only.
 */
export function trackerHosts(trackers: readonly string[]): { hosts: string[]; ignored: number } {
  const all = uniqueTrackers(trackers);
  const hostOf = ({ url, scheme }: (typeof all)[number]) =>
    `${url.hostname}:${url.port || (scheme === "https" ? 443 : 80)}`;
  const hosts = new Set(all.slice(0, MAX_TRACKERS).map(hostOf));
  return { hosts: [...hosts], ignored: new Set(all.map(hostOf)).size - hosts.size };
}

/** The part of the hash the operator is shown. */
export const shortHash = (infoHash: string): string => infoHash.slice(0, 8);
