import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AutonomyActions, AutopilotAutomation } from "@zibby/contracts";
import { CascadeMatrixTestId, LevelChipTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildGovernanceTree, chainOf } from "../governance";
import { renderAutonomy } from "../test/renderAutonomy";
import { NodeCascade, NodeCascadeTestId } from "./NodeCascade";

const tree = buildGovernanceTree(
  [{ id: "c1", name: "Acme" }],
  [{ id: "t1", name: "Web", companyId: "c1" }],
  [{ id: "p1", name: "Site", companyId: "c1", teamId: "t1" }],
);
const actions: AutonomyActions = {
  defaults: { deploy: "auto", payment: "auto" },
  companies: { c1: { merge: "auto" } },
  teams: { t1: { merge: "manual" } },
  projects: {},
  pushBranches: { "release/*": "manual" },
};
const automation: AutopilotAutomation = {
  companies: { c1: { autoReview: "auto" } },
  teams: { t1: { autoReview: "semi" } },
  projects: {},
};

const onActions = vi.fn();
const onAutomation = vi.fn();
const onResetAll = vi.fn();
const onSelect = vi.fn();

const show = (nodeId: string) =>
  renderAutonomy(
    <NodeCascade
      actions={actions}
      automation={automation}
      belowCount={7}
      chain={chainOf(tree, nodeId)}
      onActions={onActions}
      onAutomation={onAutomation}
      onResetAll={onResetAll}
      onSelect={onSelect}
    />,
  );
const cell = (row: string, col: string) =>
  screen.getByTestId(`${CascadeMatrixTestId.Cell}-${row}-${col}`);
const chipOf = (el: HTMLElement) => within(el).queryByTestId(LevelChipTestId.Root);

beforeEach(() => vi.clearAllMocks());

describe("NodeCascade on a project", () => {
  beforeEach(() => show("project:p1"));

  it("shows own values, strikes the overridden one and resolves the result", () => {
    const company = chipOf(cell("merge", "company:c1"));
    expect(company).toHaveAttribute("data-level", "auto");
    expect(company).toHaveAttribute("data-struck", "true");
    const team = chipOf(cell("merge", "team:t1"));
    expect(team).toHaveAttribute("data-level", "manual");
    expect(team).not.toHaveAttribute("data-struck");
    expect(chipOf(cell("merge", "project:p1"))).toBeNull();
    expect(
      within(screen.getByTestId(`${CascadeMatrixTestId.Result}-merge`)).getByTestId(
        LevelChipTestId.Root,
      ),
    ).toHaveAttribute("data-level", "manual");
  });

  it("always shows a Všude chip: the default, struck once a later column sets one", () => {
    const merge = chipOf(cell("merge", "root"));
    expect(merge).toHaveAttribute("data-level", "manual");
    expect(merge).toHaveAttribute("data-struck", "true");
    const deploy = chipOf(cell("deploy", "root"));
    expect(deploy).toHaveAttribute("data-level", "auto");
    expect(deploy).not.toHaveAttribute("data-struck");
    // a built-in default (no override anywhere) still shows
    expect(chipOf(cell("push", "root"))).toHaveAttribute("data-level", "semi");
  });

  it("shows a fixed, non-editable manual Všude chip for capabilities", () => {
    const root = chipOf(cell("autoReview", "root"));
    expect(root).toHaveAttribute("data-level", "manual");
    expect(root).toHaveAttribute("data-struck", "true");
    expect(within(cell("autoReview", "root")).queryByRole("button")).toBeNull();
  });

  it("keeps a ceiling-locked action read-only", () => {
    expect(within(cell("payment", "company:c1")).queryByRole("button")).toBeNull();
    const row = screen.getByTestId(`${CascadeMatrixTestId.Row}-payment`);
    expect(row).toHaveTextContent("Platba / nákup");
    expect(within(row).getByLabelText(/nikdy nepřekročí Poloautomat/)).toBeInTheDocument();
  });

  it("never shows Automat on a ceiling row, even when one is stored", () => {
    expect(chipOf(cell("payment", "root"))).toHaveAttribute("data-level", "semi");
    const result = screen.getByTestId(`${CascadeMatrixTestId.Result}-payment`);
    expect(within(result).getByTestId(LevelChipTestId.Root)).toHaveAttribute("data-level", "semi");
  });

  it("explains the chat, ownership, push-branch and stage-approval behaviour", () => {
    const row = (k: string) => screen.getByTestId(`${CascadeMatrixTestId.Row}-${k}`);
    expect(within(row("delete")).getByLabelText(/sám vytvořil/)).toBeInTheDocument();
    expect(within(row("delete")).getByLabelText(/interaktivním chatu/)).toBeInTheDocument();
    expect(within(row("mcpWrite")).getByLabelText(/interaktivním chatu/)).toBeInTheDocument();
    expect(
      within(row("push")).getByLabelText(/release\/\*: Ručně.*z výchozích/),
    ).toBeInTheDocument();
    expect(screen.getByText(/schválení fáze/)).toBeInTheDocument();
  });

  it("lists what always waits for the operator outside the table", () => {
    const note = screen.getByText(/Mimo tabulku vždy čeká na tebe/);
    expect(note).toHaveTextContent("naučené pravidlo z review");
    expect(note).toHaveTextContent("nejvýše 2 zprávy na člověka");
  });

  it("edits the column's own node, not the selected one", async () => {
    await userEvent.click(within(cell("merge", "company:c1")).getByRole("button"));
    await userEvent.click(screen.getByTestId(`${CascadeMatrixTestId.LevelOption}-semi`));
    expect(onActions).toHaveBeenCalledTimes(1);
    const [next, message] = onActions.mock.calls[0] as [AutonomyActions, string];
    expect(next.companies).toEqual({ c1: { merge: "semi" } });
    expect(next.projects).toEqual({});
    expect(message).toBe("Merge PR · Acme → Poloautomat");
  });

  it("offers to inherit from the column the value comes from", async () => {
    await userEvent.click(within(cell("merge", "project:p1")).getByRole("button"));
    expect(screen.getByTestId(CascadeMatrixTestId.Inherit)).toHaveTextContent("Dědit · Web: Ručně");
  });

  it("a capability on a project resolves through its team: the rightmost value applies", () => {
    expect(chipOf(cell("autoReview", "company:c1"))).toHaveAttribute("data-struck", "true");
    expect(chipOf(cell("autoReview", "team:t1"))).toHaveAttribute("data-level", "semi");
    expect(within(cell("autoReview", "team:t1")).getByRole("button")).toBeTruthy();
    expect(
      within(screen.getByTestId(`${CascadeMatrixTestId.Result}-autoReview`)).getByTestId(
        LevelChipTestId.Root,
      ),
    ).toHaveAttribute("data-level", "semi");
    // the root is not editable for capabilities either
    expect(within(cell("autoReview", "root")).queryByRole("button")).toBeNull();
  });

  it("says everything is inherited when the project sets nothing", () => {
    expect(screen.getByTestId(NodeCascadeTestId.Empty)).toHaveTextContent("Vše se dědí.");
    expect(screen.queryByTestId(NodeCascadeTestId.ResetAll)).toBeNull();
  });
});

