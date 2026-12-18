"use client";
import type {
  CSSProperties,
  DragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  PointerEvent as ReactPointerEvent,
} from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useOverlayStack } from "../../hooks/useOverlayStack";
import type { StateTone } from "../../stateTone";
import { cn } from "../../utils/cn";
import { Icon } from "../Icon/Icon";
import { Splitter } from "../Splitter/Splitter";
import { ZibbyIconButton } from "../ZibbyIconButton/ZibbyIconButton";

export type ZibbyOverlayPhase = "closed" | "summoning" | "open" | "leaving";

export enum ZibbyOverlayTestId {
  Root = "zibby-overlay-root",
  Backdrop = "zibby-overlay-backdrop",
  Header = "zibby-overlay-header",
  HeaderOrb = "zibby-overlay-header-orb",
  Flyer = "zibby-overlay-flyer",
  Presence = "zibby-overlay-presence",
  Close = "zibby-overlay-close",
  History = "zibby-overlay-history",
  HistoryStrip = "zibby-overlay-history-strip",
  Grid = "zibby-overlay-grid",
  Column = "zibby-overlay-column",
  Body = "zibby-overlay-body",
  Live = "zibby-overlay-live",
  Hint = "zibby-overlay-hint",
  Thread = "zibby-overlay-thread",
  EmptyOrb = "zibby-overlay-empty-orb",
  Suggestions = "zibby-overlay-suggestions",
  Attachments = "zibby-overlay-attachments",
  Composer = "zibby-overlay-composer",
  VoiceDock = "zibby-overlay-voice-dock",
  Footer = "zibby-overlay-footer",
  Dock = "zibby-overlay-dock",
  Toast = "zibby-overlay-toast",
  Drop = "zibby-overlay-drop",
  Side = "zibby-overlay-side",
  Divider = "zibby-overlay-divider",
  Shield = "zibby-overlay-shield",
  Pinned = "zibby-overlay-pinned",
  /** The right session column (shown while no side panel is open). */
  Session = "zibby-overlay-session",
  /** The bar above the side panel (breadcrumb back to the session). */
  SideHeader = "zibby-overlay-side-header",
}

/** Mark an element inside a slot with this attribute to receive focus when the overlay opens. */
export const ZIBBY_OVERLAY_AUTOFOCUS_ATTR = "data-zibby-autofocus";

