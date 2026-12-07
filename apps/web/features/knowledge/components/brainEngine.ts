import { type BrainGraphData, type BrainNode, HUB_ID, isStructural } from "../brainModel";
import type { BrainLayout } from "../brainLayout";
import { type Cam, easeCam, selectionCam } from "../brainMotion";

export type LabelMode = "auto" | "all" | "off";

export interface EngineState {
  graph: BrainGraphData;
  layout: BrainLayout;
  selectedId: string | null;
  matchIds: ReadonlySet<string> | null;
  labels: LabelMode;
  /** Reduced motion: no eases or fades, draw only on change. */
  still: boolean;
  /** Fill colour of a node (a CSS colour or a `var(--…)` token reference). */
  color: (n: BrainNode) => string;
  /** Zone label texts; null hides that zone's label. */
  zoneText: { vault: string | null; kb: string | null; bridge: string | null };
}

/** The hovered note for the tooltip: CSS px relative to the canvas, and the tooltip's max left. */
export interface HoverInfo {
  id: string;
  px: number;
  py: number;
  maxLeft: number;
}

export interface EngineCallbacks {
  onSelect(id: string): void;
  onDeselect(): void;
  /** Throttled and deduped, after the tooltip dwell (immediate when still). Never for hubs. */
  onHover(info: HoverInfo | null): void;
  /** The keyboard cursor moved to this note (for an aria-live region). */
  onFocusNode(label: string): void;
}

export interface BrainEngine {
  /** Pull the state again, reconcile it synchronously and schedule one frame. */
  invalidate(): void;
  fit(): void;
  zoomBy(f: number): void;
  /** Recentre on the world point under this minimap pixel. */
  minimapClick(px: number, py: number): void;
  cam(): Cam;
  /** CSS px relative to the canvas; null when the node is not placed. */
  screenOf(id: string): { x: number; y: number } | null;
  nodeAt(sx: number, sy: number): string | null;
  destroy(): void;
}

const MIN_K = 0.25;
const MAX_K = 4;
const FALLBACK = { w: 800, h: 520 };
/** A "map of content" hub: at least this many links, and at most this share of the notes. */
const MOC_MIN_DEGREE = 6;
const MOC_SHARE = 0.05;
/** Hover timings: highlight after this dwell, tooltip after the second. */
const HL_DWELL = 480;
const TIP_DWELL = 320;
const LABEL_CAP = 140;
const CLICK_SLOP = 4;
export const MINIMAP = { w: 176, h: 116 };
/** Keyboard navigation: a neighbour must lie within this half-angle of the arrow direction. */
const KEY_CONE = Math.PI / 3; // Ruling: ±60°, tunable

const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));

/** Stable 0.35–1 depth per id: fades some leaf nodes so the cloud reads as layered. */
export const depthOf = (id: string) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return 0.35 + ((h % 1000) / 1000) * 0.65;
};
export const truncate = (s: string) => (s.length > 34 ? `${s.slice(0, 32)}…` : s);

/** Note-to-note link counts (links through the Index hub or a bridge don't count). */
export function brainDegrees(edges: BrainGraphData["edges"]) {
  const d = new Map<string, { out: number; in: number }>();
  for (const e of edges) {
    if (isStructural(e.from) || isStructural(e.to)) continue;
    d.set(e.from, { out: (d.get(e.from)?.out ?? 0) + 1, in: d.get(e.from)?.in ?? 0 });
    d.set(e.to, { out: d.get(e.to)?.out ?? 0, in: (d.get(e.to)?.in ?? 0) + 1 });
  }
  return d;
}

/** Maps of content: the best-connected few notes of the brain. */
export function mocsOf(notes: readonly BrainNode[], deg: (id: string) => number): Set<string> {
  const cap = Math.max(1, Math.ceil(notes.length * MOC_SHARE));
  return new Set(
    notes
      .map((n) => [n.id, deg(n.id)] as const)
      .filter(([, d]) => d >= MOC_MIN_DEGREE)
      .sort((a, b) => b[1] - a[1])
      .slice(0, cap)
      .map(([id]) => id),
  );
}

