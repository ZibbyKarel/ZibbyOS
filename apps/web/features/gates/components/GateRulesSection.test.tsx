import { renderWithProviders as render, screen, within } from "../../../test/render";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GlobalGateRule } from "@zibby/contracts";
import { TooltipTestId } from "@zibby/design-system";
import { GateRulesSection, GateRulesSectionTestId } from "./GateRulesSection";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const rule: GlobalGateRule = {
  id: "push-main",
  name: "Push do main",
  match: [{ type: "action", action: "git.push", branch: "main" }],
  decision: "ask",
};

const { hooks } = vi.hoisted(() => ({
  hooks: {
    rules: { data: [] as GlobalGateRule[], isPending: false, isError: false, refetch: vi.fn() },
    projects: [] as { id: string; name: string; autonomy_policy?: { always_ask?: string[] } }[],
  },
}));

vi.mock("../queries", () => ({ useGateRulesQuery: () => hooks.rules }));
vi.mock("../../projects", () => ({ useProjectsQuery: () => ({ data: hooks.projects }) }));

const setRules = (data: GlobalGateRule[]) => {
  hooks.rules = { data, isPending: false, isError: false, refetch: vi.fn() };
};
const cell = (row: string, column: string) =>
  screen.getByTestId(`lane-matrix-cell-${row}-${column}`);

beforeEach(() => {
  setRules([rule]);
  hooks.projects = [];
  push.mockClear();
});

describe("GateRulesSection — read-only overview", () => {
  it("has no add button, and clicking a badge opens no editor", async () => {
    setRules([rule, { ...rule, id: "floor-pr.merge", name: "Merge PR", system: true }]);
    render(<GateRulesSection />);
    expect(screen.queryByTestId("gate-rules-add")).toBeNull();
    for (const id of ["push-main", "floor-pr.merge"]) {
      await userEvent.click(screen.getByTestId(`${GateRulesSectionTestId.Badge}-${id}`));
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  });

  it("says where rules are set and links to the autonomy levels", async () => {
    render(<GateRulesSection />);
    expect(screen.getByTestId(GateRulesSectionTestId.ReadOnly)).toHaveTextContent(
      "Pravidla se nastavují v Úrovních autonomie. Tady je jen přehled.",
    );
    const link = screen.getByTestId(GateRulesSectionTestId.AutonomyLink);
    expect(link).toHaveTextContent("Nastavit v Úrovních autonomie");
    await userEvent.click(link);
    expect(push).toHaveBeenCalledWith("/governance/autonomy");
  });

  it("renders the system rules in the columns of their computed decisions", () => {
    setRules([
      { id: "floor-pr.merge", name: "Merge PR", system: true, decision: "deny", match: [] },
      { id: "floor-git.push", name: "Push", system: true, decision: "allow", match: [] },
      { id: "floor-deploy", name: "Deploy", system: true, decision: "ask", match: [] },
    ]);
    render(<GateRulesSection />);
    expect(within(cell("global", "deny")).getByText("Merge PR")).toBeInTheDocument();
    expect(within(cell("global", "allow")).getByText("Push")).toBeInTheDocument();
    expect(within(cell("global", "ask")).getByText("Deploy")).toBeInTheDocument();
  });
});

describe("GateRulesSection — matrix", () => {
  it("puts each rule badge in its decision column of the global row, name only", () => {
    setRules([
      rule,
      { id: "d1", name: "Deny one", match: [{ type: "scope", scope: "*" }], decision: "deny" },
    ]);
    render(<GateRulesSection />);
    for (const d of ["deny", "ask", "notify", "allow"])
      expect(screen.getByTestId(`lane-matrix-head-${d}`)).toBeInTheDocument();
    expect(
      within(cell("global", "ask")).getByTestId("gate-rules-badge-push-main"),
    ).toHaveTextContent("Push do main");
    expect(within(cell("global", "deny")).getByText("Deny one")).toBeInTheDocument();
    expect(within(cell("global", "notify")).queryByText(/./)).not.toBeInTheDocument();
  });

  it("project rows stay hidden until expanded, and then inherit the global badges", async () => {
    hooks.projects = [{ id: "p1", name: "Alpha" }];
    render(<GateRulesSection />);
    expect(screen.queryByTestId("lane-matrix-row-project-p1")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(`${GateRulesSectionTestId.Expand}-global`));
    expect(within(cell("project-p1", "ask")).getByText("Push do main")).toBeInTheDocument();
  });

  it("the show-all control sits under the last project row, not in the global header", async () => {
    hooks.projects = [
      { id: "p1", name: "Alpha" },
      { id: "p2", name: "Beta" },
    ];
    render(<GateRulesSection />);
    const expand = () => screen.getByTestId(`${GateRulesSectionTestId.Expand}-global`);
    const header = screen.getByTestId("lane-matrix-row-head-global");
    expect(within(header).queryByTestId(`${GateRulesSectionTestId.Expand}-global`)).toBeNull();
    expect(header.closest("tr")?.nextElementSibling).toContainElement(expand());
    await userEvent.click(expand());
    expect(screen.getByTestId("lane-matrix-row-project-p1")).toBeInTheDocument();
    expect(screen.getByTestId("lane-matrix-row-project-p2").nextElementSibling).toContainElement(
      expand(),
    );
  });

  it("a project whose policy adds always-ask verbs shows even while collapsed", () => {
    hooks.projects = [{ id: "p1", name: "Alpha", autonomy_policy: { always_ask: ["reply"] } }];
    render(<GateRulesSection />);
    expect(within(cell("project-p1", "ask")).getByText("reply")).toBeInTheDocument();
  });
});

describe("GateRulesSection — tooltips", () => {
  it("focusing a global badge explains the decision, and the description when set", async () => {
    setRules([{ ...rule, desc: "Never push straight to main." }]);
    render(<GateRulesSection />);
    expect(screen.queryByTestId(TooltipTestId.Content)).not.toBeInTheDocument();
    await userEvent.hover(screen.getByTestId("gate-rules-badge-push-main"));
    const tip = screen.getByTestId(TooltipTestId.Content);
    expect(tip).toHaveTextContent("Never push straight to main.");
    expect(tip).toHaveTextContent("git.push");
    expect(tip).toHaveTextContent("Zastaví se a počká na tvoje schválení.");
  });

  it("an always-ask verb on a project row gets the ask explainer", async () => {
    hooks.projects = [{ id: "p1", name: "Alpha", autonomy_policy: { always_ask: ["reply"] } }];
    render(<GateRulesSection />);
    await userEvent.hover(screen.getByTestId("gate-rules-project-badge-p1-ask-reply"));
    expect(screen.getByTestId(TooltipTestId.Content)).toHaveTextContent(
      "Zastaví se a počká na tvoje schválení.",
    );
  });
});