export interface ZibbyOverlayProps {
  /** Controlled open state. Flipping it drives the summon / leave phases. */
  open: boolean;
  /** Called with `false` on Esc (after any side panel) and on the close button. */
  onOpenChange: (open: boolean) => void;
  /** Fires on every phase change: `summoning` → `open` → `leaving` → `closed`. */
  onPhaseChange?: (phase: ZibbyOverlayPhase) => void;
  /** Viewport px the orb flies out of / back into. `null` → scale/fade in place. */
  origin?: { x: number; y: number } | null;
  /**
   * Renders the orb at the given px size. The overlay calls it exactly once per render, for the
   * one slot the orb sits in: 30 header (26 compact), 56 voice dock, 120 empty conversation.
   */
  orb: (size: number) => ReactNode;
  /** Accessible name of the dialog. */
  label: string;
  /** Accessible name of the overlay-owned close button. */
  closeLabel?: string;
  /** Title + state line next to the header orb (aria-live polite). */
  presence?: ReactNode;
  /** Header state; `blocked` paints the amber "needs you" gradient. */
  tone?: StateTone;
  /** Header actions left of the close button (new chat, menu). */
  headerActions?: ReactNode;
  /** Content of the history column (desktop) / drawer (compact). Omit for no history. */
  history?: ReactNode;
  historyOpen?: boolean;
  /** Desktop: width of the open history column in px (default 248). */
  historyWidth?: number;
  /** Desktop: when given, a drag handle resizes the open history (200–480 px). */
  onHistoryWidthChange?: (px: number) => void;
  /** Accessible name of the history resize handle. */
  historyResizeLabel?: string;
  /** Accessible name of the history `aside`. */
  historyLabel?: string;
  /** Desktop: the 56 px strip shown while the history is closed. */
  historyCollapsed?: ReactNode;
  /** Live transcript (aria-live polite). */
  live?: ReactNode;
  /** Amber hint line. */
  hint?: ReactNode;
  /** Conversation thread; scrolls, with a fade at the top. */
  thread: ReactNode;
  /** Any change scrolls the thread to the bottom. */
  scrollKey?: string | number;
  /** Empty conversation: the 120 px orb with `thread` and `suggestions` centred in the thread area. */
  empty?: boolean;
  /** "Try saying…" row (above the composer, or centred when `empty`). */
  suggestions?: ReactNode;
  /** Attachment chips row above the composer. */
  attachments?: ReactNode;
  /** The composer bar; the overlay only places it. */
  composer: ReactNode;
  /**
   * Listening: shown instead of attachments + composer (which stay mounted, hidden). The overlay
   * draws the voice-dock card and puts the 56 px orb at its left; pass the rest (state line,
   * transcript, wave, hints) as one node — it fills the remaining width.
   */
  voiceDock?: ReactNode;
  /** Row below the composer. */
  footer?: ReactNode;
  /** Toast, positioned bottom-centre above the dock. */
  toast?: ReactNode;
  /** Shows the file drop zone. */
  dropActive?: boolean;
  dropTitle?: ReactNode;
  dropHint?: ReactNode;
  /** Called with the dropped files (only drags that carry files are handled). */
  onFilesDrop?: (files: File[]) => void;
  /**
   * A custom drag type (a `dataTransfer.types` entry, e.g. `application/x-zibby-path`) the layer
   * accepts next to files — an in-app drag source such as the folder browser. A drop of it calls
   * `onDataDrop` with the payload and never `onFilesDrop`.
   */
  dropDataType?: string;
  onDataDrop?: (data: string) => void;
  /** Called when a file drag enters (`true`) / leaves or drops (`false`) the layer. */
  onDragActiveChange?: (active: boolean) => void;
  /** Phone: full-screen opaque layout, no flight arc, history as a drawer, no session panel. */
  compact?: boolean;
  /** Desktop: a detail panel (e.g. `CanvasPanel`); it opens in place of `session`, widened, behind the divider. */
  side?: ReactNode;
  /** Desktop: a bar above `side` (e.g. a breadcrumb back to the session panel). */
  sideHeader?: ReactNode;
  /** `split` (default): chat left, panel right. `full`: panel spans the chat column, chat inert. */
  sideMode?: ZibbyOverlaySideMode;
  /** Panel share of the chat + panel width, clamped to 0.35-0.65 (default 0.49 ≈ 580 px at 1440 with the history open). Seeds the divider. */
  sideRatio?: number;
  /** Fires while the divider is dragged / moved with the arrow keys (clamped). */
  onSideRatioChange?: (ratio: number) => void;
  /** Esc closes `full` first (`"full"`), then the side panel (`"split"`), then the overlay. */
  onSideDismiss?: (mode: ZibbyOverlaySideMode) => void;
  /** Compact only: small element pinned at the right edge above the composer. */
  pinned?: ReactNode;
  /** Desktop: the 336 px session column at the right edge, while no `side` is open. Omit to hide it. */
  session?: ReactNode;
}

export type ZibbyOverlaySideMode = "split" | "full";

export const SIDE_RATIO_MIN = 0.35;
export const SIDE_RATIO_MAX = 0.65;
const SIDE_RATIO_STEP = 0.02;
/**
 * The mock's split (`.shell.det`): a 580 px detail at 1440 px with the 248 px history open —
 * 580 / (1440 − 248 − 10 divider) ≈ 0.49 of the chat + panel area.
 */
export const SIDE_RATIO_DEFAULT = 0.49;
/** Desktop column widths (`.shell.ses`). */
export const HISTORY_DEFAULT_PX = 248;
export const HISTORY_MIN_PX = 200;
export const HISTORY_MAX_PX = 480;
const SESSION_PX = 336;

function clampRatio(r: number): number {
  return Math.min(
    SIDE_RATIO_MAX,
    Math.max(SIDE_RATIO_MIN, Number.isFinite(r) ? r : SIDE_RATIO_DEFAULT),
  );
}

type Mode = "flight" | "pop" | "none";

const TIMING: Record<Mode, { in: number; out: number }> = {
  flight: { in: 850, out: 500 },
  pop: { in: 450, out: 300 },
  none: { in: 0, out: 150 },
};

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), iframe';

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function viewportWidth(): number {
  return typeof window === "undefined" ? 1440 : window.innerWidth;
}

function hasFiles(e: DragEvent): boolean {
  const types = e.dataTransfer?.types;
  return types != null && Array.from(types).includes("Files");
}

