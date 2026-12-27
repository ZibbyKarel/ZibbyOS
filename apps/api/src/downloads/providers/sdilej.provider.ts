import type { DownloadSearchHit } from "@zibby/contracts";
import { DownloadError } from "../download-error";
import { type DownloadHttp, type PageResponse, assertAllowedUrl } from "../download-http";
import { type HtmlTag, scanTags } from "../html";
import { capRemoteName } from "../remote-name";
import { parseRoundedSize } from "./fastshare.provider";
import type {
  DownloadProvider,
  ProbeResult,
  ProviderAccount,
  ProviderCapabilities,
  ProviderFailure,
  ResolveResult,
} from "./provider";

const SITE = "https://sdilej.cz";
const SITE_HOSTS = [/^sdilej\.cz$/];
/** The free download passes through this host on its way to the file. */
const GATE_HOSTS = [/^fastshare\.cz$/];
const SEARCH_LIMIT = 50;
const LINK_HOSTS = ["sdilej.cz", "www.sdilej.cz"] as const;
const FILE_PATH = /^\/(\d{1,12})(?:\/[^/\s]{0,400})?\/?$/;
/** The one-line script that sends a second parallel download away; Cloudflare rewrites its `type`. */
const SCRIPT_REDIRECT =
  /^\s*<script\b[^>]{0,200}>\s*top\.location\.href\s*=\s*(['"])([^'"\s<>\\]{1,2000})\1/;

/** The file id and the file page on the bare host, or null. */
function sdilejFile(url: URL): { id: string; page: string } | null {
  if (url.protocol !== "https:" || !(LINK_HOSTS as readonly string[]).includes(url.hostname))
    return null;
  const id = FILE_PATH.exec(url.pathname)?.[1];
  return id ? { id, page: SITE + url.pathname } : null;
}

const failed = (
  reason: ProviderFailure["reason"],
  message: string,
  retryable = false,
): ProviderFailure => ({ kind: "failed", reason, message, retryable });
const changed = (what: string) =>
  failed("provider-changed", `Sdilej.cz changed: ${what}. The provider needs an update.`);
/** Only asked of a page that is not the expected one: an ordinary page may mention a captcha. */
const isCaptcha = (reply: PageResponse) => /captcha|securimage/i.test(reply.text);
const CAPTCHA = "Sdilej.cz asks for a captcha; ZIBBY does not solve it";
const captcha = () => failed("captcha", CAPTCHA);
const gone = () => failed("not-found", "the file does not exist any more");
const unavailable = (status: number) =>
  status >= 500 || status === 429
    ? failed("provider-error", `Sdilej.cz answered HTTP ${status}`, true)
    : null;

const needsCaptcha = () =>
  ({ kind: "needs-operator", reason: "captcha", message: CAPTCHA }) as const;

/** The address of an HTTPS redirect to an allowed host, or null. */
function allowed(address: string | null, hosts: readonly RegExp[]): URL | null {
  if (address === null) return null;
  try {
    return assertAllowedUrl(address, hosts);
  } catch {
    return null;
  }
}

/**
 * Sdilej.cz free downloads without an account, observed 2026-12-27: `/free/index.php?id=` redirects
 * to fastshare.cz, which redirects to the file on a `dataN` host. One download at a time and no
 * resume; this provider stays within that and solves no captcha.
 */
export class SdilejProvider implements DownloadProvider {
  readonly id = "sdilej";
  readonly name = "Sdilej.cz";
  readonly linkHosts = LINK_HOSTS;
  readonly capabilities: ProviderCapabilities = {
    anonymous: { maxParallel: 1, resumable: false },
    transferHosts: [/^data\d{1,3}\.sdilej\.cz$/],
    slotReleaseMs: 5_000,
  };

  constructor(private readonly http: DownloadHttp) {}

  matches(url: URL): boolean {
    return sdilejFile(url) !== null;
  }

  canonicalKey(url: URL): string | null {
    return sdilejFile(url)?.id ?? null;
  }

  async probe(url: string, signal?: AbortSignal): Promise<ProbeResult> {
    const { id, page } = this.file(url);
    const reply = await this.page(page, SITE_HOSTS, signal);
    if (reply.status === 404 || reply.status === 410) return gone();
    if (reply.status !== 200 && isCaptcha(reply)) return captcha();
    const down = unavailable(reply.status);
    if (down) return down;
    if (reply.status !== 200) return changed(`the file page answered HTTP ${reply.status}`);
    const tags = scanTags(reply.text);
    // A missing file answers 200.
    if (tags.some((t) => t.name === "h1" && t.attrs.class === "red" && t.text.includes("404")))
      return gone();
    const name = capRemoteName(
      tags.find((t) => t.name === "h1" && t.attrs.style?.includes("font-size:23px"))?.text ?? "",
    );
    // The page shows only a rounded size.
    const badge = /fa-hdd[^>]{0,40}>\s*<\/i>\s*(\d{1,6}(?:[.,]\d{1,3})?\s?[KMGT]?B)\b/.exec(
      reply.text,
    );
    const approxSize = parseRoundedSize(badge?.[1]?.replace(",", ".") ?? "");
    const file = {
      kind: "file",
      name,
      size: null,
      ...(approxSize ? { approxSize } : {}),
    } as const;
    const links = tags.flatMap((t) => (t.name === "a" ? [t.attrs.href ?? ""] : []));
    if (name && links.includes(`/free/index.php?id=${id}`)) return file;
    if (isCaptcha(reply)) return captcha();
    // After a large free download the page offered only the paid one (seen on 2026-12-27).
    if (
      name &&
      approxSize &&
      links.includes("/cenik") &&
      !links.some((l) => l.startsWith("/free/"))
    )
      return { ...file, unavailable: "free-limit" };
    return changed(name ? "the file page has no free download" : "the file page has no name");
  }

  /** The attempt has just probed the file page, so it is not read again. */
  async resolve(
    url: string,
    _account?: ProviderAccount,
    signal?: AbortSignal,
  ): Promise<ResolveResult> {
    const { id } = this.file(url);
    const first = await this.page(`${SITE}/free/index.php?id=${id}`, SITE_HOSTS, signal);
    const gate = allowed(first.location, GATE_HOSTS);
    if (gate?.pathname !== "/free/" && isCaptcha(first)) return needsCaptcha();
    if (gate?.pathname !== "/free/")
      return unavailable(first.status) ?? changed("the free download leads to an unknown address");
    const reply = await this.page(gate.href, GATE_HOSTS, signal);
    if (reply.location !== null) {
      const target = allowed(reply.location, this.capabilities.transferHosts);
      return target
        ? { kind: "ready", url: target.href, headers: {}, resumable: false }
        : changed("the free download leads to an unknown address");
    }
    if (reply.status !== 200 && isCaptcha(reply)) return needsCaptcha();
    const down = unavailable(reply.status);
    if (down) return down;
    const script = allowed(SCRIPT_REDIRECT.exec(reply.text)?.[2] ?? null, SITE_HOSTS);
    if (script?.pathname === "/free-stahovani")
      return {
        kind: "wait",
        until: null,
        reason: "slots",
        message: "only one free download at a time is allowed",
      };
    if (reply.text.trim() === "Soubor nenalezen.") return gone();
    // Not seen live on 2026-12-27; JDownloader's plugin expected a captcha here in 2024.
    if (isCaptcha(reply)) return needsCaptcha();
    return changed("the free download answered with an unknown page");
  }

  async search(query: string, signal?: AbortSignal): Promise<DownloadSearchHit[]> {
    const reply = await this.page(`${SITE}/${encodeURIComponent(query)}/s`, SITE_HOSTS, signal);
    if (reply.status !== 200 && isCaptcha(reply))
      throw new DownloadError("captcha", CAPTCHA, false);
    if (reply.status !== 200)
      throw new DownloadError("provider-error", `the search answered HTTP ${reply.status}`, true);
    const tags = scanTags(reply.text);
    if (!tags.some((t) => t.name === "h1" && t.attrs.class === "search-title")) {
      if (isCaptcha(reply)) throw new DownloadError("captcha", CAPTCHA, false);
      throw new DownloadError("provider-changed", changed("the search page").message, false);
    }
    return searchHits(tags).slice(0, SEARCH_LIMIT);
  }

  private file(url: string) {
    const file = URL.canParse(url) ? sdilejFile(new URL(url)) : null;
    if (!file) throw new DownloadError("not-found", "not a Sdilej.cz file address", false);
    return file;
  }

  private page(url: string, hosts: readonly RegExp[], signal?: AbortSignal): Promise<PageResponse> {
    return this.http.page(url, { hosts, ...(signal ? { signal } : {}) });
  }
}

/** A hit is `<p class="videobox-title"><a>name</a></p><p>size…</p>`. */
function searchHits(tags: HtmlTag[]): DownloadSearchHit[] {
  return tags.flatMap((tag, at) => {
    if (tag.name !== "p" || tag.attrs.class !== "videobox-title") return [];
    const link = tags[at + 1];
    const href = link?.name === "a" ? (link.attrs.href ?? "") : "";
    const file = URL.canParse(href) ? sdilejFile(new URL(href)) : null;
    const name = capRemoteName(link?.text ?? "");
    if (!file || !name) return [];
    const info = tags[at + 2];
    const size = info?.name === "p" ? (info.text.split("/")[0] ?? "").trim() : "";
    return [
      {
        url: file.page,
        name,
        size: parseRoundedSize(size),
        sizeApproximate: true,
        passwordProtected: false,
      },
    ];
  });
}
