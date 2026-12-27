import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { DownloadError } from "../download-error";
import type { DownloadHttp } from "../download-http";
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

const SITE = "https://datoid.cz";
const API = "https://api.datoid.cz/v1";
const HOSTS = [/^datoid\.cz$/, /^api\.datoid\.cz$/];
const CDN_HOSTS = [/^s01\.dynet\.cz$/];
const LINK_HOSTS = ["datoid.cz", "www.datoid.cz", "datoid.sk", "www.datoid.sk"] as const;
/** `/<code>/<slug>`; a code has 5+ characters, so site pages and `/f/…` do not match. */
const FILE_PATH = /^\/([A-Za-z0-9]{5,12})\/([^/\s]{1,300})\/?$/;
const MAX_WAIT_SECONDS = 120;

const Failure = z.object({ error: z.string() });
const Details = z.object({
  files: z
    .array(z.object({ filename: z.string(), filesize_bytes: z.number().int().nonnegative() }))
    .min(1),
});
const Link = z.object({
  download_link: z.string().min(1),
  wait: z.number().nonnegative().default(0),
});
const PayPopup = z.union([Failure, z.object({ redirect: z.string() })]);

function datoidFile(url: URL): { code: string; slug: string } | null {
  if (url.protocol !== "https:" || !(LINK_HOSTS as readonly string[]).includes(url.hostname))
    return null;
  const [, code, slug] = FILE_PATH.exec(url.pathname) ?? [];
  return code && slug ? { code, slug } : null;
}

function fileOf(url: string): { code: string; slug: string } {
  const file = URL.canParse(url) ? datoidFile(new URL(url)) : null;
  if (!file) throw new DownloadError("not-found", "not a Datoid file address", false);
  return file;
}

const failed = (
  reason: ProviderFailure["reason"],
  message: string,
  retryable = false,
): ProviderFailure => ({ kind: "failed", reason, message, retryable });
const changed = (what: string) =>
  failed("provider-changed", `Datoid.cz changed: ${what}. The provider needs an update.`);

/** The API's own words for why there is no file. The text itself is never repeated. */
function apiFailure(error: string): ProviderFailure {
  if (/^file (not found|was (blocked|deleted))$/i.test(error))
    return failed("not-found", "the file does not exist any more");
  if (/password protected/i.test(error))
    return failed("password-protected", "the file is protected by a password");
  return failed("temporarily-unavailable", "Datoid.cz cannot offer the file now", true);
}

/**
 * Datoid.cz without an account. NOT registered and never run against the site: written from
 * JDownloader's plugin and the 2026-12-26 research (small files get a link and a wait, big ones a
 * pay popup). Its download host was blocked by the ISP's DNS on 2026-12-27.
 */
export class DatoidProvider implements DownloadProvider {
  readonly id = "datoid";
  readonly name = "Datoid.cz";
  readonly linkHosts = LINK_HOSTS;
  // Range support was never seen, so a broken transfer starts again.
  readonly capabilities: ProviderCapabilities = {
    anonymous: { maxParallel: 1, resumable: false },
    transferHosts: CDN_HOSTS,
    slotReleaseMs: 0,
  };

  constructor(private readonly http: DownloadHttp) {}

  matches(url: URL): boolean {
    return datoidFile(url) !== null;
  }

  canonicalKey(url: URL): string | null {
    return datoidFile(url)?.code ?? null;
  }

  async probe(url: string, signal?: AbortSignal): Promise<ProbeResult> {
    const { code, slug } = fileOf(url);
    const page = encodeURIComponent(`${SITE}/${code}/${slug}`);
    const reply = await this.json(`${API}/get-file-details?url=${page}`, signal);
    if ("kind" in reply) return reply;
    const error = Failure.safeParse(reply.body).data?.error;
    if (error !== undefined) return apiFailure(error);
    const [file] = Details.safeParse(reply.body).data?.files ?? [];
    const name = capRemoteName(file?.filename.trim() ?? "");
    return file && name
      ? { kind: "file", name, size: file.filesize_bytes }
      : changed("the file details");
  }

  async resolve(
    url: string,
    _account?: ProviderAccount,
    signal?: AbortSignal,
  ): Promise<ResolveResult> {
    const { code, slug } = fileOf(url);
    const reply = await this.json(`${SITE}/f/${code}/${slug}?request=1`, signal);
    if ("kind" in reply) return reply;
    const found = Link.safeParse(reply.body).data;
    if (!found)
      return PayPopup.safeParse(reply.body).success
        ? failed("not-public", "Datoid.cz offers this file only with an account or payment")
        : changed("the answer to a download request");
    if (found.wait > MAX_WAIT_SECONDS) return changed("the wait before a download");
    await sleep(found.wait * 1000, undefined, signal ? { signal } : {});
    return { kind: "ready", url: found.download_link, headers: {}, resumable: false };
  }

  private async json(url: string, signal?: AbortSignal) {
    const reply = await this.http.page(url, {
      hosts: HOSTS,
      headers: { "x-requested-with": "XMLHttpRequest" },
      ...(signal ? { signal } : {}),
    });
    if (reply.status === 404) return failed("not-found", "the file does not exist");
    const wall = wallFailure("Datoid.cz", reply);
    if (wall) return wall;
    if (reply.status >= 500 || reply.status === 429)
      return failed("provider-error", `Datoid.cz answered HTTP ${reply.status}`, true);
    try {
      return { body: JSON.parse(reply.text) as unknown };
    } catch {
      return changed(`an answer (HTTP ${reply.status}) is not JSON`);
    }
  }
}
