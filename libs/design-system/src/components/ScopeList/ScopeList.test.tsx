import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import { ScopeList, ScopeListTestId } from "./ScopeList";

const items = [
  { id: "root", label: "Everywhere", type: "base", depth: 0, count: 4, countAriaLabel: "4 own" },
  { id: "corp", label: "ZibbyCorp", type: "company", depth: 1 },
  { id: "fe", label: "Frontend", type: "team", depth: 2, count: 1 },
];

describe("ScopeList", () => {
  it("marks the selected item current and indents by depth", () => {
    render(<ScopeList ariaLabel="Scopes" items={items} onSelect={() => {}} selectedId="fe" />);
    expect(screen.getByTestId(`${ScopeListTestId.Item}-fe`)).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(screen.getByTestId(`${ScopeListTestId.Item}-root`)).not.toHaveAttribute("aria-current");
    expect(screen.getByTestId(`${ScopeListTestId.Item}-fe`)).toHaveStyle({ paddingLeft: "42px" });
    expect(screen.getByTestId(`${ScopeListTestId.Item}-root`)).toHaveTextContent("4");
  });

  it("selects an item on click", () => {
    const onSelect = vi.fn();
    render(<ScopeList ariaLabel="Scopes" items={items} onSelect={onSelect} />);
    fireEvent.click(screen.getByTestId(`${ScopeListTestId.Item}-corp`));
    expect(onSelect).toHaveBeenCalledWith("corp");
  });
});
