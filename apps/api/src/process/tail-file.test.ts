import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tailFile } from "./tail-file";

let dir: string;
let file: string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "turn-tail-"));
  file = path.join(dir, "a.out");
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("tailFile", () => {
  it("emits whole lines in order across split chunks", async () => {
    const lines: string[] = [];
    await fs.writeFile(file, "one\ntw");
    const t = tailFile(file, (l) => lines.push(l), { pollMs: 10 });
    await sleep(60);
    expect(lines).toEqual(["one"]);
    await fs.appendFile(file, "o\nthree\n");
    await sleep(60);
    expect(lines).toEqual(["one", "two", "three"]);
    await t.stop();
  });

  it("drain flushes an unterminated final line", async () => {
    const lines: string[] = [];
    await fs.writeFile(file, "a\nb");
    const t = tailFile(file, (l) => lines.push(l), { pollMs: 1000 });
    await t.drain();
    expect(lines).toEqual(["a", "b"]);
    await t.stop();
  });

  it("starts at fromOffset, skipping what a replay already consumed", async () => {
    const lines: string[] = [];
    await fs.writeFile(file, "old\nnew\n");
    const t = tailFile(file, (l) => lines.push(l), { pollMs: 10, fromOffset: 4 });
    await sleep(60);
    expect(lines).toEqual(["new"]);
    await t.stop();
  });

  it("picks up a file created after start", async () => {
    const lines: string[] = [];
    const t = tailFile(file, (l) => lines.push(l), { pollMs: 10 });
    await sleep(30);
    await fs.writeFile(file, "late\n");
    await sleep(80);
    expect(lines).toEqual(["late"]);
    await t.stop();
  });

  it("stop ends polling", async () => {
    const lines: string[] = [];
    await fs.writeFile(file, "a\n");
    const t = tailFile(file, (l) => lines.push(l), { pollMs: 10 });
    await sleep(50);
    await t.stop();
    await fs.appendFile(file, "b\n");
    await sleep(60);
    expect(lines).toEqual(["a"]);
  });

  it("does not corrupt a multi-byte char split across two appends", async () => {
    const lines: string[] = [];
    const bytes = Buffer.from("žluťoučký 😀\n", "utf8");
    const cut = bytes.indexOf(0xc5) + 1; // mid "ž"
    const emojiCut = bytes.length - 3; // mid emoji
    await fs.writeFile(file, bytes.subarray(0, cut));
    const t = tailFile(file, (l) => lines.push(l), { pollMs: 10 });
    await sleep(40);
    await fs.appendFile(file, bytes.subarray(cut, emojiCut));
    await sleep(40);
    await fs.appendFile(file, bytes.subarray(emojiCut));
    await sleep(60);
    expect(lines).toEqual(["žluťoučký 😀"]);
    await t.stop();
  });

  it("keeps going when onLine throws", async () => {
    const lines: string[] = [];
    await fs.writeFile(file, "a\nb\n");
    const t = tailFile(
      file,
      (l) => {
        lines.push(l);
        if (l === "a") throw new Error("boom");
      },
      { pollMs: 10 },
    );
    await sleep(60);
    expect(lines).toEqual(["a", "b"]);
    await t.stop();
  });

  it("reports byte-exact endOffset for multi-byte lines split across writes", async () => {
    const seen: Array<[string, number]> = [];
    const bytes = Buffer.from("žluťoučký 😀\nďábel\n", "utf8");
    const cut = bytes.indexOf(0xc5) + 1;
    const emojiCut = bytes.indexOf(0xf0) + 2;
    await fs.writeFile(file, bytes.subarray(0, cut));
    const t = tailFile(file, (l, end) => seen.push([l, end]), { pollMs: 10 });
    await sleep(40);
    await fs.appendFile(file, bytes.subarray(cut, emojiCut));
    await sleep(40);
    await fs.appendFile(file, bytes.subarray(emojiCut));
    await sleep(60);
    const first = Buffer.byteLength("žluťoučký 😀\n");
    expect(seen).toEqual([
      ["žluťoučký 😀", first],
      ["ďábel", bytes.length],
    ]);
    await t.stop();
  });

  it("an invalid UTF-8 byte does not shift later endOffsets", async () => {
    const seen: Array<[string, number]> = [];
    await fs.writeFile(
      file,
      Buffer.concat([Buffer.from("a"), Buffer.from([0xff]), Buffer.from("b\nnext\n")]),
    );
    const t = tailFile(file, (l, end) => seen.push([l, end]), { pollMs: 10 });
    await sleep(60);
    expect(seen.map(([, e]) => e)).toEqual([4, 9]);
    expect(seen[1]![0]).toBe("next");
    await t.stop();
  });

  it("drain flushes an unterminated final line with endOffset at EOF", async () => {
    const seen: Array<[string, number]> = [];
    await fs.writeFile(file, "a\nbé");
    const t = tailFile(file, (l, end) => seen.push([l, end]), { pollMs: 1000 });
    await t.drain();
    expect(seen).toEqual([
      ["a", 2],
      ["bé", 5],
    ]);
    await t.stop();
  });

  it("resumes from a previous endOffset with no repeat", async () => {
    const seen: Array<[string, number]> = [];
    await fs.writeFile(file, "one\ntwö\nthree\n");
    const t1 = tailFile(file, (l, end) => seen.push([l, end]), { pollMs: 10 });
    await sleep(60);
    await t1.stop();
    const resumed: string[] = [];
    const t2 = tailFile(file, (l) => resumed.push(l), { pollMs: 10, fromOffset: seen[1]![1] });
    await sleep(60);
    await t2.stop();
    expect(resumed).toEqual(["three"]);
  });

  it("bounds each read by maxReadBytes yet emits whole lines in order", async () => {
    const long = "x".repeat(100);
    const count = (5 * 1024 * 1024) / 16;
    const filler = "yyyyyyyyyyyyyyy\n".repeat(count);
    await fs.writeFile(file, `${long}\n${filler}last\n`);
    const lines: string[] = [];
    const t = tailFile(file, (l) => lines.push(l), { pollMs: 10, maxReadBytes: 16 });
    await t.drain();
    await t.stop();
    expect(lines[0]).toBe(long);
    expect(lines.length).toBe(count + 2);
    expect(lines.at(-1)).toBe("last");
  });
});
