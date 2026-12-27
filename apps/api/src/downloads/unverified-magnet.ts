import { type DownloadItem, parseMagnet, shortHash } from "@zibby/contracts";

/**
 * The info hash of a magnet whose name still comes from the link alone (`dn`: anybody can write it).
 * `null` once the metadata gave the size, and for every other link.
 */
export const unverifiedInfoHash = (item: DownloadItem): string | null =>
  item.size === null ? (parseMagnet(item.url)?.infoHash ?? null) : null;

/** What an approval line adds for such a magnet; empty for every other item. */
export function unverifiedNote(item: DownloadItem): string {
  const hash = unverifiedInfoHash(item);
  return hash ? ` · name unverified, hash ${shortHash(hash)}` : "";
}
