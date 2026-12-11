import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Monogram, MonogramTestId, monogramInitials } from "./Monogram";

describe("Monogram", () => {
  it("derives initials", () => {
    expect(monogramInitials("Architekt")).toBe("Ar");
    expect(monogramInitials("Karel Zíbar")).toBe("KZ");
  });
  it("renders the initials on a neutral tile at the given size", () => {
    render(<Monogram name="Tester" size="sm" />);
    const el = screen.getByTestId(MonogramTestId.Root);
    expect(el).toHaveTextContent("Te");
    expect(el).toHaveClass("size-[24px]", "bg-panel-2", "text-ink-2");
  });
});
