import { describe, expect, it } from "vitest";
import type { Goal } from "@zibby/contracts";
import { renderWithProviders as render, screen } from "../../../test/render";
import { GoalSettingsPanel, GoalSettingsTestId } from "./GoalSettingsPanel";

const goal: Goal = {
  id: "g",
  name: "Goal",
  outcome: "o",
  scope: { kind: "all" },
  ceiling: "tier2",
  enabled: true,
  createdAt: "2026-11-26T10:00:00.000Z",
  updatedAt: "2026-11-26T10:00:00.000Z",
};
const names = { projectName: (id: string) => id, companyName: (id: string) => id };

describe("GoalSettingsPanel", () => {
  it("says whether the goal decides on agents' tickets", () => {
    const { unmount } = render(
      <GoalSettingsPanel goal={{ ...goal, verbs: ["triage-ticket"] }} names={names} />,
    );
    expect(screen.getByTestId(GoalSettingsTestId.Triage)).toHaveTextContent(
      /^(Rozhoduje|Decides)$/,
    );
    unmount();
    render(<GoalSettingsPanel goal={goal} names={names} />);
    expect(screen.getByTestId(GoalSettingsTestId.Triage)).toHaveTextContent(
      /^(Nerozhoduje|Does not decide)$/,
    );
  });
});
