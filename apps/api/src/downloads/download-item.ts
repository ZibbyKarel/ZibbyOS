import { type DownloadBatch, type DownloadItem, type DownloadItemState } from "@zibby/contracts";
import { DownloadError } from "./download-error";
import { DownloadInvalidError } from "./downloads.errors";

/* Pure helpers about items of the download queue. */

export const FINISHED: ReadonlySet<DownloadItemState> = new Set(["done", "failed", "cancelled"]);
/** Waits for the operator, has ended or is gone: nothing but the operator sets it running. */
export const isStopped = (state: DownloadItemState | undefined) =>
  state === undefined || state === "paused" || state === "needs-operator" || FINISHED.has(state);
export const RETRYABLE: ReadonlySet<DownloadItemState> = new Set([
  "failed",
  "cancelled",
  "needs-operator",
]);
export const PAUSABLE: ReadonlySet<DownloadItemState> = new Set([
  "queued",
  "resolving",
  "downloading",
  "waiting",
]);

/** Host of a link, or `""` when it is not a URL. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** Human-readable size. */
export function formatSize(bytes: number | null): string {
  if (bytes === null) return "unknown size";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const step = Math.min(Math.floor(Math.log10(Math.max(bytes, 1)) / 3), units.length - 1);
  return `${(bytes / 1000 ** step).toFixed(step === 0 ? 0 : 1)} ${units[step]}`;
}

export const isProposed = (item: DownloadItem) => item.state === "proposed";

export const iso = (ms: number) => new Date(ms).toISOString();

/** Queue order: the lowest starts first ({@link DownloadItem.position}, else the start time). */
export const queueOrder = (item: DownloadItem) =>
  item.position ?? Date.parse(item.acceptedAt ?? "");

/** Merge `patch` into the item; peers only mean something while it downloads. */
export function setItem(item: DownloadItem, patch: Partial<DownloadItem>): void {
  Object.assign(item, patch, { updatedAt: iso(Date.now()) });
  if (item.state !== "downloading") delete item.peers;
}

/** Where an item's files live: its own folder, else the batch's. */
export function folderOf(batch: DownloadBatch, item: DownloadItem): string {
  return item.destination ?? batch.destination;
}

export function rethrowInvalid(error: unknown): never {
  if (error instanceof DownloadError)
    throw new DownloadInvalidError(`Folder not allowed: ${error.message}`);
  throw error;
}
