import type { DownloadSearchHit } from "@zibby/contracts";
import { DownloadError } from "../download-error";
import type { DownloadHttp } from "../download-http";
import { type XmlNode, childText, parseXml } from "../xml";
import type {
  DownloadProvider,
  ProbeResult,
  ProviderAccount,
  ProviderCapabilities,
  ProviderFailure,
  ResolveResult,
} from "./provider";

const API_HOSTS = [/^webshare\.cz$/];
const IDENT = /^[A-Za-z0-9]{1,64}$/;
const TEMPORARY_WAIT_MS = 5 * 60_000;
const SEARCH_LIMIT = "50";

const failed = (
  reason: ProviderFailure["reason"],
  message: string,
  retryable = false,
): ProviderFailure => ({ kind: "failed", reason, message, retryable });

/** The file ident of `https://webshare.cz/file/<ident>/…` or `https://webshare.cz/#/file/<ident>/…`. */
export function webshareIdent(url: URL): string | null {
  if (url.protocol !== "https:" || !/^(www\.)?webshare\.cz$/.test(url.hostname)) return null;
  const path = url.hash.startsWith("#/") ? url.hash.slice(1) : url.pathname;
  const [, file, ident] = path.split("/");
  return file === "file" && ident !== undefined && IDENT.test(ident) ? ident : null;
}

function parseSize(raw: string | undefined): number | null {
  const size = raw && /^\d{1,15}$/.test(raw) ? Number(raw) : null;
  return size !== null && Number.isSafeInteger(size) ? size : null;
}

/**
 * Webshare.cz through its official API (https://webshare.cz/apidoc/), anonymous mode.
 * Limits measured 2026-12-16: 2 parallel downloads per IP, a slot frees ~1.5 s after a transfer
 * ends, and a Range request ends in an HTML error page although the server advertises ranges.
 */
export class WebshareProvider implements DownloadProvider {
  readonly id = "webshare";
  readonly name = "Webshare";
  readonly capabilities: ProviderCapabilities = {
    anonymous: { maxParallel: 2, resumable: false },
    transferHosts: [/^free\.\d+\.dl\.(webshare|wsfiles)\.cz$/],
    slotReleaseMs: 2_000,
  };

  constructor(private readonly http: DownloadHttp) {}

  matches(url: URL): boolean {
    return webshareIdent(url) !== null;
  }

  async probe(url: string, signal?: AbortSignal): Promise<ProbeResult> {
    const reply = await this.call("file_info", { ident: this.ident(url) }, signal);
    const code = childText(reply, "code");
    if (childText(reply, "status") !== "OK") {
      if (code === "FILE_INFO_FATAL_1") return failed("not-found", "the file does not exist");
      if (code === "FILE_INFO_FATAL_2") return this.passwordProtected();
      if (code === "FILE_INFO_FATAL_3") return failed("not-public", "the file is not public");
      return this.unknownFailure(code);
    }
    if (childText(reply, "removed") === "1") return failed("not-found", "the file was removed");
    if (childText(reply, "password") === "1") return this.passwordProtected();
    const size = parseSize(childText(reply, "size"));
    if (size === null) return failed("provider-error", "the provider sent no valid size", true);
    return { kind: "file", name: childText(reply, "name") ?? "", size };
  }

  async resolve(
    url: string,
    _account?: ProviderAccount,
    signal?: AbortSignal,
  ): Promise<ResolveResult> {
    const reply = await this.call(
      "file_link",
      { ident: this.ident(url), download_type: "file_download", force_https: "1" },
      signal,
    );
    const link = childText(reply, "link");
    if (childText(reply, "status") === "OK" && link)
      return {
        kind: "ready",
        url: link,
        headers: {},
        resumable: this.capabilities.anonymous.resumable,
      };
    const code = childText(reply, "code");
    switch (code) {
      case "FILE_LINK_FATAL_1":
        return failed("not-found", "the file does not exist");
      case "FILE_LINK_FATAL_3":
        return this.passwordProtected();
      case "FILE_LINK_FATAL_4":
        return {
          kind: "wait",
          until: new Date(Date.now() + TEMPORARY_WAIT_MS),
          reason: "temporarily-unavailable",
          message: "the file is temporarily unavailable",
        };
      case "FILE_LINK_FATAL_5":
        return {
          kind: "wait",
          until: null,
          reason: "slots",
          message: "all free download slots are taken",
        };
      case "FILE_LINK_FATAL_6":
        return failed("not-public", "the file is not public");
      default:
        return this.unknownFailure(code);
    }
  }

  async search(query: string, signal?: AbortSignal): Promise<DownloadSearchHit[]> {
    const reply = await this.call("search", { what: query, limit: SEARCH_LIMIT }, signal);
    if (childText(reply, "status") !== "OK")
      throw new DownloadError("provider-error", "the search failed", true);
    return reply.children
      .filter((c) => c.name === "file")
      .flatMap((file) => {
        const ident = childText(file, "ident");
        if (!ident || !IDENT.test(ident)) return [];
        return [
          {
            url: `https://webshare.cz/file/${ident}/`,
            name: childText(file, "name") ?? "",
            size: parseSize(childText(file, "size")),
            passwordProtected: childText(file, "password") === "1",
          },
        ];
      });
  }

  private ident(url: string): string {
    const ident = URL.canParse(url) ? webshareIdent(new URL(url)) : null;
    if (!ident) throw new DownloadError("not-found", "not a Webshare file address", false);
    return ident;
  }

  private passwordProtected(): ProviderFailure {
    return failed("password-protected", "password-protected files are not supported");
  }

  private unknownFailure(code: string | undefined): ProviderFailure {
    const shown = code && /^[A-Z0-9_]{1,60}$/.test(code) ? ` (${code})` : "";
    return failed("provider-error", `unexpected provider reply${shown}`, true);
  }

  private async call(
    name: "search" | "file_info" | "file_link",
    form: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<XmlNode> {
    const text = await this.http.postForm(`https://webshare.cz/api/${name}/`, form, {
      hosts: API_HOSTS,
      headers: { accept: "text/xml; charset=UTF-8" },
      ...(signal ? { signal } : {}),
    });
    try {
      const root = parseXml(text);
      if (root.name === "response") return root;
    } catch {
      // Not XML: reported below.
    }
    throw new DownloadError("provider-error", "the provider sent an unreadable reply", true);
  }
}
