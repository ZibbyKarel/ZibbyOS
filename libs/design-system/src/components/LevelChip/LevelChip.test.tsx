import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { LevelChip, LevelChipTestId, LevelGlyph } from "./LevelChip";

describe("LevelChip", () => {
  it("fills the chip with the level colour in the filled variant", () => {
    render(
      <LevelChip level="semi" variant="filled">
        Semi
      </LevelChip>,
    );
    const chip = screen.getByTestId(LevelChipTestId.Root);
    expect(chip).toHaveTextContent("Semi");
    expect(chip).toHaveClass("bg-state-work");
    expect(chip).toHaveAttribute("data-variant", "filled");
  });

  it("keeps the outline variant neutral with a tinted glyph", () => {
    render(<LevelChip level="auto">Auto</LevelChip>);
    expect(screen.getByTestId(LevelChipTestId.Root)).toHaveClass("bg-panel");
    expect(screen.getByTestId(LevelChipTestId.Glyph)).toHaveClass("text-accent", "bg-current");
  });

  it("styles the result variant as the bolder badge", () => {
    render(
      <LevelChip level="auto" variant="result">
        Auto
      </LevelChip>,
    );
    expect(screen.getByTestId(LevelChipTestId.Root)).toHaveClass("h-[26px]", "bg-accent");
  });

  it("dims and strikes a struck chip", () => {
    render(
      <LevelChip struck level="manual">
        Manual
      </LevelChip>,
    );
    const chip = screen.getByTestId(LevelChipTestId.Root);
    expect(chip).toHaveClass("opacity-60");
    expect(chip).toHaveAttribute("data-struck", "true");
    expect(screen.getByText("Manual")).toHaveClass("line-through");
  });

  it("renders a standalone glyph per level", () => {
    render(<LevelGlyph level="semi" />);
    expect(screen.getByTestId(LevelChipTestId.Glyph)).toHaveAttribute("data-level", "semi");
  });
});
