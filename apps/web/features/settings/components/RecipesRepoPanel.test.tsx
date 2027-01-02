import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MachineConfig, RecipesStatus } from "@zibby/contracts";
import { renderSettings as render, screen } from "../testing/renderSettings";
import { PanelActionsTestId } from "./PanelActions";
import { RecipesRepoPanel, RecipesRepoPanelTestId } from "./RecipesRepoPanel";

const config: MachineConfig = { cloneRoot: "/c", generatedRoot: "/g" };
const status: RecipesStatus = {
  state: "blocked",
  path: "/r",
  restartRequired: false,
  remote: "git@github.com:a/b.git",
  branch: "main",
  head: "abc",
  uncommitted: 1,
  files: ["agents/x.md"],
  unpushed: 0,
  behind: 2,
  problems: ["agents/x.md: broken"],
  lastSyncAt: null,
  error: null,
};
const save = vi.fn();

vi.mock("../../machine", () => ({
  useMachineConfigQuery: () => ({ data: config }),
  useUpdateMachineConfigMutation: () => ({ mutateAsync: save, isPending: false }),
}));
vi.mock("../../system/queries/useRecipesStatusQuery", () => ({
  getRecipesStatusQueryKey: () => ["recipes-status"],
  useRecipesStatusQuery: () => ({ data: status }),
}));
vi.mock("../../system/components/RecipesSyncButton", () => ({ RecipesSyncButton: () => null }));

describe("RecipesRepoPanel", () => {
  beforeEach(() => save.mockReset().mockResolvedValue(undefined));

  it("shows the state and the reasons", () => {
    render(<RecipesRepoPanel />);
    expect(screen.getByTestId(RecipesRepoPanelTestId.State)).toHaveTextContent("Zablokováno");
    expect(screen.getByTestId(RecipesRepoPanelTestId.Problems)).toHaveTextContent(
      "agents/x.md: broken",
    );
  });

  it("refuses an unsafe remote and saves a safe one", async () => {
    render(<RecipesRepoPanel />);
    const remote = screen.getByRole("textbox", { name: "Git remote" });
    await userEvent.type(remote, "ext::sh");
    expect(screen.getByTestId(PanelActionsTestId.Save)).toBeDisabled();
    await userEvent.clear(remote);
    await userEvent.type(remote, "git@github.com:a/c.git");
    await userEvent.click(screen.getByTestId(PanelActionsTestId.Save));
    expect(save).toHaveBeenCalledWith({ body: { recipesRemote: "git@github.com:a/c.git" } });
  });
});
