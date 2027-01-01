import type {
  DownloadBatch,
  DownloadItem,
  DownloadItemState,
  DownloadProviderInfo,
} from "@zibby/contracts";
import { parseMagnet, shortHash } from "@zibby/contracts";

/** Providers that deliver the site's own transcode of a video, not the uploaded file. */
export const REENCODED_PROVIDERS: ReadonlySet<string> = new Set(["prehrajto", "hellspy"]);

export interface DownloadEntry {
  batch: DownloadBatch;
  item: DownloadItem;
}

/** Where an item's files live: its own folder, else the batch's. */
export const folderOf = (batch: DownloadBatch, item: DownloadItem) =>
  item.destination ?? batch.destination;

export const entryKey = ({ batch, item }: DownloadEntry) => `${batch.id}/${item.id}`;

const FINISHED: ReadonlySet<DownloadItemState> = new Set(["done", "failed", "cancelled"]);

export const isFinished = (item: DownloadItem) => FINISHED.has(item.state);

/** Paused by hand, or held by the global stop: a resume starts it. */
export const canResume = (item: DownloadItem) =>
  item.state === "paused" ||
  (item.state === "waiting" && item.wait?.reason === "downloads-stopped");

/** A batch that still waits for the operator's approval. */
export const isProposal = (batch: DownloadBatch) =>
  batch.startedAt === null &&
  batch.approvalId !== null &&
  batch.items.some((i) => i.state === "proposed");

/** Items of started batches (and of dead proposals), oldest batch first — the API lists newest first. */
export function entriesOf(batches: readonly DownloadBatch[]): DownloadEntry[] {
  return [...batches]
    .reverse()
    .filter((batch) => !isProposal(batch))
    .flatMap((batch) => batch.items.map((item) => ({ batch, item })));
}

/**
 * Waiting for its turn, not for its own timer (a retry, a provider's quiet hours): such an item
 * counts down instead, and others overtake it.
 */
const inQueue = (item: DownloadItem) =>
  item.state === "queued" ||
  (item.state === "waiting" &&
    (!item.wait ||
      item.wait.reason === "slots" ||
      item.wait.reason === "zibby-paused" ||
      item.wait.reason === "downloads-stopped"));

/**
 * A global stop would throw away progress: a file is running, has bytes, and its provider cannot
 * resume. ponytail: ignores account-mode resume (DownloadItemRow checks it); may warn when not needed
 */
export function stopLosesProgress(
  batches: readonly DownloadBatch[],
  providers: readonly DownloadProviderInfo[],
): boolean {
  return entriesOf(batches).some(
    ({ item }) =>
      (item.state === "resolving" || item.state === "downloading") &&
      item.receivedBytes > 0 &&
      providers.find((p) => p.id === item.providerId)?.resumable !== true,
  );
}

/**
 * The place of every item that waits for its turn, 1-based. The queue starts items in the order
 * they were accepted into the queue (`acceptedAt`), then as listed in their batch.
 */
export function queuePositions(batches: readonly DownloadBatch[]): Map<string, number> {
  const waiting = entriesOf(batches)
    .filter(({ item }) => inQueue(item))
    .sort((a, b) => (a.item.acceptedAt ?? "").localeCompare(b.item.acceptedAt ?? ""));
  return new Map(waiting.map((entry, i) => [entryKey(entry), i + 1]));
}

const RANK: Record<DownloadItemState, number> = {
  downloading: 0,
  resolving: 0,
  queued: 1,
  waiting: 1,
  paused: 2,
  "needs-operator": 2,
  proposed: 3,
  done: 4,
  failed: 4,
  cancelled: 4,
};

/** Unfinished items: running, the queue in its order, those on a timer, those standing still. */
export function activeEntries(batches: readonly DownloadBatch[]): DownloadEntry[] {
  const positions = queuePositions(batches);
  const rank = ({ item }: DownloadEntry) =>
    item.state === "waiting" && !inQueue(item) ? 1.5 : RANK[item.state];
  return entriesOf(batches)
    .filter(({ item }) => !isFinished(item))
    .sort(
      (a, b) =>
        rank(a) - rank(b) || (positions.get(entryKey(a)) ?? 0) - (positions.get(entryKey(b)) ?? 0),
    );
}

/** Finished items, the latest first. */
export function historyEntries(batches: readonly DownloadBatch[]): DownloadEntry[] {
  const at = ({ item }: DownloadEntry) => item.finishedAt ?? item.updatedAt;
  return entriesOf(batches)
    .filter(({ item }) => isFinished(item))
    .sort((a, b) => at(b).localeCompare(at(a)));
}

/** Control, zero-width and bidi characters, as the server strips them: they can fake an extension. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/**
 * What a collected link is called: a magnet by its (remote, unverified) name, else its short hash;
 * any other link is its own label. Render as text only.
 */
export function linkLabel(url: string): string {
  const magnet = parseMagnet(url);
  if (!magnet) return url;
  return magnet.name?.replace(INVISIBLE, "").trim() || `torrent-${shortHash(magnet.infoHash)}`;
}

const UNITS = ["B", "kB", "MB", "GB", "TB"] as const;

/** Decimal units, like the server's approval text and the agent tools. */
export function formatBytes(bytes: number, locale: string): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toLocaleString(locale, { maximumFractionDigits: digits })} ${UNITS[unit]}`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

/** Sum of the known sizes, plus how many sizes are unknown. */
export function totalSize(items: readonly DownloadItem[]) {
  return {
    bytes: items.reduce((sum, i) => sum + (i.size ?? 0), 0),
    unknown: items.filter((i) => i.size === null).length,
  };
}

/** What the overall ring covers: non-failed/cancelled items of batches that still have an active item. */
export function overallEntries(batches: readonly DownloadBatch[]): DownloadEntry[] {
  const live = new Set(activeEntries(batches).map((e) => e.batch.id));
  return entriesOf(batches).filter(
    ({ batch, item }) =>
      live.has(batch.id) && item.state !== "failed" && item.state !== "cancelled",
  );
}

/** The overall gauge: bytes received over bytes expected (items of unknown size left out of the ratio, but counted in the files). */
export function overallProgress(entries: readonly DownloadEntry[]): {
  ratio: number;
  done: number;
  total: number;
} {
  const sized = entries.filter(({ item }) => item.size);
  const size = sized.reduce((sum, { item }) => sum + (item.size ?? 0), 0);
  const received = sized.reduce((sum, { item }) => sum + item.receivedBytes, 0);
  return {
    ratio: size ? Math.min(1, received / size) : 0,
    done: entries.filter(({ item }) => item.state === "done").length,
    total: entries.length,
  };
}

/** A size for display: the real one, else a hoster's rounded one marked approximate, else why there is none. */
export function sizeLabel(
  item: DownloadItem,
  locale: string,
  t: (key: "approxSize" | "sizePending" | "unknownSize", values?: { size: string }) => string,
): string {
  if (item.size !== null) return formatBytes(item.size, locale);
  if (item.approxSize !== undefined)
    return t("approxSize", { size: formatBytes(item.approxSize, locale) });
  return t(isFinished(item) ? "unknownSize" : "sizePending");
}
