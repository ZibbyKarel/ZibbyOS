import type { DownloadSearchHit } from "@zibby/contracts";
import { CookieJar } from "../cookie-jar";
import { DownloadError } from "../download-error";
import type { DownloadHttp, PageResponse } from "../download-http";
import { capRemoteName } from "../remote-name";
import { type HtmlTag, scanTags } from "../html";
import type {
  DownloadProvider,
  ProbeResult,
  ProviderAccount,
  ProviderCapabilities,
  ProviderFailure,
  ResolveResult,
} from "./provider";

const SITE = "https://fastshare.cloud";
const SITE_HOSTS = [/^fastshare\.cloud$/];
/** Where the site sends a second parallel download. */
const PARALLEL_LIMIT_PATH = "/free-stahovani";
/** Marks the evening peak, when free downloads are sent back to the file page. */
const PEAK_HASH = "#fs-trial";
const PEAK_WAIT_MS = 30 * 60_000;
const SEARCH_LIMIT = 50;

/** Every host a file link may carry (the old domains are rewritten to `.cloud`). */
const FASTSHARE_HOSTS = [
  "fastshare.cloud",
  "www.fastshare.cloud",
  "fastshare.live",
  "www.fastshare.live",
  "fastshare.cz",
  "www.fastshare.cz",
] as const;

/** Numeric id with an optional slug, or a long hex id. */
const FILE_PATH = /^\/(?:(\d{1,12})(?:\/[^/\s]{0,400})?|[0-9a-f]{32,128})\/?$/;

/** The file page on the current domain, or null. The old domains lose or bounce the path. */
export function fastshareFile(url: URL): { page: string; id: string | null } | null {
  if (url.protocol !== "https:" || !(FASTSHARE_HOSTS as readonly string[]).includes(url.hostname))
    return null;
  const match = FILE_PATH.exec(url.pathname);
  return match ? { page: SITE + url.pathname, id: match[1] ?? null } : null;
}

const changed = (what: string): ProviderFailure => ({
  kind: "failed",
  reason: "provider-changed",
  message: `FastShare changed: ${what}. The provider needs an update.`,
  retryable: false,
});

const hasCaptcha = (tags: HtmlTag[]) =>
  tags.some((t) => t.name === "img" && /\/securimage_show\.php/.test(t.attrs.src ?? ""));

/** "5MB", "389.4KB", "1.8GB" -> bytes, or null. */
export function parseRoundedSize(text: string): number | null {
  const match = /^(\d{1,6}(?:\.\d{1,3})?) ?(B|KB|MB|GB|TB)$/.exec(text);
  if (!match) return null;
  return Math.round(
    Number(match[1]) * 1000 ** ["B", "KB", "MB", "GB", "TB"].indexOf(match[2] ?? ""),
  );
}

/**
 * FastShare free downloads without an account, observed 2026-12-16: the file page has a `/free/`
 * form without fields; posting it answers with one redirect to the file on a `dataN` host. The site
 * allows one download at a time per IP and no resume, and this provider stays within that: one slot,
 * always from byte 0, no captcha solving, no retries around a limit.
 */
export class FastshareProvider implements DownloadProvider {
  readonly id = "fastshare";
  readonly linkHosts = FASTSHARE_HOSTS;
  readonly name = "FastShare";
  readonly capabilities: ProviderCapabilities = {
    anonymous: { maxParallel: 1, resumable: false },
    transferHosts: [/^data\d{1,3}\.fastshare\.cloud$/],
    // Free again within 4 s when measured.
    slotReleaseMs: 5_000,
  };

  constructor(private readonly http: DownloadHttp) {}

  matches(url: URL): boolean {
    return fastshareFile(url) !== null;
  }

  /** The file id: the number, or the long hex id (lower case). The slug and the domain do not matter. */
  canonicalKey(url: URL): string | null {
    if (fastshareFile(url) === null) return null;
    return url.pathname.split("/")[1]?.toLowerCase() ?? null;
  }

  async probe(url: string, signal?: AbortSignal): Promise<ProbeResult> {
    const file = await this.filePage(url, new CookieJar(), signal);
    // The page shows no size; it is known only once the transfer starts.
    return file.kind === "page" ? { kind: "file", name: file.name, size: null } : file;
  }

  async resolve(
    url: string,
    _account?: ProviderAccount,
    signal?: AbortSignal,
  ): Promise<ResolveResult> {
    const jar = new CookieJar();
    const file = await this.filePage(url, jar, signal);
    if (file.kind === "failed") return file;
    if (file.captcha) return this.captcha();
    const reply = await this.site(file.action, jar, signal, { referer: file.page }, {});
    const target = redirectOf(reply);
    if (target) return this.follow(target);
    if (hasCaptcha(scanTags(reply.text))) return this.captcha();
    // Wording from older reports; not seen during the check above.
    if (/slotů je pln/i.test(reply.text)) return this.slotsTaken("all free slots are taken");
    return changed("the free download answered with an unknown page");
  }

  async search(query: string, signal?: AbortSignal): Promise<DownloadSearchHit[]> {
    const jar = new CookieJar();
    const page = `${SITE}/${encodeURIComponent(query)}/s`;
    const start = await this.site(page, jar, signal);
    const token = scanTags(start.text).find((t) => t.attrs.id === "search_token")?.attrs.value;
    if (start.status !== 200 || !token || !/^[0-9a-f]{8,128}$/.test(token))
      throw new DownloadError("provider-changed", changed("the search page").message, false);
    const params = new URLSearchParams({
      token,
      u: "",
      search_purpose: "0",
      search_resolution: "0",
      order: "",
      type: "all",
      term: Buffer.from(query, "utf8").toString("base64"),
      plain_search: "0",
      limit: "1",
      step: "4",
      view: "cz",
    });
    const reply = await this.site(`${SITE}/test2.php?${params.toString()}`, jar, signal, {
      referer: page,
      "x-requested-with": "XMLHttpRequest",
    });
    if (reply.status !== 200)
      throw new DownloadError("provider-error", `the search answered HTTP ${reply.status}`, true);
    return searchHits(scanTags(reply.text)).slice(0, SEARCH_LIMIT);
  }

