import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import { SplitterTestId } from "../Splitter/Splitter";
import {
  SIDE_RATIO_DEFAULT,
  ZIBBY_OVERLAY_AUTOFOCUS_ATTR,
  ZibbyOverlay,
  type ZibbyOverlayPhase,
  type ZibbyOverlayProps,
  ZibbyOverlayTestId,
} from "./ZibbyOverlay";

function base(over: Partial<ZibbyOverlayProps> = {}): ZibbyOverlayProps {
  return {
    open: true,
    onOpenChange: () => {},
    orb: (size) => (
      <div data-size={size} data-testid={ORB_PROBE}>
        orb
      </div>
    ),
    label: "Zibby",
    thread: <div>thread</div>,
    composer: <input aria-label="Message" />,
    ...over,
  };
}

function setMatchMedia(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes("reduce"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const ORB_PROBE = "orb-probe";
const orbSizes = () => screen.queryAllByTestId(ORB_PROBE).map((el) => el.dataset.size);

const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("ZibbyOverlay", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(window, "matchMedia");
  });

  it("goes summoning -> open -> leaving -> closed and unmounts", () => {
    const phases: ZibbyOverlayPhase[] = [];
    const props = base({ onPhaseChange: (p) => phases.push(p), origin: { x: 30, y: 20 } });
    const { rerender } = render(<ZibbyOverlay {...props} open={false} />);
    expect(screen.queryByTestId(ZibbyOverlayTestId.Root)).toBeNull();
    rerender(<ZibbyOverlay {...props} open />);
    expect(phases).toEqual(["summoning"]);
    expect(screen.getByTestId(ZibbyOverlayTestId.Root)).toBeInTheDocument();
    advance(849);
    expect(phases).toEqual(["summoning"]);
    advance(1);
    expect(phases).toEqual(["summoning", "open"]);
    rerender(<ZibbyOverlay {...props} open={false} />);
    expect(phases.at(-1)).toBe("leaving");
    expect(screen.getByTestId(ZibbyOverlayTestId.Root)).toBeInTheDocument();
    advance(500);
    expect(phases).toEqual(["summoning", "open", "leaving", "closed"]);
    expect(screen.queryByTestId(ZibbyOverlayTestId.Root)).toBeNull();
  });

  it("survives rapid toggling without stuck timers", () => {
    const props = base({ origin: { x: 30, y: 20 } });
    const { rerender } = render(<ZibbyOverlay {...props} open />);
    advance(300);
    rerender(<ZibbyOverlay {...props} open={false} />);
    advance(100);
    rerender(<ZibbyOverlay {...props} open />);
    advance(850);
    expect(screen.getByTestId(ZibbyOverlayTestId.Live)).toHaveClass("opacity-100");
    rerender(<ZibbyOverlay {...props} open={false} />);
    advance(500);
    expect(screen.queryByTestId(ZibbyOverlayTestId.Root)).toBeNull();
  });

  it("exposes dialog semantics and flight vars from origin to the header orb slot", () => {
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(DOMRect.fromRect({ x: 280, y: 15, width: 30, height: 30 }));
    try {
      render(<ZibbyOverlay {...base({ origin: { x: 100, y: 50 } })} />);
      const root = screen.getByTestId(ZibbyOverlayTestId.Root);
      expect(root).toHaveRole("dialog");
      expect(root).toHaveAccessibleName("Zibby");
      expect(root).toHaveAttribute("aria-modal", "true");
      expect(root.style.getPropertyValue("--zo-dx")).toBe(`${100 - 295}px`);
      expect(root.style.getPropertyValue("--zo-dy")).toBe(`${50 - 30}px`);
      expect(root.style.getPropertyValue("--zo-cy")).toBe("");
      expect(screen.getByTestId(ZibbyOverlayTestId.Flyer)).toBeInTheDocument();
    } finally {
      rect.mockRestore();
    }
  });

  it("Esc closes the overlay even with the history open; ignores handled Esc", () => {
    const onOpenChange = vi.fn();
    const props = base({
      onOpenChange,
      history: <div>h</div>,
      historyOpen: true,
    });
    render(<ZibbyOverlay {...props} />);
    advance(850);
    const handled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    handled.preventDefault();
    document.dispatchEvent(handled);
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("history aside is hidden + inert when closed", () => {
    const { rerender } = render(
      <ZibbyOverlay {...base({ history: <button>x</button>, historyLabel: "Historie" })} />,
    );
    const aside = screen.getByTestId(ZibbyOverlayTestId.History);
    expect(aside).toHaveRole("complementary");
    expect(aside).toHaveAttribute("aria-hidden", "true");
    expect(aside).toHaveAttribute("inert");
    expect(aside).toHaveAttribute("aria-label", "Historie");
    rerender(<ZibbyOverlay {...base({ history: <button>x</button>, historyOpen: true })} />);
    expect(screen.getByTestId(ZibbyOverlayTestId.History)).toHaveAttribute("aria-hidden", "false");
    expect(screen.getByTestId(ZibbyOverlayTestId.History)).not.toHaveAttribute("inert");
  });

  describe("resizable history", () => {
    const grid = () => screen.getByTestId(ZibbyOverlayTestId.Grid);
    const withHistory = (over: Partial<ZibbyOverlayProps>) =>
      base({ history: <button>x</button>, historyOpen: true, ...over });

    it("renders a separator with bounds and the width in the grid", () => {
      render(
        <ZibbyOverlay {...withHistory({ historyWidth: 320, onHistoryWidthChange: () => {} })} />,
      );
      const sep = screen.getByTestId(SplitterTestId.Root);
      expect(sep).toHaveAttribute("aria-valuenow", "320");
      expect(sep).toHaveAttribute("aria-valuemin", "200");
      expect(sep).toHaveAttribute("aria-valuemax", "480");
      expect(grid().style.gridTemplateColumns).toContain("320px");
    });

    it("ArrowRight grows the history by one step", () => {
      const onHistoryWidthChange = vi.fn();
      render(<ZibbyOverlay {...withHistory({ historyWidth: 320, onHistoryWidthChange })} />);
      fireEvent.keyDown(screen.getByTestId(SplitterTestId.Root), { key: "ArrowRight" });
      expect(onHistoryWidthChange).toHaveBeenCalledWith(336);
    });

    it("has no separator when the history is collapsed or the callback is missing", () => {
      const { rerender } = render(
        <ZibbyOverlay {...withHistory({ historyOpen: false, onHistoryWidthChange: () => {} })} />,
      );
      expect(screen.queryByTestId(SplitterTestId.Root)).toBeNull();
      rerender(<ZibbyOverlay {...withHistory({})} />);
      expect(screen.queryByTestId(SplitterTestId.Root)).toBeNull();
      expect(grid().style.gridTemplateColumns).toContain("248px");
    });
  });

  it("reacts to drags only when they carry files", () => {
    const onFilesDrop = vi.fn();
    const onDragActiveChange = vi.fn();
    render(<ZibbyOverlay {...base({ onFilesDrop, onDragActiveChange })} />);
    const root = screen.getByTestId(ZibbyOverlayTestId.Root);
    fireEvent.dragEnter(root, { dataTransfer: { types: ["text/plain"], files: [] } });
    fireEvent.drop(root, { dataTransfer: { types: ["text/plain"], files: [] } });
    expect(onDragActiveChange).not.toHaveBeenCalled();
    expect(onFilesDrop).not.toHaveBeenCalled();
    const file = new File(["a"], "a.txt");
    fireEvent.dragEnter(root, { dataTransfer: { types: ["Files"], files: [file] } });
    expect(onDragActiveChange).toHaveBeenCalledWith(true);
    fireEvent.drop(root, { dataTransfer: { types: ["Files"], files: [file] } });
    expect(onFilesDrop).toHaveBeenCalledWith([file]);
    expect(onDragActiveChange).toHaveBeenLastCalledWith(false);
  });

  it("accepts a custom drag type next to files and hands its payload to onDataDrop", () => {
    const onFilesDrop = vi.fn();
    const onDataDrop = vi.fn();
    const onDragActiveChange = vi.fn();
    const MIME = "application/x-test";
    render(
      <ZibbyOverlay
        {...base({ dropDataType: MIME, onDataDrop, onFilesDrop, onDragActiveChange })}
      />,
    );
    const root = screen.getByTestId(ZibbyOverlayTestId.Root);
    const getData = (type: string) => (type === MIME ? "payload" : "");
    fireEvent.dragEnter(root, { dataTransfer: { types: [MIME], files: [], getData } });
    expect(onDragActiveChange).toHaveBeenCalledWith(true);
    fireEvent.drop(root, { dataTransfer: { types: [MIME], files: [], getData } });
    expect(onDataDrop).toHaveBeenCalledWith("payload");
    expect(onFilesDrop).not.toHaveBeenCalled();
    expect(onDragActiveChange).toHaveBeenLastCalledWith(false);
  });

  it("ignores the custom drag type when no dropDataType is set", () => {
    const onDragActiveChange = vi.fn();
    render(<ZibbyOverlay {...base({ onDragActiveChange })} />);
    fireEvent.dragEnter(screen.getByTestId(ZibbyOverlayTestId.Root), {
      dataTransfer: { types: ["application/x-test"], files: [] },
    });
    expect(onDragActiveChange).not.toHaveBeenCalled();
  });

  it("renders the drop zone only when active", () => {
    const { rerender } = render(
      <ZibbyOverlay {...base({ dropTitle: "Drop", dropHint: "files" })} />,
    );
    expect(screen.queryByTestId(ZibbyOverlayTestId.Drop)).toBeNull();
    rerender(
      <ZibbyOverlay {...base({ dropActive: true, dropTitle: "Drop", dropHint: "files" })} />,
    );
    expect(screen.getByTestId(ZibbyOverlayTestId.Drop)).toHaveTextContent("Drop");
  });

  it("renders every slot into its part", () => {
    render(
      <ZibbyOverlay
        {...base({
          headerActions: "ha",
          presence: "st",
          live: "lv",
          hint: "hn",
          suggestions: "sg",
          attachments: "at",
          footer: "ft",
          toast: "ts",
        })}
      />,
    );
    const pairs: [ZibbyOverlayTestId, string][] = [
      [ZibbyOverlayTestId.Header, "ha"],
      [ZibbyOverlayTestId.Presence, "st"],
      [ZibbyOverlayTestId.Live, "lv"],
      [ZibbyOverlayTestId.Hint, "hn"],
      [ZibbyOverlayTestId.Suggestions, "sg"],
      [ZibbyOverlayTestId.Attachments, "at"],
      [ZibbyOverlayTestId.Footer, "ft"],
      [ZibbyOverlayTestId.Toast, "ts"],
      [ZibbyOverlayTestId.Thread, "thread"],
      [ZibbyOverlayTestId.HeaderOrb, "orb"],
    ];
    for (const [id, text] of pairs) expect(screen.getByTestId(id)).toHaveTextContent(text);
    expect(screen.getByTestId(ZibbyOverlayTestId.Presence)).toHaveAttribute("aria-live", "polite");
    expect(screen.getByTestId(ZibbyOverlayTestId.Live)).toHaveAttribute("aria-live", "polite");
    expect(screen.getByTestId(ZibbyOverlayTestId.Composer)).toContainElement(
      screen.getByLabelText("Message"),
    );
  });

  it("scrolls the thread to the bottom when scrollKey changes", () => {
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 480,
    });
    try {
      const { rerender } = render(<ZibbyOverlay {...base({ scrollKey: 1 })} />);
      const thread = screen.getByTestId(ZibbyOverlayTestId.Thread);
      thread.scrollTop = 0;
      rerender(<ZibbyOverlay {...base({ scrollKey: 2 })} />);
      expect(thread.scrollTop).toBe(480);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    }
  });

  it("moves focus in (composer by default, marked element first) and restores it", () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const props = base();
    const { rerender } = render(<ZibbyOverlay {...props} />);
    expect(screen.getByLabelText("Message")).toHaveFocus();
    rerender(<ZibbyOverlay {...props} open={false} />);
    expect(opener).toHaveFocus();
    advance(500);
    opener.remove();

    const marked = base({
      headerActions: <button {...{ [ZIBBY_OVERLAY_AUTOFOCUS_ATTR]: "" }}>go</button>,
    });
    render(<ZibbyOverlay {...marked} />);
    expect(screen.getByRole("button", { name: "go" })).toHaveFocus();
  });

  it("traps Tab inside the dialog and locks body scroll", () => {
    const { unmount } = render(
      <ZibbyOverlay {...base({ headerActions: <button>first</button> })} />,
    );
    expect(document.body.style.overflow).toBe("hidden");
    const first = screen.getByRole("button", { name: "first" });
    const input = screen.getByLabelText("Message");
    input.focus();
    fireEvent.keyDown(input, { key: "Tab" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(input).toHaveFocus();
    unmount();
    expect(document.body.style.overflow).not.toBe("hidden");
  });

  it("skips the flight under reduced motion", () => {
    setMatchMedia(true);
    const phases: ZibbyOverlayPhase[] = [];
    const props = base({ onPhaseChange: (p) => phases.push(p), origin: { x: 10, y: 10 } });
    const { rerender } = render(<ZibbyOverlay {...props} />);
    expect(phases).toEqual(["open"]);
    expect(screen.getByTestId(ZibbyOverlayTestId.Flyer).innerHTML).not.toContain("animate-zo");
    rerender(<ZibbyOverlay {...props} open={false} />);
    advance(150);
    expect(screen.queryByTestId(ZibbyOverlayTestId.Root)).toBeNull();
  });

  it("compact is a full-screen opaque layer without backdrop or flight", () => {
    render(
      <ZibbyOverlay {...base({ compact: true, origin: { x: 1, y: 1 }, headerActions: "ha" })} />,
    );
    expect(screen.getByTestId(ZibbyOverlayTestId.Root)).toHaveClass("bg-background");
    expect(screen.queryByTestId(ZibbyOverlayTestId.Backdrop)).toBeNull();
    expect(screen.getByTestId(ZibbyOverlayTestId.Header)).toHaveTextContent("ha");
    expect(screen.getByTestId(ZibbyOverlayTestId.Flyer).innerHTML).not.toContain("animate-zo-fx");
  });

  describe("side panel", () => {
    const sideProps = (over: Partial<ZibbyOverlayProps> = {}) =>
      base({ side: <iframe title="canvas" />, ...over });

    const grid = () => screen.getByTestId(ZibbyOverlayTestId.Grid).style;

    it("without side there is no panel, the chat column takes the width", () => {
      render(<ZibbyOverlay {...base()} />);
      advance(450);
      expect(screen.queryByTestId(ZibbyOverlayTestId.Side)).toBeNull();
      expect(screen.queryByTestId(ZibbyOverlayTestId.Divider)).toBeNull();
      expect(grid().gridTemplateColumns).toBe("minmax(0,1fr)");
    });

    it("grid columns: history 248 / strip 56, chat, session 336 or divider + side in its place", () => {
      const props = base({ history: "h", historyCollapsed: "s", session: "r" });
      const { rerender } = render(<ZibbyOverlay {...props} historyOpen />);
      expect(grid().gridTemplateColumns).toBe("248px minmax(0,1fr) 336px");
      rerender(<ZibbyOverlay {...props} historyOpen={false} />);
      expect(grid().gridTemplateColumns).toBe("56px minmax(0,1fr) 336px");
      // The history stays expanded with a detail open; the detail replaces the session column.
      rerender(<ZibbyOverlay {...props} historyOpen side={<b>p</b>} sideRatio={5 / 9} />);
      expect(grid().gridTemplateColumns).toBe("248px minmax(0,1fr) 10px minmax(0,1.250fr)");
      rerender(<ZibbyOverlay {...props} historyOpen side={<b>p</b>} sideMode="full" />);
      expect(grid().gridTemplateColumns).toBe("248px minmax(0,1fr)");
      rerender(<ZibbyOverlay {...props} historyOpen session={undefined} />);
      expect(grid().gridTemplateColumns).toBe("248px minmax(0,1fr)");
    });

    it("the default ratio makes a ~580 px detail at 1440 px with the history open", () => {
      // chat 1fr : side r/(1-r) fr over 1440 − 248 − 10.
      const area = 1440 - 248 - 10;
      expect(Math.round(area * SIDE_RATIO_DEFAULT)).toBeGreaterThanOrEqual(575);
      expect(Math.round(area * SIDE_RATIO_DEFAULT)).toBeLessThanOrEqual(585);
    });

    it("renders the panel and a separator beside the chat column", () => {
      render(<ZibbyOverlay {...sideProps({ sideRatio: 0.9 })} />);
      advance(450);
      expect(screen.getByTestId(ZibbyOverlayTestId.Side)).toBeInTheDocument();
      const divider = screen.getByTestId(ZibbyOverlayTestId.Divider);
      expect(divider).toHaveRole("separator");
      expect(divider).toHaveAttribute("aria-valuenow", "65");
    });

    it("arrow keys move the divider within the clamp", () => {
      const onSideRatioChange = vi.fn();
      render(<ZibbyOverlay {...sideProps({ onSideRatioChange, sideRatio: 0.64 })} />);
      advance(450);
      const divider = screen.getByTestId(ZibbyOverlayTestId.Divider);
      fireEvent.keyDown(divider, { key: "ArrowLeft" });
      expect(onSideRatioChange).toHaveBeenLastCalledWith(0.65);
      fireEvent.keyDown(divider, { key: "ArrowRight" });
      expect(onSideRatioChange).toHaveBeenLastCalledWith(0.63);
    });

    it("shows a shield over the panel while dragging", () => {
      render(<ZibbyOverlay {...sideProps()} />);
      advance(450);
      const divider = screen.getByTestId(ZibbyOverlayTestId.Divider);
      divider.setPointerCapture = vi.fn();
      divider.hasPointerCapture = () => true;
      divider.releasePointerCapture = vi.fn();
      expect(screen.queryByTestId(ZibbyOverlayTestId.Shield)).toBeNull();
      fireEvent.pointerDown(divider, { pointerId: 1 });
      expect(screen.getByTestId(ZibbyOverlayTestId.Shield)).toBeInTheDocument();
      fireEvent.pointerUp(divider, { pointerId: 1 });
      expect(screen.queryByTestId(ZibbyOverlayTestId.Shield)).toBeNull();
    });

    it("full mode makes the column inert and hides the divider", () => {
      render(<ZibbyOverlay {...sideProps({ sideMode: "full" })} />);
      advance(450);
      expect(screen.getByTestId(ZibbyOverlayTestId.Column)).toHaveAttribute("inert");
      expect(screen.queryByTestId(ZibbyOverlayTestId.Divider)).toBeNull();
    });

    it("Esc order: full, side, then the overlay (history is skipped)", () => {
      const onOpenChange = vi.fn();
      const onSideDismiss = vi.fn();
      const props = sideProps({
        onOpenChange,
        onSideDismiss,
        history: "h",
        historyOpen: true,
        sideMode: "full",
      });
      const { rerender } = render(<ZibbyOverlay {...props} />);
      advance(450);
      const esc = () => fireEvent.keyDown(document.body, { key: "Escape" });
      esc();
      expect(onSideDismiss).toHaveBeenLastCalledWith("full");
      rerender(<ZibbyOverlay {...props} sideMode="split" />);
      esc();
      expect(onSideDismiss).toHaveBeenLastCalledWith("split");
      expect(onOpenChange).not.toHaveBeenCalled();
      rerender(<ZibbyOverlay {...props} side={undefined} />);
      esc();
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("Tab trap treats an iframe as focusable (full mode: it is the only stop)", () => {
      render(<ZibbyOverlay {...sideProps({ sideMode: "full" })} />);
      advance(450);
      const frame = screen.getByTitle("canvas");
      frame.focus();
      expect(fireEvent.keyDown(frame, { key: "Tab" })).toBe(false);
      expect(document.activeElement).toBe(frame);
    });

    it("Tab from the side panel (last stop) wraps to the header close button", () => {
      render(<ZibbyOverlay {...sideProps()} />);
      advance(450);
      const frame = screen.getByTitle("canvas");
      frame.focus();
      fireEvent.keyDown(frame, { key: "Tab" });
      expect(document.activeElement).toBe(screen.getByTestId(ZibbyOverlayTestId.Close));
    });

    it("shows the session column until a side panel opens in its place, never in compact", () => {
      const props = sideProps({ side: undefined, session: <i>session</i> });
      const { rerender } = render(<ZibbyOverlay {...props} />);
      advance(450);
      expect(screen.getByTestId(ZibbyOverlayTestId.Session)).toHaveTextContent("session");
      rerender(<ZibbyOverlay {...props} side={<b>panel</b>} sideHeader={<i>crumbs</i>} />);
      expect(screen.queryByTestId(ZibbyOverlayTestId.Session)).toBeNull();
      expect(screen.getByTestId(ZibbyOverlayTestId.SideHeader)).toHaveTextContent("crumbs");
      rerender(<ZibbyOverlay {...props} compact />);
      expect(screen.queryByTestId(ZibbyOverlayTestId.Session)).toBeNull();
    });

    it("compact ignores side and shows the pinned slot", () => {
      render(<ZibbyOverlay {...sideProps({ compact: true, pinned: <i>pin</i> })} />);
      advance(450);
      expect(screen.queryByTestId(ZibbyOverlayTestId.Side)).toBeNull();
      expect(screen.getByTestId(ZibbyOverlayTestId.Pinned)).toHaveTextContent("pin");
    });
  });

  describe("v2 frame", () => {
    it("renders the orb once, at 30 px in the header", () => {
      const orb = vi.fn((size: number) => <div data-size={size} data-testid={ORB_PROBE} />);
      render(<ZibbyOverlay {...base({ orb })} />);
      expect(orbSizes()).toEqual(["30"]);
      expect(screen.getByTestId(ZibbyOverlayTestId.HeaderOrb)).toContainElement(
        screen.getByTestId(ORB_PROBE),
      );
      expect(orb).not.toHaveBeenCalledWith(140);
    });

    it("voiceDock replaces the composer and takes the only orb (56 px)", () => {
      render(<ZibbyOverlay {...base({ voiceDock: <span>listening</span> })} />);
      expect(screen.getByTestId(ZibbyOverlayTestId.VoiceDock)).toHaveTextContent("listening");
      expect(screen.queryByTestId(ZibbyOverlayTestId.Composer)).not.toBeVisible();
      expect(orbSizes()).toEqual(["56"]);
      expect(screen.getByTestId(ZibbyOverlayTestId.VoiceDock)).toContainElement(
        screen.getByTestId(ORB_PROBE),
      );
      expect(screen.getByTestId(ZibbyOverlayTestId.HeaderOrb)).toHaveAttribute(
        "data-placeholder",
        "true",
      );
      expect(screen.getByTestId(ZibbyOverlayTestId.Thread)).toHaveClass("opacity-70");
    });

    it("holding talk with a side panel open swaps composer <-> voice dock, one orb at a time", () => {
      const props = base({ side: <b>panel</b> });
      const { rerender } = render(<ZibbyOverlay {...props} voiceDock={<span>vd</span>} />);
      expect(screen.getByTestId(ZibbyOverlayTestId.VoiceDock)).toBeInTheDocument();
      expect(screen.getByTestId(ZibbyOverlayTestId.Composer)).not.toBeVisible();
      expect(orbSizes()).toEqual(["56"]);
      rerender(<ZibbyOverlay {...props} />);
      expect(screen.queryByTestId(ZibbyOverlayTestId.VoiceDock)).toBeNull();
      expect(screen.getByTestId(ZibbyOverlayTestId.Composer)).toBeVisible();
      expect(orbSizes()).toEqual(["30"]);
    });

    it("focus leaves the hidden composer while listening and comes back after", () => {
      const props = base();
      const { rerender } = render(<ZibbyOverlay {...props} />);
      const input = screen.getByLabelText("Message");
      expect(input).toHaveFocus();
      rerender(<ZibbyOverlay {...props} voiceDock={<span>vd</span>} />);
      expect(screen.getByTestId(ZibbyOverlayTestId.Root)).toHaveFocus();
      rerender(<ZibbyOverlay {...props} />);
      expect(input).toHaveFocus();
    });

    it("the orb flies into whichever slot holds it, outside any faded region", () => {
      const { rerender } = render(
        <ZibbyOverlay {...base({ empty: true, origin: { x: 5, y: 5 } })} />,
      );
      const inFaded = (el: HTMLElement) => el.closest(".opacity-0") != null;
      let flyer = screen.getByTestId(ZibbyOverlayTestId.Flyer);
      expect(screen.getByTestId(ZibbyOverlayTestId.EmptyOrb)).toContainElement(flyer);
      expect(flyer.innerHTML).toContain("animate-zo-fx");
      expect(inFaded(flyer)).toBe(false);
      expect(screen.getByTestId(ZibbyOverlayTestId.Thread)).not.toHaveClass("overflow-y-auto");
      rerender(<ZibbyOverlay {...base({ voiceDock: "vd", origin: { x: 5, y: 5 } })} />);
      flyer = screen.getByTestId(ZibbyOverlayTestId.Flyer);
      expect(screen.getByTestId(ZibbyOverlayTestId.VoiceDock)).toContainElement(flyer);
      expect(inFaded(flyer)).toBe(false);
      expect(screen.getByTestId(ZibbyOverlayTestId.Live)).toHaveClass("opacity-0");
    });

    it("empty shows the 120 px orb in the thread area and leaves the header slot empty", () => {
      render(<ZibbyOverlay {...base({ empty: true, suggestions: "sg" })} />);
      expect(orbSizes()).toEqual(["120"]);
      expect(screen.getByTestId(ZibbyOverlayTestId.EmptyOrb)).toContainElement(
        screen.getByTestId(ORB_PROBE),
      );
      expect(screen.getByTestId(ZibbyOverlayTestId.HeaderOrb)).toBeEmptyDOMElement();
      expect(screen.getByTestId(ZibbyOverlayTestId.Thread)).toContainElement(
        screen.getByTestId(ZibbyOverlayTestId.Suggestions),
      );
    });

    it("tone=blocked marks the header as needing the operator", () => {
      const { rerender } = render(<ZibbyOverlay {...base({ tone: "working" })} />);
      expect(screen.getByTestId(ZibbyOverlayTestId.Header)).toHaveAttribute("data-needs", "false");
      rerender(<ZibbyOverlay {...base({ tone: "blocked" })} />);
      expect(screen.getByTestId(ZibbyOverlayTestId.Header)).toHaveAttribute("data-needs", "true");
    });

    it("renders the collapsed history strip when the history is closed", () => {
      const props = base({ history: "h", historyCollapsed: <i>strip</i> });
      const { rerender } = render(<ZibbyOverlay {...props} historyOpen={false} />);
      expect(screen.getByTestId(ZibbyOverlayTestId.HistoryStrip)).toHaveTextContent("strip");
      rerender(<ZibbyOverlay {...props} historyOpen />);
      expect(screen.queryByTestId(ZibbyOverlayTestId.HistoryStrip)).toBeNull();
      expect(screen.getByTestId(ZibbyOverlayTestId.History)).toHaveAttribute(
        "aria-hidden",
        "false",
      );
    });

    it("an open side panel keeps the history expanded", () => {
      render(
        <ZibbyOverlay
          {...base({ history: "h", historyCollapsed: <i>strip</i>, historyOpen: true })}
          side={<b>panel</b>}
        />,
      );
      expect(screen.queryByTestId(ZibbyOverlayTestId.HistoryStrip)).toBeNull();
      expect(screen.getByTestId(ZibbyOverlayTestId.History)).toHaveAttribute(
        "aria-hidden",
        "false",
      );
    });

    it("compact: no strip, 26 px header orb", () => {
      render(
        <ZibbyOverlay {...base({ compact: true, history: "h", historyCollapsed: <i>strip</i> })} />,
      );
      expect(screen.queryByTestId(ZibbyOverlayTestId.HistoryStrip)).toBeNull();
      expect(orbSizes()).toEqual(["26"]);
    });

    it("presence and header actions sit in the header; a long title keeps the close button", () => {
      const onOpenChange = vi.fn();
      render(
        <ZibbyOverlay
          {...base({
            onOpenChange,
            presence: "A very long conversation title ".repeat(20),
            headerActions: <button>new</button>,
          })}
        />,
      );
      advance(850);
      const presence = screen.getByTestId(ZibbyOverlayTestId.Presence);
      expect(presence).toHaveClass("min-w-0");
      expect(presence).toHaveAttribute("aria-live", "polite");
      const header = screen.getByTestId(ZibbyOverlayTestId.Header);
      expect(header).toContainElement(screen.getByRole("button", { name: "new" }));
      const close = screen.getByTestId(ZibbyOverlayTestId.Close);
      expect(close).toHaveAccessibleName("Close");
      fireEvent.click(close);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("with an origin the orb flies into the header slot", () => {
      render(<ZibbyOverlay {...base({ origin: { x: 100, y: 50 } })} />);
      expect(screen.getByTestId(ZibbyOverlayTestId.HeaderOrb)).toContainElement(
        screen.getByTestId(ZibbyOverlayTestId.Flyer),
      );
      expect(screen.getByTestId(ZibbyOverlayTestId.Flyer).innerHTML).toContain("animate-zo-fx");
    });
  });

  describe("visual parity with the mock", () => {
    it("desktop layer is opaque: the backdrop paints the bg token, no see-through blur", () => {
      render(<ZibbyOverlay {...base()} />);
      const bd = screen.getByTestId(ZibbyOverlayTestId.Backdrop);
      expect(bd.className).toContain("var(--color-bg)");
      expect(bd.className).not.toContain("backdrop-blur");
    });

    it("the divider cell paints the bg token behind its hairline", () => {
      render(<ZibbyOverlay {...base({ side: <b>p</b> })} />);
      expect(screen.getByTestId(ZibbyOverlayTestId.Divider)).toHaveClass("bg-background");
    });

    it("the toast sits above the hint and suggestions rows, not just the dock", () => {
      render(<ZibbyOverlay {...base({ hint: "hn", suggestions: "sg", toast: "ts" })} />);
      const toast = screen.getByTestId(ZibbyOverlayTestId.Toast);
      expect(screen.getByTestId(ZibbyOverlayTestId.Dock)).not.toContainElement(toast);
      const anchor = toast.parentElement;
      expect(anchor).toContainElement(screen.getByTestId(ZibbyOverlayTestId.Hint));
      expect(anchor).toContainElement(screen.getByTestId(ZibbyOverlayTestId.Suggestions));
      expect(anchor).toContainElement(screen.getByTestId(ZibbyOverlayTestId.Dock));
    });

    it("compact: the toast anchors above the bottom bar that holds the suggestions", () => {
      render(<ZibbyOverlay {...base({ compact: true, suggestions: "sg", toast: "ts" })} />);
      expect(screen.getByTestId(ZibbyOverlayTestId.Toast).parentElement).toContainElement(
        screen.getByTestId(ZibbyOverlayTestId.Suggestions),
      );
    });

    it("empty: the unused header orb slot takes no space", () => {
      render(<ZibbyOverlay {...base({ empty: true })} />);
      expect(screen.getByTestId(ZibbyOverlayTestId.HeaderOrb)).toHaveClass("hidden");
    });

    it("default split is the mock's 580 px detail (0.49 → 1fr : 0.961fr)", () => {
      render(<ZibbyOverlay {...base({ side: <b>p</b> })} />);
      expect(screen.getByTestId(ZibbyOverlayTestId.Grid).style.gridTemplateColumns).toBe(
        "minmax(0,1fr) 10px minmax(0,0.961fr)",
      );
    });
  });
});
