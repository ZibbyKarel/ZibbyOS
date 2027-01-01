import { describe, expect, it } from "vitest";
import { COLS, compact } from "./layout";
import {
  DEFAULT_LAYOUT,
  REVIEW_LAYOUT,
  arrangement,
  layoutNameError,
  layoutNames,
  nextSavedName,
  presetLayout,
} from "./presets";

describe("presets", () => {
  it.each([
    ["DEFAULT", DEFAULT_LAYOUT],
    ["REVIEW", REVIEW_LAYOUT],
  ] as const)("built-in %s: hero row on top, compact, inside the board", (_, layout) => {
    expect(compact(layout)).toEqual(layout);
    // Today + Indicators share the top row and span the whole board.
    expect(layout[0]).toMatchObject({ type: "briefing", x: 0, y: 0 });
    expect(layout[1]).toMatchObject({ type: "indicators", y: 0 });
    expect((layout[0]?.w ?? 0) + (layout[1]?.w ?? 0)).toBe(COLS);
    for (const w of layout) {
      expect(w.w, w.id).toBeGreaterThanOrEqual(1);
      expect(w.h, w.id).toBeGreaterThanOrEqual(1);
      expect(w.x + w.w, w.id).toBeLessThanOrEqual(COLS);
    }
  });
  it("DEFAULT puts needsYou under the hero and board under it", () => {
    const at = (type: string) => DEFAULT_LAYOUT.find((w) => w.type === type);
    expect(at("needsYou")).toMatchObject({ x: 0, y: 3, w: 12, h: 5 });
    expect(at("board")).toMatchObject({ x: 0, y: 8, w: 12, h: 3 });
    const cells = new Set<string>();
    for (const w of DEFAULT_LAYOUT)
      for (let x = w.x; x < w.x + w.w; x++)
        for (let y = w.y; y < w.y + w.h; y++) {
          expect(cells.has(`${x}:${y}`), w.id).toBe(false);
          cells.add(`${x}:${y}`);
        }
  });
  it("REVIEW is already compact", () => {
    expect(presetLayout("REVIEW", {})).toEqual(REVIEW_LAYOUT);
  });
  it("saved preset is compacted, unknown is empty", () => {
    const saved = { "MY LAYOUT 01": [{ id: "prs", type: "prs" as const, x: 0, y: 7, w: 4, h: 3 }] };
    expect(presetLayout("MY LAYOUT 01", saved)).toEqual(compact(saved["MY LAYOUT 01"]));
    expect(presetLayout("MY LAYOUT 01", saved)[0]?.y).toBe(0);
    expect(presetLayout("nope", {})).toEqual([]);
  });
  it("DEFAULT reads saved.DEFAULT, compacted", () => {
    const w = { id: "prs", type: "prs" as const, x: 0, y: 7, w: 4, h: 3 };
    expect(presetLayout("DEFAULT", { DEFAULT: [w] })).toEqual(compact([w]));
    expect(presetLayout("DEFAULT", {})).toEqual(compact(DEFAULT_LAYOUT));
  });
  it("nextSavedName fills gaps", () => {
    expect(nextSavedName({})).toBe("MY LAYOUT 01");
    expect(nextSavedName({ "MY LAYOUT 01": 1, "MY LAYOUT 03": 1 })).toBe("MY LAYOUT 02");
    expect(nextSavedName({ "MY LAYOUT 01": 1, "MY LAYOUT 02": 1 })).toBe("MY LAYOUT 03");
  });
  it("layoutNameError validates the trimmed name", () => {
    expect(layoutNameError("  ", {})).toBe("required");
    expect(layoutNameError("x".repeat(41), {})).toBe("tooLong");
    expect(layoutNameError("review", {})).toBe("reserved");
    expect(layoutNameError("my layout 01", { "MY LAYOUT 01": 1 })).toBe("taken");
    expect(layoutNameError("Mine", { "MY LAYOUT 01": 1 })).toBeNull();
  });
});

describe("layoutNames / arrangement", () => {
  it("lists REVIEW first unless removed or saved over", () => {
    expect(layoutNames({ A: [] }, [])).toEqual(["REVIEW", "A"]);
    expect(layoutNames({ A: [] }, ["REVIEW"])).toEqual(["A"]);
    expect(layoutNames({ A: [], REVIEW: [] }, [])).toEqual(["A", "REVIEW"]);
  });

  it("never lists DEFAULT", () => {
    expect(layoutNames({ DEFAULT: [], X: [] }, [])).toEqual(["REVIEW", "X"]);
  });

  it("drops stale names and appends unknown ones to hidden", () => {
    expect(
      arrangement(["REVIEW", "A", "B"], { shown: ["B", "gone"], hidden: ["REVIEW"] }, []),
    ).toEqual({ shown: ["DEFAULT", "B"], hidden: ["REVIEW", "A"] });
  });

  it("DEFAULT goes first in shown unless already placed", () => {
    expect(arrangement(["REVIEW"], null, [])).toEqual({ shown: ["DEFAULT", "REVIEW"], hidden: [] });
    expect(arrangement(["REVIEW", "A"], { shown: ["A"], hidden: ["REVIEW"] }, [])).toEqual({
      shown: ["DEFAULT", "A"],
      hidden: ["REVIEW"],
    });
    expect(arrangement(["REVIEW"], { shown: ["REVIEW"], hidden: ["DEFAULT"] }, [])).toEqual({
      shown: ["REVIEW"],
      hidden: ["DEFAULT"],
    });
  });

  it("never arranged: REVIEW and favorites are shown", () => {
    expect(arrangement(["REVIEW", "A", "B"], null, ["B"])).toEqual({
      shown: ["DEFAULT", "REVIEW", "B"],
      hidden: ["A"],
    });
  });

  it("a saved REVIEW override resolves before the built-in", () => {
    const own = [{ id: "prs", type: "prs" as const, x: 0, y: 0, w: 4, h: 4 }];
    expect(presetLayout("REVIEW", { REVIEW: own })).toEqual(own);
  });
});
