import { act, fireEvent, renderWithProviders as render, screen } from "../../../test/render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrainGraph, BrainGraphTestId } from "./BrainGraph";
import { engineOf, fitCam } from "./brainEngine";
import { layoutBrain } from "../brainLayout";
import type { BrainGraphData } from "../brainModel";

const graph: BrainGraphData = {
  nodes: [
    { id: "index", localId: "index", sourceId: "index", label: "Index", hub: true },
    { id: "vault:a", localId: "a", sourceId: "vault", label: "A" },
    { id: "vault:b", localId: "b", sourceId: "vault", label: "B", raw: true },
  ],
  edges: [{ from: "vault:a", to: "vault:b" }],
};

beforeEach(() => {
  // still mode: every reconcile and hover is synchronous
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  // jsdom has no canvas backend; the engine runs without a 2D context
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ui = (g: BrainGraphData, selectedId: string | null, cb: ReturnType<typeof callbacks>) => (
  <BrainGraph
    graph={g}
    matchIds={null}
    onDeselect={cb.onDeselect}
    onSelect={cb.onSelect}
    selectedId={selectedId}
    sourceColor={() => "red"}
    sourceName={(id) => id}
  />
);
const callbacks = () => ({ onSelect: vi.fn(), onDeselect: vi.fn() });

const setup = (selectedId: string | null = "vault:a") => {
  const cb = callbacks();
  const r = render(ui(graph, selectedId, cb));
  const c = screen.getByTestId(BrainGraphTestId.Canvas) as HTMLCanvasElement;
  const e = engineOf(c)!;
  return { ...cb, ...r, c, e, cb };
};

/** jsdom has no PointerEvent: dispatch pointer-named mouse events so clientX/Y survive. */
const fire = (el: Element, type: string, p: { x: number; y: number }) =>
  fireEvent(el, new MouseEvent(type, { bubbles: true, clientX: p.x, clientY: p.y }));

describe("BrainGraph", () => {
  it("a click on empty canvas deselects", () => {
    const { c, onDeselect } = setup();
    fire(c, "click", { x: 1, y: 1 });
    expect(onDeselect).toHaveBeenCalledTimes(1);
  });

  it("a click on a node selects it and does not deselect", () => {
    const { c, e, onSelect, onDeselect } = setup();
    fire(c, "click", e.screenOf("vault:b")!);
    expect(onSelect).toHaveBeenCalledWith("vault:b");
    expect(onDeselect).not.toHaveBeenCalled();
  });

  it("a click on the hub does nothing", () => {
    const { c, e, onSelect, onDeselect } = setup();
    fire(c, "click", e.screenOf("index")!);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onDeselect).not.toHaveBeenCalled();
  });

  it("a drag that ends in a click does not deselect", () => {
    const { c, onDeselect } = setup();
    fire(c, "pointerdown", { x: 10, y: 10 });
    fire(c, "pointermove", { x: 60, y: 10 });
    fire(c, "pointerup", { x: 60, y: 10 });
    fire(c, "click", { x: 60, y: 10 });
    expect(onDeselect).not.toHaveBeenCalled();
  });

  it("a press on a node that drags does not select it", () => {
    const { c, e, onSelect } = setup();
    const p = e.screenOf("vault:b")!;
    fire(c, "pointerdown", p);
    fire(c, "pointermove", { x: p.x + 20, y: p.y });
    fire(c, "pointerup", { x: p.x + 20, y: p.y });
    fire(c, "click", e.screenOf("vault:b")!);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("the selected note is centred", () => {
    const { e } = setup("vault:b");
    const p = e.screenOf("vault:b")!;
    expect(p.x).toBeCloseTo(400, 0);
    expect(p.y).toBeCloseTo(260, 0);
    expect(e.cam().k).toBeGreaterThanOrEqual(0.8);
  });

  it("zoom in raises k ×1.25 and fit returns to the fit camera", () => {
    const { e } = setup(null);
    const fitK = e.cam().k;
    fireEvent.click(screen.getByTestId(BrainGraphTestId.ZoomIn));
    expect(e.cam().k).toBeCloseTo(fitK * 1.25, 6);
    fireEvent.click(screen.getByTestId(BrainGraphTestId.Fit));
    expect(e.cam().k).toBeCloseTo(fitK, 6);
  });

  it("hovering a note shows the tooltip, a hub never does", () => {
    const { c, e } = setup();
    act(() => void fire(c, "pointermove", e.screenOf("vault:a")!));
    expect(screen.getByTestId(BrainGraphTestId.Tooltip)).toHaveTextContent("A");
    act(() => void fire(c, "pointermove", e.screenOf("index")!));
    expect(screen.queryByTestId(BrainGraphTestId.Tooltip)).not.toBeInTheDocument();
  });

  it("keyboard: arrows move focus and announce, Enter selects", () => {
    // no selection: the cursor starts on the Index hub; the vault zone lies to its left
    const { c, onSelect } = setup(null);
    c.focus();
    fireEvent.keyDown(c, { key: "ArrowLeft" });
    const label = screen.getByTestId(BrainGraphTestId.Announce).textContent;
    expect(["A", "B"]).toContain(label);
    fireEvent.keyDown(c, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(label === "A" ? "vault:a" : "vault:b");
  });

  it("a new node count refits", () => {
    const { e, rerender, cb } = setup(null);
    const small: BrainGraphData = { nodes: graph.nodes.slice(0, 2), edges: [] };
    rerender(ui(small, null, cb));
    expect(e.cam()).toEqual(fitCam(layoutBrain(small).bounds, { w: 800, h: 520 }));
  });

  it("a deep-linked note stays centred when another source finishes loading", () => {
    const small: BrainGraphData = { nodes: graph.nodes.slice(0, 2), edges: [] };
    const cb = callbacks();
    const { rerender } = render(ui(small, "vault:a", cb));
    const e = engineOf(screen.getByTestId(BrainGraphTestId.Canvas) as HTMLCanvasElement)!;
    rerender(ui(graph, "vault:a", cb));
    const p = e.screenOf("vault:a")!;
    expect(p.x).toBeCloseTo(400, 0);
    expect(p.y).toBeCloseTo(260, 0);
  });

  it("after the user pans, a refit drops the selection view", () => {
    const small: BrainGraphData = { nodes: graph.nodes.slice(0, 2), edges: [] };
    const cb = callbacks();
    const { rerender } = render(ui(small, "vault:a", cb));
    const e = engineOf(screen.getByTestId(BrainGraphTestId.Canvas) as HTMLCanvasElement)!;
    fireEvent.click(screen.getByTestId(BrainGraphTestId.ZoomIn));
    rerender(ui(graph, "vault:a", cb));
    expect(e.cam()).toEqual(fitCam(layoutBrain(graph).bounds, { w: 800, h: 520 }));
  });

  it("a hovered note that leaves the graph drops its hover and tooltip", () => {
    const { c, e, rerender, cb } = setup(null);
    act(() => void fire(c, "pointermove", e.screenOf("vault:b")!));
    expect(screen.getByTestId(BrainGraphTestId.Tooltip)).toHaveTextContent("B");
    const without: BrainGraphData = { nodes: graph.nodes.slice(0, 2), edges: [] };
    expect(() => rerender(ui(without, null, cb))).not.toThrow();
    expect(screen.queryByTestId(BrainGraphTestId.Tooltip)).not.toBeInTheDocument();
  });

  describe("animated", () => {
    let frame: ((t: number) => void) | null = null;
    let now = 0;
    beforeEach(() => {
      vi.stubGlobal("matchMedia", () => ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      }));
      vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
        frame = cb;
        return 1;
      });
      vi.stubGlobal("cancelAnimationFrame", () => (frame = null));
      vi.spyOn(performance, "now").mockImplementation(() => now);
    });
    /** `ms` of 16 ms frames; `at()` (when given) is where the pointer sits during each frame. */
    const run = (c: Element, ms: number, at?: () => { x: number; y: number }) => {
      for (let t = 0; t < ms; t += 16) {
        if (at) act(() => void fire(c, "pointermove", at()));
        now += 16;
        const f = frame;
        frame = null;
        act(() => f?.(now));
      }
    };

    it("hover intent keeps the tooltip through a brief exit", () => {
      const { c, e } = setup(null);
      const onA = () => e.screenOf("vault:a")!;
      run(c, 700, onA);
      expect(screen.getByTestId(BrainGraphTestId.Tooltip)).toHaveTextContent("A");
      run(c, 100, () => ({ x: 1, y: 1 }));
      expect(screen.getByTestId(BrainGraphTestId.Tooltip)).toBeInTheDocument();
      run(c, 200, onA);
      run(c, 240, () => ({ x: 1, y: 1 }));
      expect(screen.queryByTestId(BrainGraphTestId.Tooltip)).not.toBeInTheDocument();
    });
  });
});
