import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AutonomyStatus } from "@zibby/contracts";
import { CascadeMatrixTestId, ScopeListTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OPERATOR_TOKEN_STORAGE_KEY } from "../../../state/operatorToken";
import { NodeCascadeTestId } from "../components/NodeCascade";
import { renderAutonomy } from "../test/renderAutonomy";
import { AutonomyScreen, AutonomyScreenTestId } from "./AutonomyScreen";

let status: AutonomyStatus = { paused: false, pendingApprovals: 0 };
const saveActions = vi.fn();
const saveGovernance = vi.fn();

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
vi.mock("../hooks/useSaveGovernance", () => ({ useSaveGovernance: () => saveGovernance }));
vi.mock("../queries", () => ({ useAutonomyQuery: () => ({ data: status }) }));

beforeEach(() => {
  saveActions.mockReset().mockResolvedValue("ok");
  saveGovernance.mockReset().mockResolvedValue("ok");
  localStorage.setItem(OPERATOR_TOKEN_STORAGE_KEY, "zby_op_x");
  status = {
    paused: false,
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

const item = (id: string) => screen.getByTestId(`${ScopeListTestId.Item}-${id}`);

describe("AutonomyScreen", () => {
  it("lists the tree from the root Všude, selected, with its companies", () => {
    renderAutonomy(<AutonomyScreen />);
    expect(screen.getByTestId(AutonomyScreenTestId.Tree)).toContainElement(item("root"));
    expect(item("root")).toHaveTextContent("Všude");
    expect(item("root")).toHaveAttribute("aria-current", "true");
    expect(item("company:shoptet")).toBeInTheDocument();
    expect(screen.getByTestId(AutonomyScreenTestId.Node)).toHaveTextContent("Všude");
  });

  it("renders the cascade in the page flow, without a fixed-height scroll box", () => {
    renderAutonomy(<AutonomyScreen />);
    const root = screen.getByTestId(AutonomyScreenTestId.Root);
    for (
      let el = screen.getByTestId(AutonomyScreenTestId.Node).parentElement;
      el && el !== root;
      el = el.parentElement
    ) {
      expect(el.style.overflowY).not.toBe("auto");
      expect(el.style.height).not.toContain("100vh");
    }
  });

  it("counts a node's own settings (actions + capabilities)", () => {
    renderAutonomy(<AutonomyScreen />);
    expect(within(item("company:shoptet")).getByRole("img")).toHaveAccessibleName(
      "2 přepsané akce",
    );
    expect(within(item("root")).queryByRole("img")).toBeNull();
  });

  it("selecting a project shows its chain as columns", async () => {
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(item("project:cms4"));
    expect(item("project:cms4")).toHaveAttribute("aria-current", "true");
    for (const id of ["root", "company:shoptet", "team:devrel", "project:cms4"])
      expect(screen.getByTestId(`${CascadeMatrixTestId.Head}-${id}`)).toBeInTheDocument();
  });

  it("the head arrow picks a child of that column", async () => {
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(screen.getByTestId(`${CascadeMatrixTestId.Arrow}-root`));
    await userEvent.click(screen.getByTestId(`${CascadeMatrixTestId.PickerItem}-company:shoptet`));
    expect(item("company:shoptet")).toHaveAttribute("aria-current", "true");
  });

  it("typing in search filters the list to the matches and their ancestors", async () => {
    renderAutonomy(<AutonomyScreen />);
    await userEvent.type(screen.getByTestId(AutonomyScreenTestId.Search), "cms");
    expect(item("project:cms4")).toBeInTheDocument();
    expect(item("team:devrel")).toBeInTheDocument();
    expect(screen.queryByTestId(`${ScopeListTestId.Item}-project:site`)).toBeNull();
  });

  it("has no run switch: the top bar owns running and pausing", () => {
    renderAutonomy(<AutonomyScreen />);
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("the lock popover closes on Escape and on an outside click", async () => {
    localStorage.removeItem(OPERATOR_TOKEN_STORAGE_KEY);
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(screen.getByTestId(AutonomyScreenTestId.Lock));
    expect(screen.getByTestId(AutonomyScreenTestId.Unlock)).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByTestId(AutonomyScreenTestId.Unlock)).toBeNull();
    await userEvent.click(screen.getByTestId(AutonomyScreenTestId.Lock));
    await userEvent.click(screen.getByTestId(AutonomyScreenTestId.Search));
    expect(screen.queryByTestId(AutonomyScreenTestId.Unlock)).toBeNull();
  });

  it("without a stored token the lock popover saves one", async () => {
    localStorage.removeItem(OPERATOR_TOKEN_STORAGE_KEY);
    renderAutonomy(<AutonomyScreen />);
    expect(screen.getByTestId(AutonomyScreenTestId.Lock)).toHaveTextContent("Odemknout");
    await userEvent.click(screen.getByTestId(AutonomyScreenTestId.Lock));
    await userEvent.type(screen.getByTestId(AutonomyScreenTestId.UnlockInput), "zby_op_new");
    await userEvent.click(screen.getByTestId(AutonomyScreenTestId.UnlockSave));
    expect(localStorage.getItem(OPERATOR_TOKEN_STORAGE_KEY)).toBe("zby_op_new");
    await waitFor(() =>
      expect(screen.getByTestId(AutonomyScreenTestId.Lock)).toHaveTextContent("Odemčeno"),
    );
  });

  it("with a token, Zamknout úpravy clears it", async () => {
    renderAutonomy(<AutonomyScreen />);
    expect(screen.getByTestId(AutonomyScreenTestId.Lock)).toHaveTextContent("Odemčeno");
    await userEvent.click(screen.getByTestId(AutonomyScreenTestId.Lock));
    await userEvent.click(screen.getByTestId(AutonomyScreenTestId.Relock));
    expect(localStorage.getItem(OPERATOR_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it("a cell edit saves the action tree, with a toast and undo", async () => {
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(item("company:shoptet"));
    const cell = screen.getByTestId(`${CascadeMatrixTestId.Cell}-merge-company:shoptet`);
    await userEvent.click(within(cell).getByRole("button"));
    await userEvent.click(screen.getByTestId(`${CascadeMatrixTestId.LevelOption}-auto`));
    await waitFor(() => expect(saveActions).toHaveBeenCalledTimes(1));
    expect(saveActions.mock.calls[0]?.[0].companies).toEqual({ shoptet: { merge: "auto" } });
    const toast = await screen.findByTestId(AutonomyScreenTestId.Toast);
    expect(toast).toHaveTextContent("Merge PR · Shoptet → Automat");
    await userEvent.click(within(toast).getByRole("button"));
    await waitFor(() => expect(saveActions).toHaveBeenCalledTimes(2));
    expect(saveActions.mock.calls[1]?.[0].companies).toEqual({ shoptet: { merge: "semi" } });
  });

  it("Vrátit vše clears actions and capabilities in one save, with undo", async () => {
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(item("company:shoptet"));
    await userEvent.click(screen.getByTestId(NodeCascadeTestId.ResetAll));
    await waitFor(() => expect(saveGovernance).toHaveBeenCalledTimes(1));
    const [actions, automation] = saveGovernance.mock.calls[0] ?? [];
    expect(actions.companies).toEqual({});
    expect(automation.companies).toEqual({});
    const toast = await screen.findByTestId(AutonomyScreenTestId.Toast);
    await userEvent.click(within(toast).getByRole("button"));
    await waitFor(() => expect(saveGovernance).toHaveBeenCalledTimes(2));
    expect(saveGovernance.mock.calls[1]?.[0].companies).toEqual({ shoptet: { merge: "semi" } });
    expect(saveGovernance.mock.calls[1]?.[1].companies).toEqual({
      shoptet: { autoReview: "auto" },
    });
  });

  it("a locked save toasts that raising needs the token and opens the lock", async () => {
    saveActions.mockResolvedValue("locked");
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(item("company:shoptet"));
    const cell = screen.getByTestId(`${CascadeMatrixTestId.Cell}-merge-company:shoptet`);
    await userEvent.click(within(cell).getByRole("button"));
    await userEvent.click(screen.getByTestId(`${CascadeMatrixTestId.LevelOption}-auto`));
    expect(await screen.findByTestId(AutonomyScreenTestId.Toast)).toHaveTextContent("token");
    expect(screen.getByTestId(AutonomyScreenTestId.Relock)).toBeInTheDocument();
  });
});
