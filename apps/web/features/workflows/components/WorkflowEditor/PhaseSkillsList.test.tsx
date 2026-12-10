import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../../test/render";
import { PhaseSkillsList, PhaseSkillsListTestId } from "./PhaseSkillsList";

const options = [
  { id: "a", name: "Alpha" },
  { id: "b", name: "Beta" },
  { id: "c", name: "Gamma" },
];

describe("PhaseSkillsList", () => {
  it("shows skills numbered in order and reorders / removes them", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PhaseSkillsList onChange={onChange} options={options} value={["b", "a"]} />);
    expect(screen.getByTestId(`${PhaseSkillsListTestId.Row}-b`)).toHaveTextContent("1. Beta");
    expect(screen.getByTestId(`${PhaseSkillsListTestId.Row}-a`)).toHaveTextContent("2. Alpha");
    expect(screen.getByTestId(`${PhaseSkillsListTestId.Up}-b`)).toBeDisabled();

    await user.click(screen.getByTestId(`${PhaseSkillsListTestId.Down}-b`));
    expect(onChange).toHaveBeenLastCalledWith(["a", "b"]);
    await user.click(screen.getByTestId(`${PhaseSkillsListTestId.Remove}-b`));
    expect(onChange).toHaveBeenLastCalledWith(["a"]);
  });
});
