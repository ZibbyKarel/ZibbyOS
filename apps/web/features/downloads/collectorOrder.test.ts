import { describe, expect, it } from "vitest";
import { blocksOf, dropBefore, selectedBlocks, stepOrder } from "./collectorOrder";

// a, [p: b c], d, [q: e]
const entries = [
  { id: "a" },
  { id: "b", packageId: "p" },
  { id: "c", packageId: "p" },
  { id: "d" },
  { id: "e", packageId: "q" },
];

describe("collector order", () => {
  it("groups loose links and packages into top-level blocks", () => {
    expect(blocksOf(entries)).toEqual([["a"], ["b", "c"], ["d"], ["e"]]);
  });

  it("drops the moved links, in displayed order, before the target", () => {
    expect(dropBefore(entries, ["d", "b"], "a")).toEqual(["b", "d", "a", "c", "e"]);
    expect(dropBefore(entries, ["a"], "e")).toEqual(["b", "c", "d", "a", "e"]);
  });

  it("does nothing when dropped onto one of the moved links", () => {
    expect(dropBefore(entries, ["a", "d"], "d")).toBeNull();
  });

  it("steps a loose link over a whole package", () => {
    expect(stepOrder(entries, "a", 1)).toEqual(["b", "c", "a", "d", "e"]);
    expect(stepOrder(entries, "d", -1)).toEqual(["a", "d", "b", "c", "e"]);
    expect(stepOrder(entries, "a", -1)).toBeNull();
  });

  it("keeps wholly picked packages as blocks and other picks as single links, in displayed order", () => {
    expect(selectedBlocks(entries, new Set(["e", "d", "b", "c"]))).toEqual([
      { ids: ["b", "c"], packageId: "p" },
      { ids: ["d"] },
      { ids: ["e"], packageId: "q" },
    ]);
    // A package picked only in part contributes just its picked links, one by one.
    expect(selectedBlocks(entries, new Set(["c", "a"]))).toEqual([{ ids: ["a"] }, { ids: ["c"] }]);
  });

  it("steps a packaged link only within its package", () => {
    expect(stepOrder(entries, "c", -1)).toEqual(["a", "c", "b", "d", "e"]);
    expect(stepOrder(entries, "b", -1)).toBeNull();
    expect(stepOrder(entries, "e", 1)).toBeNull();
  });
});
