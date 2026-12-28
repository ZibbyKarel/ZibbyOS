import { describe, expect, it, vi } from "vitest";
import { InvalidTorrentError } from "./torrent-engine";
import { readTorrentFile } from "./torrent-file";

vi.stubGlobal("Function", function () {
  return (specifier: string) => import(/* @vite-ignore */ specifier);
});
const { WebTorrentEngine } = await import("./webtorrent-engine");
vi.unstubAllGlobals();

const engine = new WebTorrentEngine();
const latin1 = (text: string) => Buffer.from(text, "latin1");
const str = (text: string) => `${text.length}:${text}`;
const PIECE = `12:piece lengthi16384e6:pieces20:${"x".repeat(20)}`;
const INFO = `d6:lengthi5e4:name1:a${PIECE}e`;
const pack = (entries: string, name = "p") =>
  `d4:infod5:filesl${entries}e4:name${str(name)}${PIECE}ee`;
const entry = (path: string) => `d6:lengthi1e4:pathl${str(path)}ee`;

describe("readTorrentFile", () => {
  it("keeps the info dictionary only, with the same info hash", async () => {
    const full = latin1(
      `d8:announce${str("udp://a.example:80")}13:announce-listll${str("udp://a.example:80").slice(0)}el${str("https://b.example/x")}ee7:comment2:hi4:info${INFO}8:url-list${str("http://seed.example/")}e`,
    );
    const { torrentFile, trackers, isPrivate } = readTorrentFile(full);
    expect(Buffer.from(torrentFile).toString("latin1")).toBe(`d4:info${INFO}e`);
    expect((await engine.parse(torrentFile)).infoHash).toBe((await engine.parse(full)).infoHash);
    expect(trackers).toEqual(["udp://a.example:80", "https://b.example/x"]);
    expect(isPrivate).toBe(false);
  });

  it("reads the private flag", () => {
    const flagged = (value: string) =>
      readTorrentFile(latin1(`d4:infod4:name1:a7:private${value}ee`)).isPrivate;
    expect(flagged("i1e")).toBe(true);
    expect(flagged("1:1")).toBe(true);
    expect(flagged("i0e")).toBe(false);
  });

  it("returns at most 20 trackers and skips what is none", () => {
    const list = Array.from({ length: 50 }, (_, i) => `l${str(`udp://t${i}.example:80`)}e`).join(
      "",
    );
    const file = `d13:announce-listli1ed1:ai1ee${list}e4:infod4:name1:aee`;
    expect(readTorrentFile(latin1(file)).trackers).toHaveLength(20);
  });
});

/** Everything here once reached `parse-torrent` in the API's own process. */
describe("hostile torrent files", () => {
  const MB = 1024 * 1024;
  const deep = 1_000_000;
  const hostile: [string, () => string][] = [
    ["nothing", () => ""],
    ["a negative length in a list", () => "l-3:"],
    ["a negative length inside info", () => "d4:infod4:name-9:aee"],
    ["a bare info hash", () => "x".repeat(20)],
    ["no info", () => "d1:ai1ee"],
    ["info that is no dictionary", () => "d4:infoli1eee"],
    ["two infos", () => `d4:info${INFO}4:info${INFO}e`],
    ["duplicate keys in info", () => `d4:infod4:name1:a4:name1:b${PIECE}ee`],
    ["unsorted keys in info", () => `d4:infod4:name1:a6:lengthi5e${PIECE}ee`],
    ["a million nested lists", () => "l".repeat(deep)],
    ["a million nested lists in info", () => `d4:infod1:a${"l".repeat(deep)}${"e".repeat(deep)}ee`],
    ["a declared length of 9 PB", () => "d4:info8999999999999999:"],
    ["a length that is no safe integer", () => `d4:info${"9".repeat(500)}:`],
    ["an integer without end", () => `d4:infodi${"1".repeat(5 * MB)}`],
    ["two million empty items", () => `d4:infod1:al${"0:".repeat(2 * MB)}eee`],
    ["250,000 values in a good file", () => `d4:info${INFO}1:zl${"0:".repeat(250_000)}ee`],
    ["10,001 files", () => pack(entry("a").repeat(10_001))],
    [
      "a name of 1 MB in front of 10,000 files",
      () => pack(entry("a").repeat(10_000), "n".repeat(MB)),
    ],
    [
      "files hidden behind __proto__",
      () => `d4:infod9:__proto__d5:filesl${entry("a").repeat(20_000)}ee4:name1:p${PIECE}ee`,
    ],
    [
      "files hidden behind a byte order mark",
      () => `d4:infod4:name1:p${PIECE}8:\xef\xbb\xbffilesl${entry("a").repeat(20_000)}eee`,
    ],
  ];

  it.each(hostile)("refuses %s, fast and in little memory", async (_name, make) => {
    const bytes = latin1(make());
    const before = process.memoryUsage().rss;
    const start = performance.now();
    await expect(engine.parse(bytes)).rejects.toBeInstanceOf(InvalidTorrentError);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(process.memoryUsage().rss - before).toBeLessThan(250 * MB);
  });

  it("refuses a good file cut anywhere", async () => {
    const good = `d4:info${INFO}e`;
    await expect(engine.parse(latin1(good))).resolves.toMatchObject({ name: "a" });
    for (let end = 0; end < good.length; end++)
      await expect(engine.parse(latin1(good.slice(0, end))), `${end}`).rejects.toBeInstanceOf(
        InvalidTorrentError,
      );
  });

  it("passes exactly 10,000 files", async () => {
    const meta = await engine.parse(latin1(pack(entry("a").repeat(10_000))));
    expect(meta.files).toHaveLength(10_000);
  });

  it("reads names that are not UTF-8: old torrents have them", async () => {
    const meta = await engine.parse(latin1(pack(entry("\xff\xfe") + entry("b"), "\xe9")));
    expect(meta.name).toBe("\ufffd");
    expect(meta.files[0]?.path).toEqual(["\ufffd\ufffd"]);
  });
});
