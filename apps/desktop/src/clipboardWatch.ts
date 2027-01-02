import { createHash, randomBytes } from "node:crypto";
import { INSTANCE_HEADER } from "./instanceToken";

// Duplicate of CLIPBOARD_INGEST_HEADER in libs/contracts/src/downloads/download-collector.contract.ts
// (Electron main imports no workspace libs).
export const CLIPBOARD_HEADER = "x-zibby-clipboard-token";

/** Most links one clipboard text may add (the API's limit). */
export const MAX_LINKS_PER_PASTE = 50;
/** Longer links are not download links. Duplicate of `MAX_LINK_LENGTH` in libs/contracts (downloads). */
const MAX_LINK_LENGTH = 8192;
/** A clipboard text longer than this is not a list of links: it is not even looked at. */
const MAX_TEXT_LENGTH = 100_000;
const POLL_MS = 1_000;
const SETTINGS_TTL_MS = 10_000;
/** A text the API keeps refusing is dropped after this many tries. */
const MAX_SEND_FAILURES = 3;
const FETCH_TIMEOUT_MS = 5_000;
/** A full collector is asked again after this, doubling up to the cap, until the text changes or room appears. */
const FULL_RETRY_MS = 30_000;
const FULL_RETRY_MAX_MS = 10 * 60_000;

/**
 * A fresh secret for this launch and its SHA-256. The API is started with only the hash
 * (`ZIBBY_CLIPBOARD_INGEST_HASH`); the secret stays in this process, so nothing an agent can read has it.
 */
export function createClipboardSecret(): { secret: string; hash: string } {
  const secret = randomBytes(32).toString("hex");
  return { secret, hash: createHash("sha256").update(secret).digest("hex") };
}

/** Where a link may start (anywhere: after a label, `(`, `=`, `:`) and where it ends: whitespace, `<`, `>`, `"`, a backtick. */
const LINK_CANDIDATE = /(?:https:\/\/|magnet:\?)[^\s<>"`]+/gi;
const OPENERS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };

/**
 * What prose and markup put after a link: sentence punctuation, quotes, emphasis, and a closing bracket that
 * has no opener inside the link (a Markdown `[x](link)`, `(see link)`); a bracket pair inside the link, as in
 * `Film_(2020).mkv`, stays.
 */
function trimLink(candidate: string): string {
  // Per closing bracket: how many more of it than its opener are left. Counted once, so trimming stays linear.
  const surplus: Record<string, number> = {};
  let end = candidate.length;
  for (; end > 0; end--) {
    const last = candidate.charAt(end - 1);
    const opener = OPENERS[last];
    if (opener !== undefined) {
      const extra = (surplus[last] ??=
        candidate.split(last).length - candidate.split(opener).length);
      if (extra > 0) {
        surplus[last] = extra - 1;
        continue;
      }
    } else if (".,;:!?'*".includes(last)) continue;
    break;
  }
  return candidate.slice(0, end);
}

/**
 * Whether a `magnet:?` link carries a v1 (`btih`) hash. Duplicate of the check of `parseMagnet` in
 * libs/contracts/src/downloads/magnet.ts.
 */
function hasInfoHash(magnet: string): boolean {
  const params = new URLSearchParams(magnet.slice(magnet.indexOf("?") + 1));
  return [...params].some(
    ([key, value]) =>
      /^xt(\.\d+)?$/i.test(key) && /^urn:btih:([0-9a-f]{40}|[a-z2-7]{32})$/i.test(value),
  );
}

