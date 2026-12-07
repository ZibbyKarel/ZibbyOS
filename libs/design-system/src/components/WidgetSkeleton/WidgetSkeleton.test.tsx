import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WidgetSkeleton, type WidgetSkeletonKind, WidgetSkeletonTestId } from "./WidgetSkeleton";

const KINDS: WidgetSkeletonKind[] = [
  "hero",
  "num",
  "rail",
  "axis",
  "tiles",
  "lines",
  "chips",
  "cards",
  "meters",
  "tree",
  "paper",
];

describe("WidgetSkeleton", () => {
  it.each(KINDS)("renders shimmer blocks for kind %s", (kind) => {
    render(<WidgetSkeleton kind={kind} />);
    expect(screen.getByTestId(WidgetSkeletonTestId.Root)).toHaveAttribute("data-kind", kind);
    expect(screen.getAllByTestId(WidgetSkeletonTestId.Block).length).toBeGreaterThan(0);
  });

  it("is a busy status region with an accessible name", () => {
    render(<WidgetSkeleton kind="rail" label="Loading" />);
    const root = screen.getByTestId(WidgetSkeletonTestId.Root);
    expect(root).toHaveRole("status");
    expect(root).toHaveAttribute("aria-busy", "true");
    expect(root).toHaveAccessibleName("Loading");
  });
});
