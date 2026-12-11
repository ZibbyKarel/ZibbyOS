import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IconTileTestId } from "../IconTile/IconTile";
import { StatusDotTestId } from "../StatusDot/StatusDot";
import { AgentBadge, AgentBadgeTestId } from "./AgentBadge";

describe("AgentBadge", () => {
  it("renders a neutral tile, no state dot and no label by default", () => {
    render(<AgentBadge glyph="code" />);
    expect(screen.getByTestId(IconTileTestId.Root).className).toContain("bg-panel-2");
    expect(screen.queryByTestId(AgentBadgeTestId.State)).toBeNull();
    expect(screen.queryByTestId(AgentBadgeTestId.Label)).toBeNull();
  });

  it("shows the state as a dot and the label when given", () => {
    render(<AgentBadge label="Architect" state="working" />);
    expect(screen.getByTestId(AgentBadgeTestId.State)).toHaveAttribute("data-state", "working");
    expect(screen.getByTestId(AgentBadgeTestId.Label)).toHaveTextContent("Architect");
  });

  it("normalizes a legacy state and only animates the dot with pulse", () => {
    const { rerender } = render(<AgentBadge state="run" />);
    expect(screen.getByTestId(AgentBadgeTestId.State)).toHaveAttribute("data-state", "working");
    expect(screen.getByTestId(StatusDotTestId.Dot).className).not.toContain("animate-zb-live");
    rerender(<AgentBadge pulse state="run" />);
    expect(screen.getByTestId(StatusDotTestId.Dot).className).toContain("animate-zb-live");
  });
});
