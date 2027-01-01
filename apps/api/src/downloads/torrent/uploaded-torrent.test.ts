import { MAX_LINK_LENGTH, parseMagnet } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import type { TorrentMeta } from "./torrent-engine";
import { magnetOf } from "./uploaded-torrent";

const meta = (name: string): TorrentMeta => ({
  infoHash: "a".repeat(40),
  name,
  pieceLength: 16_384,
  files: [],
  torrentFile: new Uint8Array(),
});

describe("magnetOf", () => {
  it("gives back the hash, the name and the trackers", () => {
    const name = "Film & Co = 100% &amp; žluťoučký.mkv";
    const trackers = ["udp://t.example:80/a?x=1&y=2", "https://b.example/announce"];
    expect(parseMagnet(magnetOf(meta(name), trackers))).toEqual({
      infoHash: "a".repeat(40),
      name,
      trackers,
    });
  });

  it("stays within the longest link with 200 long trackers", () => {
    const trackers = Array.from(
      { length: 200 },
      (_, i) => `udp://t${i}.example/${"é".repeat(300)}`,
    );
    const link = magnetOf(meta("Pack"), trackers);
    expect(link.length).toBeLessThanOrEqual(MAX_LINK_LENGTH);
    expect(parseMagnet(link)?.name).toBe("Pack");
    expect(parseMagnet(link)?.trackers.length).toBeGreaterThan(1);
  });
});
