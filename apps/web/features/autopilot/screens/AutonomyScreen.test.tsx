import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AutopilotStatus } from "@zibby/contracts";
import { SegmentedControlTestId, TagTestId, TreeViewTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OPERATOR_TOKEN_STORAGE_KEY } from "../../../state/operatorToken";
import { NodeSettingsTestId } from "../components/NodeSettings";
import { renderAutonomy } from "../test/renderAutonomy";
import { AutonomyScreen, AutonomyScreenTestId } from "./AutonomyScreen";

let status: AutopilotStatus = { paused: false, mode: "manual", pendingApprovals: 0 };
const mutate = vi.fn();
const saveActions = vi.fn();

vi.mock("../../companies", () => ({
  useCompaniesQuery: () => ({ data: [{ id: "shoptet", name: "Shoptet" }] }),
}));
vi.mock("../../teams", () => ({
  useTeamsQuery: () => ({ data: [{ id: "devrel", name: "DevRel", companyId: "shoptet" }] }),
}));
vi.mock("../../projects", () => ({
  useProjectsQuery: () => ({
    data: [
      { id: "cms4", name: "cms4", companyId: "shoptet", teamId: "devrel" },
      { id: "site", name: "Site", companyId: "shoptet" },
    ],
  }),
}));
vi.mock("../hooks/useSaveActions", () => ({ useSaveActions: () => saveActions }));
vi.mock("../queries", () => ({ useAutopilotQuery: () => ({ data: status }) }));
vi.mock("../mutations", () => ({
  useSetAutopilotMutation: () => ({ mutate, mutateAsync: vi.fn(), isPending: false }),
}));

beforeEach(() => {
  mutate.mockReset();
  saveActions.mockReset().mockResolvedValue("ok");
  localStorage.setItem(OPERATOR_TOKEN_STORAGE_KEY, "zby_op_x");
  status = {
    paused: false,
    mode: "manual",
    pendingApprovals: 0,
    automation: { companies: { shoptet: { autoReview: "auto" } }, teams: {}, projects: {} },
    actions: {
      defaults: {},
      companies: { shoptet: { merge: "semi" } },
      teams: {},
      projects: {},
      pushBranches: {},
    },
  };
});

const row = (id: string) => screen.getByTestId(`${TreeViewTestId.Row}-${id}`);
const pauseItem = (v: "running" | "paused") =>
  within(screen.getByTestId(AutonomyScreenTestId.PauseSwitch)).getByTestId(
    `${SegmentedControlTestId.Item}-${v}`,
  );

describe("AutonomyScreen", () => {
  it("renders the tree from the root Výchozí, selected, with its companies", () => {
    renderAutonomy(<AutonomyScreen />);
    expect(screen.getByTestId(AutonomyScreenTestId.Tree)).toContainElement(row("root"));
    expect(row("root")).toHaveTextContent("Výchozí");
    expect(row("root")).toHaveAttribute("aria-selected", "true");
    expect(row("company:shoptet")).toBeInTheDocument();
    expect(screen.getByTestId(AutonomyScreenTestId.Node)).toHaveTextContent("Výchozí");
  });

  it("badges a node with its own override count (actions + capabilities)", () => {
    renderAutonomy(<AutonomyScreen />);
    const tag = within(row("company:shoptet")).getByTestId(TagTestId.Root);
    expect(tag).toHaveTextContent("2");
    expect(tag).toHaveAccessibleName("2 přepsané akce");
    expect(within(row("root")).queryByTestId(TagTestId.Root)).toBeNull();
  });

  it("selecting a project node shows its chain company › team › project", async () => {
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(row("company:shoptet"));
    expect(row("company:shoptet")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId(AutonomyScreenTestId.Node)).toHaveTextContent("Shoptet");
    await userEvent.click(row("team:devrel"));
    await userEvent.click(row("project:cms4"));
    expect(row("project:cms4")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId(AutonomyScreenTestId.Node)).toHaveTextContent(
      "Výchozí › Shoptet › DevRel › cms4",
    );
  });

  it("typing in search filters the tree to the matches and their ancestors", async () => {
    renderAutonomy(<AutonomyScreen />);
    await userEvent.type(screen.getByTestId(AutonomyScreenTestId.Search), "cms");
    expect(row("project:cms4")).toBeInTheDocument();
    expect(row("team:devrel")).toBeInTheDocument();
    expect(screen.queryByTestId(`${TreeViewTestId.Row}-project:site`)).toBeNull();
  });

  it("clicking Pozastaveno sends paused:true; Běží resumes", async () => {
    renderAutonomy(<AutonomyScreen />);
    expect(pauseItem("running")).toHaveAttribute("aria-checked", "true");
    await userEvent.click(pauseItem("paused"));
    expect(mutate).toHaveBeenCalledWith({ body: { paused: true } }, expect.anything());
  });

  it("when paused, Běží resumes and a 401 shows the token toast", async () => {
    status = { ...status, paused: true };
    mutate.mockImplementation((_vars, opts?: { onError?: (e: unknown) => void }) =>
      opts?.onError?.({ status: 401 }),
    );
    renderAutonomy(<AutonomyScreen />);
    expect(pauseItem("paused")).toHaveAttribute("aria-checked", "true");
    await userEvent.click(pauseItem("running"));
    expect(mutate).toHaveBeenCalledWith({ body: { paused: false } }, expect.anything());
    await waitFor(() =>
      expect(screen.getByTestId(AutonomyScreenTestId.Toast)).toHaveTextContent("token"),
    );
  });

  it("without a stored token the unlock field saves one", async () => {
    localStorage.removeItem(OPERATOR_TOKEN_STORAGE_KEY);
    renderAutonomy(<AutonomyScreen />);
    await userEvent.type(screen.getByTestId(AutonomyScreenTestId.UnlockInput), "zby_op_new");
    await userEvent.click(screen.getByTestId(AutonomyScreenTestId.UnlockSave));
    expect(localStorage.getItem(OPERATOR_TOKEN_STORAGE_KEY)).toBe("zby_op_new");
    await waitFor(() => expect(screen.queryByTestId(AutonomyScreenTestId.Unlock)).toBeNull());
  });

  it("a node's setting saves the action tree, with a toast and undo", async () => {
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(row("company:shoptet"));
    const merge = screen.getByTestId(`${NodeSettingsTestId.Row}-merge`);
    await userEvent.click(within(merge).getByTestId(`${SegmentedControlTestId.Item}-auto`));
    await waitFor(() => expect(saveActions).toHaveBeenCalledTimes(1));
    expect(saveActions.mock.calls[0]?.[0].companies).toEqual({ shoptet: { merge: "auto" } });
    const toast = await screen.findByTestId(AutonomyScreenTestId.Toast);
    expect(toast).toHaveTextContent("Merge PR · Shoptet → Automat");
    await userEvent.click(within(toast).getByRole("button"));
    await waitFor(() => expect(saveActions).toHaveBeenCalledTimes(2));
    expect(saveActions.mock.calls[1]?.[0].companies).toEqual({ shoptet: { merge: "semi" } });
  });

  it("a locked save toasts that raising needs the token", async () => {
    saveActions.mockResolvedValue("locked");
    renderAutonomy(<AutonomyScreen />);
    const merge = screen.getByTestId(`${NodeSettingsTestId.Row}-merge`);
    await userEvent.click(within(merge).getByTestId(`${SegmentedControlTestId.Item}-auto`));
    expect(await screen.findByTestId(AutonomyScreenTestId.Toast)).toHaveTextContent("token");
  });
});
