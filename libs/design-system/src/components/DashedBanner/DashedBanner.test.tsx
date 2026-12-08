import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { DashedBanner, DashedBannerTestId } from "./DashedBanner";

describe("DashedBanner", () => {
  it("renders its message", () => {
    render(<DashedBanner>All inherited.</DashedBanner>);
    expect(screen.getByTestId(DashedBannerTestId.Root)).toHaveTextContent("All inherited.");
  });
});
