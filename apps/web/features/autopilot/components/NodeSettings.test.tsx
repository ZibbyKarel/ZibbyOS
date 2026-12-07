import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  type AutonomyActions,
  type AutopilotAutomation,
  type Company,
  NO_ACTION_OVERRIDES,
  type Project,
  type Team,
} from "@zibby/contracts";
import { SegmentedControlTestId, ToggleTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_AUTOMATION } from "../autonomy";
import { buildGovernanceTree, chainOf } from "../governance";
import { renderAutonomy } from "../test/renderAutonomy";
import { NodeSettings, NodeSettingsTestId } from "./NodeSettings";

const tree = buildGovernanceTree(
  [
    { id: "shoptet", name: "Shoptet" },
    { id: "acme", name: "Acme" },
  ] as Company[],
  [{ id: "devrel", name: "DevRel", companyId: "shoptet" }] as Team[],
  [
    { id: "cms4", name: "cms4", companyId: "shoptet", teamId: "devrel" },
    // acme's project on shoptet's team: actions still resolve through DevRel
    { id: "cross", name: "Cross", companyId: "acme", teamId: "devrel" },
  ] as Project[],
);

const onActions = vi.fn();
const onAutomation = vi.fn();
let actions: AutonomyActions;
let automation: AutopilotAutomation;

beforeEach(() => {
  onActions.mockReset();
  onAutomation.mockReset();
  actions = { ...NO_ACTION_OVERRIDES, companies: { shoptet: { deploy: "auto" } } };
  automation = EMPTY_AUTOMATION;
});

const show = (nodeId: string) => {
  const chain = chainOf(tree, nodeId);
  const node = chain.at(-1);
  if (!node) throw new Error(nodeId);
  return renderAutonomy(
    <NodeSettings
      actions={actions}
      automation={automation}
      chain={chain}
      node={node}
      onActions={onActions}
      onAutomation={onAutomation}
    />,
  );
};
const rowOf = (id: string) => screen.getByTestId(`${NodeSettingsTestId.Row}-${id}`);
const option = (id: string, value: string) =>
  within(rowOf(id)).getByTestId(`${SegmentedControlTestId.Item}-${value}`);
const optionValues = (id: string) =>
  within(rowOf(id))
    .getAllByRole("radio")
    .map((b) => b.dataset.testid?.replace(`${SegmentedControlTestId.Item}-`, ""));

