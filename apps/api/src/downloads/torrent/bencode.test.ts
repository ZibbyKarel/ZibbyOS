import { describe, expect, it } from "vitest";
import { decodeBencode } from "./bencode";

const read = (text: string, maxItems = 100, maxDepth = 4) =>
  decodeBencode(Buffer.from(text, "latin1"), { maxItems, maxDepth });

describe("decodeBencode", () => {
  it("reads every kind of value", () => {
    expect(read("i-42e")).toBe(-42);
    expect(read("i0e")).toBe(0);
    expect(read("0:")).toEqual(Buffer.alloc(0));
    expect(read("2:\xff\x00")).toEqual(Buffer.from([255, 0]));
    expect(read("li1el1:aee")).toEqual([1, [Buffer.from("a")]]);
    expect(read("d1:bi1e1:ai2ee")).toEqual(
      new Map([
        ["b", 1],
        ["a", 2],
      ]),
    );
  });

  it("ignores bytes after the value and takes a __proto__ key as a plain entry", () => {
    expect(read("i1egarbage")).toBe(1);
    const map = read("d9:__proto__d5:filesi1eee") as Map<string, unknown>;
    expect([...map.keys()]).toEqual(["__proto__"]);
    expect(({} as { files?: unknown }).files).toBeUndefined();
  });

  it("reports where the values of the outermost dictionary are", () => {
    const text = "d1:ali1ee1:bd1:ci2eee";
    const found: Record<string, string> = {};
    decodeBencode(Buffer.from(text), { maxItems: 9, maxDepth: 9 }, (key, start, end) => {
      found[key] = text.slice(start, end);
    });
    expect(found).toEqual({ a: "li1ee", b: "d1:ci2ee" });
  });

  it.each([
    "",
    "x",
    "l-3:",
    "-1:a",
    "+1:a",
    "01:a",
    "1.5:a",
    "2:a",
    "9999999999999999:a",
    "99999999999999999999999999:a",
    "1",
    "i01e",
    "i-0e",
    "ie",
    "i1",
    "i1.5e",
    `i${2 ** 53}e`,
    `i-${2 ** 53}e`,
    `i${"9".repeat(1000)}e`,
    "l",
    "li1e",
    "d1:a",
    "d1:ae",
    "di1ei2ee",
    "d1:ai1e1:ai2ee",
  ])("refuses %s", (text) => {
    expect(() => read(text)).toThrow(/bad bencode/);
  });

  it("stops at its limits", () => {
    expect(read("lllleeee")).toEqual([[[[]]]]);
    expect(() => read("llllleeeee")).toThrow(/nested/);
    expect(read("li1ei1ee", 3)).toEqual([1, 1]);
    expect(() => read("li1ei1ei1ee", 3)).toThrow(/too many/);
  });
});
