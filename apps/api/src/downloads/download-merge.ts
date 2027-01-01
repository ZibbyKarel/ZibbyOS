import { type DownloadBatch, type DownloadItem } from "@zibby/contracts";
import { FINISHED, isStopped } from "./download-item";

/* The pure half of taking in a hand edit of a batch file (`DownloadsService.merge`). */

/** JSON with sorted keys: equal content compares equal whatever the key order. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

/** Make `target` hold exactly `source`'s fields, keeping the object (others hold references to it). */
export function replaceContent<T extends object>(target: T, source: T): void {
  for (const key of Object.keys(target))
    if (!(key in source)) delete (target as Record<string, unknown>)[key];
  Object.assign(target, source);
}

/** `was` with the fields a hand edit may change without touching a running attempt. */
export const withEditable = (was: DownloadItem, edited: DownloadItem): DownloadItem => {
  const next = { ...was, position: edited.position, restarts: edited.restarts };
  if (!next.restarts) delete next.restarts;
  return next;
};

/**
 * The edited items that claim a start no approval gave. `trusted`: whether agents cannot have
 * written the file.
 */
export function handStarts(
  live: DownloadBatch,
  edited: DownloadBatch,
  base: DownloadBatch | undefined,
  trusted: boolean,
): DownloadItem[] {
  const baseItems = new Map(base?.items.map((i) => [i.id, i]));
  const before = new Map(base?.items.map((i) => [i.id, canonical(i)]));
  const liveStates = new Map(live.items.map((i) => [i.id, i.state]));
  const claimed: DownloadItem[] = [];
  for (const item of edited.items) {
    const was = baseItems.get(item.id);
    // New unfinished items, new acceptances, changed links, and items put back to `proposed`
    // (a pending approval would start them unseen) are never taken from the edit.
    const handStart =
      was === undefined
        ? item.acceptedAt !== null || !FINISHED.has(item.state)
        : (item.acceptedAt !== null &&
            (was.acceptedAt === null ||
              was.url !== item.url ||
              was.providerId !== item.providerId)) ||
          (item.state === "proposed" && was.state !== "proposed") ||
          // Without the sandbox an edit may only stop an item. `base` can lag behind a pause
          // not yet written, or hold a forged one, so an edited item that is stopped now counts too.
          (!trusted &&
            item.acceptedAt !== null &&
            item.state !== "paused" &&
            !FINISHED.has(item.state) &&
            (item.state !== was.state ||
              (canonical(item) !== before.get(item.id) && isStopped(liveStates.get(item.id)))));
    if (handStart) claimed.push(item);
  }
  return claimed;
}

/** The merged batch: a field's value comes from the file where the edit changed it. */
export function mergedFields(
  live: DownloadBatch,
  edited: DownloadBatch,
  base: DownloadBatch | undefined,
  items: DownloadItem[],
): DownloadBatch {
  const fields: Record<string, unknown> = { items };
  const keys = new Set([...Object.keys(live), ...Object.keys(edited)]);
  for (const key of keys) {
    if (key === "items") continue;
    const fromFile = (edited as Record<string, unknown>)[key];
    const fromBase = (base as Record<string, unknown> | undefined)?.[key];
    const value =
      base === undefined || canonical(fromFile) !== canonical(fromBase)
        ? fromFile
        : (live as Record<string, unknown>)[key];
    if (value !== undefined) fields[key] = value;
  }
  return fields as DownloadBatch;
}
