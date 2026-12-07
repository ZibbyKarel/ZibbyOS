import { ZibbyPanelHeaderTestId } from "@zibby/design-system";
import { fireEvent, renderWithProviders as render, screen } from "../../test/render";
import { describe, expect, it, vi } from "vitest";
import { ZibbyBrowserPanel, ZibbyBrowserPanelTestId } from "./ZibbyBrowserPanel";

const props = { full: false, onToggleFull: vi.fn(), onClose: vi.fn() };

describe("ZibbyBrowserPanel", () => {
  it("shows the live frame with the tab's address and title", () => {
    render(
      <ZibbyBrowserPanel
        {...props}
        state={{
          status: "live",
          url: "https://a.test/",
          title: "A page",
          frame: "data:image/jpeg;base64,AAAA",
        }}
      />,
    );
    expect(screen.getByTestId(ZibbyBrowserPanelTestId.Frame)).toHaveAttribute(
      "src",
      "data:image/jpeg;base64,AAAA",
    );
    expect(screen.getByTestId(ZibbyBrowserPanelTestId.Address)).toHaveTextContent(
      "https://a.test/",
    );
    expect(screen.getByTestId(ZibbyPanelHeaderTestId.Title)).toHaveTextContent("A page");
  });

  it("says it is waiting, then offline, while there is no frame", () => {
    const { rerender } = render(
      <ZibbyBrowserPanel
        {...props}
        state={{ status: "connecting", url: "", title: "", frame: null }}
      />,
    );
    expect(screen.getByTestId(ZibbyBrowserPanelTestId.Empty)).toHaveTextContent("Čekám");
    rerender(
      <ZibbyBrowserPanel
        {...props}
        state={{ status: "offline", url: "", title: "", frame: null }}
      />,
    );
    expect(screen.getByTestId(ZibbyBrowserPanelTestId.Empty)).toHaveTextContent("zavřený");
  });

  it("closes and toggles full", () => {
    render(
      <ZibbyBrowserPanel {...props} state={{ status: "live", url: "", title: "", frame: null }} />,
    );
    fireEvent.click(screen.getByTestId(ZibbyPanelHeaderTestId.Close));
    fireEvent.click(screen.getByTestId(ZibbyPanelHeaderTestId.Full));
    expect(props.onClose).toHaveBeenCalled();
    expect(props.onToggleFull).toHaveBeenCalled();
  });
});
