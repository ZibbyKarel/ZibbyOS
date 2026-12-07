import { renderWithProviders as render, screen, within } from "../../../test/render";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GlobalGateRule } from "@zibby/contracts";
import { TooltipTestId } from "@zibby/design-system";
import { GateRulesSection, GateRulesSectionTestId } from "./GateRulesSection";
import { RuleModalTestId } from "./RuleModal";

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
    remove: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateError: null as unknown,
  },
}));

vi.mock("../queries", () => ({ useGateRulesQuery: () => hooks.rules }));
vi.mock("../mutations", () => ({
  useCreateGateRuleMutation: () => ({
    mutate: hooks.create,
    isPending: false,
    error: null,
    reset: vi.fn(),
  }),
  useUpdateGateRuleMutation: () => ({
    mutate: hooks.update,
    isPending: false,
    error: hooks.updateError,
    reset: vi.fn(),
  }),
  useDeleteGateRuleMutation: () => ({ mutate: hooks.remove, isPending: false }),
}));
vi.mock("../../projects", () => ({ useProjectsQuery: () => ({ data: hooks.projects }) }));

const setRules = (data: GlobalGateRule[]) => {
  hooks.rules = { data, isPending: false, isError: false, refetch: vi.fn() };
};
const cell = (row: string, column: string) =>
  screen.getByTestId(`lane-matrix-cell-${row}-${column}`);

beforeEach(() => {
  setRules([rule]);
  hooks.projects = [];
  hooks.remove.mockClear();
  hooks.update.mockClear();
  hooks.updateError = null;
});

describe("GateRulesSection — save errors", () => {
  it("a 409 on a system rule shows why in the open editor", async () => {
    hooks.updateError = { status: 409, body: { message: "system" } };
    render(<GateRulesSection />);
    await userEvent.click(screen.getByTestId(`${GateRulesSectionTestId.Badge}-push-main`));
    expect(screen.getByTestId(RuleModalTestId.Error)).toHaveTextContent(
      "Systémová pravidla se nastavují v Úrovních autonomie.",
    );
    expect(screen.getByTestId(RuleModalTestId.Error)).toHaveRole("alert");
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
    expect(within(cell("global", "notify")).queryByRole("button")).not.toBeInTheDocument();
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

describe("GateRulesSection — editing", () => {
  it("saving a system rule from its editor never sends the system flag", async () => {
    setRules([{ ...rule, id: "floor-push", system: true, resolve: { type: "human" } }]);
    render(<GateRulesSection />);
    await userEvent.click(screen.getByTestId("gate-rules-badge-floor-push"));
    await userEvent.click(screen.getByRole("button", { name: "Uložit pravidlo" }));
    const body = hooks.update.mock.calls[0]![0].body;
    expect(body).toMatchObject({ decision: "ask" });
    expect(body).not.toHaveProperty("system");
  });

  it("preserves an existing department tag on edit", async () => {
    setRules([{ ...rule, decision: "allow", department: "dev" }]);
    render(<GateRulesSection />);
    await userEvent.click(screen.getByTestId("gate-rules-badge-push-main"));
    await userEvent.click(screen.getByRole("button", { name: "Uložit pravidlo" }));
    expect(hooks.update.mock.calls[0]![0].body.department).toBe("dev");
  });
});

describe("GateRulesSection — delete (Law 1: never a system rule)", () => {
  it("an operator rule is deleted from its editor after a confirm dialog", async () => {
    render(<GateRulesSection />);
    await userEvent.click(screen.getByTestId("gate-rules-badge-push-main"));
    await userEvent.click(screen.getByTestId(RuleModalTestId.Delete));
    expect(screen.getByText("Smazat pravidlo?")).toBeInTheDocument();
    expect(hooks.remove).not.toHaveBeenCalled();
    const confirm = screen.getAllByRole("button", { name: "Smazat" }).at(-1)!;
    await userEvent.click(confirm);
    expect(hooks.remove).toHaveBeenCalledWith({ params: { id: "push-main" } });
  });

  it("cancelling the confirm dialog never removes the rule", async () => {
    render(<GateRulesSection />);
    await userEvent.click(screen.getByTestId("gate-rules-badge-push-main"));
    await userEvent.click(screen.getByTestId(RuleModalTestId.Delete));
    await userEvent.click(screen.getByRole("button", { name: "Zrušit" }));
    expect(hooks.remove).not.toHaveBeenCalled();
  });

  it("a system rule's editor offers no delete", async () => {
    setRules([{ ...rule, id: "floor-push", system: true }]);
    render(<GateRulesSection />);
    await userEvent.click(screen.getByTestId("gate-rules-badge-floor-push"));
    expect(screen.queryByTestId(RuleModalTestId.Delete)).not.toBeInTheDocument();
  });
});
