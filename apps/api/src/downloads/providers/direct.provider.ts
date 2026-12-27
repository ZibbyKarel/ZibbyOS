import path from "node:path";
import { type DownloadHttp, assertAllowedUrl } from "../download-http";
import { dispositionName, openRemoteFile, urlFileName } from "../remote-file";
import type {
  DownloadProvider,
  ProbeResult,
  ProviderAccount,
  ProviderCapabilities,
  ResolveResult,
} from "./provider";

const ANY_HOST = [/^.+$/];

const hasExtension = (url: string) => path.posix.extname(new URL(url).pathname) !== "";

/**
 * Any https link to a file, without an account. Registered last: it takes what no hoster claims.
 *
 * `transferHosts` allows every name on purpose. What still holds for each request, redirects
 * included: `assertAllowedUrl` (https, default port, no credentials, no local names or private IP
 * literals) and the socket's own lookup, which refuses a name that resolves to a private address.
 */
export class DirectProvider implements DownloadProvider {
  readonly id = "direct";
  readonly name = "HTTPS";
  readonly linkHosts: readonly string[] = [];
  readonly anyHost = true;
  readonly capabilities: ProviderCapabilities = {
    // The queue keeps a part on pause only for a resumable provider; each link says for itself
    // whether it really can.
    anonymous: { maxParallel: 3, resumable: true },
    transferHosts: ANY_HOST,
    slotReleaseMs: 0,
  };

  constructor(private readonly http: DownloadHttp) {}

  matches(url: URL): boolean {
    try {
      assertAllowedUrl(url.href, ANY_HOST);
      return true;
    } catch {
      return false;
    }
  }

  async probe(url: string, signal?: AbortSignal): Promise<ProbeResult> {
    const file = await openRemoteFile(this.http, url, ANY_HOST, signal);
    if (file.kind === "failed") return file;
    const named = !hasExtension(url) && hasExtension(file.url) ? file.url : url;
    return {
      kind: "file",
      name: dispositionName(file.disposition) ?? urlFileName(named),
      size: file.size,
    };
  }

  async resolve(
    url: string,
    _account?: ProviderAccount,
    signal?: AbortSignal,
  ): Promise<ResolveResult> {
    const file = await openRemoteFile(this.http, url, ANY_HOST, signal);
    if (file.kind === "failed") return file;
    return { kind: "ready", url: file.url, headers: {}, resumable: file.resumable };
  }
}
