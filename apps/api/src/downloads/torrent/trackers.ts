import { isIP } from "node:net";
import { MAX_TRACKERS, trackerCandidates } from "@zibby/contracts";
import {
  type DnsLookup,
  isBlockedHost,
  isBlockedIp,
  systemLookup,
} from "../../shared/net/ssrf-guard";

export { MAX_TRACKERS };
const LOOKUP_TIMEOUT_MS = 5_000;

/**
 * The tracker as the engine will read it, or `null`; `host` is set for UDP only, whose name is still
 * to be resolved. No `ws`/`wss`: peers found through them carry no host and skip the engine's peer
 * block. `bittorrent-tracker` parses `udp:` as `http:` (so `\` ends the host and `0x7f.1` is an
 * address); the same parse is checked here and the normalised result is what the engine gets.
 */
function parseTracker(raw: string): { href: string; host: string | null } | null {
  const text = raw.trim();
  if (/^https?:\/\//i.test(text)) return parseHttpTracker(text);
  if (!/^udp:\/\//i.test(text)) return null;
  const readAs = text.replace(/^udp:/i, "http:");
  if (!URL.canParse(readAs)) return null;
  const url = new URL(readAs);
  // Sending to port 0 throws where nothing can catch it: the engine's process would die.
  if (url.port === "0" || isBlockedHost(url.hostname)) return null;
  return {
    href: url.href.replace(/^http:/, "udp:"),
    host: url.hostname.replace(/^\[|\]$/g, ""),
  };
}

/** `announceHttp` checks the address of a name when it connects. */
function parseHttpTracker(text: string): { href: string; host: null } | null {
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  const port = Number(url.port || 443);
  // No other low port: a link must not make the engine's process talk to a mail or SSH server.
  if (port !== 80 && port !== 443 && port < 1024) return null;
  if (url.username || url.password || isBlockedHost(url.hostname)) return null;
  url.hash = "";
  return { href: url.href, host: null };
}

/**
 * The IPv4 address to contact for `host`, or `null`: every address it has must be public. No answer
 * in time counts as none. IPv4 only, because the library sends UDP over nothing else.
 */
function publicIPv4(host: string, lookup: DnsLookup, timeoutMs: number): Promise<string | null> {
  // `isBlockedHost` already judged a literal.
  if (isIP(host)) return Promise.resolve(isIP(host) === 4 ? host : null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    const done = (address: string | null) => {
      clearTimeout(timer);
      resolve(address);
    };
    try {
      lookup(host, { all: true }, (error, found) => {
        const ok = !error && !found.some((a) => isBlockedIp(a.address));
        done((ok && found.find((a) => isIP(a.address) === 4)?.address) || null);
      });
    } catch {
      done(null);
    }
  });
}

/**
 * The trackers of an untrusted link the engine may contact. A UDP one comes back with the checked
 * address in place of its name: the engine would resolve the name again, and the second answer
 * could be a private address (DNS rebinding).
 */
export async function safeTrackers(
  raw: readonly string[],
  lookup: DnsLookup = systemLookup,
  timeoutMs: number = LOOKUP_TIMEOUT_MS,
): Promise<string[]> {
  const found = new Map<string, string | null>(); // href -> host to resolve
  // Capped before any lookup: one link must not start hundreds of them. The same list the approval
  // names, so no tracker is contacted that the operator did not see.
  for (const tracker of trackerCandidates(raw)) {
    const parsed = parseTracker(tracker);
    if (parsed) found.set(parsed.href, parsed.host);
  }
  const checked = await Promise.all(
    [...found].map(async ([href, host]) => {
      if (host === null) return href;
      const address = await publicIPv4(host, lookup, timeoutMs);
      if (address === null) return null;
      const url = new URL(href.replace(/^udp:/, "http:")); // a `udp:` URL takes no new host
      url.hostname = address;
      return url.href.replace(/^http:/, "udp:");
    }),
  );
  return [...new Set(checked.filter((href) => href !== null))]; // two names may share an address
}
