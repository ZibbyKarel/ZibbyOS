import type { Company, Project, ProjectBudgetStatus, TaskRun } from "@zibby/contracts";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { OperatorTokenNoticeTestId } from "../../ai-providers";
import { LedgerBudgetsScreen, LedgerBudgetsScreenTestId } from "./LedgerBudgetsScreen";

const { hooks } = vi.hoisted(() => ({
  hooks: {
    projectRows: [] as ProjectBudgetStatus[],
    windowResets: undefined as { daily: number; weekly: number; monthly: number } | undefined,
    companies: [] as Company[],
    projects: [] as Project[],
    runs: [] as TaskRun[],
  },
}));

const { release, update } = vi.hoisted(() => ({
  release: { mutateAsync: vi.fn(), isPending: false },
  update: { mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false, error: null as unknown },
}));
vi.mock("../mutations", () => ({ useReleaseHeldTaskMutation: () => release }));
vi.mock("../../projects/mutations", () => ({ useUpdateProjectMutation: () => update }));

vi.mock("../../projects/queries/useBudgetQuery", () => ({
  useBudgetQuery: () => ({
    data: { projects: hooks.projectRows, windowResets: hooks.windowResets },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("../../companies/queries", () => ({
  useCompaniesQuery: () => ({
    data: hooks.companies,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("../../projects/queries", () => ({
  useProjectsQuery: () => ({
    data: hooks.projects,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("../../bridge/widgets/AiUsageSection", () => ({ AiUsageSection: () => null }));
vi.mock("../../runs/queries/useRunsQuery", () => ({
  useRunsQuery: () => ({
    runs: hooks.runs,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

function projectRow(over: Partial<ProjectBudgetStatus> = {}): ProjectBudgetStatus {
  return {
    projectId: "p_1",
    name: "Website",
    daily: { used: 3, cap: 10 },
    weekly: { used: 5, cap: 40 },
    running: 0,
    queued: 0,
    held: 0,
    ...over,
  };
}

function run(over: Partial<TaskRun> = {}): TaskRun {
  return {
    runId: "r_1",
    kind: "agent",
    owner: "coder",
    status: "done",
    pct: 100,
    title: "",
    prompt: "",
    project: "",
    startedAt: new Date().toISOString(),
    logBase: "agents",
    ...over,
  } as TaskRun;
}

describe("LedgerBudgetsScreen (ZB-10)", () => {
  beforeEach(() => {
    hooks.projectRows = [];
    hooks.windowResets = undefined;
    hooks.companies = [];
    hooks.projects = [];
    hooks.runs = [];
    release.mutateAsync.mockReset().mockResolvedValue({ status: 200 });
    update.mutateAsync.mockReset().mockResolvedValue({ status: 200 });
    update.mutate.mockReset();
    update.error = null;
  });

  it("renders the global windows, one company/project table and the department table", () => {
    hooks.projectRows = [projectRow({ projectId: "p_1", name: "Website" })];
    hooks.projects = [{ id: "p_1", name: "Website", companyId: "c_1" } as Project];
    hooks.companies = [{ id: "c_1", name: "Acme" } as Company];
    hooks.runs = [run({ department: "dev", costUsd: 4.5 })];

    render(<LedgerBudgetsScreen />);

    expect(screen.getByTestId(LedgerBudgetsScreenTestId.Root)).toBeInTheDocument();
    expect(screen.getByTestId(LedgerBudgetsScreenTestId.GlobalGrid)).toBeInTheDocument();
    expect(screen.getByTestId(LedgerBudgetsScreenTestId.EntityTable)).toBeInTheDocument();
    expect(screen.getByTestId(LedgerBudgetsScreenTestId.DepartmentTable)).toBeInTheDocument();
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.getByText("Website")).toBeInTheDocument();
    expect(screen.queryByTestId(LedgerBudgetsScreenTestId.ExhaustedNotice)).not.toBeInTheDocument();
  });

  it("lists a project with no known company and marks a held one, with the exhausted notice", () => {
    hooks.projectRows = [projectRow({ daily: { used: 10, cap: 10 }, held: 2 })];
    hooks.projects = [{ id: "p_1", name: "Website" } as Project];

    render(<LedgerBudgetsScreen />);

    expect(screen.getByText("Website")).toBeInTheDocument();
    expect(screen.getByTestId(LedgerBudgetsScreenTestId.ExhaustedTag)).toBeInTheDocument();
    expect(screen.getByTestId(LedgerBudgetsScreenTestId.ExhaustedNotice)).toHaveRole("alert");
  });

  it("shows the empty states when there are no companies or projects", () => {
    hooks.projectRows = [];
    hooks.projects = [];
    hooks.companies = [];
    hooks.runs = [];

    render(<LedgerBudgetsScreen />);

    expect(screen.getByTestId(LedgerBudgetsScreenTestId.Root)).toBeInTheDocument();
    expect(screen.queryByTestId(LedgerBudgetsScreenTestId.EntityTable)).not.toBeInTheDocument();
  });

  it("an uncapped busy project never makes the capped total look exhausted", () => {
    hooks.projectRows = [
      projectRow({ projectId: "p_1", name: "Capped", daily: { used: 2, cap: 10 } }),
      projectRow({ projectId: "p_2", name: "Uncapped", daily: { used: 50 } }),
    ];

    render(<LedgerBudgetsScreen />);

    expect(screen.queryByTestId(LedgerBudgetsScreenTestId.ExhaustedNotice)).not.toBeInTheDocument();
    expect(screen.queryByTestId(LedgerBudgetsScreenTestId.ExhaustedTag)).not.toBeInTheDocument();
  });

  it("lists held tasks, linking to the approval or the run", () => {
    hooks.runs = [
      run({
        runId: "r_held",
        status: "held",
        title: "Fix login",
        heldReason: "Daily cap reached",
        approvalId: "ap_1",
      }),
      run({ runId: "r_held2", status: "held", title: "Write docs" }),
      run({ runId: "r_done", title: "Done one" }),
    ];

    render(<LedgerBudgetsScreen />);

    const held = screen.getByTestId(LedgerBudgetsScreenTestId.HeldTasks);
    expect(held).toHaveTextContent("Fix login");
    expect(held).toHaveTextContent("Daily cap reached");
    expect(held).not.toHaveTextContent("Done one");
    const hrefs = [...held.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/activity/approvals?approval=ap_1");
    expect(hrefs).toContain("/activity/runs/r_held2");
    // Release is an explicit control per row; nothing is released without a click + confirm.
    expect(screen.getByTestId(`${LedgerBudgetsScreenTestId.Release}-r_held`)).toBeInTheDocument();
    expect(release.mutateAsync).not.toHaveBeenCalled();
  });

  it("releases one held task only after a confirmation naming it and the limit", async () => {
    hooks.runs = [run({ runId: "t_1", status: "held", title: "Fix login" })];
    render(<LedgerBudgetsScreen />);

    await userEvent.click(screen.getByTestId(`${LedgerBudgetsScreenTestId.Release}-t_1`));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Fix login");
    expect(dialog).toHaveTextContent("nad dnešní limit");
    expect(release.mutateAsync).not.toHaveBeenCalled();
    // One task → no "Release all".
    expect(screen.queryByTestId(LedgerBudgetsScreenTestId.ReleaseAll)).not.toBeInTheDocument();

    await userEvent.click(within(dialog).getByTestId(LedgerBudgetsScreenTestId.Confirm));
    expect(release.mutateAsync).toHaveBeenCalledTimes(1);
    expect(release.mutateAsync).toHaveBeenCalledWith({ params: { taskId: "t_1" } });
  });

  it("cancelling the confirmation releases nothing", async () => {
    hooks.runs = [run({ runId: "t_1", status: "held", title: "Fix login" })];
    render(<LedgerBudgetsScreen />);
    await userEvent.click(screen.getByTestId(`${LedgerBudgetsScreenTestId.Release}-t_1`));
    await userEvent.click(within(screen.getByRole("dialog")).getByText("Zrušit"));
    expect(release.mutateAsync).not.toHaveBeenCalled();
  });

  it("release all confirms once with the count and calls the per-task route for each", async () => {
    hooks.runs = [
      run({ runId: "t_1", status: "held", title: "One" }),
      run({ runId: "t_2", status: "held", title: "Two" }),
    ];
    render(<LedgerBudgetsScreen />);

    await userEvent.click(screen.getByTestId(LedgerBudgetsScreenTestId.ReleaseAll));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("2 pozdržené úkoly");
    await userEvent.click(within(dialog).getByTestId(LedgerBudgetsScreenTestId.Confirm));
    expect(release.mutateAsync.mock.calls).toEqual([
      [{ params: { taskId: "t_1" } }],
      [{ params: { taskId: "t_2" } }],
    ]);
  });

  it("a 401 on release shows the operator-token notice", async () => {
    release.mutateAsync.mockRejectedValue({ status: 401, body: { message: "token" } });
    hooks.runs = [run({ runId: "t_1", status: "held", title: "Fix login" })];
    render(<LedgerBudgetsScreen />);
    await userEvent.click(screen.getByTestId(`${LedgerBudgetsScreenTestId.Release}-t_1`));
    await userEvent.click(screen.getByTestId(LedgerBudgetsScreenTestId.Confirm));
    expect(await screen.findByTestId(OperatorTokenNoticeTestId.Root)).toBeInTheDocument();
  });

  it("captions a capped window with its reset time only when the API sends one", () => {
    hooks.projectRows = [projectRow()];
    const { unmount } = render(<LedgerBudgetsScreen />);
    expect(screen.queryByText(/obnoví se za/)).not.toBeInTheDocument();
    unmount();

    hooks.windowResets = {
      daily: Date.now() + 2 * 3_600_000 + 60_000,
      weekly: Date.now() + 3 * 86_400_000 + 60_000,
      monthly: Date.now() + 10 * 86_400_000 + 60_000,
    };
    render(<LedgerBudgetsScreen />);
    expect(screen.getByText(/obnoví se za 2h/)).toBeInTheDocument();
    expect(screen.queryByTestId(LedgerBudgetsScreenTestId.HeldTasks)).not.toBeInTheDocument();
  });

  describe("cap editing on a project row", () => {
    const capCell = (window: string) =>
      screen.getByTestId(`${LedgerBudgetsScreenTestId.Cap}-p_1-${window}`);

    beforeEach(() => {
      hooks.projectRows = [projectRow({ daily: { used: 3, cap: 10 } })];
      hooks.projects = [
        { id: "p_1", name: "Website", budget: { dailyRuns: 10, weeklyRuns: 40 } } as Project,
      ];
    });

    it("lowering saves directly with the whole own budget (same write as the detail)", async () => {
      render(<LedgerBudgetsScreen />);
      await userEvent.click(capCell("daily"));
      const input = screen.getByTestId(`${LedgerBudgetsScreenTestId.Cap}-p_1-daily-input`);
      await userEvent.clear(input);
      await userEvent.type(input, "6{Enter}");
      expect(update.mutateAsync).toHaveBeenCalledTimes(1);
      expect(update.mutateAsync).toHaveBeenCalledWith({
        params: { id: "p_1" },
        body: { budget: { dailyRuns: 6, weeklyRuns: 40 } },
      });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("editing the daily cap keeps the ticket caps", async () => {
      const ticketCaps = { wipLimit: 2, ticketMaxAttempts: 3, ticketCostCapUsd: 4 };
      hooks.projects = [
        { id: "p_1", name: "Website", budget: { dailyRuns: 10, ...ticketCaps } } as Project,
      ];
      render(<LedgerBudgetsScreen />);
      await userEvent.click(capCell("daily"));
      const input = screen.getByTestId(`${LedgerBudgetsScreenTestId.Cap}-p_1-daily-input`);
      await userEvent.clear(input);
      await userEvent.type(input, "5{Enter}");
      expect(update.mutateAsync).toHaveBeenCalledWith({
        params: { id: "p_1" },
        body: { budget: { dailyRuns: 5, ...ticketCaps } },
      });
    });

    it("Escape cancels without saving", async () => {
      render(<LedgerBudgetsScreen />);
      await userEvent.click(capCell("daily"));
      const input = screen.getByTestId(`${LedgerBudgetsScreenTestId.Cap}-p_1-daily-input`);
      await userEvent.clear(input);
      await userEvent.type(input, "6{Escape}");
      expect(update.mutateAsync).not.toHaveBeenCalled();
      expect(update.mutate).not.toHaveBeenCalled();
    });

    it("raising asks once, stating old → new, and saves only on confirm", async () => {
      render(<LedgerBudgetsScreen />);
      await userEvent.click(capCell("daily"));
      const input = screen.getByTestId(`${LedgerBudgetsScreenTestId.Cap}-p_1-daily-input`);
      await userEvent.clear(input);
      await userEvent.type(input, "25{Enter}");
      const dialog = screen.getByRole("dialog");
      expect(dialog).toHaveTextContent("10 → 25");
      expect(update.mutateAsync).not.toHaveBeenCalled();
      expect(update.mutate).not.toHaveBeenCalled();

      await userEvent.click(within(dialog).getByTestId(LedgerBudgetsScreenTestId.Confirm));
      expect(update.mutate).toHaveBeenCalledWith(
        { params: { id: "p_1" }, body: { budget: { dailyRuns: 25, weeklyRuns: 40 } } },
        expect.anything(),
      );
    });

    it("an invalid value does not save", async () => {
      render(<LedgerBudgetsScreen />);
      await userEvent.click(capCell("daily"));
      const input = screen.getByTestId(`${LedgerBudgetsScreenTestId.Cap}-p_1-daily-input`);
      await userEvent.clear(input);
      await userEvent.type(input, "1.5{Enter}");
      expect(update.mutateAsync).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("a 401 on the cap write shows the operator-token notice", () => {
      update.error = { status: 401, body: { message: "token" } };
      render(<LedgerBudgetsScreen />);
      expect(screen.getByTestId(OperatorTokenNoticeTestId.Root)).toBeInTheDocument();
    });

    it("company rows are not edited here (they are sums)", () => {
      hooks.projects = [{ id: "p_1", name: "Website", companyId: "c_1" } as Project];
      hooks.companies = [{ id: "c_1", name: "Acme" } as Company];
      render(<LedgerBudgetsScreen />);
      expect(screen.queryByTestId(`${LedgerBudgetsScreenTestId.Cap}-c_1-daily`)).toBeNull();
      expect(capCell("daily")).toBeInTheDocument();
    });
  });
});
