import { isIP } from "node:net";
import {
  type DnsLookup,
  isBlockedHost,
  isBlockedIp,
  systemLookup,
} from "../../shared/net/ssrf-guard";

/** How many trackers of one link are looked at; the rest are ignored. */
export const MAX_TRACKERS = 20;
const LOOKUP_TIMEOUT_MS = 5_000;

/**
 * The tracker as the engine will read it, or `null`. UDP only: the engine's HTTP tracker follows
 * redirects, so a public one could send the API host to localhost or the LAN, and peers found
 * through `ws`/`wss` carry no host and skip the engine's peer block. `bittorrent-tracker` parses
 * `udp:` as `http:` (so `\` ends the host and `0x7f.1` is an address); the same parse is checked
 * here and the normalised result is what the engine gets.
 */
function parseTracker(raw: string): { href: string; host: string } | null {
  const text = raw.trim();
  if (!/^udp:\/\//i.test(text)) return null;
  const readAs = text.replace(/^udp:/i, "http:");
  if (!URL.canParse(readAs)) return null;
  const url = new URL(readAs);
  // Sending to port 0 throws where nothing can catch it: the API would die.
  if (url.port === "0" || isBlockedHost(url.hostname)) return null;
  return {
    href: url.href.replace(/^http:/, "udp:"),
    host: url.hostname.replace(/^\[|\]$/g, ""),
  };
}

/** Whether every address of `host` is public. No answer in time counts as no. */
function isPublicName(host: string, lookup: DnsLookup, timeoutMs: number): Promise<boolean> {
  if (isIP(host)) return Promise.resolve(true); // `isBlockedHost` already judged the literal
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      resolve(ok);
    };
    try {
      lookup(host, { all: true }, (error, found) =>
        done(!error && found.length > 0 && !found.some((a) => isBlockedIp(a.address))),
      );
    } catch {
      done(false);
    }
  });
}

/**
 * The trackers of an untrusted link the engine may contact. A check at accept time: the engine
 * resolves the names again itself.
 */
export async function safeTrackers(
  raw: readonly string[],
  lookup: DnsLookup = systemLookup,
  timeoutMs: number = LOOKUP_TIMEOUT_MS,
): Promise<string[]> {
  const found = new Map<string, string>(); // href -> host
  for (const tracker of raw) {
    // Capped before any lookup: one link must not start hundreds of them.
    if (found.size === MAX_TRACKERS) break;
    const parsed = parseTracker(tracker);
    if (parsed) found.set(parsed.href, parsed.host);
  }
  const checked = await Promise.all(
    [...found].map(async ([href, host]) =>
      (await isPublicName(host, lookup, timeoutMs)) ? href : null,
    ),
  );
  return checked.filter((href) => href !== null);
}
