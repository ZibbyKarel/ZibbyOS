import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import { StatusDotTestId } from "../StatusDot/StatusDot";
import { ZibbyArtifactRail, ZibbyArtifactRailTestId } from "./ZibbyArtifactRail";

describe("ZibbyArtifactRail", () => {
  it("lists the items in order, marks the active one and calls onSelect", async () => {
    const user = userEvent.setup();
    const a = vi.fn();
    const b = vi.fn();
    render(
      <ZibbyArtifactRail
        items={[
          { id: "a", label: "Plan", caption: "Canvas", icon: "layout", onSelect: a },
          { id: "b", label: "notes.md", icon: "file", onSelect: b, active: true },
        ]}
        label="Artefakty"
      />,
    );
    expect(screen.getByTestId(ZibbyArtifactRailTestId.Root)).toHaveAccessibleName("Artefakty");
    const items = screen.getAllByTestId(ZibbyArtifactRailTestId.Item);
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveAccessibleName("Plan");
    expect(items[0]).not.toHaveAttribute("aria-current");
    expect(items[1]).toHaveAttribute("aria-current", "true");
    await user.click(items[1]!);
    expect(b).toHaveBeenCalledOnce();
    expect(a).not.toHaveBeenCalled();
  });

  it("puts label and caption in the tooltip", () => {
    render(
      <ZibbyArtifactRail
        items={[{ id: "a", label: "Plan", caption: "Canvas", icon: "layout", onSelect: vi.fn() }]}
        label="Artefakty"
      />,
    );
    const tip = screen.getByTestId(ZibbyArtifactRailTestId.Tooltip);
    expect(tip).toHaveTextContent("Plan");
    expect(tip).toHaveTextContent("Canvas");
  });

  it("shows a badge only for a positive count", () => {
    render(
      <ZibbyArtifactRail
        items={[
          { id: "a", label: "A", icon: "file", onSelect: vi.fn(), badge: 2 },
          { id: "b", label: "B", icon: "file", onSelect: vi.fn(), badge: 0 },
        ]}
        label="Artefakty"
      />,
    );
    const badges = screen.getAllByTestId(ZibbyArtifactRailTestId.Badge);
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveTextContent("2");
  });

  it("renders the live dot only when a tone is set", () => {
    render(
      <ZibbyArtifactRail
        items={[
          { id: "a", label: "A", icon: "file", onSelect: vi.fn(), tone: "working" },
          { id: "b", label: "B", icon: "file", onSelect: vi.fn() },
        ]}
        label="Artefakty"
      />,
    );
    const dots = screen.getAllByTestId(ZibbyArtifactRailTestId.LiveDot);
    expect(dots).toHaveLength(1);
    expect(within(dots[0]!).getByTestId(StatusDotTestId.Root)).toBeInTheDocument();
  });

  it("still renders the root with no items", () => {
    render(<ZibbyArtifactRail items={[]} label="Artefakty" />);
    expect(screen.getByTestId(ZibbyArtifactRailTestId.Root)).toBeInTheDocument();
  });
});
