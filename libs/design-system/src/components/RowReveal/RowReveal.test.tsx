import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RowRevealActions, RowRevealGroup, RowRevealTestId } from "./RowReveal";

describe("RowReveal", () => {
  it("hides the actions until the named row group is hovered or focused, and on touch shows them", () => {
    render(
      <RowRevealGroup>
        <RowRevealActions>
          <button type="button">Approve</button>
        </RowRevealActions>
      </RowRevealGroup>,
    );
    expect(screen.getByTestId(RowRevealTestId.Group)).toHaveClass("group/row");
    const actions = screen.getByTestId(RowRevealTestId.Actions);
    expect(actions).toHaveClass(
      "opacity-0",
      "group-hover/row:opacity-100",
      "group-focus-within/row:opacity-100",
      "[@media(hover:none)]:opacity-100",
    );
    // Opacity only: the button stays reachable by keyboard.
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
  });

  it("keeps the actions visible when `always` is set", () => {
    render(
      <RowRevealActions always>
        <button type="button">Approve</button>
      </RowRevealActions>,
    );
    const actions = screen.getByTestId(RowRevealTestId.Actions);
    expect(actions).not.toHaveClass("opacity-0");
    expect(actions).toHaveAttribute("data-revealed", "true");
  });
});
