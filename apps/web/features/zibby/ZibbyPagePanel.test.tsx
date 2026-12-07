import { ZibbyPanelHeaderTestId } from "@zibby/design-system";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders as render, screen } from "../../test/render";
import { ZibbyPagePanel, ZibbyPagePanelTestId } from "./ZibbyPagePanel";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const props = () => ({
  page: { path: "/knowledge/brain", title: "Mozek" },
  full: false,
  onToggleFull: vi.fn(),
  onClose: vi.fn(),
});

describe("ZibbyPagePanel", () => {
  it("frames the internal page", () => {
    render(<ZibbyPagePanel {...props()} />);
    const frame = screen.getByTestId(ZibbyPagePanelTestId.Frame);
    expect(frame).toHaveAttribute("src", "/knowledge/brain");
    expect(frame).toHaveAttribute("title", "Mozek");
  });

  it("close and expand call their handlers", () => {
    const p = props();
    render(<ZibbyPagePanel {...p} />);
    fireEvent.click(screen.getByTestId(ZibbyPanelHeaderTestId.Close));
    fireEvent.click(screen.getByTestId(ZibbyPanelHeaderTestId.Full));
    expect(p.onClose).toHaveBeenCalled();
    expect(p.onToggleFull).toHaveBeenCalled();
  });

  it("open in app navigates to the frame's current page and closes the panel", () => {
    const p = props();
    render(<ZibbyPagePanel {...p} />);
    fireEvent.click(screen.getByTestId(ZibbyPagePanelTestId.OpenInApp));
    // jsdom's iframe sits on about:blank — the fallback is the opened path.
    expect(push).toHaveBeenCalledWith("/knowledge/brain");
    expect(p.onClose).toHaveBeenCalled();
  });
});
