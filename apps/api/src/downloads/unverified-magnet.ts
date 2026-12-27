import { type DownloadItem, parseMagnet, shortHash } from "@zibby/contracts";

/**
 * The info hash of a magnet whose name still comes from the link alone (`dn`: anybody can write it).
 * `null` once the metadata gave the size, and for every other link.
 */
export const unverifiedInfoHash = (item: DownloadItem): string | null =>
  item.size === null ? (parseMagnet(item.url)?.infoHash ?? null) : null;

/**
 * Whether the name is only what the link claims: such a magnet, or a direct link nobody looked up yet
 * (a lookup always gives its size).
 */
export const isNameUnverified = (item: DownloadItem): boolean =>
  unverifiedInfoHash(item) !== null || (item.providerId === "direct" && item.size === null);

/** What an approval line adds for such an item; empty for every other one. */
export function unverifiedNote(item: DownloadItem): string {
  if (!isNameUnverified(item)) return "";
  const hash = unverifiedInfoHash(item);
  return ` · name unverified${hash ? `, hash ${shortHash(hash)}` : ""}`;
}
