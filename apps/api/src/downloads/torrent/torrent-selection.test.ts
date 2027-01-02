import { describe, expect, it } from "vitest";
import { InvalidTorrentError, type TorrentMeta } from "./torrent-engine";
import { pieceBytes, planSelection } from "./torrent-selection";

const file = (name: string, length: number, padding = false) => ({
  path: [name],
  length,
  padding,
});
const meta: TorrentMeta = {
  infoHash: "a".repeat(40),
  name: "p",
  pieceLength: 4,
  files: [file("a", 6), file(".pad", 2, true), file("b", 3), file("c", 0)],
  torrentFile: new Uint8Array(),
};

describe("planSelection", () => {
  it("takes every real file when nothing is chosen", () => {
    expect(planSelection(meta)).toEqual({ files: [0, 2, 3], size: 9, fileCount: 3 });
  });

  it("takes the chosen files in order", () => {
    expect(planSelection(meta, [2])).toEqual({ files: [2], size: 3, fileCount: 1 });
    expect(planSelection(meta, [2, 0]).files).toEqual([0, 2]);
  });

  it.each([[[]], [[1]], [[4]], [[0, 0]], [[-1]], [[1.5]], [[3]]])("refuses %j", (selected) => {
    expect(() => planSelection(meta, selected)).toThrow(InvalidTorrentError);
  });
});

describe("pieceBytes", () => {
  it.each([
    [[0], [4, 2, 0]],
    [[2], [0, 0, 3]],
    [
      [0, 2, 3],
      [4, 2, 3],
    ],
  ])("counts the bytes of files %j in each piece", (files, expected) => {
    expect([...pieceBytes(meta, files)]).toEqual(expected);
    expect(expected.reduce((a, b) => a + b)).toBe(planSelection(meta, files).size);
  });
});