/** World radius of a node at zoom `k`. */
export function radiusOf(n: BrainNode, d: number, moc: boolean, k: number): number {
  if (n.id === HUB_ID) return 11;
  if (n.bridgeOf) return 6.5;
  const r = moc
    ? 5.5 + Math.min(d, 50) * 0.1
    : (2 + Math.sqrt(d) * 0.8) * (0.8 + 0.2 * depthOf(n.id));
  return Math.max(r, 1.7 / k);
}

export function fitCam(bounds: BrainLayout["bounds"], size: { w: number; h: number }): Cam {
  const { x0, y0, x1, y1 } = bounds;
  const k = Math.min(
    2.2,
    Math.max(MIN_K, Math.min(size.w / (x1 - x0 + 110), size.h / (y1 - y0 + 150))),
  );
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 - 8, k };
}

export interface PlacedLabel {
  n: BrainNode;
  pr: number;
  lx: number;
  ly: number;
  w: number;
}

/**
 * Screen-space labels, highest priority first, greedy collision (only priority ≤ 1 may overlap).
 * Priorities: hovered 0 < selected 1 < hover-neighbour 3 < match 4 < index/bridge 4.5 < MOC 5 < all 6.
 */
export function placeLabels(o: {
  nodes: readonly BrainNode[];
  live: string | null;
  hoverId: string | null;
  near: ReadonlySet<string>;
  selectedId: string | null;
  matchIds: ReadonlySet<string> | null;
  labels: LabelMode;
  mocs: ReadonlySet<string>;
  k: number;
  size: { w: number; h: number };
  deg: (id: string) => number;
  /** Screen position and screen radius of a node; null when not placed. */
  at: (n: BrainNode) => { x: number; y: number; r: number } | null;
}): PlacedLabel[] {
  const { live, hoverId, near, selectedId, matchIds, labels, mocs, k, size, deg } = o;
  const cand: { n: BrainNode; pr: number }[] = [];
  for (const n of o.nodes) {
    let pr = -1;
    if (n.id === live && hoverId === n.id) pr = 0;
    else if (n.id === selectedId) pr = 1;
    else if (hoverId && near.has(n.id)) pr = 3;
    else if (matchIds?.has(n.id)) pr = 4;
    else if (labels !== "off" && (n.id === HUB_ID || n.bridgeOf)) pr = 4.5;
    else if (labels !== "off" && mocs.has(n.id) && k > 0.42) pr = 5;
    else if (labels === "all" && k > 0.8) pr = 6;
    if (pr >= 0) cand.push({ n, pr });
  }
  cand.sort((a, b) => a.pr - b.pr || deg(b.n.id) - deg(a.n.id));
  const placed: PlacedLabel[] = [];
  for (const { n, pr } of cand.slice(0, LABEL_CAP)) {
    const s = o.at(n);
    if (!s) continue;
    if (s.x < -60 || s.x > size.w + 20 || s.y < -20 || s.y > size.h + 20) continue;
    const w = truncate(n.label).length * 5.9 + 10;
    const lx = s.x + s.r + 6 + 10 * Math.min(k, 1.6);
    const ly = s.y - 9;
    const clash = placed.some(
      (q) => lx < q.lx + q.w && lx + w > q.lx && ly < q.ly + 18 && ly + 18 > q.ly,
    );
    if (clash && pr > 1) continue;
    placed.push({ n, pr, lx, ly, w });
  }
  return placed;
}

const registry = new WeakMap<HTMLCanvasElement, BrainEngine>();
/** Test hook: the engine mounted on this canvas. */
export function engineOf(canvas: HTMLCanvasElement): BrainEngine | undefined {
  return registry.get(canvas);
}

interface Scene {
  nodes: BrainNode[];
  byId: Map<string, BrainNode>;
  degrees: Map<string, { out: number; in: number }>;
  mocs: Set<string>;
  adj: Map<string, Set<string>>;
  /** Minimap projection: world centre and scale. */
  mm: { cx: number; cy: number; s: number } | null;
}

