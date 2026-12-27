import type { DownloadSearchHit } from "@zibby/contracts";
import { z } from "zod";
import { DownloadError } from "../download-error";
import type { DownloadHttp } from "../download-http";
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

const API = "https://api.hellspy.to/gw";
const API_HOSTS = [/^api\.hellspy\.to$/];
const CDN_HOSTS = [/^[a-z0-9-]+\.onecdn\d{0,2}\.net$/];
const LINK_HOSTS = ["hellspy.to", "www.hellspy.to"] as const;
const FILE_PATH = /^\/video\/([0-9a-f]{16})\/(\d{1,12})\/?$/;
const SEARCH_LIMIT = 50;

const Video = z.object({
  title: z.string(),
  filename: z.string().optional(),
  conversions: z.record(z.string(), z.string()).optional(),
});
const Search = z.object({ items: z.array(z.unknown()) });
const Hit = z.object({
  id: z.number().int().positive().max(999_999_999_999),
  fileHash: z.string().regex(/^[0-9a-f]{16}$/),
  title: z.string(),
});

function hellspyFile(url: URL): { id: string; hash: string } | null {
  if (url.protocol !== "https:" || !(LINK_HOSTS as readonly string[]).includes(url.hostname))
    return null;
  const [, hash, id] = FILE_PATH.exec(url.pathname) ?? [];
  return hash && id ? { id, hash } : null;
}

const failed = (
  reason: ProviderFailure["reason"],
  message: string,
  retryable = false,
): ProviderFailure => ({ kind: "failed", reason, message, retryable });
const changed = (what: string) =>
  failed("provider-changed", `Hellspy.to changed: ${what}. The provider needs an update.`);
const down = (status: number) =>
  failed("provider-error", `Hellspy.to answered HTTP ${status}`, true);

/** `null` = not JSON or not the expected shape. */
function parse<T>(schema: z.ZodType<T>, text: string): T | null {
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

/**
 * Hellspy.to without an account, observed 2026-12-27: its JSON API lists the MP4 renditions of a
 * video on onecdn hosts. The highest one is downloaded, so the name and size are those of that
 * rendition, not of the uploaded original.
 */
export class HellspyProvider implements DownloadProvider {
  readonly id = "hellspy";
  readonly name = "Hellspy.to";
  readonly linkHosts = LINK_HOSTS;
  readonly capabilities: ProviderCapabilities = {
    anonymous: { maxParallel: 2, resumable: true },
    transferHosts: CDN_HOSTS,
    slotReleaseMs: 0,
  };

  constructor(private readonly http: DownloadHttp) {}

  matches(url: URL): boolean {
    return hellspyFile(url) !== null;
  }

  canonicalKey(url: URL): string | null {
    return hellspyFile(url)?.id ?? null;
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
    const reply = await this.api(
      `${API}/search?query=${encodeURIComponent(query)}&offset=0&limit=${SEARCH_LIMIT}`,
      signal,
    );
    if (reply.status !== 200)
      throw new DownloadError("provider-error", `the search answered HTTP ${reply.status}`, true);
    const found = parse(Search, reply.text);
    if (!found)
      throw new DownloadError("provider-changed", changed("the search answer").message, false);
    return found.items
      .flatMap((item) => {
        const hit = Hit.safeParse(item).data;
        const name = capRemoteName(hit?.title.trim() ?? "");
        return hit && name
          ? [
              {
                url: `https://hellspy.to/video/${hit.fileHash}/${hit.id}`,
                name,
                size: null,
                passwordProtected: false,
              },
            ]
          : [];
      })
      .slice(0, SEARCH_LIMIT);
  }

  private async stream(url: string, signal?: AbortSignal) {
    const file = URL.canParse(url) ? hellspyFile(new URL(url)) : null;
    if (!file) throw new DownloadError("not-found", "not a Hellspy.to video address", false);
    const reply = await this.api(`${API}/video/${file.id}/${file.hash}`, signal);
    if (reply.status === 404) return failed("not-found", "the video does not exist");
    const wall = wallFailure("Hellspy.to", reply);
    if (wall) return wall;
    if (reply.status >= 500 || reply.status === 429) return down(reply.status);
    if (reply.status !== 200) return changed(`the API answered HTTP ${reply.status}`);
    const video = parse(Video, reply.text);
    if (!video) return changed("the API answer");
    const [best] = Object.entries(video.conversions ?? {})
      .filter(([height]) => /^\d{3,4}$/.test(height))
      .sort(([a], [b]) => Number(b) - Number(a));
    // Not seen live on 2026-12-27: a new upload may still be converting.
    if (!best) return failed("temporarily-unavailable", "the video has no stream yet", true);
    const name = capRemoteName((video.filename || video.title).trim());
    if (!name) return changed("the video has no name");
    const remote = await openRemoteFile(this.http, best[1], CDN_HOSTS, signal);
    if (remote.kind === "failed") return remote;
    return { kind: "stream" as const, name: streamName(name, Number(best[0])), file: remote };
  }

  private api(url: string, signal?: AbortSignal) {
    return this.http.page(url, { hosts: API_HOSTS, ...(signal ? { signal } : {}) });
  }
}
