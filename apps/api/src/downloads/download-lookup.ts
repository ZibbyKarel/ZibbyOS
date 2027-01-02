import * as path from "node:path";
import { type DownloadItem } from "@zibby/contracts";
import { assertWritableFile } from "./destination";
import { DownloadError } from "./download-error";
import { toNetworkError } from "./download-http";
import { iso, setItem } from "./download-item";
import { type DownloadProvider, type ProbeResult } from "./providers/provider";
import { urlFileName } from "./remote-file";
import { stableFileName } from "./torrent/torrent-transfer";

/** Looking links up before and during their download. */

/** Most lookups at once per provider; a provider that allows fewer transfers gets that many. */
const PROBE_PARALLEL = 4;

export interface LookupContext {
  home: string;
  deniedRoots: () => Promise<string[]>;
}

/** One item per link, looked up by provider a few at a time; items keep the links' order. */
export async function lookUpAll(
  urls: readonly { url: string; provider: DownloadProvider }[],
  lookUp1: (id: string, url: string, provider: DownloadProvider) => Promise<DownloadItem>,
): Promise<DownloadItem[]> {
  const items: DownloadItem[] = new Array(urls.length);
  // ponytail: the limit holds within one batch; parallel batches can still add up.
  const lookUp = async (provider: DownloadProvider) => {
    const mine = urls.flatMap((link, i) => (link.provider === provider ? [i] : []));
    const worker = async () => {
      for (let i = mine.shift(); i !== undefined; i = mine.shift()) {
        const { url } = urls[i] as (typeof urls)[number];
        items[i] = await lookUp1(String(i + 1), url, provider);
      }
    };
    const parallel = Math.min(PROBE_PARALLEL, provider.capabilities.anonymous.maxParallel);
    await Promise.all(Array.from({ length: parallel }, worker));
  };
  await Promise.all([...new Set(urls.map((link) => link.provider))].map(lookUp));
  return items;
}

export async function proposeItem(
  id: string,
  url: string,
  provider: DownloadProvider,
  destination: string,
  agent: string | undefined,
  context: LookupContext,
): Promise<DownloadItem> {
  const now = iso(Date.now());
  const item: DownloadItem = {
    id,
    providerId: provider.id,
    url,
    name: "download",
    size: null,
    state: "proposed",
    acceptedAt: null,
    receivedBytes: 0,
    bytesPerSec: null,
    wait: null,
    error: null,
    retries: 0,
    partPath: null,
    path: null,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
  };
  // A lookup would send a request to an address the agent chose, a way to send data out: it waits
  // for the approval (every attempt looks the file up first).
  if (agent !== undefined && provider.anyHost)
    return { ...item, name: stableFileName(urlFileName(url)) };
  try {
    await probeItem(item, provider, destination, context);
  } catch (error) {
    const { reason, message, retryable } = toNetworkError(error);
    // A passing problem leaves a proposal whose file is looked up again when it runs.
    setItem(item, {
      error: { reason, message },
      ...(retryable ? {} : { state: "failed" as const, finishedAt: now }),
    });
  }
  return item;
}

/** Fill in name and size; throws when the file is gone, refused or no longer the same. */
export async function probeItem(
  item: DownloadItem,
  provider: DownloadProvider,
  destination: string,
  { home, deniedRoots }: LookupContext,
  signal?: AbortSignal,
): Promise<Extract<ProbeResult, { kind: "file" }>> {
  const found = await provider.probe(item.url, signal);
  if (found.kind === "failed")
    throw new DownloadError(found.reason, found.message, found.retryable, false, found.maxRetries);
  if (item.size !== null && found.size !== null && found.size !== item.size)
    throw new DownloadError("file-changed", "the file changed since it was proposed", false);
  if (item.size === null)
    setItem(item, {
      name: stableFileName(found.name),
      size: found.size,
      ...(found.size === null && found.approxSize ? { approxSize: found.approxSize } : {}),
    });
  await assertWritableFile(path.join(destination, item.name), home, await deniedRoots());
  return found;
}
