import { renderWithProviders as render, screen } from "../../../test/render";
import { describe, expect, it } from "vitest";
import { TierLevelLabel, tierLevel } from "./TierLevelLabel";

describe("TierLevelLabel", () => {
  it("maps tier 1/2/3 (and ceilings) to Automat/Poloautomat/Ručně", () => {
    expect([1, 2, 3].map((n) => tierLevel(n as 1 | 2 | 3))).toEqual(["auto", "semi", "manual"]);
    expect(tierLevel("tier3")).toBe("manual");
  });

  it("shows the level name in the level colour", () => {
    render(<TierLevelLabel tier={2} />);
    const label = screen.getByText("Poloautomat");
    expect(label).toHaveClass("text-state-work");
    expect(screen.queryByText(/tier/i)).toBeNull();
  });
});