describe("NodeCascade on a team", () => {
  beforeEach(() => show("team:t1"));

  it("filters to the rows the node sets itself", async () => {
    expect(screen.getByTestId(`${CascadeMatrixTestId.Row}-deploy`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "Jen vlastní" }));
    expect(screen.getByTestId(`${CascadeMatrixTestId.Row}-merge`)).toBeInTheDocument();
    expect(screen.getByTestId(`${CascadeMatrixTestId.Row}-autoReview`)).toBeInTheDocument();
    expect(screen.queryByTestId(`${CascadeMatrixTestId.Row}-deploy`)).toBeNull();
  });

  it("Vrátit vše hands the node over once", async () => {
    expect(screen.getByTestId(NodeCascadeTestId.OwnCount)).toHaveTextContent("2 vlastní nastavení");
    await userEvent.click(screen.getByTestId(NodeCascadeTestId.ResetAll));
    expect(onResetAll).toHaveBeenCalledTimes(1);
    expect(onResetAll.mock.calls[0]?.[0]).toMatchObject({ id: "team:t1" });
  });

  it("navigates from an ancestor head", async () => {
    await userEvent.click(
      within(screen.getByTestId(`${CascadeMatrixTestId.Head}-company:c1`)).getByRole("button", {
        name: "Acme",
      }),
    );
    expect(onSelect).toHaveBeenCalledWith("company:c1");
  });
});

describe("NodeCascade on the root", () => {
  beforeEach(() => show("root"));

  it("shows the effective value per action in its one column", () => {
    expect(chipOf(cell("deploy", "root"))).toHaveAttribute("data-level", "auto");
    expect(chipOf(cell("push", "root"))).toHaveAttribute("data-level", "semi");
    expect(chipOf(cell("payment", "root"))).toBeInTheDocument();
  });

  it("summarises the nodes below and has no result column or work group", () => {
    expect(screen.getByText(/nastavení níž/)).toHaveTextContent("7");
    expect(screen.queryByTestId(`${CascadeMatrixTestId.Head}-result`)).toBeNull();
    expect(screen.queryByTestId(`${CascadeMatrixTestId.Row}-autoReview`)).toBeNull();
  });

  it("lists, changes, adds and removes push branches", async () => {
    const row = screen.getByTestId(`${CascadeMatrixTestId.Row}-release/*`);
    await userEvent.click(within(row).getByRole("button", { name: "release/*" }));
    await userEvent.click(screen.getByTestId(`${CascadeMatrixTestId.LevelOption}-auto`));
    expect(onActions.mock.calls[0]?.[0].pushBranches).toEqual({ "release/*": "auto" });

    await userEvent.click(screen.getByTestId(`${NodeCascadeTestId.BranchRemove}-release/*`));
    expect(onActions.mock.calls[1]?.[0].pushBranches).toEqual({});

    const add = screen.getByTestId(NodeCascadeTestId.BranchAdd);
    expect(add).toBeDisabled();
    await userEvent.type(screen.getByPlaceholderText("release/*"), "hot fix");
    expect(add).toBeDisabled();
    await userEvent.clear(screen.getByPlaceholderText("release/*"));
    await userEvent.type(screen.getByPlaceholderText("release/*"), "hotfix/*");
    await userEvent.click(add);
    expect(onActions.mock.calls[2]?.[0].pushBranches).toEqual({
      "release/*": "manual",
      "hotfix/*": "semi",
    });
  });
});