function hasType(e: DragEvent, type: string | undefined): boolean {
  const types = e.dataTransfer?.types;
  return type !== undefined && types != null && Array.from(types).includes(type);
}

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.closest('[inert], [aria-hidden="true"]'),
  );
}

/**
 * Full-screen assistant layer ("Zibby"): a controlled, slot-based dialog. Desktop is a grid
 * `history | chat | session` — or `history | chat | divider | side` while a detail is open (it
 * replaces the session column, widened; the history stays as it is); the orb sits in one slot at a time (header,
 * voice dock or empty state) and flies into the header slot from `origin` on summon.
 * Presentational only — every region is a slot. Portal to `document.body` at z-50 (same level
 * as Dialog; sits above it by DOM order and below nothing the DS portals later, so menus
 * opened from slots stay visible).
 */
export function ZibbyOverlay({
  open,
  onOpenChange,
  onPhaseChange,
  origin = null,
  orb,
  label,
  closeLabel = "Close",
  presence,
  tone,
  headerActions,
  history,
  historyOpen = false,
  historyWidth = HISTORY_DEFAULT_PX,
  onHistoryWidthChange,
  historyResizeLabel = "Resize history",
  historyLabel = "History",
  historyCollapsed,
  live,
  hint,
  thread,
  scrollKey,
  empty = false,
  suggestions,
  attachments,
  composer,
  voiceDock,
  footer,
  toast,
  dropActive = false,
  dropTitle,
  dropHint,
  onFilesDrop,
  dropDataType,
  onDataDrop,
  onDragActiveChange,
  compact = false,
  side,
  sideHeader,
  sideMode = "split",
  sideRatio = SIDE_RATIO_DEFAULT,
  onSideRatioChange,
  onSideDismiss,
  pinned,
  session,
}: ZibbyOverlayProps) {
  const [phase, setPhase] = useState<ZibbyOverlayPhase>("closed");
  const [mode, setMode] = useState<Mode>("flight");
  const [fly, setFly] = useState({ dx: 0, dy: 0 });
  const phaseRef = useRef<ZibbyOverlayPhase>("closed");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reportedRef = useRef<ZibbyOverlayPhase>("closed");
  const rootRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const orbSlotRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const engagedRef = useRef(false);
  const hasSide = side != null && !compact;
  const full = hasSide && sideMode === "full";
  const [ratio, setRatio] = useState(() => clampRatio(sideRatio));
  const [dragging, setDragging] = useState(false);
  const [sideIn, setSideIn] = useState(false);
  const latest = useRef({
    onPhaseChange,
    onOpenChange,
    hasSide,
    full,
    onSideDismiss,
    onSideRatioChange,
  });
  useEffect(() => {
    latest.current = {
      onPhaseChange,
      onOpenChange,
      hasSide,
      full,
      onSideDismiss,
      onSideRatioChange,
    };
  });
  // A controlled `sideRatio` wins over the last drag.
  const [ratioProp, setRatioProp] = useState(sideRatio);
  if (ratioProp !== sideRatio) {
    setRatioProp(sideRatio);
    setRatio(clampRatio(sideRatio));
  }
  // Opening animation: the panel starts un-risen / blurred and settles on the next tick.
  useEffect(() => {
    if (!hasSide) return;
    const t = setTimeout(() => setSideIn(true), 20);
    return () => {
      clearTimeout(t);
      setSideIn(false);
    };
  }, [hasSide]);

  const { isTopmost } = useOverlayStack(phase !== "closed");
  const hasHistory = history != null;
  // The history keeps its state when a side panel opens (it no longer collapses to the strip).
  const historyShown = hasHistory && historyOpen;
  const sessionShown = !compact && !hasSide && session != null;
  const stripShown = !compact && !historyShown && historyCollapsed != null;
  // The orb lives in exactly one slot.
  const orbSlot: "dock" | "empty" | "header" =
    voiceDock != null ? "dock" : empty ? "empty" : "header";

  // Phase machine. Rapid toggling just restarts from whatever phase is current.
  const modeInput = useRef({ compact, origin });
  useEffect(() => {
    modeInput.current = { compact, origin };
  });
  useEffect(() => {
    const clear = () => {
      if (timerRef.current != null) clearTimeout(timerRef.current);
      timerRef.current = null;
    };
    const go = (next: ZibbyOverlayPhase) => {
      phaseRef.current = next;
      setPhase(next);
    };
    clear();
    const current = phaseRef.current;
    if (open) {
      if (current === "summoning" || current === "open") return;
      const input = modeInput.current;
      const nextMode: Mode = prefersReducedMotion()
        ? "none"
        : !input.compact && input.origin
          ? "flight"
          : "pop";
      setMode(nextMode);
      if (TIMING[nextMode].in === 0) {
        go("open");
        return;
      }
      go("summoning");
      timerRef.current = setTimeout(() => go("open"), TIMING[nextMode].in);
    } else {
      if (current === "closed" || current === "leaving") return;
      const ms = prefersReducedMotion() ? TIMING.none.out : TIMING[mode].out;
      go("leaving");
      timerRef.current = setTimeout(() => go("closed"), ms);
    }
    // `mode` is read only to pick the leave duration of the flight that is in progress.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => clearOnUnmount(timerRef), []);

  useEffect(() => {
    if (reportedRef.current === phase) return;
    reportedRef.current = phase;
    latest.current.onPhaseChange?.(phase);
  }, [phase]);

  // Flight vector: origin minus the centre of the orb's current slot, measured before paint.
  useLayoutEffect(() => {
    if (phase !== "summoning" && phase !== "leaving") return;
    const o = modeInput.current.origin;
    const r = orbSlotRef.current?.getBoundingClientRect();
    if (!o || !r) return;
    setFly({ dx: o.x - (r.left + r.width / 2), dy: o.y - (r.top + r.height / 2) });
  }, [phase, orbSlot]);

  // Focus: move in on open, restore on leave / unmount.
  useEffect(() => {
    const restore = () => {
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev?.isConnected) prev.focus({ preventScroll: true });
    };
    if (phase === "summoning" || phase === "open") {
      if (engagedRef.current) return;
      engagedRef.current = true;
      const root = rootRef.current;
      if (!root) return;
      const active = document.activeElement;
      prevFocusRef.current =
        active instanceof HTMLElement && !root.contains(active) ? active : null;
      const target =
        root.querySelector<HTMLElement>(`[${ZIBBY_OVERLAY_AUTOFOCUS_ATTR}]`) ??
        (composerRef.current ? focusables(composerRef.current)[0] : undefined) ??
        root;
      target.focus({ preventScroll: true });
    } else {
      engagedRef.current = false;
      restore();
    }
  }, [phase]);
  useEffect(
    () => () => {
      const prev = prevFocusRef.current;
      if (prev?.isConnected) prev.focus({ preventScroll: true });
    },
    [],
  );

  // Esc: `full` first, then the side panel, then the overlay (the history is a persistent panel).
  const dismiss = () => {
    if (phaseRef.current !== "open" && phaseRef.current !== "summoning") return;
    const l = latest.current;
    if (l.full && l.onSideDismiss) {
      l.onSideDismiss("full");
    } else if (l.hasSide && l.onSideDismiss) {
      l.onSideDismiss("split");
    } else {
      latest.current.onOpenChange(false);
    }
  };
  const dismissRef = useRef(dismiss);
  useEffect(() => {
    dismissRef.current = dismiss;
  });

  // Esc: full, side panel, then the overlay (the history panel closes via its own toggle). Ignored when a slot already handled it.
  useEffect(() => {
    if (phase === "closed") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (!isTopmost()) return;
      dismissRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [phase === "closed", isTopmost]); // eslint-disable-line react-hooks/exhaustive-deps

  // Listening hides the composer: park focus on the dialog, then hand it back to the composer.
  const listening = voiceDock != null;
  const wasListening = useRef(listening);
  useEffect(() => {
    if (wasListening.current === listening) return;
    wasListening.current = listening;
    const root = rootRef.current;
    const box = composerRef.current;
    if (!root || !box) return;
    const active = document.activeElement;
    const lost = active == null || active === document.body || box.contains(active);
    if (listening && lost) root.focus({ preventScroll: true });
    else if (!listening && (lost || active === root))
      focusables(box)[0]?.focus({ preventScroll: true });
  }, [listening]);

  // Scroll the thread to the bottom on scrollKey change and when it first appears.
  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scrollKey, phase === "closed"]); // eslint-disable-line react-hooks/exhaustive-deps

  if (phase === "closed" || typeof document === "undefined") return null;

  const isOpen = phase === "open";
  const leaving = phase === "leaving";
  const flight = mode === "flight" && !compact;
  const rootStyle = {
    "--zo-dx": `${fly.dx}px`,
    "--zo-dy": `${fly.dy}px`,
  } as CSSProperties;
  // Panel vs chat as fr weights: ratio r of the split area → side r/(1-r) fr against chat 1 fr.
  const sideFr = (ratio / (1 - ratio)).toFixed(3);
  const resizable = historyShown && !compact && onHistoryWidthChange != null;
  const gridStyle: CSSProperties = {
    gridTemplateColumns: [
      historyShown ? `${historyWidth}px` : stripShown ? "56px" : null,
      historyShown && resizable ? "10px" : null,
      full ? null : "minmax(0,1fr)",
      hasSide && !full ? "10px" : null,
      hasSide ? (full ? "minmax(0,1fr)" : `minmax(0,${sideFr}fr)`) : null,
      sessionShown ? `${SESSION_PX}px` : null,
    ]
      .filter(Boolean)
      .join(" "),
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const root = rootRef.current;
    if (!root) return;
    const list = focusables(root);
    const first = list.at(0);
    const last = list.at(-1);
    if (!first || !last) {
      e.preventDefault();
      root.focus();
      return;
    }
    const active = document.activeElement;
    if (!(active instanceof Node) || !root.contains(active) || active === root) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const onDragEnterOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e) && !hasType(e, dropDataType)) return;
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = "copy";
    } catch {
      /* some browsers lock dropEffect */
    }
    if (!dropActive) onDragActiveChange?.(true);
  };
  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e) && !hasType(e, dropDataType)) return;
    const next = e.relatedTarget;
    if (next instanceof Node && e.currentTarget.contains(next)) return;
    if (dropActive) onDragActiveChange?.(false);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (dropDataType && hasType(e, dropDataType)) {
      e.preventDefault();
      const data = e.dataTransfer.getData(dropDataType);
      if (data) onDataDrop?.(data);
      onDragActiveChange?.(false);
      return;
    }
    if (!hasFiles(e)) return;
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) onFilesDrop?.(files);
    onDragActiveChange?.(false);
  };

  const emitRatio = (r: number) => {
    const next = clampRatio(r);
    setRatio(next);
    latest.current.onSideRatioChange?.(next);
  };
  const onDividerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onDividerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    // The ratio is the panel's share of the chat + panel area, not of the whole layer.
    const left = mainRef.current?.getBoundingClientRect().left ?? 0;
    const right = sideRef.current?.getBoundingClientRect().right || viewportWidth();
    const w = right - left;
    if (w > 0) emitRatio((right - e.clientX) / w);
  };
  const onDividerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(false);
  };
  const onDividerKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") emitRatio(ratio + SIDE_RATIO_STEP);
    else if (e.key === "ArrowRight") emitRatio(ratio - SIDE_RATIO_STEP);
    else return;
    e.preventDefault();
  };

  const drop = dropActive && (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-2 z-[5] grid animate-fade-in place-items-center rounded-[26px] border-2 border-dashed border-accent/70 text-center text-accent-fg",
        "bg-[color-mix(in_srgb,var(--color-bg)_82%,var(--color-accent)_6%)]",
      )}
      data-testid={ZibbyOverlayTestId.Drop}
    >
      <div>
        <div className="flex justify-center">
          <Icon name="paperclip" size="xl" />
        </div>
        {dropTitle != null && (
          <div className="mt-2.5 mb-1 text-[20px] font-semibold text-ink">{dropTitle}</div>
        )}
        {dropHint != null && <div className="text-[13px] text-ink-2">{dropHint}</div>}
      </div>
    </div>
  );

  // Fade-in for everything but the orb (which flies / pops on its own), applied per region so
  // no slot that can hold the orb sits inside a faded box.
  const fade = cn(
    "transition-[opacity,translate] duration-500 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:duration-150",
    // `translate: none` once open, so fixed-position slot content is not trapped in a containing block.
    isOpen
      ? "pointer-events-auto [translate:none] opacity-100"
      : "pointer-events-none [translate:0_16px] opacity-0",
  );
  const headerFade = cn(
    "transition-opacity duration-[400ms] delay-[250ms] motion-reduce:duration-150 motion-reduce:delay-0",
    isOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0",
  );

  const headerOrbSize = compact ? 26 : 30;
  const flyer = (size: number) => (
    <div className="relative size-full" data-testid={ZibbyOverlayTestId.Flyer} ref={orbSlotRef}>
      <div
        className={cn(
          "absolute inset-0",
          flight && !leaving && "animate-zo-fx",
          flight && leaving && "animate-zo-fx-out",
        )}
      >
        <div
          className={cn(
            "absolute inset-0",
            flight && !leaving && "animate-zo-fy",
            flight && leaving && "animate-zo-fy-out",
          )}
        >
          <div
            className={cn(
              "absolute inset-0",
              flight && !leaving && "animate-zo-sc",
              flight && leaving && "animate-zo-sc-out",
              !flight && mode === "pop" && !leaving && "animate-zo-pop",
              !flight && mode === "pop" && leaving && "animate-zo-pop-out",
              mode === "none" && leaving && "animate-zo-fade-out",
            )}
          >
            {orb(size)}
          </div>
        </div>
      </div>
    </div>
  );

  const header = (
    <header
      className={cn(
        "relative z-[2] flex shrink-0 items-center gap-2 border-b border-line",
        compact
          ? "min-h-[52px] px-3.5 pt-[max(env(safe-area-inset-top),2px)] pb-1.5"
          : "h-[60px] pr-3.5 pl-3",
        tone === "blocked" &&
          "bg-[linear-gradient(90deg,var(--color-accent-soft),transparent_60%)] after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-px after:h-px after:bg-[linear-gradient(90deg,var(--color-state-block),transparent_70%)]",
      )}
      data-needs={tone === "blocked"}
      data-testid={ZibbyOverlayTestId.Header}
    >
      <div
        className={cn(
          "mx-0.5 shrink-0",
          compact ? "size-[26px]" : "size-[30px]",
          // Empty: the orb is in the thread; the slot takes no space (mock E).
          orbSlot === "empty" && "hidden",
        )}
        data-placeholder={orbSlot === "dock"}
        data-testid={ZibbyOverlayTestId.HeaderOrb}
      >
        {orbSlot === "header" && flyer(headerOrbSize)}
        {orbSlot === "dock" && (
          <span className="block size-full rounded-full border border-dashed border-line-2" />
        )}
      </div>
      <div className={cn("flex min-w-0 flex-1 items-center gap-2", headerFade)}>
        <div
          aria-live="polite"
          className="flex min-w-0 shrink flex-col gap-px font-sans text-[12px] text-ink-2"
          data-testid={ZibbyOverlayTestId.Presence}
        >
          {presence}
        </div>
        <span className="flex-1" />
        {headerActions}
        <ZibbyIconButton
          data-testid={ZibbyOverlayTestId.Close}
          icon="x"
          label={closeLabel}
          onClick={() => latest.current.onOpenChange(false)}
        />
      </div>
    </header>
  );

  const liveEl = (
    <div
      aria-live="polite"
      className={cn(
        "shrink-0 text-center text-ink text-balance empty:p-0",
        fade,
        compact
          ? "px-[18px] pt-1 text-[19px] leading-snug"
          : "px-10 pt-1.5 text-[20px] leading-[1.35] tracking-[-0.015em]",
      )}
      data-testid={ZibbyOverlayTestId.Live}
    >
      {live}
    </div>
  );
  const hintEl = (
    <div
      className={cn("shrink-0 text-center text-[12px] text-accent-fg empty:hidden", fade)}
      data-testid={ZibbyOverlayTestId.Hint}
    >
      {hint}
    </div>
  );
  const suggestionsEl = suggestions != null && (
    <div
      className={cn(
        "flex flex-wrap items-center justify-center gap-2 text-[12px] text-ink-3",
        !empty && cn("mt-1.5", fade),
      )}
      data-testid={ZibbyOverlayTestId.Suggestions}
    >
      {suggestions}
    </div>
  );
  const threadEl = (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col transition-opacity duration-200",
        // Empty: no scroller, so the orb flying into the centre is not clipped or masked.
        !empty && "overflow-y-auto",
        !empty && !compact && "[mask-image:linear-gradient(transparent,#000_22px)]",
        orbSlot === "dock" && "opacity-70",
      )}
      data-testid={ZibbyOverlayTestId.Thread}
      ref={threadRef}
    >
      {empty ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8 pb-5 text-center">
          {orbSlot === "empty" && (
            <div className="size-[120px] shrink-0" data-testid={ZibbyOverlayTestId.EmptyOrb}>
              {flyer(120)}
            </div>
          )}
          <div className={cn("flex flex-col items-center gap-4", fade)}>
            {thread}
            {suggestionsEl}
          </div>
        </div>
      ) : (
        <div
          className={cn(
            "flex w-full flex-col",
            fade,
            compact
              ? "gap-3 px-3.5 py-1.5"
              : "mx-auto max-w-[820px] gap-3.5 px-8 pt-[22px] pb-[30px]",
          )}
        >
          {thread}
        </div>
      )}
    </div>
  );
  const dock = (
    <div
      className={cn(
        "relative mx-auto flex w-full max-w-[860px] flex-col gap-2",
        compact ? "mt-2.5" : "mt-2.5 px-8 pb-3.5",
      )}
      data-testid={ZibbyOverlayTestId.Dock}
    >
      {voiceDock != null && (
        <div
          className={cn(
            "grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3.5 rounded-[22px] py-3.5 pr-3.5 pl-2.5",
            "border border-[color-mix(in_srgb,var(--color-state-think)_40%,transparent)]",
            "bg-[linear-gradient(180deg,color-mix(in_srgb,var(--color-state-think)_9%,var(--color-panel)),var(--color-panel))]",
            "shadow-[0_0_0_6px_color-mix(in_srgb,var(--color-state-think)_7%,transparent),var(--shadow-pop)]",
          )}
          data-testid={ZibbyOverlayTestId.VoiceDock}
        >
          <div className="size-14 shrink-0">{flyer(56)}</div>
          <div className={cn("min-w-0", fade)}>{voiceDock}</div>
        </div>
      )}
      {/* Hidden, not unmounted, while listening: the draft and the composer state survive. */}
      <div className={cn("flex flex-col gap-2", fade)} hidden={listening} inert={listening}>
        {attachments != null && (
          <div className="flex flex-wrap gap-1.5" data-testid={ZibbyOverlayTestId.Attachments}>
            {attachments}
          </div>
        )}
        <div
          className="relative min-w-0"
          data-testid={ZibbyOverlayTestId.Composer}
          ref={composerRef}
        >
          {composer}
        </div>
      </div>
      {footer != null && (
        <div className={fade} data-testid={ZibbyOverlayTestId.Footer}>
          {footer}
        </div>
      )}
    </div>
  );

  // Anchored above the whole bottom stack (hint + suggestions + dock), so it never covers them.
  const toastEl = toast != null && (
    <div
      className={cn("absolute bottom-full left-1/2 z-[6] mb-2 -translate-x-1/2", fade)}
      data-testid={ZibbyOverlayTestId.Toast}
    >
      {toast}
    </div>
  );

  const historyEl = hasHistory && (
    <aside
      aria-hidden={!historyShown}
      aria-label={historyLabel}
      className={cn(
        "flex min-h-0 flex-col border-r border-line bg-panel",
        compact
          ? cn(
              "absolute inset-y-0 left-0 z-[8] w-full shadow-pop",
              historyShown
                ? "visible translate-x-0 transition-transform duration-[350ms] ease-[cubic-bezier(0.2,0.8,0.2,1)]"
                : "invisible -translate-x-[104%] [transition:transform_0.35s_cubic-bezier(0.2,0.8,0.2,1),visibility_0s_0.35s]",
              "motion-reduce:transition-none",
            )
          : cn(!historyShown && "hidden", headerFade),
      )}
      data-testid={ZibbyOverlayTestId.History}
      inert={!historyShown}
    >
      {history}
    </aside>
  );

  const layer = (
    <div
      aria-label={label}
      aria-modal="true"
      className={cn(
        "fixed inset-0 z-50 overflow-hidden outline-none",
        compact && "flex flex-col bg-background",
        compact && (leaving ? "animate-zo-bd-out" : "animate-fade-in"),
      )}
      data-testid={ZibbyOverlayTestId.Root}
      onDragEnter={onDragEnterOver}
      onDragLeave={onDragLeave}
      onDragOver={onDragEnterOver}
      onDrop={onDrop}
      onKeyDown={onKeyDown}
      ref={rootRef}
      role="dialog"
      style={rootStyle}
      tabIndex={-1}
    >
      {compact ? (
        <>
          {header}
          {liveEl}
          {hintEl}
          <div
            className="relative flex min-h-0 flex-1 flex-col"
            data-testid={ZibbyOverlayTestId.Column}
          >
            {threadEl}
            <div className="relative shrink-0 border-t border-line bg-bar-2 px-4 pt-2.5 pb-[max(env(safe-area-inset-bottom),12px)]">
              {pinned != null && (
                <div
                  className="absolute right-3 bottom-full z-[6] mb-2"
                  data-testid={ZibbyOverlayTestId.Pinned}
                >
                  {pinned}
                </div>
              )}
              {!empty && suggestionsEl}
              {dock}
              {toastEl}
            </div>
            {drop}
          </div>
          {historyEl}
        </>
      ) : (
        <>
          <div
            className={cn(
              // Opaque like the mock's screen (.scr): bg + a faint violet glow from the top.
              "absolute inset-0",
              "[background:radial-gradient(900px_420px_at_50%_-10%,color-mix(in_srgb,var(--color-state-work)_7%,transparent),transparent_70%),var(--color-bg)]",
              leaving ? "animate-zo-bd-out" : "animate-zo-bd-in",
            )}
            data-testid={ZibbyOverlayTestId.Backdrop}
          />
          <div
            className="absolute inset-0 z-[3] grid"
            data-testid={ZibbyOverlayTestId.Grid}
            style={gridStyle}
          >
            {historyEl}
            {resizable && (
              <Splitter
                label={historyResizeLabel}
                max={HISTORY_MAX_PX}
                min={HISTORY_MIN_PX}
                onChange={onHistoryWidthChange}
                value={historyWidth}
              />
            )}
            {stripShown && (
              <div
                className={cn("min-h-0 border-r border-line bg-panel", headerFade)}
                data-testid={ZibbyOverlayTestId.HistoryStrip}
              >
                {historyCollapsed}
              </div>
            )}
            <section
              className={cn("relative flex min-h-0 min-w-0 flex-col", full && "hidden")}
              data-testid={ZibbyOverlayTestId.Column}
              inert={full}
              ref={mainRef}
            >
              {header}
              <div
                className="relative flex min-h-0 flex-1 flex-col"
                data-testid={ZibbyOverlayTestId.Body}
              >
                {threadEl}
                <div className="relative flex shrink-0 flex-col">
                  {liveEl}
                  {hintEl}
                  {!empty && suggestionsEl}
                  {dock}
                  {toastEl}
                </div>
                {drop}
              </div>
            </section>
            {hasSide && !full && (
              <div
                aria-label="Resize panel"
                aria-orientation="vertical"
                aria-valuemax={Math.round(SIDE_RATIO_MAX * 100)}
                aria-valuemin={Math.round(SIDE_RATIO_MIN * 100)}
                aria-valuenow={Math.round(ratio * 100)}
                className="group relative z-[4] flex cursor-col-resize touch-none justify-center bg-background outline-none"
                data-testid={ZibbyOverlayTestId.Divider}
                onKeyDown={onDividerKey}
                onLostPointerCapture={() => setDragging(false)}
                onPointerCancel={onDividerUp}
                onPointerDown={onDividerDown}
                onPointerMove={onDividerMove}
                onPointerUp={onDividerUp}
                role="separator"
                tabIndex={0}
              >
                <span
                  className={cn(
                    "h-full w-px bg-line-2 transition-colors duration-150",
                    "group-hover:bg-ink-3 group-focus-visible:bg-accent",
                    dragging && "bg-ink-3",
                  )}
                />
                <span className="absolute top-1/2 h-9 w-[5px] -translate-y-1/2 rounded-[3px] bg-line-2" />
              </div>
            )}
            {hasSide && (
              <div
                className={cn(
                  "relative grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)]",
                  "transition-[opacity,translate,filter] duration-[620ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:duration-150",
                  dragging && "!transition-none",
                  isOpen && sideIn
                    ? "blur-0 [translate:none] opacity-100"
                    : "pointer-events-none [translate:0_14px] opacity-0 blur-[8px] motion-reduce:blur-none",
                )}
                data-testid={ZibbyOverlayTestId.Side}
                ref={sideRef}
              >
                {sideHeader != null ? (
                  <div data-testid={ZibbyOverlayTestId.SideHeader}>{sideHeader}</div>
                ) : (
                  <span />
                )}
                <div className="relative min-h-0 min-w-0">{side}</div>
                {dragging && (
                  <div className="absolute inset-0 z-[2]" data-testid={ZibbyOverlayTestId.Shield} />
                )}
              </div>
            )}
            {sessionShown && (
              <div
                className={cn("relative min-h-0 min-w-0", headerFade)}
                data-testid={ZibbyOverlayTestId.Session}
              >
                {session}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );

  return createPortal(layer, document.body);
}

function clearOnUnmount(timerRef: { current: ReturnType<typeof setTimeout> | null }) {
  return () => {
    if (timerRef.current != null) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
}