function buildScene(graph: BrainGraphData, layout: BrainLayout): Scene {
  const degrees = brainDegrees(graph.edges);
  const deg = (id: string) => (degrees.get(id)?.out ?? 0) + (degrees.get(id)?.in ?? 0);
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    const s = adj.get(a) ?? new Set<string>();
    s.add(b);
    adj.set(a, s);
  };
  for (const e of graph.edges) {
    link(e.from, e.to);
    link(e.to, e.from);
  }
  const placed = graph.nodes.flatMap((n) => layout.pos.get(n.id) ?? []);
  let mm: Scene["mm"] = null;
  if (placed.length > 0) {
    const xs = placed.map((p) => p.x);
    const ys = placed.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    mm = {
      cx: (x0 + x1) / 2,
      cy: (y0 + y1) / 2,
      s: Math.min(MINIMAP.w / (x1 - x0 + 80), MINIMAP.h / (y1 - y0 + 80)),
    };
  }
  return {
    nodes: graph.nodes,
    byId: new Map(graph.nodes.map((n) => [n.id, n])),
    degrees,
    mocs: mocsOf(
      graph.nodes.filter((n) => !n.hub),
      deg,
    ),
    adj,
    mm,
  };
}

const EMPTY = new Set<string>();

/**
 * The brain graph renderer: one Canvas 2D (DPR ≤ 2) plus a minimap canvas, the camera, pan /
 * wheel / keyboard, hit-testing and an on-demand rAF loop, all outside React. It pulls
 * `getState()` on `invalidate()`; pointer, wheel and keys update the camera synchronously and the
 * frame only eases and paints. When still and settled no frame is scheduled at all.
 */
