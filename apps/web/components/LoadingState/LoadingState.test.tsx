import { render, screen } from "@testing-library/react";
import { WidgetSkeletonTestId } from "@zibby/design-system";
import { describe, expect, it } from "vitest";
import { LoadingState, LoadingStateTestId } from "./LoadingState";

describe("LoadingState (44)", () => {
  it("renders a busy skeleton named by the loading label", () => {
    render(<LoadingState label="Načítání…" />);
    expect(screen.getByTestId(LoadingStateTestId.Root)).toBeInTheDocument();
    const status = screen.getByTestId(WidgetSkeletonTestId.Root);
    expect(status).toHaveRole("status");
    expect(status).toHaveAccessibleName("Načítání…");
  });

  it("inline size shows the label as text in a status row", () => {
    render(<LoadingState label="Načítání…" size="inline" />);
    const root = screen.getByTestId(LoadingStateTestId.Root);
    expect(root).toHaveRole("status");
    expect(root).toHaveTextContent("Načítání…");
  });
});
