import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { StickyLabel, StickyLabelTestId } from "./StickyLabel";

describe("StickyLabel", () => {
  it("renders its text", () => {
    render(<StickyLabel>Today</StickyLabel>);
    expect(screen.getByTestId(StickyLabelTestId.Root)).toHaveTextContent("Today");
  });
});
