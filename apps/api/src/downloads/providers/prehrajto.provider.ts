import type { DownloadSearchHit } from "@zibby/contracts";
import { DownloadError } from "../download-error";
import type { DownloadHttp } from "../download-http";
import { scanTags } from "../html";
import { openRemoteFile, streamName } from "../remote-file";
import { capRemoteName } from "../remote-name";
import type {
  DownloadProvider,
  ProbeResult,
  ProviderAccount,
  ProviderCapabilities,
  ProviderFailure,
  ResolveResult,
} from "./provider";
import { wallFailure } from "./wall";

const SITE = "https://prehraj.to";
const SITE_HOSTS = [/^prehraj\.to$/];
const CDN_HOSTS = [/^[a-z0-9-]+\.premiumcdn\.net$/];
const LINK_HOSTS = ["prehraj.to", "www.prehraj.to", "prehrajto.cz"] as const;
const FILE_PATH = /^\/(?!(?:hledej|embed)\/)[^/\s]{1,400}\/([0-9a-f]{10,20})\/?$/i;
/** One entry of the player's source list; read as text, never evaluated. */
const SOURCE = /\bfile:\s*"([^"\\\s]{1,2000})",\s*label:\s*'(\d{3,4})p'/g;
const SEARCH_LIMIT = 50;

/** The file id and the file page on the bare host, or null. */
function prehrajtoFile(url: URL): { id: string; page: string } | null {
  if (url.protocol !== "https:" || !(LINK_HOSTS as readonly string[]).includes(url.hostname))
    return null;
  const id = FILE_PATH.exec(url.pathname)?.[1];
  return id ? { id: id.toLowerCase(), page: SITE + url.pathname } : null;
}

const failed = (
  reason: ProviderFailure["reason"],
  message: string,
  retryable = false,
): ProviderFailure => ({ kind: "failed", reason, message, retryable });
const changed = (what: string) =>
  failed("provider-changed", `Přehraj.to changed: ${what}. The provider needs an update.`);
const answered = (status: number) =>
  status >= 500 || status === 429
    ? failed("provider-error", `Přehraj.to answered HTTP ${status}`, true)
    : changed(`a page answered HTTP ${status}`);

/** The player's stream with the highest resolution. */
function bestSource(html: string): { url: string; height: number } | null {
  const start = html.indexOf("var sources = [");
  const end = html.indexOf("];", start);
  if (start === -1 || end === -1) return null;
  return (
    [...html.slice(start, end).matchAll(SOURCE)]
      .map((m) => ({ url: m[1] ?? "", height: Number(m[2]) }))
      .sort((a, b) => b.height - a.height)[0] ?? null
  );
}

/**
 * Přehraj.to without an account, observed 2026-12-27: the file page lists the player's MP4 streams
 * on premiumcdn.net. The highest one is downloaded, so the name and size are those of that stream,
 * not of the uploaded original.
 */
export class PrehrajtoProvider implements DownloadProvider {
  readonly id = "prehrajto";
  readonly name = "Přehraj.to";
  readonly linkHosts = LINK_HOSTS;
  readonly capabilities: ProviderCapabilities = {
    anonymous: { maxParallel: 2, resumable: true },
    transferHosts: CDN_HOSTS,
    slotReleaseMs: 0,
  };

  constructor(private readonly http: DownloadHttp) {}

  matches(url: URL): boolean {
    return prehrajtoFile(url) !== null;
  }

  canonicalKey(url: URL): string | null {
    return prehrajtoFile(url)?.id ?? null;
  }

  async probe(url: string, signal?: AbortSignal): Promise<ProbeResult> {
    const found = await this.stream(url, signal);
    return found.kind === "failed"
      ? found
      : { kind: "file", name: found.name, size: found.file.size };
  }

  async resolve(
    url: string,
    _account?: ProviderAccount,
    signal?: AbortSignal,
  ): Promise<ResolveResult> {
    const found = await this.stream(url, signal);
    if (found.kind === "failed") return found;
    const { url: target, resumable } = found.file;
    return { kind: "ready", url: target, headers: {}, resumable };
  }

  async search(query: string, signal?: AbortSignal): Promise<DownloadSearchHit[]> {
    const reply = await this.page(`${SITE}/hledej/${encodeURIComponent(query)}`, signal);
    if (reply.status !== 200)
      throw new DownloadError("provider-error", `the search answered HTTP ${reply.status}`, true);
    const tags = scanTags(reply.text);
    if (!tags.some((t) => t.attrs["data-dialog-open"] === "video-search-filters"))
      throw new DownloadError("provider-changed", changed("the search page").message, false);
    return tags
      .flatMap((t) => {
        const href = t.attrs.href ?? "";
        if (t.name !== "a" || !(t.attrs.class ?? "").includes("video--link")) return [];
        const file = URL.canParse(href, SITE) ? prehrajtoFile(new URL(href, SITE)) : null;
        const name = capRemoteName(t.attrs.title?.trim() ?? "");
        return file && name ? [{ url: file.page, name, size: null, passwordProtected: false }] : [];
      })
      .slice(0, SEARCH_LIMIT);
  }

  private async stream(url: string, signal?: AbortSignal) {
    const file = URL.canParse(url) ? prehrajtoFile(new URL(url)) : null;
    if (!file) throw new DownloadError("not-found", "not a Přehraj.to file address", false);
    let reply = await this.page(file.page, signal);
    // A wrong slug is redirected to the right one.
    if (reply.status === 301 && reply.location !== null) {
      const to = URL.canParse(reply.location) ? new URL(reply.location) : null;
      if (to?.hostname !== "prehraj.to") return changed("a file page leads elsewhere");
      reply = await this.page(to.href, signal);
    }
    if (reply.status === 404) return failed("not-found", "the file does not exist any more");
    const wall = wallFailure("Přehraj.to", reply);
    if (wall) return wall;
    if (reply.status !== 200) return answered(reply.status);
    const best = bestSource(reply.text);
    const title = scanTags(reply.text).find(
      (t) => t.name === "meta" && t.attrs.itemprop === "name",
    );
    const name = capRemoteName(title?.attrs.content?.trim() ?? "");
    if (!best || !name) return changed("the file page has no video");
    const remote = await openRemoteFile(this.http, best.url, CDN_HOSTS, signal);
    if (remote.kind === "failed") return remote;
    return { kind: "stream" as const, name: streamName(name, best.height), file: remote };
  }

  private page(url: string, signal?: AbortSignal) {
    return this.http.page(url, { hosts: SITE_HOSTS, ...(signal ? { signal } : {}) });
  }
}
