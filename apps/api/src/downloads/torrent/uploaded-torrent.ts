import { MAX_LINK_LENGTH } from "@zibby/contracts";
import type { TorrentMeta } from "./torrent-engine";

/** The magnet link of a torrent, with as many trackers as fit into a link. */
export function magnetOf(meta: TorrentMeta, trackers: readonly string[]): string {
  let link = `magnet:?xt=urn:btih:${meta.infoHash}`;
  for (const [key, value] of [["dn", meta.name], ...trackers.map((t) => ["tr", t])]) {
    const next = `${link}&${new URLSearchParams([[key as string, value as string]])}`;
    if (next.length <= MAX_LINK_LENGTH) link = next;
  }
  return link;
}
