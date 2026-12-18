import { DataTableTestId, TabsTestId } from "@zibby/design-system";
import type { SubtaskSummary, TaskDetail } from "@zibby/contracts";
import { fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { TaskDetailScreen, TaskDetailScreenTestId } from "./TaskDetailScreen";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/work/tasks/task-1",
}));

const { hooks } = vi.hoisted(() => ({
  hooks: {
    task: undefined as TaskDetail | undefined,
    isPending: false,
    isError: false,
  },
}));
const refetch = vi.fn();
const approveMutate = vi.fn();
const rejectMutate = vi.fn();

vi.mock("../queries", () => ({
  useTaskQuery: () => ({
    data: hooks.task,
    isPending: hooks.isPending,
    isError: hooks.isError,
    refetch,
  }),
}));
vi.mock("../../approvals", () => ({
  useApprovalsQuery: () => ({ data: [] }),
  useApproveMutation: () => ({ mutate: approveMutate }),
  useRejectMutation: () => ({ mutate: rejectMutate }),
}));
vi.mock("../../approvals/approval", () => ({
  HIGH_RISK_TYPES: new Set(),
  formatWaited: () => "1m",
}));
vi.mock("../../departments/queries", () => ({
  useDepartmentsQuery: () => ({ data: undefined }),
  useDepartmentRosterQuery: () => ({ data: undefined }),
}));
vi.mock("../../runs/queries/useRunsQuery", () => ({
  useRunGlyphMap: () => new Map(),
}));
const { runRef } = vi.hoisted(() => ({ runRef: { current: undefined as unknown } }));
vi.mock("../../runs/queries/useTaskRunQuery", () => ({
  useTaskRunQuery: () => ({ data: runRef.current, isPending: false, isError: false }),
}));
vi.mock("../../runs/components/RunDetail", () => ({
  RunDetail: ({ view }: { view: string }) => <div data-testid="run-detail">{view}</div>,
  RunHeaderActions: () => <div data-testid="run-header-actions" />,
}));
vi.mock("../../runs/useRunActions", () => ({
  useRunActions: () => ({
    stop: vi.fn(),
    stopping: false,
    resume: vi.fn(),
    resuming: false,
    remove: vi.fn(),
    deleting: false,
  }),
}));

function subtask(overrides: Partial<SubtaskSummary> = {}): SubtaskSummary {
  return { taskId: "sub_1", state: "working", ...overrides };
}

function task(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    id: "t_1",
    title: "Ship the release",
    text: "Ship the release",
    paths: [],
    toolGrants: [],
    attachments: [],
    scheduledAt: Date.now(),
    status: "done",
    createdAt: "2020-01-01T08:00:00.000Z",
    subtasks: [],
    ...overrides,
  } as TaskDetail;
}

describe("TaskDetailScreen (ZB-04b)", () => {
  beforeEach(() => {
    hooks.task = undefined;
    hooks.isPending = false;
    hooks.isError = false;
    runRef.current = undefined;
    push.mockClear();
    refetch.mockClear();
  });

  it("renders the task title only once and no subtask table without subtasks", () => {
    hooks.task = task();
    render(<TaskDetailScreen taskId="t_1" />);
    expect(screen.getAllByText("Ship the release")).toHaveLength(1);
    expect(screen.queryByTestId(TaskDetailScreenTestId.Subtasks)).not.toBeInTheDocument();
    // No run yet: only the Task tab.
    expect(screen.queryByTestId(`${TabsTestId.Tab}-live`)).not.toBeInTheDocument();
  });

  it("lists subtasks as a dense table and selects one on row click", () => {
    hooks.task = task({
      subtasks: [subtask({ department: "dev", step: 1 }), subtask({ taskId: "sub_2" })],
    });
    render(<TaskDetailScreen taskId="t_1" />);
    const table = screen.getByTestId(TaskDetailScreenTestId.Subtasks);
    expect(table.querySelectorAll(`[data-testid^='${DataTableTestId.Row}']`)).toHaveLength(2);
    expect(screen.getByText("Krok 1")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Podúkol 2"));
    expect(screen.getByText("Podúkol 2").className).toMatch(/semibold|font-semibold|600/);
  });

  it("hosts the run's Live / Input / Output views as tabs once a run exists", () => {
    runRef.current = { runId: "r_1", kind: "agent", status: "running" };
    hooks.task = task({ runRef: "r_1" } as Partial<TaskDetail>);
    render(<TaskDetailScreen taskId="t_1" />);
    expect(screen.getByTestId("run-header-actions")).toBeInTheDocument();
    expect(screen.queryByTestId(`${TabsTestId.Tab}-log`)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId(`${TabsTestId.Tab}-output`));
    expect(screen.getByTestId("run-detail")).toHaveTextContent("output");
  });

  it("navigates back to the tasks list", () => {
    hooks.task = task();
    render(<TaskDetailScreen taskId="t_1" />);
    fireEvent.click(screen.getByText("← Zpět na úkoly"));
    expect(push).toHaveBeenCalledWith("/activity/runs");
  });
});