/** A magnet that is a whole quoted HTML attribute value. */
const QUOTED_MAGNET = /(["'])(magnet:\?[^"'<>\r\n]*)\1/gi;

/**
 * A magnet copied with raw spaces in its name would be cut at the first one and lose its trackers.
 * Repaired only where its end is certain, as prose after a magnet must not be sent: when it is the
 * whole text and a parameter follows the last space, or when it stands in a quoted HTML attribute.
 */
function encodeMagnetSpaces(text: string): string {
  const line = text.trim();
  if (isWholeMagnet(line)) return line.replaceAll(" ", "%20");
  return text.replace(QUOTED_MAGNET, (quoted, quote: string, link: string) =>
    link.length > MAX_LINK_LENGTH ? quoted : quote + link.replaceAll(" ", "%20") + quote,
  );
}

function isWholeMagnet(line: string): boolean {
  if (!/^magnet:\?/i.test(line) || line.length > MAX_LINK_LENGTH) return false;
  if (/[\r\n\t<>"`]/.test(line) || / (?:https?:|magnet:)/i.test(line)) return false;
  const last = line.slice(line.lastIndexOf(" ") + 1);
  return /&(?:tr|ws|xl|xs|as|kt|so|xt|dn|x\.pe)(?:\.\d+)?=/i.test(last);
}

/**
 * The https links in `text` whose host is one of `hosts` (the hosts of the supported download services),
 * and the magnet links with a v1 hash if `schemes` has `magnet`,
 * wherever they stand in the text (plain, Markdown, HTML, after a label), at most {@link MAX_LINKS_PER_PASTE}. Everything else in the text is
 * dropped here and goes nowhere; the API's providers still decide what is really a supported link.
 */
export function extractSupportedLinks(
  text: string,
  hosts: readonly string[],
  schemes: readonly string[] = [],
): string[] {
  if (text.length > MAX_TEXT_LENGTH || (hosts.length === 0 && schemes.length === 0)) return [];
  const allowed = new Set(hosts.map((h) => h.toLowerCase()));
  const links = new Set<string>();
  for (const match of encodeMagnetSpaces(text).matchAll(LINK_CANDIDATE)) {
    // Trimming is linear per character: never start on a candidate that cannot be a link anyway.
    if (match[0].length > MAX_LINK_LENGTH + 64) continue;
    const token = trimLink(match[0]);
    if (/^magnet:/i.test(token)) {
      // `&amp;`: a link copied from HTML source.
      const magnet = token.replaceAll("&amp;", "&");
      if (!schemes.includes("magnet") || magnet.length > MAX_LINK_LENGTH || !hasInfoHash(magnet))
        continue;
      links.add(magnet);
    } else {
      if (token.length > MAX_LINK_LENGTH || !/^https:\/\//i.test(token)) continue;
      let url: URL;
      try {
        url = new URL(token);
      } catch {
        continue;
      }
      if (url.protocol !== "https:" || url.username || url.password) continue;
      if (!allowed.has(url.hostname.toLowerCase())) continue;
      // Percent-encoding lengthens a link, and the API refuses the whole paste for one that is too long.
      if (url.href.length > MAX_LINK_LENGTH) continue;
      links.add(url.href);
    }
    if (links.size >= MAX_LINKS_PER_PASTE) break;
  }
  return [...links];
}

/** What the API did with the links: `full` of them were refused because the collector has no room. */
export interface SendResult {
  full: number;
}

export interface WatchSettings {
  enabled: boolean;
  /** Hosts of the supported download services; empty while the watch is off. */
  hosts: readonly string[];
  /** Link schemes other than https that a provider takes (`magnet`). */
  schemes?: readonly string[];
}

export interface ClipboardWatchDeps {
  /** Electron's `clipboard.readText` (a Promise since Electron 44; main.ts wraps it). */
  readText: () => Promise<string>;
  settings: () => Promise<WatchSettings>;
  /** Hand supported links to the API; rejects when it did not take them. */
  send: (urls: string[]) => Promise<SendResult | void>;
  now?: () => number;
  settingsTtlMs?: number;
}

export interface ClipboardWatcher {
  /** One look at the clipboard. Polls never overlap: a poll during another one does nothing. */
  poll(): Promise<void>;
  /** Forget the cached setting: the next poll asks the API again (the setting may just have changed). */
  refreshSettings(): void;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * Watches the clipboard for links of supported services. The clipboard is read only while the setting is on;
 * what was on it when the watch came on is not collected; the previous text is kept only as a hash, and text
 * with no supported link is dropped on the spot: nothing but the links themselves is ever sent.
 */
export function createClipboardWatcher(deps: ClipboardWatchDeps): ClipboardWatcher {
  const now = deps.now ?? Date.now;
  const ttl = deps.settingsTtlMs ?? SETTINGS_TTL_MS;
  let settings: WatchSettings = { enabled: false, hosts: [] };
  let fetchedAt = Number.NEGATIVE_INFINITY;
  let primed = false;
  let lastHash = "";
  let failures = 0;
  let failHash = "";
  let busy = false;
  /** While the collector is full: when to try the same text again, and the pause after that. */
  let fullHash = "";
  let fullUntil = 0;
  let fullPause = FULL_RETRY_MS;

  async function refresh(): Promise<void> {
    if (now() - fetchedAt < ttl) return;
    try {
      settings = await deps.settings();
      fetchedAt = now();
    } catch {
      // Keep the last known setting and ask again at the next poll.
    }
  }

  async function look(): Promise<void> {
    await refresh();
    if (!settings.enabled) {
      primed = false;
      return;
    }
    const text = await deps.readText();
    const hash = text.length > MAX_TEXT_LENGTH ? "oversize" : digest(text);
    if (!primed) {
      primed = true;
      lastHash = hash;
      return;
    }
    if (hash === lastHash) return;
    if (hash === fullHash && now() < fullUntil) return;
    // The tries a text gets are its own.
    if (hash !== failHash) {
      failHash = hash;
      failures = 0;
    }
    const urls = extractSupportedLinks(text, settings.hosts, settings.schemes);
    if (urls.length > 0) {
      try {
        const result = await deps.send(urls);
        if (result && result.full > 0) {
          // No room: the text is not handled. Ask again later, not every second.
          fullPause =
            hash === fullHash ? Math.min(fullPause * 2, FULL_RETRY_MAX_MS) : FULL_RETRY_MS;
          fullHash = hash;
          fullUntil = now() + fullPause;
          return;
        }
      } catch {
        if (++failures < MAX_SEND_FAILURES) return;
      }
    }
    failures = 0;
    fullHash = "";
    lastHash = hash;
  }

  return {
    refreshSettings() {
      fetchedAt = Number.NEGATIVE_INFINITY;
    },
    async poll() {
      if (busy) return;
      busy = true;
      try {
        await look();
      } catch {
        // The clipboard could not be read (another app holds it, a format error): try again next poll. The
        // error is dropped unlogged, since its message may quote what was on the clipboard.
      } finally {
        busy = false;
      }
    },
  };
}

async function getJson(url: string, instanceToken: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { [INSTANCE_HEADER]: instanceToken },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

/**
 * Whether the operator turned the watch on (`GET /api/system/config`) and, if so, the hosts of the supported
 * services and their link schemes (`GET /api/downloads/providers`): the desktop forwards no other link.
 */
export async function fetchWatchSettings(
  apiBaseUrl: string,
  instanceToken: string,
): Promise<WatchSettings> {
  const config = (await getJson(`${apiBaseUrl}/api/system/config`, instanceToken)) as {
    downloadClipboardWatch?: unknown;
  } | null;
  if (config?.downloadClipboardWatch !== true) return { enabled: false, hosts: [] };
  const providers = await getJson(`${apiBaseUrl}/api/downloads/providers`, instanceToken);
  const listed = (field: "linkHosts" | "linkSchemes"): string[] => {
    if (!Array.isArray(providers)) return [];
    const values = providers.flatMap((p: Record<string, unknown> | null) => {
      const list = p?.[field];
      return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [];
    });
    return [...new Set(values)];
  };
  return { enabled: true, hosts: listed("linkHosts"), schemes: listed("linkSchemes") };
}

/** Hand supported links to the link collector, with the instance token and this launch's secret. */
export async function sendClipboardLinks(
  apiBaseUrl: string,
  instanceToken: string,
  secret: string,
  urls: string[],
): Promise<SendResult> {
  const res = await fetch(`${apiBaseUrl}/api/downloads/collector/clipboard`, {
    method: "POST",
    headers: {
      [INSTANCE_HEADER]: instanceToken,
      [CLIPBOARD_HEADER]: secret,
      "content-type": "application/json",
    },
    body: JSON.stringify({ urls }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`clipboard add refused: HTTP ${res.status}`);
  const body = (await res.json().catch(() => null)) as { full?: unknown } | null;
  return { full: typeof body?.full === "number" ? body.full : 0 };
}

/**
 * Makes the watch notice a change of the setting at once instead of after the cache's time to live: the
 * web saves it with `PUT /api/system/config` on this session, and that request completing refreshes the
 * watch. A change made any other way (another browser, the API directly) is seen after the time to live
 * (10 s), or at once when the app window gets focus (main.ts).
 */
export function refreshWatchOnConfigChange(
  ses: Pick<Electron.Session, "webRequest">,
  apiBaseUrl: string,
  watcher: Pick<ClipboardWatcher, "refreshSettings">,
): void {
  ses.webRequest.onCompleted({ urls: [`${apiBaseUrl}/api/system/config*`] }, (details) => {
    if (details.method === "PUT" && details.statusCode >= 200 && details.statusCode < 300)
      watcher.refreshSettings();
  });
}

/** Poll the clipboard once a second; returns what stops it. */
export function startClipboardWatch(watcher: ClipboardWatcher): () => void {
  void watcher.poll();
  const timer = setInterval(() => void watcher.poll(), POLL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
