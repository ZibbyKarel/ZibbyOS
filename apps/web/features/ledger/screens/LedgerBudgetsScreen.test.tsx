import type { Company, Project, ProjectBudgetStatus, TaskRun } from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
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

  it("lists held tasks read-only, linking to the approval or the run", () => {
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
    expect(held.querySelector("button")).toBeNull();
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
});
