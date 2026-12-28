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

const MAX_TRACKER_HOSTS = 20;

/**
 * `host:port` of each tracker ZIBBY may contact, unique: the first 20 and the count of the others,
 * which must be shown too (blocked hosts fill the list but are not contacted). Remote text: render as
 * text only.
 */
export function trackerHosts(trackers: readonly string[]): { hosts: string[]; more: number } {
  const hosts = new Set<string>();
  for (const tracker of trackers) {
    const scheme = /^(udp|https?):\/\//i.exec(tracker.trim())?.[1]?.toLowerCase();
    if (!scheme) continue;
    // The engine reads `udp:` as `http:` too, so `\` ends the host here as well.
    const readAs = tracker.trim().replace(/^udp:/i, "http:");
    if (!URL.canParse(readAs)) continue;
    const url = new URL(readAs);
    hosts.add(`${url.hostname}:${url.port || (scheme === "https" ? 443 : 80)}`);
  }
  return {
    hosts: [...hosts].slice(0, MAX_TRACKER_HOSTS),
    more: Math.max(0, hosts.size - MAX_TRACKER_HOSTS),
  };
}

/** The part of the hash the operator is shown. */
export const shortHash = (infoHash: string): string => infoHash.slice(0, 8);
