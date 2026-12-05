import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tailFile } from "./chat-turn-tail";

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
});
