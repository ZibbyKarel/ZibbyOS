import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import { ZibbyPanelHeader, ZibbyPanelHeaderTestId } from "./ZibbyPanelHeader";

describe("ZibbyPanelHeader", () => {
  it("renders kind with id, title and meta", () => {
    render(
      <ZibbyPanelHeader
        icon="flow"
        id="delivery_1"
        kind="Workflow"
        meta={<span>DEV</span>}
        onClose={vi.fn()}
        title="Fix XSS"
      />,
    );
    expect(screen.getByTestId(ZibbyPanelHeaderTestId.Kind)).toHaveTextContent("Workflow");
    expect(screen.getByTestId(ZibbyPanelHeaderTestId.Kind)).toHaveTextContent("delivery_1");
    expect(screen.getByTestId(ZibbyPanelHeaderTestId.Title)).toHaveTextContent("Fix XSS");
    expect(screen.getByTestId(ZibbyPanelHeaderTestId.Meta)).toHaveTextContent("DEV");
  });

  it("omits meta when not given", () => {
    render(<ZibbyPanelHeader icon="flow" kind="K" onClose={vi.fn()} title="T" />);
    expect(screen.queryByTestId(ZibbyPanelHeaderTestId.Meta)).toBeNull();
  });

  it("shows the full toggle only with a handler and mirrors aria-pressed", () => {
    const onToggleFull = vi.fn();
    const { rerender } = render(
      <ZibbyPanelHeader icon="flow" kind="K" onClose={vi.fn()} title="T" />,
    );
    expect(screen.queryByTestId(ZibbyPanelHeaderTestId.Full)).toBeNull();
    rerender(
      <ZibbyPanelHeader
        full
        icon="flow"
        kind="K"
        onClose={vi.fn()}
        onToggleFull={onToggleFull}
        title="T"
      />,
    );
    const full = screen.getByTestId(ZibbyPanelHeaderTestId.Full);
    expect(full).toHaveAttribute("aria-pressed", "true");
    expect(full).toHaveAccessibleName("Full screen");
    fireEvent.click(full);
    expect(onToggleFull).toHaveBeenCalled();
  });

  it("close calls onClose; labels are overridable", () => {
    const onClose = vi.fn();
    render(
      <ZibbyPanelHeader
        closeLabel="Zavřít"
        fullLabel="Celá"
        icon="flow"
        kind="K"
        onClose={onClose}
        onToggleFull={vi.fn()}
        title="T"
      />,
    );
    const close = screen.getByTestId(ZibbyPanelHeaderTestId.Close);
    expect(close).toHaveAccessibleName("Zavřít");
    expect(screen.getByTestId(ZibbyPanelHeaderTestId.Full)).toHaveAccessibleName("Celá");
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalled();
  });
});
