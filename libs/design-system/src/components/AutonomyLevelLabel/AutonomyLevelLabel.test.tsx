import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AutonomyLevelLabel, AutonomyLevelLabelTestId } from "./AutonomyLevelLabel";

describe("AutonomyLevelLabel", () => {
  it("colours each level like the levels table", () => {
    const { rerender } = render(<AutonomyLevelLabel level="semi">Poloautomat</AutonomyLevelLabel>);
    const label = screen.getByTestId(AutonomyLevelLabelTestId.Root);
    expect(label).toHaveTextContent("Poloautomat");
    expect(label).toHaveClass("text-state-work");
    rerender(<AutonomyLevelLabel level="auto">Automat</AutonomyLevelLabel>);
    expect(screen.getByTestId(AutonomyLevelLabelTestId.Root)).toHaveClass("text-accent-fg");
  });
});
