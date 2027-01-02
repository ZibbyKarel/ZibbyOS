import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TEST_SYSTEM_CONFIG } from "../system/system-config.fixture";
import {
  DATA_TEST_DIR,
  type FreshDataRoot,
  VOLATILE_SEGMENTS,
  adoptStore,
  emptyStore,
  freshDataRoot,
  storePath,
} from "./data-root.fixture";

const roots: FreshDataRoot[] = [];
const fresh = (...args: Parameters<typeof freshDataRoot>) => {
  const root = freshDataRoot(...args);
  roots.push(root);
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0).reverse()) root.cleanup();
});

describe("freshDataRoot", () => {
  it("points ZIBBY_DATA_DIR at a new temp root and restores it on cleanup", () => {
    const previous = process.env.ZIBBY_DATA_DIR;
    const data = freshDataRoot();
    expect(process.env.ZIBBY_DATA_DIR).toBe(data.root);
    expect(data.root.startsWith(tmpdir())).toBe(true);
    data.cleanup();
    expect(process.env.ZIBBY_DATA_DIR).toBe(previous);
    expect(existsSync(data.root)).toBe(false);
  });

  it("always seeds the test system config (heartbeats off)", () => {
    for (const seed of ["none", "config", "all"] as const) {
      const data = fresh({ seed });
      expect(JSON.parse(readFileSync(data.data("system-config.json"), "utf8"))).toEqual(
        TEST_SYSTEM_CONFIG,
      );
    }
  });

  it("config seed copies top-level files only", () => {
    const data = fresh();
    const top = readdirSync(DATA_TEST_DIR, { withFileTypes: true });
    const files = top.filter((e) => e.isFile()).map((e) => e.name);
    expect(readdirSync(data.root).sort()).toEqual(
      [...new Set([...files, "system-config.json"])].sort(),
    );
  });

  it("all seed copies recipes but no volatile subtree", () => {
    const data = fresh({ seed: "all" });
    expect(readdirSync(data.root, { withFileTypes: true }).some((e) => e.isDirectory())).toBe(true);
    const copied = readdirSync(data.root, { recursive: true }) as string[];
    const segments = copied.flatMap((p) => p.split(path.sep));
    expect(segments.filter((s) => VOLATILE_SEGMENTS.has(s))).toEqual([]);
  });

  it("two roots in one file are independent", () => {
    const first = fresh({ seed: "none" });
    writeFileSync(first.data("marker"), "x");
    const second = fresh({ seed: "none" });
    expect(second.root).not.toBe(first.root);
    expect(existsSync(second.data("marker"))).toBe(false);
  });
});

describe("emptyStore / adoptStore", () => {
  it("empties the store's default path and keeps it when it is adopted again", () => {
    fresh({ seed: "none" });
    const dir = emptyStore("AGENTS_DIR");
    writeFileSync(path.join(dir, "a.md"), "x");
    expect(adoptStore("AGENTS_DIR", dir)).toBe(dir);
    expect(readdirSync(dir)).toEqual(["a.md"]);
    emptyStore("AGENTS_DIR");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("never empties the data root itself", () => {
    const data = fresh({ seed: "none" });
    emptyStore("GATE_RULES_DIR");
    expect(existsSync(data.data("system-config.json"))).toBe(true);
  });

  it("refuses a store outside the temp dir and creates nothing there", () => {
    const data = fresh({ seed: "none" });
    const outside = path.resolve(__dirname, "../../data-test");
    process.env.ZIBBY_DATA_DIR = outside;
    expect(() => emptyStore("PROJECTS_DIR")).toThrow(/not inside the temp dir/);
    expect(existsSync(storePath("PROJECTS_DIR"))).toBe(false);
    process.env.ZIBBY_DATA_DIR = data.root;
  });
});
