import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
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
    expect(items[0]).toHaveTextContent("Plan");
    expect(items[0]).toHaveTextContent("Canvas");
    expect(items[0]).not.toHaveAttribute("aria-current");
    expect(items[1]).toHaveAttribute("aria-current", "true");
    await user.click(items[1]!);
    expect(b).toHaveBeenCalledOnce();
    expect(a).not.toHaveBeenCalled();
  });
});
