import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AutopilotStatus } from "@zibby/contracts";
import { LaneMatrixTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OPERATOR_TOKEN_STORAGE_KEY } from "../../../state/operatorToken";
import { AlwaysAskListTestId } from "../components/AlwaysAskList";
import { AutonomyMatrixTestId } from "../components/AutonomyMatrix";
import { renderAutonomy } from "../test/renderAutonomy";
import { AutonomyScreen, AutonomyScreenTestId } from "./AutonomyScreen";

let status: AutopilotStatus = { paused: false, mode: "manual", pendingApprovals: 2 };
const save = vi.fn();
const mutate = vi.fn();

vi.mock("../../companies", () => ({
  useCompaniesQuery: () => ({ data: [{ id: "acme", name: "Acme" }] }),
}));
vi.mock("../../teams", () => ({
  useTeamsQuery: () => ({ data: [{ id: "web", name: "Web", companyId: "acme" }] }),
}));
vi.mock("../../projects", () => ({
  useProjectsQuery: () => ({ data: [{ id: "shop", name: "Shop", companyId: "acme" }] }),
}));
vi.mock("../../gates", () => ({
  useGateRulesQuery: () => ({
    data: [
      { id: "floor-pr.merge", name: "Merge PR", system: true, decision: "deny", match: [] },
      { id: "floor-deploy", name: "Deploy", system: true, decision: "ask", match: [] },
      { id: "floor-pr.open", name: "Otevření PR", system: true, decision: "notify", match: [] },
      { id: "gr-push-main", name: "Push do main", decision: "ask", match: [] },
    ],
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../queries", () => ({ useAutopilotQuery: () => ({ data: status }) }));
vi.mock("../mutations", () => ({
  useSetAutopilotMutation: () => ({ mutate, isPending: false }),
}));
vi.mock("../hooks/useSaveAutomation", () => ({ useSaveAutomation: () => save }));

beforeEach(() => {
  save.mockReset().mockResolvedValue("ok");
  mutate.mockReset();
  localStorage.setItem(OPERATOR_TOKEN_STORAGE_KEY, "zby_op_x");
  status = {
    paused: false,
    mode: "manual",
    pendingApprovals: 2,
    automation: {
      companies: { acme: { autoReview: "auto" } },
      teams: {},
      projects: {},
    },
  };
});

const expandAcme = () =>
  userEvent.click(screen.getByTestId(`${AutonomyMatrixTestId.Expand}-company:acme`));

const chip = (node: string, key: string, column: "semi" | "auto") =>
  screen.getByTestId(`${AutonomyMatrixTestId.Chip}-${node}-${key}-${column}`);

describe("AutonomyScreen", () => {
  it("shows two additive columns with the effective levels, exceptions and manual lists", async () => {
    renderAutonomy(<AutonomyScreen />);
    await expandAcme();
    expect(screen.getByTestId(`${LaneMatrixTestId.Head}-semi`)).toHaveTextContent("Poloautomat");
    expect(screen.getByTestId(`${LaneMatrixTestId.Head}-auto`)).toHaveTextContent("Automat");
    // acme raises review to auto -> both columns, with a dot; everything else stays Ručně
    expect(chip("company:acme", "autoReview", "semi")).toHaveAttribute("aria-pressed", "true");
    expect(chip("company:acme", "autoReview", "auto")).toHaveAttribute("aria-pressed", "true");
    expect(chip("company:acme", "autoReview", "auto")).toHaveAccessibleName(
      "Code review, výjimka proti výchozímu Ručně",
    );
    // the sixth capability renders its chip
    expect(chip("company:acme", "autoDecideGoals", "semi")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    // the team inherits the company
    expect(chip("team:web", "autoReview", "auto")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId(`${AutonomyMatrixTestId.Manual}-team:web`)).toHaveTextContent(
      "Ručně: Připomínky z review, Implementace, Komunikace, Oprava CI, Spouštění a rozhodování cílů",
    );
    expect(screen.getByTestId(`${AutonomyMatrixTestId.InheritAll}-company:acme`)).toBeVisible();
    expect(screen.queryByTestId(`${AutonomyMatrixTestId.InheritAll}-team:web`)).toBeNull();
    expect(screen.queryByTestId(AutonomyScreenTestId.Unlock)).toBeNull();
  });

  it("builds the always-ask list from the locked system ask/deny gate rules", () => {
    renderAutonomy(<AutonomyScreen />);
    const chips = screen.getAllByTestId(AlwaysAskListTestId.Chip).map((c) => c.textContent);
    expect(chips).toEqual(["Merge PR", "Deploy"]);
    expect(screen.getByTestId(AutonomyScreenTestId.GatesLink)).toHaveTextContent(
      "Pravidla v Gates",
    );
  });

  it("has no default row, and the intro says the default is Ručně", () => {
    renderAutonomy(<AutonomyScreen />);
    expect(screen.queryByTestId(`${LaneMatrixTestId.Row}-global`)).toBeNull();
    expect(screen.queryByText("Výchozí")).toBeNull();
    expect(screen.getByText(/Výchozí je všude Ručně/)).toBeInTheDocument();
  });

  it("renders the stored cells whatever ZIBBY's mode is (the TopBar never changes the table)", () => {
    const pressed = () =>
      ["semi", "auto"].map((c) =>
        chip("company:acme", "autoReview", c as "semi" | "auto").getAttribute("aria-pressed"),
      );
    const { unmount } = renderAutonomy(<AutonomyScreen />);
    const manualMode = pressed();
    unmount();
    status = { ...status, mode: "semi" };
    const second = renderAutonomy(<AutonomyScreen />);
    expect(pressed()).toEqual(manualMode);
    second.unmount();
    status = { ...status, mode: "auto" };
    renderAutonomy(<AutonomyScreen />);
    expect(pressed()).toEqual(["true", "true"]);
  });

  it("toggling a top-level chip saves the tree without a global row, with toast and undo", async () => {
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(chip("company:acme", "autoFixCi", "semi"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const saved = save.mock.calls[0]?.[0];
    expect(saved).not.toHaveProperty("global");
    expect(saved.companies.acme).toEqual({ autoReview: "auto", autoFixCi: "semi" });
    const toast = await screen.findByTestId(AutonomyScreenTestId.Toast);
    expect(toast).toHaveTextContent("Oprava CI · Acme → jen Poloautomat");
    await userEvent.click(within(toast).getByRole("button"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]?.[0].companies.acme).toEqual({ autoReview: "auto" });
  });

  it("Automat on from manual turns Poloautomat on too; Poloautomat off turns Automat off", async () => {
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(chip("company:acme", "autoFixCi", "auto"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0].companies.acme).toEqual({
      autoReview: "auto",
      autoFixCi: "auto",
    });
    expect(await screen.findByTestId(AutonomyScreenTestId.Toast)).toHaveTextContent(
      "zapnut i Poloautomat",
    );
    save.mockClear();
    await userEvent.click(chip("company:acme", "autoReview", "semi"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    // manual equals the implicit root, so the exception disappears
    expect(save.mock.calls[0]?.[0].companies).toEqual({});
  });

  it("setting a team back to its parent's level removes the exception", async () => {
    status = {
      ...status,
      automation: {
        companies: { acme: { autoReview: "semi" } },
        teams: { web: { autoReview: "auto" } },
        projects: {},
      },
    };
    renderAutonomy(<AutonomyScreen />);
    await expandAcme();
    await userEvent.click(chip("team:web", "autoReview", "auto")); // auto -> semi = company's level
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0].teams).toEqual({});
    expect(await screen.findByTestId(AutonomyScreenTestId.Toast)).toHaveTextContent("zase dědí");
  });

  it("toggling a project chip saves projects.<id>, inheriting from its company", async () => {
    renderAutonomy(<AutonomyScreen />);
    await expandAcme();
    // acme sets review to auto, the project inherits it (not from the team)
    expect(chip("project:shop", "autoReview", "auto")).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(chip("project:shop", "autoFixCi", "semi"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0].projects).toEqual({ shop: { autoFixCi: "semi" } });
    expect(save.mock.calls[0]?.[0].teams).toEqual({});
  });

  it("'Dědit vše' on a company clears its cells (back to Ručně)", async () => {
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(screen.getByTestId(`${AutonomyMatrixTestId.InheritAll}-company:acme`));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0].companies).toEqual({});
  });

  it("starts collapsed, expands on click and collapses again", async () => {
    renderAutonomy(<AutonomyScreen />);
    expect(screen.queryByTestId(`${LaneMatrixTestId.Row}-team:web`)).toBeNull();
    await expandAcme();
    expect(screen.getByTestId(`${LaneMatrixTestId.Row}-team:web`)).toBeInTheDocument();
    await expandAcme();
    expect(screen.queryByTestId(`${LaneMatrixTestId.Row}-team:web`)).toBeNull();
  });

  it("the show-all control sits under the last nested row, not in the company header", async () => {
    renderAutonomy(<AutonomyScreen />);
    const expand = () => screen.getByTestId(`${AutonomyMatrixTestId.Expand}-company:acme`);
    const header = screen.getByTestId(`${LaneMatrixTestId.RowHead}-company:acme`);
    expect(within(header).queryByTestId(`${AutonomyMatrixTestId.Expand}-company:acme`)).toBeNull();
    // Collapsed: the control hangs directly under the company.
    expect(header.closest("tr")?.nextElementSibling).toContainElement(expand());
    expect(expand()).toHaveAttribute("aria-expanded", "false");
    await expandAcme();
    expect(expand()).toHaveAttribute("aria-expanded", "true");
    const last = screen.getByTestId(`${LaneMatrixTestId.Row}-project:shop`);
    expect(screen.getByTestId(`${LaneMatrixTestId.Row}-team:web`)).toBeInTheDocument();
    expect(last.nextElementSibling).toContainElement(expand());
  });

  it("a team that differs from its company stays visible while collapsed, with its path", () => {
    status = {
      ...status,
      automation: {
        companies: { acme: { autoReview: "auto" } },
        teams: { web: { autoReview: "manual" } },
        projects: {},
      },
    };
    renderAutonomy(<AutonomyScreen />);
    expect(screen.getByTestId(`${LaneMatrixTestId.Row}-team:web`)).toBeInTheDocument();
    expect(screen.queryByTestId(`${LaneMatrixTestId.Row}-project:shop`)).toBeNull();
    expect(screen.getByTestId(`${AutonomyMatrixTestId.Path}-team:web`)).toHaveTextContent(
      "Pod: Acme",
    );
  });

  it("shows a failure toast when the save is locked (raising needs the token)", async () => {
    save.mockResolvedValue("locked");
    renderAutonomy(<AutonomyScreen />);
    await userEvent.click(chip("company:acme", "autoFixCi", "semi"));
    expect(await screen.findByTestId(AutonomyScreenTestId.Toast)).toHaveTextContent("token");
  });

  it("without a stored token the table stays editable and the unlock field saves one", async () => {
    localStorage.removeItem(OPERATOR_TOKEN_STORAGE_KEY);
    renderAutonomy(<AutonomyScreen />);
    expect(screen.getByTestId(AutonomyScreenTestId.Unlock)).toBeInTheDocument();
    await userEvent.type(screen.getByTestId(AutonomyScreenTestId.UnlockInput), "zby_op_new");
    await userEvent.click(screen.getByTestId(AutonomyScreenTestId.UnlockSave));
    expect(localStorage.getItem(OPERATOR_TOKEN_STORAGE_KEY)).toBe("zby_op_new");
    await waitFor(() => expect(screen.queryByTestId(AutonomyScreenTestId.Unlock)).toBeNull());
  });

  it("when paused it has no pause/resume controls; the matrix is still there", () => {
    status = { ...status, paused: true };
    renderAutonomy(<AutonomyScreen />);
    expect(screen.getByTestId(`${LaneMatrixTestId.Head}-semi`)).toBeInTheDocument();
    for (const id of [
      "autonomy-run-status",
      "autonomy-pause-toggle",
      "autonomy-paused-banner",
      "autonomy-paused-resume",
    ]) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(screen.queryByRole("button", { name: /Pustit|Pozastavit|Obnovit/ })).toBeNull();
  });
});
