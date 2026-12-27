import { parseMagnet, shortHash } from "@zibby/contracts";
import { type DnsLookup, systemLookup } from "../../shared/net/ssrf-guard";
import { capRemoteName } from "../remote-name";
import type { TorrentEngine } from "../torrent/torrent-engine";
import { safeTrackers } from "../torrent/trackers";
import type {
  DownloadProvider,
  ProbeResult,
  ProviderAccount,
  ProviderCapabilities,
  ProviderFailure,
  ResolveResult,
} from "./provider";

const NOT_A_MAGNET: ProviderFailure = {
  kind: "failed",
  reason: "not-found",
  message: "not a magnet link with a BitTorrent v1 hash",
  retryable: false,
};

/**
 * BitTorrent through magnet links. Only `resolve` touches the network (tracker DNS), so nothing
 * reaches the swarm before the item is accepted.
 */
export class TorrentProvider implements DownloadProvider {
  readonly id = "torrent";
  readonly name = "Torrent";
  readonly linkHosts: readonly string[] = [];
  readonly linkSchemes = ["magnet"] as const;
  readonly capabilities: ProviderCapabilities = {
    anonymous: { maxParallel: 2, resumable: true },
    transferHosts: [],
    slotReleaseMs: 0,
  };

  constructor(
    private readonly engine: TorrentEngine,
    private readonly lookup: DnsLookup = systemLookup,
  ) {}

  matches(url: URL): boolean {
    return this.canonicalKey(url) !== null;
  }

  canonicalKey(url: URL): string | null {
    return parseMagnet(url.href)?.infoHash ?? null;
  }

  async probe(url: string): Promise<ProbeResult> {
    const magnet = parseMagnet(url);
    if (!magnet) return NOT_A_MAGNET;
    const name = magnet.name ?? `torrent-${shortHash(magnet.infoHash)}`;
    return { kind: "file", name: capRemoteName(name), size: null, unverified: true };
  }

  async resolve(
    url: string,
    _account?: ProviderAccount,
    signal?: AbortSignal,
  ): Promise<ResolveResult> {
    signal?.throwIfAborted();
    const magnet = parseMagnet(url);
    if (!magnet) return NOT_A_MAGNET;
    // DNS cannot be cancelled: an abort stops waiting for it.
    const trackers = await new Promise<string[]>((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      safeTrackers(magnet.trackers, this.lookup).then(resolve, reject);
    });
    return {
      kind: "torrent",
      engine: this.engine,
      source: { infoHash: magnet.infoHash, trackers },
    };
  }
}
