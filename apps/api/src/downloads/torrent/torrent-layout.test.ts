import { describe, expect, it } from "vitest";

import { DownloadError } from "../download-error";
import type { TorrentFileEntry, TorrentMeta } from "./torrent-engine";
import { planLayout } from "./torrent-layout";

const file = (path: string[], length = 1): TorrentFileEntry => ({ path, length, padding: false });
const pad = (length: number): TorrentFileEntry => ({
  path: [".pad", String(length)],
  length,
  padding: true,
});

const meta = (files: TorrentFileEntry[], name = "t"): TorrentMeta => ({
  infoHash: "0".repeat(40),
  name,
  pieceLength: 16_384,
  files,
  torrentFile: new Uint8Array(),
});

const paths = (...list: string[][]) => planLayout(meta(list.map((p) => file(p)))).paths;

const many = (count: number) => Array.from({ length: count }, (_, i) => file([`f${i}`]));
const deep = (count: number) => Array.from({ length: count }, () => "d");

describe("planLayout", () => {
  it("keeps traversal inside the folder", () => {
    const layout = planLayout(
      meta([file(["..", "..", "x.sh"]), file(["a", "/b"]), file([".", ""])], "../../etc"),
    );
    expect(layout.name).not.toMatch(/\/|\.\./);
    for (const planned of layout.paths) {
      const segments = planned.split("/");
      expect(segments[0]).toBe("content");
      expect(segments).not.toContain("..");
      expect(segments).not.toContain(".");
      expect(segments).not.toContain("");
    }
  });

  it("strips the characters the store would strip", () => {
    const layout = planLayout(
      meta([file(['a<>:"\\|?*\u0001b', "c/d\u007f"]), file(["e"])], 'n<>:"/\\|?*'),
    );
    for (const segment of [layout.name, ...layout.paths.flatMap((p) => p.split("/"))])
      expect(segment).not.toMatch(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/);
  });

  it("numbers files that differ only in case", () => {
    expect(paths(["A.txt"], ["a.TXT"])).toEqual(["content/A.txt", "content/a (1).TXT"]);
  });

  it("numbers names that collide after sanitising or Unicode case folding", () => {
    expect(paths(["a:b"], ["a_b"], ["a_b"])).toEqual([
      "content/a_b",
      "content/a_b (1)",
      "content/a_b (2)",
    ]);
    expect(paths(["straße"], ["STRASSE"])).toEqual(["content/straße", "content/STRASSE (1)"]);
  });

  it.each([
    ["ß", "ẞ"],
    ["\u00e9", "e\u200b\u0301"],
  ])("treats %s and %s as one name, for files and folders", (first, second) => {
    const [a, b] = paths([first], [second]);
    expect(a).toBe(`content/${first}`);
    expect(b).toMatch(/ \(1\)$/);
    expect(paths([first, "a"], [second, "b"])).toEqual([
      `content/${first}/a`,
      `content/${first}/b`,
    ]);
    expect(paths([first], [second, "b"])[1]).toMatch(/ \(1\)\/b$/);
  });

  it("a numbered name never takes a real one", () => {
    expect(paths(["a (1)"], ["a"], ["a"])).toEqual(["content/a (1)", "content/a", "content/a (2)"]);
  });

  it("a folder never takes a file's name", () => {
    expect(paths(["x"], ["X", "y"], ["X", "z"])).toEqual([
      "content/x",
      "content/X (1)/y",
      "content/X (1)/z",
    ]);
  });

  it("a file never takes a folder's name", () => {
    expect(paths(["X", "y"], ["x"])).toEqual(["content/X/y", "content/x (1)"]);
  });

  it("folders that differ only in case merge", () => {
    expect(paths(["D", "1"], ["d", "2"])).toEqual(["content/D/1", "content/D/2"]);
  });

  it("one real file is a plain file even inside a folder", () => {
    const layout = planLayout(meta([file(["sub", "film.mkv"], 10), pad(6)], "Film"));
    expect(layout).toEqual({
      name: "film.mkv",
      isFolder: false,
      size: 16,
      fileCount: 1,
      paths: ["content/film.mkv", "pad/1"],
    });
  });

  it("counts padding in size but not in fileCount", () => {
    const layout = planLayout(meta([file(["a"], 10), pad(6), file(["b"], 3)], "Show: S1"));
    expect(layout).toEqual({
      name: "Show_ S1",
      isFolder: true,
      size: 19,
      fileCount: 2,
      paths: ["content/a", "pad/1", "content/b"],
    });
  });

  it("plans zero-length files like any other", () => {
    const layout = planLayout(
      meta([file(["first?"], 0), file(["a"], 5), file(["mid"], 0), file(["b"], 5), file(["z"], 0)]),
    );
    expect(layout.fileCount).toBe(5);
    expect(layout.size).toBe(10);
    expect(layout.paths).toEqual([
      "content/first_",
      "content/a",
      "content/mid",
      "content/b",
      "content/z",
    ]);
  });

  it.each<[string, TorrentFileEntry[]]>([
    ["no files", []],
    ["only padding", [pad(5)]],
    ["5001 files", many(5001)],
    ["10001 entries", [...many(2), ...Array.from({ length: 9999 }, () => pad(1))]],
    ["an empty path", [file([]), file(["a"])]],
    ["17 segments", [file(deep(17)), file(["a"])]],
    ["17 segments in a single file", [file(deep(17))]],
    ["a path over 800 bytes", [file(Array<string>(9).fill("s".repeat(100))), file(["a"])]],
    ["length -1", [file(["a"], -1), file(["b"], 5)]],
    ["length 1.5", [file(["a"], 1.5)]],
    [
      "a sum above MAX_SAFE_INTEGER",
      [file(["a"], Number.MAX_SAFE_INTEGER), file(["b"], Number.MAX_SAFE_INTEGER)],
    ],
    ["all lengths 0", [file(["a"], 0), file(["b"], 0)]],
  ])("refuses %s", (_case, files) => {
    let thrown: unknown;
    try {
      planLayout(meta(files));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DownloadError);
    expect(thrown).toMatchObject({ reason: "invalid-torrent", retryable: false });
  });

  it("counts only real files against 5000, and every entry against 10000", () => {
    const padded = many(5000).flatMap((entry) => [entry, pad(1)]);
    expect(planLayout(meta(padded))).toMatchObject({ fileCount: 5000, size: 10_000 });
  });

  it("accepts exactly 5000 files and 16 segments", () => {
    expect(planLayout(meta(many(5000))).fileCount).toBe(5000);
    expect(paths(deep(16), ["a"])[0]).toBe(`content/${deep(16).join("/")}`);
  });
});
