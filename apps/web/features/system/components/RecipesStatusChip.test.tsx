import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RecipesStatus } from "@zibby/contracts";
import { renderWithProviders as render, screen } from "../../../test/render";
import { RecipesStatusChip, RecipesStatusChipTestId } from "./RecipesStatusChip";

let data: Partial<RecipesStatus>;
vi.mock("../queries/useRecipesStatusQuery", () => ({
  useRecipesStatusQuery: () => ({ data: { problems: [], error: null, ...data } }),
}));

describe("RecipesStatusChip", () => {
  beforeEach(() => {
    data = { state: "clean" };
  });

  it("stays hidden while the repo is fine", () => {
    render(<RecipesStatusChip />);
    expect(screen.queryByTestId(RecipesStatusChipTestId.Link)).toBeNull();
  });

  it("names the state and links to the settings panel", () => {
    data = { state: "blocked", problems: ["a: bad"] };
    render(<RecipesStatusChip />);
    const link = screen.getByTestId(RecipesStatusChipTestId.Link);
    expect(link).toHaveTextContent("Zablokováno");
    expect(link).toHaveAttribute("href", "/system/settings/runtime#recipes");
  });
});