describe("NodeSettings", () => {
  it("shows the groups in order, Práce only below the root", () => {
    const groups = () =>
      screen.getAllByTestId(NodeSettingsTestId.Group).map((g) => g.dataset.group);
    const { unmount } = show("root");
    expect(groups()).toEqual(["money", "git", "integrations", "files", "agents"]);
    unmount();
    show("team:devrel");
    expect(groups()).toEqual(["money", "git", "integrations", "files", "agents", "work"]);
  });

  it("the root offers three levels, other nodes four (with Dědit)", () => {
    const { unmount } = show("root");
    expect(optionValues("merge")).toEqual(["manual", "semi", "auto"]);
    unmount();
    show("project:cms4");
    expect(optionValues("merge")).toEqual(["inherit", "manual", "semi", "auto"]);
    expect(option("merge", "inherit")).toHaveTextContent("Dědit");
  });

  it("an inherited row shows its source and level", () => {
    show("project:cms4");
    expect(option("deploy", "inherit")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId(`${NodeSettingsTestId.Source}-deploy`)).toHaveTextContent(
      "z: Shoptet · Automat",
    );
    expect(screen.getByTestId(`${NodeSettingsTestId.Source}-merge`)).toHaveTextContent(
      "z: Výchozí · Ručně",
    );
  });

  it("a project on another company's team names the real source of each inherited value", () => {
    actions = { ...NO_ACTION_OVERRIDES, teams: { devrel: { deploy: "auto" } } };
    show("project:cross");
    expect(screen.getByTestId(`${NodeSettingsTestId.Source}-merge`)).toHaveTextContent(
      "z: Výchozí · Ručně",
    );
    expect(screen.getByTestId(`${NodeSettingsTestId.Source}-deploy`)).toHaveTextContent(
      "z: DevRel · Automat",
    );
  });

  it("picking a level writes the project's override; Dědit removes it", async () => {
    show("project:cms4");
    await userEvent.click(option("merge", "auto"));
    expect(onActions.mock.calls[0]?.[0].projects).toEqual({ cms4: { merge: "auto" } });
    expect(onActions.mock.calls[0]?.[1]).toBe("Merge PR · cms4 → Automat");
    await userEvent.click(option("deploy", "manual"));
    actions = onActions.mock.calls[1]?.[0];
    expect(actions.projects).toEqual({ cms4: { deploy: "manual" } });
  });

  it("Dědit removes the node's own key", async () => {
    actions = { ...actions, projects: { cms4: { merge: "auto" } } };
    show("project:cms4");
    await userEvent.click(option("merge", "inherit"));
    expect(onActions.mock.calls[0]?.[0].projects).toEqual({});
    expect(onActions.mock.calls[0]?.[1]).toBe("Merge PR · cms4 → Dědit");
  });

  it("locked actions show the ceiling and no options", () => {
    show("project:cms4");
    for (const id of ["payment", "operatorQuestion"]) {
      expect(screen.getByTestId(`${NodeSettingsTestId.Ceiling}-${id}`)).toHaveTextContent(
        "Poloautomat (strop)",
      );
      expect(within(rowOf(id)).queryAllByRole("radio")).toEqual([]);
    }
  });

  it("Jen přepsané hides inherited rows, and says so when nothing is overridden", async () => {
    show("company:shoptet");
    await userEvent.click(
      within(screen.getByTestId(NodeSettingsTestId.OnlyOverridden)).getByTestId(ToggleTestId.Root),
    );
    expect(rowOf("deploy")).toBeInTheDocument();
    expect(screen.queryByTestId(`${NodeSettingsTestId.Row}-merge`)).toBeNull();
    expect(screen.queryByText("Žádné přepisy – vše se dědí.")).toBeNull();
  });

  it("with nothing overridden the filter shows noOverrides", async () => {
    show("team:devrel");
    await userEvent.click(
      within(screen.getByTestId(NodeSettingsTestId.OnlyOverridden)).getByTestId(ToggleTestId.Root),
    );
    expect(screen.queryAllByTestId(new RegExp(`^${NodeSettingsTestId.Row}-`))).toEqual([]);
    expect(screen.getByText("Žádné přepisy – vše se dědí.")).toBeInTheDocument();
  });

  it("adds a push branch on the root at Poloautomat", async () => {
    show("root");
    const branches = screen.getByTestId(NodeSettingsTestId.Branches);
    await userEvent.type(within(branches).getByRole("textbox"), "main");
    await userEvent.click(screen.getByTestId(NodeSettingsTestId.BranchAdd));
    expect(onActions.mock.calls[0]?.[0].pushBranches).toEqual({ main: "semi" });
  });

  it("changes and removes an existing branch", async () => {
    actions = { ...actions, pushBranches: { main: "semi" } };
    show("root");
    const row = screen.getByTestId(`${NodeSettingsTestId.BranchRow}-main`);
    await userEvent.click(within(row).getByTestId(`${SegmentedControlTestId.Item}-manual`));
    expect(onActions.mock.calls[0]?.[0].pushBranches).toEqual({ main: "manual" });
    await userEvent.click(within(row).getByRole("button", { name: "Odebrat" }));
    expect(onActions.mock.calls[1]?.[0].pushBranches).toEqual({});
  });

  it("has no branches outside the root", () => {
    show("company:shoptet");
    expect(screen.queryByTestId(NodeSettingsTestId.Branches)).toBeNull();
  });

  it("the Práce group says the mode caps it and a team-owned PR follows its team", () => {
    show("project:cms4");
    expect(screen.getByTestId(NodeSettingsTestId.WorkHint)).toHaveTextContent(
      "Práce na PR, které vlastní tým, se řídí nastavením toho týmu",
    );
  });

  it("a ceiling row shows a stored level below the cap", () => {
    actions = { ...NO_ACTION_OVERRIDES, defaults: { payment: "manual" } };
    show("project:cms4");
    expect(screen.getByTestId(`${NodeSettingsTestId.Ceiling}-payment`)).toHaveTextContent("Ručně");
    expect(screen.getByTestId(`${NodeSettingsTestId.Ceiling}-operatorQuestion`)).toHaveTextContent(
      "Poloautomat (strop)",
    );
  });

  it("a branch name with whitespace cannot be added", async () => {
    show("root");
    const branches = screen.getByTestId(NodeSettingsTestId.Branches);
    await userEvent.type(within(branches).getByRole("textbox"), "feat x");
    expect(screen.getByTestId(NodeSettingsTestId.BranchAdd)).toBeDisabled();
  });

  it("a capability row on a team writes automation.teams", async () => {
    automation = { ...EMPTY_AUTOMATION, companies: { shoptet: { autoReview: "semi" } } };
    show("team:devrel");
    expect(screen.getByTestId(`${NodeSettingsTestId.Source}-autoReview`)).toHaveTextContent(
      "z: Shoptet · Poloautomat",
    );
    await userEvent.click(option("autoReview", "auto"));
    expect(onAutomation.mock.calls[0]?.[0].teams).toEqual({ devrel: { autoReview: "auto" } });
    expect(onAutomation.mock.calls[0]?.[1]).toBe("Code review · DevRel → Automat");
  });
});
