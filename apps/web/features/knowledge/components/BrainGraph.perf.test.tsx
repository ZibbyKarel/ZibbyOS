import { Profiler } from "react";
import { act, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import type { BrainGraphData } from "../brainModel";
import { BrainGraph, BrainGraphTestId } from "./BrainGraph";
import { engineOf } from "./brainEngine";

/** A vault-sized brain: 400 notes, ~3 links each, plus the index hub. */
function bigGraph(n = 400): BrainGraphData {
  const nodes: BrainGraphData["nodes"] = [
    { id: "index", localId: "index", sourceId: "index", label: "Index", hub: true },
  ];
  for (let i = 0; i < n; i++)
    nodes.push({ id: `vault:n${i}`, localId: `n${i}`, sourceId: "vault", label: `Note ${i}` });
  const edges: BrainGraphData["edges"] = [];
  for (let i = 0; i < n; i++)
    for (const d of [1, 7, 31]) edges.push({ from: `vault:n${i}`, to: `vault:n${(i + d) % n}` });
  return { nodes, edges };
}

let frame: ((t: number) => void) | null = null;
let now = 0;

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
    frame = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    frame = null;
  });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Runs one display frame 16 ms after the last. */
const tick = () => {
  now += 16;
  const f = frame;
  frame = null;
  act(() => f?.(now));
};

let rafCalls = 0;
beforeEach(() => {
  rafCalls = 0;
  const raf = globalThis.requestAnimationFrame;
  vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
    rafCalls++;
    return raf(cb);
  });
});
const reduced = (matches: boolean) =>
  vi.stubGlobal("matchMedia", () => ({
    matches,
    addEventListener() {},
    removeEventListener() {},
  }));

function mount() {
  const counter = { commits: 0 };
  render(
    <Profiler id="g" onRender={() => counter.commits++}>
      <BrainGraph
        graph={bigGraph()}
        matchIds={null}
        onSelect={() => {}}
        selectedId={null}
        sourceColor={() => "red"}
        sourceName={(id) => id}
      />
    </Profiler>,
  );
  const c = screen.getByTestId(BrainGraphTestId.Canvas) as HTMLCanvasElement;
  return { counter, mounted: counter.commits, c, e: engineOf(c)! };
}

describe("BrainGraph idle cost", () => {
  it("an untouched graph does not re-render on every frame", () => {
    const { counter, mounted, c } = mount();
    for (let i = 0; i < 120; i++) tick(); // ~2 s
    const commits = counter.commits - mounted;
    const elements = c.parentElement!.querySelectorAll("*").length;
    console.info(
      `[perf] 400 notes: ${elements} canvas-zone elements, ${commits} commits in 120 frames`,
    );
    expect(elements).toBeLessThan(50);
    expect(commits).toBe(0);
  });

  it("panning costs no React commits", () => {
    const { counter, mounted, c, e } = mount();
    const x0 = e.cam().x;
    const fire = (type: string, x: number) =>
      fireEvent(c, new MouseEvent(type, { bubbles: true, clientX: x, clientY: 200 }));
    fire("pointerdown", 100);
    tick();
    for (let i = 1; i <= 30; i++) {
      fire("pointermove", 100 + i * 5);
      tick();
    }
    fire("pointerup", 250);
    tick();
    expect(counter.commits - mounted).toBe(0);
    expect(e.cam().x).not.toBe(x0);
  });

  it("an animated graph stays at 0 React commits over 120 frames", () => {
    const { counter, mounted, e } = mount();
    tick();
    const p0 = e.screenOf("vault:n5")!;
    for (let i = 0; i < 60; i++) tick();
    const p60 = e.screenOf("vault:n5")!;
    for (let i = 0; i < 60; i++) tick();
    expect(Math.hypot(p60.x - p0.x, p60.y - p0.y)).toBeGreaterThan(0.1);
    expect(counter.commits - mounted).toBe(0);
  });

  it("reduced motion idles", () => {
    reduced(true);
    const { e } = mount();
    tick();
    const calls = rafCalls;
    const p = e.screenOf("vault:n5");
    for (let i = 0; i < 60; i++) {
      now += 16;
      act(() => frame?.(now));
    }
    expect(rafCalls).toBe(calls);
    expect(e.screenOf("vault:n5")).toEqual(p);
  });
});