  private async filePage(
    url: string,
    jar: CookieJar,
    signal?: AbortSignal,
  ): Promise<
    { kind: "page"; page: string; name: string; action: string; captcha: boolean } | ProviderFailure
  > {
    const file = URL.canParse(url) ? fastshareFile(new URL(url)) : null;
    if (!file) throw new DownloadError("not-found", "not a FastShare file address", false);
    const reply = await this.site(file.page, jar, signal);
    if (reply.status === 410 || reply.status === 404)
      return {
        kind: "failed",
        reason: "not-found",
        message: "the file does not exist any more",
        retryable: false,
      };
    if (reply.status >= 500 || reply.status === 429)
      return {
        kind: "failed",
        reason: "provider-error",
        message: `FastShare answered HTTP ${reply.status}`,
        retryable: true,
      };
    if (reply.status !== 200) return changed(`the file page answered HTTP ${reply.status}`);
    const tags = scanTags(reply.text);
    const heading = tags.find(
      (t) => t.name === "h1" && (t.attrs.class ?? "").split(/\s+/).includes("video_title"),
    );
    const name = capRemoteName(heading?.attrs.title?.trim() ?? "");
    const action = freeAction(tags, file.id);
    if (!name) return changed("the file page has no name");
    if (!action) return changed("the file page has no free download");
    return { kind: "page", page: file.page, name, action, captcha: hasCaptcha(tags) };
  }

  private follow(target: URL): ResolveResult {
    if (this.capabilities.transferHosts.some((h) => h.test(target.hostname)))
      return { kind: "ready", url: target.href, headers: {}, resumable: false };
    if (target.hostname === "fastshare.cloud" && target.protocol === "https:") {
      if (target.pathname === PARALLEL_LIMIT_PATH)
        return this.slotsTaken("only one free download at a time is allowed");
      if (target.hash === PEAK_HASH)
        return {
          kind: "wait",
          until: new Date(Date.now() + PEAK_WAIT_MS),
          reason: "temporarily-unavailable",
          message: "free downloads are limited during the evening peak",
        };
    }
    return changed("the free download leads to an unknown address");
  }

  private slotsTaken(message: string): ResolveResult {
    return { kind: "wait", until: null, reason: "slots", message };
  }

  private captcha(): ResolveResult {
    return {
      kind: "needs-operator",
      reason: "captcha",
      message: "FastShare asks for a captcha; ZIBBY does not solve it",
    };
  }

  private async site(
    url: string,
    jar: CookieJar,
    signal?: AbortSignal,
    headers: Record<string, string> = {},
    form?: Record<string, string>,
  ): Promise<PageResponse> {
    const reply = await this.http.page(
      url,
      {
        hosts: SITE_HOSTS,
        headers: { ...headers, ...jar.headers() },
        ...(signal ? { signal } : {}),
      },
      form,
    );
    jar.store(reply.setCookie);
    return reply;
  }
}

/** The one address all free-download forms of the page agree on, if it is for this file. */
function freeAction(tags: HtmlTag[], id: string | null): string | null {
  const actions = new Set(
    tags
      .filter((t) => t.name === "form" && t.attrs.method?.toLowerCase() === "post")
      .map((t) => t.attrs.action ?? "")
      .filter((action) => action.startsWith("/free/?")),
  );
  const [only] = actions;
  if (actions.size !== 1 || only === undefined || !URL.canParse(only, SITE)) return null;
  const url = new URL(only, SITE);
  if (url.origin !== SITE || url.pathname !== "/free/") return null;
  return id === null || url.searchParams.get("u") === id ? url.href : null;
}

/** An HTTP redirect, or the one-line script the site uses for the same thing. */
function redirectOf(reply: PageResponse): URL | null {
  const script =
    reply.status === 200
      ? /^\s*<script>\s*(?:top|window|self|parent)\.location(?:\.href)?\s*=\s*(['"])([^'"\s<>\\]{1,2000})\1;?\s*<\/script>\s*$/.exec(
          reply.text,
        )?.[2]
      : undefined;
  const isRedirect = reply.status >= 300 && reply.status < 400;
  const target = isRedirect ? reply.location : script;
  return target && URL.canParse(target, SITE) ? new URL(target, SITE) : null;
}

function searchHits(tags: HtmlTag[]): DownloadSearchHit[] {
  const hits: DownloadSearchHit[] = [];
  let current: DownloadSearchHit | null = null;
  for (const tag of tags) {
    if (tag.name === "li" && tag.attrs["data-file-url"] !== undefined) {
      const url = tag.attrs["data-file-url"];
      const file = URL.canParse(url) ? fastshareFile(new URL(url)) : null;
      current = file
        ? { url: file.page, name: "", size: null, sizeApproximate: true, passwordProtected: false }
        : null;
      if (current) hits.push(current);
    } else if (current && tag.name === "span" && tag.attrs.class?.includes("pull-right")) {
      current.size ??= parseRoundedSize(tag.text);
    } else if (current && tag.name === "a" && tag.attrs.href === current.url && tag.text) {
      // The site drops the dot before the extension; the file page has the real name.
      current.name ||= capRemoteName(tag.text);
    }
  }
  return hits.filter((h) => h.name !== "");
}
