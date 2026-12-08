import { describe, expect, it } from "vitest";
import {
  type BridgeWidget,
  addWidget,
  compact,
  dragMove,
  dragResize,
  freeSlot,
  fromArr,
  phoneOrder,
  removeWidget,
  toCells,
  viewLayout,
} from "./layout";
import { DEFAULT_LAYOUT } from "./presets";

const get = (l: BridgeWidget[], id: string): BridgeWidget => {
  const f = l.find((i) => i.id === id);
  if (!f) throw new Error(id);
  return f;
};

describe("compact", () => {
  it("is a fixed point on DEFAULT", () => {
    expect(compact(DEFAULT_LAYOUT)).toEqual(DEFAULT_LAYOUT);
  });
  it("drops overlapping widgets below", () => {
    const l = compact(
      fromArr([
        ["issues", 0, 0, 4, 5],
        ["prs", 2, 0, 4, 5],
      ]),
    );
    expect(get(l, "issues").y).toBe(0);
    expect(get(l, "prs").y).toBe(5);
  });
  it("pulls floating widgets up to y=0", () => {
    expect(get(compact(fromArr([["runs", 0, 9, 4, 3]])), "runs").y).toBe(0);
  });
  it("priority keeps its y, others yield", () => {
    const l = compact(
      fromArr([
        ["issues", 0, 0, 4, 5],
        ["prs", 0, 3, 4, 5],
      ]),
      "prs",
    );
    expect(get(l, "prs").y).toBe(3);
    expect(get(l, "issues").y).toBe(8); // first free row below priority 3..8
    const l2 = compact(
      fromArr([
        ["issues", 0, 0, 4, 5],
        ["prs", 0, 0, 4, 5],
      ]),
      "prs",
    );
    expect(get(l2, "prs").y).toBe(0);
    expect(get(l2, "issues").y).toBe(5);
  });
  it("does not mutate input", () => {
    const input = fromArr([["prs", 0, 7, 4, 3]]);
    compact(input);
    expect(input[0]?.y).toBe(7);
  });
});

describe("drag", () => {
  const board = fromArr([
    ["issues", 0, 0, 4, 18],
    ["prs", 4, 0, 4, 18],
  ]);
  const origin = { x: 4, y: 0, w: 4, h: 18 };
  it("move clamps x and y", () => {
    const m = dragMove(board, "prs", origin, 99, -99);
    expect(get(m, "prs").x).toBe(8);
    expect(get(m, "prs").y).toBe(0);
    expect(get(dragMove(board, "prs", origin, -99, 0), "prs").x).toBe(0);
  });
  it("move onto another widget pushes it down", () => {
    const m = dragMove(board, "prs", origin, -4, 0);
    expect(get(m, "prs")).toMatchObject({ x: 0, y: 0 });
    expect(get(m, "issues").y).toBe(18);
  });
  it("resize clamps to the species minimum and the board edge", () => {
    const small = dragResize(board, "prs", origin, -99, -99);
    expect(get(small, "prs")).toMatchObject({ w: 1, h: 1 });
    const big = dragResize(board, "prs", origin, 99, 1);
    expect(get(big, "prs")).toMatchObject({ w: 8, h: 19 });
  });
  it("resize has no species maximum, only the board edge", () => {
    const runs = fromArr([["runs", 0, 0, 4, 10]]);
    const o = { x: 0, y: 0, w: 4, h: 10 };
    expect(get(dragResize(runs, "runs", o, 99, 99), "runs")).toMatchObject({ w: 12, h: 109 });
    const ar = fromArr([["automationRuns", 0, 0, 4, 3]]);
    expect(
      get(dragResize(ar, "automationRuns", { x: 0, y: 0, w: 4, h: 3 }, 0, 17), "automationRuns").h,
    ).toBe(20);
  });
  it("enlarging downward over a neighbour pushes it below", () => {
    const l = fromArr([
      ["prs", 0, 0, 4, 2],
      ["issues", 0, 2, 4, 2],
    ]);
    const m = dragResize(l, "prs", { x: 0, y: 0, w: 4, h: 2 }, 0, 3, "se");
    expect(get(m, "prs")).toMatchObject({ y: 0, h: 5 });
    expect(get(m, "issues").y).toBe(5);
  });
  it("a downward drag frame by frame, then the final compact, never blocks or overlaps", () => {
    const o = { x: 0, y: 0, w: 4, h: 2 };
    let l = fromArr([
      ["prs", 0, 0, 4, 2],
      ["issues", 0, 2, 4, 2],
      ["runs", 4, 0, 4, 3],
    ]);
    for (const dy of [1, 2, 3, 4, 3]) l = dragResize(l, "prs", o, 0, dy, "se");
    const settled = compact(l);
    expect(get(settled, "prs").h).toBe(5);
    expect(get(settled, "issues").y).toBe(5);
    expect(compact(settled)).toEqual(settled);
  });
  it("never clamps a stored widget that is not resized", () => {
    const l = fromArr([
      ["prs", 0, 0, 2, 2],
      ["runs", 2, 0, 4, 10],
    ]);
    const m = dragResize(l, "runs", { x: 2, y: 0, w: 4, h: 10 }, 1, 0);
    expect(get(m, "prs")).toMatchObject({ w: 2, h: 2 });
  });
});

