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

  it("shows the defaults only: one Výchozí row and no project rows (per-node values live in autonomy)", () => {
    hooks.projects = [{ id: "p1", name: "Alpha", autonomy_policy: { always_ask: ["reply"] } }];
    render(<GateRulesSection />);
    expect(screen.getByTestId("lane-matrix-row-head-global")).toHaveTextContent("Výchozí");
    expect(screen.queryByTestId("lane-matrix-row-project-p1")).toBeNull();
    expect(screen.queryByText("reply")).toBeNull();
  });

  it("puts department-tagged rules in their own row, not in Výchozí", () => {
    setRules([rule, { ...rule, id: "dev-push", name: "Dev push", department: "dev" }]);
    render(<GateRulesSection />);
    expect(screen.getByTestId("lane-matrix-row-head-department-dev")).toHaveTextContent(
      "Oddělení dev",
    );
    expect(within(cell("department-dev", "ask")).getByText("Dev push")).toBeInTheDocument();
    expect(within(cell("global", "ask")).queryByText("Dev push")).toBeNull();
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
});