export function createBrainEngine(
  canvas: HTMLCanvasElement,
  getMinimap: () => HTMLCanvasElement | null,
  getState: () => EngineState,
  cb: EngineCallbacks,
): BrainEngine {
  const ctx = canvas.getContext("2d");
  let st = getState();
  let scene = buildScene(st.graph, st.layout);
  let size = { ...FALLBACK };
  let dpr = 1;
  let cam: Cam = fitCam(st.layout.bounds, size);
  let camT: Cam | null = null;
  /** The user (or a selection) moved the camera: a resize no longer refits. */
  let moved = false;

  let pan: { x: number; y: number; cam: Cam } | null = null;
  let dragged = false;
  let hoverId: string | null = null;
  let hoverAt = 0;
  let pointer = { x: 0, y: 0 };
  let focusId: string | null = null;
  /** Eased hover state: highlight, grow and the subject that keeps fading out. */
  let hl = 0;
  let hs = 0;
  let hid: string | null = null;
  let published: HoverInfo | null = null;

  let raf = 0;
  let pending = false;
  let last = 0;
  let frameNo = 0;
  const colors = new Map<string, string>();

  // ---- geometry ----
  const deg = (id: string) => (scene.degrees.get(id)?.out ?? 0) + (scene.degrees.get(id)?.in ?? 0);
  const radius = (n: BrainNode) => radiusOf(n, deg(n.id), scene.mocs.has(n.id), cam.k);
  const toScr = (p: { x: number; y: number }) => ({
    x: (p.x - cam.x) * cam.k + size.w / 2,
    y: (p.y - cam.y) * cam.k + size.h / 2,
  });
  const local = (e: MouseEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const nodeAt = (sx: number, sy: number): string | null => {
    const pad = 5 / Math.max(cam.k, 0.7);
    let best: string | null = null;
    let bestD = Infinity;
    for (const n of scene.nodes) {
      const p = st.layout.pos.get(n.id);
      if (!p) continue;
      const s = toScr(p);
      const d = Math.hypot(s.x - sx, s.y - sy);
      if (d <= (radius(n) + pad) * cam.k && d < bestD) {
        best = n.id;
        bestD = d;
      }
    }
    return best;
  };

  // ---- colours ----
  const style = () => getComputedStyle(canvas);
  const resolve = (c: string): string => {
    const m = /^var\((--[^,)\s]+)/.exec(c);
    if (!m) return c;
    let v = colors.get(c);
    if (v === undefined) {
      v = style().getPropertyValue(m[1]!).trim() || "#888";
      colors.set(c, v);
    }
    return v;
  };
  const fonts = () => {
    let f = colors.get("font:sans");
    if (f === undefined) {
      f = style().fontFamily || "sans-serif";
      colors.set("font:sans", f);
    }
    let m = colors.get("font:mono");
    if (m === undefined) {
      m = style().getPropertyValue("--font-mono").trim() || "ui-monospace, monospace";
      colors.set("font:mono", m);
    }
    return { sans: f, mono: m };
  };

  // ---- scheduling ----
  const schedule = () => {
    if (pending || typeof requestAnimationFrame === "undefined") return;
    pending = true;
    raf = requestAnimationFrame(frame);
  };
  const hoverInfo = (): HoverInfo | null => {
    if (!hoverId || scene.byId.get(hoverId)?.hub) return null;
    return { id: hoverId, px: pointer.x, py: pointer.y, maxLeft: Math.max(0, size.w - 300) };
  };
  const publish = (info: HoverInfo | null) => {
    const p = published;
    if (!info && !p) return;
    if (info && p && info.id === p.id && Math.hypot(info.px - p.px, info.py - p.py) < 2.5) return;
    published = info;
    cb.onHover(info);
  };

  // ---- state reconcile (sync rule) ----
  const reconcile = (prev: EngineState | null) => {
    if (!prev || prev.layout !== st.layout) {
      scene = buildScene(st.graph, st.layout);
      if (prev && prev.graph.nodes.length !== st.graph.nodes.length) {
        cam = fitCam(st.layout.bounds, size);
        camT = null;
        moved = false;
      }
      const has = (id: string | null) => id !== null && st.layout.pos.has(id);
      if (!has(hoverId)) hoverId = null;
      if (!has(focusId)) focusId = null;
      if (!has(hid)) hid = null;
      if (published && !has(published.id)) publish(null);
    }
    if (!prev || prev.selectedId !== st.selectedId) {
      const p = st.selectedId ? st.layout.pos.get(st.selectedId) : undefined;
      if (p) {
        const target = selectionCam(cam, p);
        moved = true;
        if (st.still) {
          cam = target;
          camT = null;
        } else camT = target;
      }
    }
    if (st.still && camT) {
      cam = camT;
      camT = null;
    }
  };

  // ---- frame: step (state) then paint (pixels) ----
  const step = (now: number, dt: number): boolean => {
    let busy = false;
    if (camT) {
      const r = easeCam(cam, camT, dt);
      cam = r.cam;
      if (r.done) camT = null;
      else busy = true;
    }
    const dwell = hoverId ? now - hoverAt : 0;
    if (hoverId) hid = hoverId;
    if (st.still) {
      hl = hoverId ? 1 : 0;
      hs = hl;
    } else {
      const ease = (v: number, target: number, rate: number) => {
        const n = v + (target - v) * Math.min(1, dt * rate);
        return Math.abs(target - n) < 0.004 ? target : n;
      };
      // highlight after a 480 ms dwell (fade .0045/ms in, .009/ms out); the node grows at once
      const nhl = ease(hl, hoverId && dwell > HL_DWELL ? 1 : 0, hoverId ? 0.0045 : 0.009);
      const nhs = ease(hs, hoverId ? 1 : 0, 0.012);
      busy ||= nhl !== hl || nhs !== hs || (hoverId !== null && dwell <= HL_DWELL);
      hl = nhl;
      hs = nhs;
      if (frameNo % 3 === 0 || !busy) publish(hoverId && dwell > TIP_DWELL ? hoverInfo() : null);
    }
    if (!hoverId && hl === 0) hid = null;
    return busy;
  };

  const frame = (now: number) => {
    pending = false;
    const dt = last ? Math.min(64, now - last) : 16;
    last = now;
    frameNo++;
    if (frameNo % 20 === 0) colors.clear();
    const busy = step(now, dt);
    if (!document.hidden && canvas.isConnected) {
      paint();
      if (st.still || !busy || frameNo % 4 === 0) paintMinimap();
    }
    if (busy) schedule();
    else last = 0;
  };

  const paint = () => {
    if (!ctx) return;
    const { w, h } = size;
    const k = cam.k;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = 1;

    const fading = !hoverId && hl > 0.02 && hid !== null;
    const live = hoverId ?? (fading ? hid : st.selectedId);
    const emph = hoverId || fading ? hl : 1;
    const grow = hoverId || fading ? hs : 0;
    const near = (live && scene.adj.get(live)) || EMPTY;
    const dim = st.matchIds !== null;
    const pos = st.layout.pos;

    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(k, k);
    ctx.translate(-cam.x, -cam.y);

    // zone halos + dashed ellipses
    for (const z of st.layout.zones) {
      if (z.kind === "bridge") continue;
      const c = resolve(z.kind === "vault" ? "var(--color-state-work)" : "var(--color-state-done)");
      const r = Math.max(z.rx, z.ry) * 1.16;
      const g = ctx.createRadialGradient(z.cx, z.cy, 0, z.cx, z.cy, r);
      g.addColorStop(0, c);
      g.addColorStop(1, "transparent");
      ctx.globalAlpha = z.kind === "vault" ? 0.1 : 0.09;
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(z.cx, z.cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.1;
      ctx.strokeStyle = resolve("var(--color-ink)");
      ctx.lineWidth = 1 / k;
      ctx.setLineDash([2 / k, 6 / k]);
      ctx.beginPath();
      ctx.ellipse(z.cx, z.cy, z.rx, z.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // edges in three batches: normal, dimmed (something is live), lit
    const base = dim ? 0.05 : 0.14;
    const liveNode = live ? scene.byId.get(live) : undefined;
    const batches = [
      { alpha: live ? base + (0.07 - base) * emph : base, width: 1, color: "var(--color-ink-2)" },
      {
        alpha: base + (0.8 - base) * emph,
        width: 1.4,
        color: liveNode ? st.color(liveNode) : "var(--color-ink-2)",
      },
    ];
    for (let b = 0; b < 2; b++) {
      const batch = batches[b]!;
      ctx.beginPath();
      for (const e of st.graph.edges) {
        const lit = live !== null && (e.from === live || e.to === live);
        if (lit !== (b === 1)) continue;
        const a = pos.get(e.from);
        const z = pos.get(e.to);
        if (!a || !z) continue;
        const na = scene.byId.get(e.from);
        const nz = scene.byId.get(e.to);
        ctx.moveTo(a.x, a.y);
        if (na && nz && !na.hub && !nz.hub && na.sourceId !== nz.sourceId)
          ctx.quadraticCurveTo((a.x + z.x) * 0.12, (a.y + z.y) * 0.28, z.x, z.y);
        else ctx.lineTo(z.x, z.y);
      }
      ctx.globalAlpha = batch.alpha;
      ctx.strokeStyle = resolve(batch.color);
      ctx.lineWidth = batch.width / k;
      ctx.stroke();
    }

    // nodes
    const pad = 5 / Math.max(k, 0.7);
    const ring = (x: number, y: number, r: number, color: string, alpha: number, lw: number) => {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = resolve(color);
      ctx.lineWidth = lw / k;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
    };
    const disc = (x: number, y: number, r: number, color: string, alpha: number) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    };
    for (const n of scene.nodes) {
      const p = pos.get(n.id);
      if (!p) continue;
      const selected = n.id === st.selectedId;
      const hit = st.matchIds?.has(n.id) ?? false;
      const faded = dim && !hit && !n.hub;
      const hovered = live === n.id && (hoverId === n.id || fading);
      const r = radius(n) * (hovered ? 1 + 0.28 * grow : 1);
      const c = resolve(st.color(n));
      const neigh = live !== null && (n.id === live || near.has(n.id));
      const baseOp = faded ? 0.14 : n.hub ? 1 : 0.5 + 0.5 * depthOf(n.id);
      const op = faded ? 0.14 : live && !neigh ? baseOp + (0.3 - baseOp) * emph : baseOp;
      const kb = !n.hub && n.sourceId !== "vault";
      if (n.hub) disc(p.x, p.y, r * 2.6, c, 0.14 * op);
      if (hovered) disc(p.x, p.y, r * 2.4, c, 0.25 * grow);
      if (n.raw && !n.hub) {
        disc(p.x, p.y, r + 0.6, c, 0.14 * op);
        ctx.setLineDash([2 / k, 2 / k]);
        ring(p.x, p.y, r + 0.6, c, op, 1.3);
        ctx.setLineDash([]);
      } else if (kb) {
        ctx.globalAlpha = op;
        ctx.fillStyle = c;
        ctx.beginPath();
        const s = r * 1.84;
        if (typeof ctx.roundRect === "function")
          ctx.roundRect(p.x - r * 0.92, p.y - r * 0.92, s, s, r * 0.46);
        else ctx.rect(p.x - r * 0.92, p.y - r * 0.92, s, s);
        ctx.fill();
      } else disc(p.x, p.y, r, c, op);
      if (n.hub) ring(p.x, p.y, r + 3, c, 0.55 * op, 1.2);
      if (n.id === HUB_ID) ring(p.x, p.y, r + 8, c, 0.3, 1);
      if (n.open) ring(p.x, p.y, r + 3.4, "var(--color-warn)", 1, 1.7);
      if (selected || hit || n.id === focusId)
        ring(p.x, p.y, r + pad, "var(--color-ink)", 1, selected || n.id === focusId ? 2 : 1.4);
    }
    ctx.restore();

    // screen space: zone labels, then note labels
    const f = fonts();
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.font = `500 10.5px ${f.mono}`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0.6px";
    for (const kind of ["vault", "kb", "bridge"] as const) {
      const z = st.layout.zones.find((x) => x.kind === kind);
      const text = st.zoneText[kind];
      if (!z || !text) continue;
      const s = toScr(kind === "bridge" ? { x: 0, y: -310 } : { x: z.cx, y: z.cy - z.ry - 10 });
      if (s.y < 50 || s.y > h - 10) continue;
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = resolve(
        kind === "vault"
          ? "var(--color-state-work)"
          : kind === "kb"
            ? "var(--color-state-done)"
            : "var(--color-ink-2)",
      );
      ctx.fillText(text, s.x, s.y);
    }
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    ctx.textAlign = "left";
    const placed = placeLabels({
      nodes: scene.nodes,
      live,
      hoverId,
      near,
      selectedId: st.selectedId,
      matchIds: st.matchIds,
      labels: st.labels,
      mocs: scene.mocs,
      k,
      size,
      deg,
      at: (n) => {
        const p = pos.get(n.id);
        return p ? { ...toScr(p), r: radius(n) * k } : null;
      },
    });
    for (const { n, pr, lx, ly, w: lw } of placed) {
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(lx, ly, lw, 18, 5);
      else ctx.rect(lx, ly, lw, 18);
      ctx.globalAlpha = pr <= 1 ? 0.93 : 0.74;
      ctx.fillStyle = resolve("var(--color-bg)");
      ctx.fill();
      if (pr <= 1) {
        ctx.globalAlpha = 0.5;
        ctx.strokeStyle = resolve(st.color(n));
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      const strong = n.hub || pr <= 1;
      ctx.globalAlpha = 1;
      ctx.fillStyle = resolve(
        pr <= 3 || n.id === HUB_ID ? "var(--color-ink)" : "var(--color-ink-2)",
      );
      ctx.font = `${strong ? 500 : 400} ${strong ? 11.5 : 11}px ${f.sans}`;
      ctx.fillText(truncate(n.label), lx + 5, ly + 12.8);
    }
    ctx.globalAlpha = 1;
  };

  const paintMinimap = () => {
    const mc = getMinimap();
    const m = mc?.getContext("2d");
    if (!mc || !m) return;
    const { w: W, h: H } = MINIMAP;
    if (mc.width !== W * dpr) {
      mc.width = W * dpr;
      mc.height = H * dpr;
      mc.style.width = `${W}px`;
      mc.style.height = `${H}px`;
    }
    m.setTransform(dpr, 0, 0, dpr, 0, 0);
    m.clearRect(0, 0, W, H);
    m.beginPath();
    if (typeof m.roundRect === "function") m.roundRect(0.5, 0.5, W - 1, H - 1, 10);
    else m.rect(0.5, 0.5, W - 1, H - 1);
    m.globalAlpha = 0.86;
    m.fillStyle = resolve("var(--color-bg)");
    m.fill();
    m.globalAlpha = 1;
    m.strokeStyle = resolve("var(--color-line-2)");
    m.lineWidth = 1;
    m.stroke();
    const mm = scene.mm;
    if (!mm) return;
    const X = (x: number) => (x - mm.cx) * mm.s + W / 2;
    const Y = (y: number) => (y - mm.cy) * mm.s + H / 2;
    for (const n of scene.nodes) {
      const p = st.layout.pos.get(n.id);
      if (!p) continue;
      const d = n.hub ? 2.6 : 1.6;
      m.globalAlpha = n.hub ? 1 : 0.7;
      m.fillStyle = resolve(st.color(n));
      m.fillRect(X(p.x) - d / 2, Y(p.y) - d / 2, d, d);
    }
    m.globalAlpha = 0.75;
    m.strokeStyle = resolve("var(--color-ink)");
    m.strokeRect(
      X(cam.x - size.w / 2 / cam.k),
      Y(cam.y - size.h / 2 / cam.k),
      (size.w / cam.k) * mm.s,
      (size.h / cam.k) * mm.s,
    );
    m.globalAlpha = 1;
  };

  // ---- size ----
  const measure = () => {
    const box = canvas.parentElement?.getBoundingClientRect();
    const w = box && box.width > 0 ? Math.round(box.width) : FALLBACK.w;
    const h = box && box.height > 0 ? Math.round(box.height) : FALLBACK.h;
    dpr = Math.min(2, typeof devicePixelRatio === "number" ? devicePixelRatio || 1 : 1);
    if (w === size.w && h === size.h && canvas.width === Math.round(w * dpr)) return false;
    size = { w, h };
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    return true;
  };

  // ---- input ----
  const userMove = (next: Cam) => {
    cam = next;
    camT = null;
    moved = true;
    schedule();
  };
  const setHover = (id: string | null, now: number) => {
    if (id !== hoverId) hoverAt = now;
    hoverId = id;
    canvas.style.cursor = id && !scene.byId.get(id)?.hub ? "pointer" : "default";
    if (st.still) publish(hoverInfo());
    schedule();
  };
  const onPointerDown = (e: PointerEvent) => {
    camT = null;
    dragged = false;
    pan = { x: e.clientX, y: e.clientY, cam };
    try {
      canvas.setPointerCapture?.(e.pointerId);
    } catch {
      // a synthetic event without a live pointer id
    }
  };
  const onPointerMove = (e: PointerEvent) => {
    const p = pan;
    if (p) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > CLICK_SLOP) dragged = true;
      userMove({
        k: p.cam.k,
        x: p.cam.x - (e.clientX - p.x) / p.cam.k,
        y: p.cam.y - (e.clientY - p.y) / p.cam.k,
      });
      return;
    }
    pointer = local(e);
    setHover(nodeAt(pointer.x, pointer.y), performance.now());
  };
  const onPointerUp = () => {
    pan = null;
  };
  const onPointerLeave = () => {
    if (!pan) setHover(null, performance.now());
  };
  const onClick = (e: MouseEvent) => {
    if (dragged) {
      dragged = false;
      return;
    }
    const p = local(e);
    const id = nodeAt(p.x, p.y);
    if (!id) cb.onDeselect();
    else if (!scene.byId.get(id)?.hub) cb.onSelect(id);
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = local(e);
    const sx = p.x - size.w / 2;
    const sy = p.y - size.h / 2;
    const k = clampK(cam.k * Math.exp(-e.deltaY * 0.0015));
    userMove({ k, x: cam.x + sx / cam.k - sx / k, y: cam.y + sy / cam.k - sy / k });
  };
  const DIRS: Record<string, [number, number]> = {
    ArrowRight: [1, 0],
    ArrowLeft: [-1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const dir = DIRS[e.key];
    if (dir) {
      e.preventDefault();
      const start =
        [focusId, st.selectedId, HUB_ID].find((id) => id && st.layout.pos.has(id)) ?? null;
      const from = start ? st.layout.pos.get(start) : undefined;
      if (!start || !from) return;
      let best: string | null = null;
      let bestD = Infinity;
      for (const n of scene.nodes) {
        const p = st.layout.pos.get(n.id);
        if (!p || n.id === start) continue;
        const dx = p.x - from.x;
        const dy = p.y - from.y;
        const d = Math.hypot(dx, dy);
        if (d === 0 || Math.acos((dx * dir[0] + dy * dir[1]) / d) > KEY_CONE) continue;
        if (d < bestD) {
          best = n.id;
          bestD = d;
        }
      }
      focusId = best ?? start;
      const n = scene.byId.get(focusId);
      if (n) cb.onFocusNode(n.label);
      schedule();
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const n = focusId ? scene.byId.get(focusId) : undefined;
      if (n && !n.hub) cb.onSelect(n.id);
    } else if (e.key === "Escape") cb.onDeselect();
  };
  const onBlur = () => {
    focusId = null;
    schedule();
  };
  const onVisible = () => {
    if (!document.hidden) schedule();
  };

  const listeners: [string, EventListener, AddEventListenerOptions?][] = [
    ["pointerdown", onPointerDown as EventListener],
    ["pointermove", onPointerMove as EventListener],
    ["pointerup", onPointerUp],
    ["pointercancel", onPointerUp],
    ["pointerleave", onPointerLeave],
    ["click", onClick as EventListener],
    ["wheel", onWheel as EventListener, { passive: false }],
    ["keydown", onKeyDown as EventListener],
    ["blur", onBlur],
  ];
  for (const [type, fn, opts] of listeners) canvas.addEventListener(type, fn, opts);
  document.addEventListener("visibilitychange", onVisible);

  const ro =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          if (!measure()) return;
          if (!moved) cam = fitCam(st.layout.bounds, size);
          schedule();
        })
      : null;
  if (canvas.parentElement) ro?.observe(canvas.parentElement);
  // theme switch: tokens change under the same var() names
  const mo =
    typeof MutationObserver !== "undefined"
      ? new MutationObserver(() => {
          colors.clear();
          schedule();
        })
      : null;
  mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  measure();
  cam = fitCam(st.layout.bounds, size);
  reconcile(null);

  const engine: BrainEngine = {
    invalidate() {
      const prev = st;
      st = getState();
      colors.clear();
      reconcile(prev);
      schedule();
    },
    fit() {
      cam = fitCam(st.layout.bounds, size);
      camT = null;
      moved = false;
      schedule();
    },
    zoomBy(f) {
      userMove({ ...cam, k: clampK(cam.k * f) });
    },
    minimapClick(px, py) {
      const mm = scene.mm;
      if (!mm) return;
      userMove({
        ...cam,
        x: (px - MINIMAP.w / 2) / mm.s + mm.cx,
        y: (py - MINIMAP.h / 2) / mm.s + mm.cy,
      });
    },
    cam: () => ({ ...cam }),
    screenOf(id) {
      const p = st.layout.pos.get(id);
      return p ? toScr(p) : null;
    },
    nodeAt,
    destroy() {
      if (raf && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(raf);
      pending = false;
      for (const [type, fn, opts] of listeners) canvas.removeEventListener(type, fn, opts);
      document.removeEventListener("visibilitychange", onVisible);
      ro?.disconnect();
      mo?.disconnect();
      registry.delete(canvas);
    },
  };
  registry.set(canvas, engine);
  schedule();
  return engine;
}