describe("dragResize corners", () => {
  const solo = fromArr([["todo", 4, 4, 4, 4]]);
  const o = { x: 4, y: 4, w: 4, h: 4 };
  const run = (dx: number, dy: number, c: "nw" | "ne" | "sw" | "se") =>
    get(dragResize(solo, "todo", o, dx, dy, c), "todo");
  it.each([
    ["se", 1, 1, { x: 4, y: 4, w: 5, h: 5 }],
    ["sw", -2, 1, { x: 2, y: 4, w: 6, h: 5 }],
    ["ne", 1, -2, { x: 4, y: 2, w: 5, h: 6 }],
    ["nw", -1, -1, { x: 3, y: 3, w: 5, h: 5 }],
    ["nw", 5, 5, { x: 7, y: 7, w: 1, h: 1 }],
    ["sw", -10, 0, { x: 0, w: 8 }],
    ["nw", 0, -10, { y: 0, h: 8 }],
    ["se", 0, 40, { y: 4, h: 44 }],
  ] as const)("%s (%i,%i)", (c, dx, dy, want) => {
    expect(run(dx, dy, c)).toMatchObject(want);
  });
});

describe("toCells", () => {
  it("rounds to whole cells", () => {
    expect(toCells(110, -30, 80, 10, 20)).toEqual({ dx: 1, dy: -1 });
    expect(toCells(44, 14, 80, 10, 20)).toEqual({ dx: 0, dy: 0 });
  });
});

describe("add/remove/view", () => {
  it("addWidget places 4x6 at first free spot", () => {
    const l = addWidget(fromArr([["issues", 0, 0, 4, 5]]), "runs");
    expect(get(l, "runs")).toMatchObject({ x: 0, y: 5, w: 4, h: 6 });
  });
  it("addWidget at a spot keeps the widget there; freeSlot sizes the free rectangle", () => {
    const base = fromArr([["issues", 0, 0, 4, 5]]);
    expect(get(addWidget(base, "runs", { x: 6, y: 3 }), "runs")).toMatchObject({ x: 6, y: 3 });
    expect(freeSlot(base, 1, 1)).toBeNull();
    expect(freeSlot(base, 4, 0)).toEqual({ x: 4, y: 0, w: 4, h: 6 });
    expect(freeSlot(base, 0, 5)).toEqual({ x: 0, y: 5, w: 4, h: 6 });
    expect(freeSlot(base, 11, 0)).toEqual({ x: 11, y: 0, w: 1, h: 6 });
  });
  it("addWidget gives every type the same 4x6 default", () => {
    expect(get(addWidget([], "briefing"), "briefing")).toMatchObject({ w: 4, h: 6 });
    expect(get(addWidget([], "quickActions"), "quickActions")).toMatchObject({ w: 4, h: 6 });
  });
  it("addWidget gives a second instance of a type the smallest free -N id", () => {
    const one = addWidget([], "prs");
    expect(one.map((w) => w.id)).toEqual(["prs"]);
    const two = addWidget(one, "prs");
    expect(two.map((w) => w.id)).toEqual(["prs", "prs-2"]);
    expect(two.every((w) => w.type === "prs")).toBe(true);
    const gap = addWidget(
      two.filter((w) => w.id !== "prs"),
      "prs",
    );
    expect(gap.map((w) => w.id).sort()).toEqual(["prs", "prs-2"]);
    const three = addWidget(two, "prs");
    expect(three.map((w) => w.id)).toContain("prs-3");
  });
  it("removeWidget compacts", () => {
    const l = removeWidget(
      fromArr([
        ["issues", 0, 0, 4, 5],
        ["prs", 0, 5, 4, 5],
      ]),
      "issues",
    );
    expect(l).toHaveLength(1);
    expect(get(l, "prs").y).toBe(0);
  });
  it("viewLayout shrinks widgets and moves neighbours up", () => {
    const l = viewLayout(DEFAULT_LAYOUT, new Set(["briefing", "indicators"]));
    expect(get(l, "briefing").h).toBe(1);
    expect(get(l, "runs").y).toBe(1);
    expect(get(DEFAULT_LAYOUT, "briefing").h).toBe(3);
  });
});

describe("phoneOrder", () => {
  it("orders hero → primary → standard, then ambient + collapsed; reading order within a tier", () => {
    const l = fromArr([
      ["prs", 6, 4, 6, 4],
      ["runs", 0, 4, 6, 3],
      ["briefing", 0, 0, 12, 4],
      ["todo", 0, 8, 12, 2],
      ["pins", 0, 10, 4, 3],
      ["issues", 4, 10, 4, 3],
    ]);
    const { lead, rest } = phoneOrder(l, {
      briefing: "hero",
      prs: "primary",
      runs: "standard",
      issues: "standard",
      todo: "collapsed",
      pins: "ambient",
    });
    expect(lead.map((w) => w.id)).toEqual(["briefing", "prs", "runs", "issues"]);
    expect(rest.map((w) => w.id)).toEqual(["todo", "pins"]);
  });
});
