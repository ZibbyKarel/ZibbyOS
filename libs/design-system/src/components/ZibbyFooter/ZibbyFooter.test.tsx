import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { ZibbyFooter, ZibbyFooterTestId, ZibbyFooterToggle } from "./ZibbyFooter";

describe("ZibbyFooter", () => {
  it("renders start and end slots", () => {
    render(<ZibbyFooter end="Esc zavře" start="Hlas zapnutý" />);
    expect(screen.getByTestId(ZibbyFooterTestId.Root)).toHaveClass(
      "flex-wrap",
      "gap-3",
      "text-[11.5px]",
    );
    expect(screen.getByTestId(ZibbyFooterTestId.Start)).toHaveTextContent("Hlas zapnutý");
    expect(screen.getByTestId(ZibbyFooterTestId.End)).toHaveTextContent("Esc zavře");
  });
  it("omits empty slots", () => {
    render(<ZibbyFooter />);
    expect(screen.queryByTestId(ZibbyFooterTestId.Start)).toBeNull();
    expect(screen.queryByTestId(ZibbyFooterTestId.End)).toBeNull();
  });
  it("toggle shows its track and label", () => {
    render(
      <ZibbyFooterToggle on aria-pressed={false}>
        Voice
      </ZibbyFooterToggle>,
    );
    expect(screen.getByRole("button")).toHaveTextContent("Voice");
    expect(screen.getByTestId(ZibbyFooterTestId.ToggleTrack)).toHaveClass("bg-state-done");
  });
});
