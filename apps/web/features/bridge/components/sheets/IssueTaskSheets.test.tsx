import {
  AnchoredSheetTestId,
  MarkdownTestId,
  MetricStripTestId,
  SheetPartsTestId,
  StatCellTestId,
} from "@zibby/design-system";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders, screen, within } from "../../../../test/render";
import { EntityRunListTestId } from "../../../runs/components/EntityRunList";
import { IssueSheet, IssueSheetTestId } from "./IssueSheet";
import { ApprovalNeedTestId } from "./ApprovalNeed";
import { TaskSheet } from "./TaskSheet";

const { hooks, approve, push, openNewTask } = vi.hoisted(() => ({
  hooks: {
    prs: [] as unknown[],
    items: [] as unknown[],
    task: undefined as unknown,
    approvals: [] as unknown[],
  },
  approve: vi.fn(),
  push: vi.fn(),
  openNewTask: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("../../../inbox/queries", () => ({
  useInboxItemsQuery: () => ({ data: { items: hooks.items, epics: [] } }),
  useInboxPrsQuery: () => ({ data: { prs: hooks.prs, errors: [] } }),
}));
vi.mock("../../../teams", () => ({ useTeamsQuery: () => ({ data: [] }) }));
vi.mock("../../../tasks", () => ({
  useTaskQuery: () => ({ data: hooks.task }),
  useNewTask: () => ({ open: openNewTask }),
}));
vi.mock("../../../approvals", () => ({
  useApprovalsQuery: () => ({ data: hooks.approvals }),
  useApproveMutation: () => ({ mutate: approve, isPending: false }),
  useRejectMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

const anchor = {
  side: "r",
  left: 400,
  width: 800,
  top: 0,
  height: 700,
  eL: -2,
  eT: 40,
  eH: 30,
} as const;

const item = (lifecycle: string) => ({
  id: "i1",
  projectId: "p",
  name: "Fix login",
  description: "Line one\n\nLine **two** <b>raw</b>",
  lifecycle,
  source: { kind: "jira", externalKey: "ZB-1", url: "https://jira.test/ZB-1" },
  project: { id: "p", name: "Shop" },
  runs: [],
  hidden: false,
  updatedAt: "2026-01-01T00:00:00.000Z",
});

afterEach(() => {
  hooks.items = [];
  hooks.prs = [];
  hooks.approvals = [];
  approve.mockReset();
  push.mockReset();
  openNewTask.mockReset();
});

describe("IssueSheet", () => {
  it("offers process for a new item (opens the new-task sheet linked to the issue); the title links to the source", () => {
    const onClose = vi.fn();
    hooks.items = [item("todo")];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={onClose} />);
    expect(screen.getByTestId(AnchoredSheetTestId.Title)).toHaveTextContent("Fix login");
    const link = screen.getByTestId(AnchoredSheetTestId.TitleLink);
    expect(link).toHaveAttribute("href", "https://jira.test/ZB-1");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.queryByText(/Otevřít v Jira/)).toBeNull();
    fireEvent.click(screen.getByText("Zpracovat do úkolu"));
    expect(onClose).toHaveBeenCalled();
    expect(openNewTask).toHaveBeenCalledWith({ issue: expect.objectContaining({ id: "i1" }) });
  });

  it("shows the issue key in the eyebrow with a copy button", () => {
    hooks.items = [item("todo")];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    expect(screen.getByTestId(AnchoredSheetTestId.CopyId)).toHaveTextContent("ZB-1");
    expect(screen.getByTestId(AnchoredSheetTestId.CopyId)).toHaveAccessibleName(
      "Copy ZB-1", // DS default; DetailSheet passes the i18n label through `frame`
    );
  });

  it("shows the source status instead of the ZIBBY state for new/running", () => {
    hooks.items = [{ ...item("todo"), sourceStatus: { name: "To Do", done: false } }];
    const { unmount } = renderWithProviders(
      <IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />,
    );
    expect(screen.getAllByText(/To Do/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Nové ve zdroji/)).toBeNull();
    expect(screen.queryByText(/ZIBBY ·/)).toBeNull();
    unmount();
    hooks.items = [{ ...item("running"), sourceStatus: { name: "In Progress", done: false } }];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    expect(screen.getAllByText(/In Progress/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Běží/)).toBeNull();
  });

  it("summarises state, project and last change in the run detail's metric strip", () => {
    hooks.items = [{ ...item("failed"), sourceStatus: { name: "In Progress", done: false } }];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    const strip = screen.getByTestId(IssueSheetTestId.Summary);
    const ids = within(strip)
      .getAllByTestId(/^metric-strip-item-/)
      .map((el) => el.getAttribute("data-testid"));
    expect(ids).toEqual(
      ["state", "zibby", "project", "updated"].map((id) => `${MetricStripTestId.Item}-${id}`),
    );
    expect(screen.getByTestId(`${MetricStripTestId.Item}-state`)).toHaveTextContent("In Progress");
    expect(screen.getByTestId(`${MetricStripTestId.Item}-project`)).toHaveTextContent("Shop");
    expect(screen.queryByTestId(StatCellTestId.Root)).toBeNull();
  });

  it("drops the ZIBBY column when the source state already says it", () => {
    hooks.items = [{ ...item("todo"), sourceStatus: { name: "To Do", done: false } }];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    expect(screen.queryByTestId(`${MetricStripTestId.Item}-zibby`)).toBeNull();
    expect(
      within(screen.getByTestId(MetricStripTestId.Root)).getAllByTestId(/^metric-strip-item-/),
    ).toHaveLength(3);
  });

  it("new item without source status shows no state tag", () => {
    hooks.items = [item("todo")];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    expect(screen.queryByText(/Nové ve zdroji/)).toBeNull();
    expect(screen.queryByText(/ZIBBY ·/)).toBeNull();
  });

  it("plain title without a source url", () => {
    hooks.items = [{ ...item("todo"), source: { kind: "jira", externalKey: "ZB-1" } }];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    expect(screen.queryByTestId(AnchoredSheetTestId.TitleLink)).toBeNull();
  });

  it("renders the description as markdown with raw HTML escaped", () => {
    hooks.items = [item("todo")];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    expect(screen.getByTestId(MarkdownTestId.Strong)).toHaveTextContent("two");
    expect(screen.getByTestId(MarkdownTestId.Root)).toHaveTextContent("<b>raw</b>");
  });

  it("shows the fallback when the item has no description", () => {
    hooks.items = [{ ...item("todo"), description: "  \n " }];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    expect(screen.queryByTestId(MarkdownTestId.Root)).toBeNull();
    expect(screen.getByText("Zdroj nemá žádný popis.")).toBeInTheDocument();
  });

  it("has no process action once the issue has a run, even back in todo (todo-20)", () => {
    hooks.items = [
      {
        ...item("todo"),
        runs: [{ taskId: "t1", startedAt: "2026-01-01T00:00:00.000Z", outcome: "failed" }],
      },
    ];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    expect(screen.queryByText("Zpracovat do úkolu")).toBeNull();
  });

  it("still offers process for a running item without a run or PR (todo-14)", () => {
    hooks.items = [item("running")];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    fireEvent.click(screen.getByText("Zpracovat do úkolu"));
    expect(openNewTask).toHaveBeenCalledWith({ issue: expect.objectContaining({ id: "i1" }) });
  });

  const withRuns = () => ({
    ...item("running"),
    runs: [
      { taskId: "t1", startedAt: "2026-01-01T00:00:00.000Z", outcome: "failed" },
      {
        taskId: "t2",
        runRef: "run-2",
        startedAt: "2026-01-02T00:00:00.000Z",
        outcome: "awaiting-merge",
        prNumber: 7,
        prUrl: "https://github.com/a/b/pull/7",
      },
    ],
  });

  it("lists runs newest first with the latest marked and opens a run", () => {
    hooks.items = [withRuns()];
    const onOpen = vi.fn();
    renderWithProviders(
      <IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} onOpen={onOpen} />,
    );
    const rows = screen.getAllByTestId(EntityRunListTestId.Row);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("#7");
    expect(rows[0]).toHaveAttribute("data-latest", "true");
    expect(rows[1]).not.toHaveAttribute("data-latest");
    fireEvent.click(rows[0]!);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: "run", id: "run-2" }));
  });

  it("opens the PR sheet when the PR is on the board, else links to GitHub", () => {
    hooks.items = [withRuns()];
    hooks.prs = [{ url: "https://github.com/a/b/pull/7" }];
    const onOpen = vi.fn();
    const { unmount } = renderWithProviders(
      <IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} onOpen={onOpen} />,
    );
    fireEvent.click(screen.getByText("#7 →"));
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "pr", id: "https://github.com/a/b/pull/7" }),
    );
    unmount();
    hooks.prs = [];
    renderWithProviders(
      <IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} onOpen={onOpen} />,
    );
    expect(screen.getByText("#7").closest("a")).toHaveAttribute(
      "href",
      "https://github.com/a/b/pull/7",
    );
  });

  it("hides the runs section without runs", () => {
    hooks.items = [item("todo")];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    expect(screen.queryByTestId(EntityRunListTestId.Root)).toBeNull();
  });

  const blockLabels = () =>
    screen.getAllByTestId(SheetPartsTestId.BlockLabel).map((el) => el.textContent);

  it("puts runs and details right below the header, above the description", () => {
    hooks.items = [withRuns()];
    const { unmount } = renderWithProviders(
      <IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />,
    );
    expect(blockLabels()).toEqual(["Běhy", "Detaily", "Popis"]);
    unmount();
    hooks.items = [item("todo")];
    renderWithProviders(<IssueSheet anchor={anchor} id="p/i1" onClose={() => {}} />);
    expect(blockLabels()).toEqual(["Detaily", "Popis"]);
  });
});

describe("TaskSheet", () => {
  it("shows subtask cards and the pending approval of a subtask run with working APPROVE", () => {
    hooks.task = {
      id: "task-abcd",
      title: "Build it",
      text: "Build the thing",
      createdAt: "2026-01-01T00:00:00.000Z",
      status: "dispatched",
      subtasks: [
        { taskId: "s1", department: "engineering", state: "working", runRef: "run-1" },
        { taskId: "s2", department: "qa", state: "thinking" },
      ],
    };
    hooks.approvals = [
      {
        id: "ap-9",
        runId: "run-1",
        kind: "workflow",
        skill: "x",
        action: "run",
        detail: "Go?",
        text: "Go?",
        requestedAt: new Date().toISOString(),
      },
    ];
    renderWithProviders(<TaskSheet anchor={anchor} id="task-abcd" onClose={() => {}} />);
    expect(screen.getAllByTestId(StatCellTestId.Root)).toHaveLength(2);
    fireEvent.click(screen.getByTestId(ApprovalNeedTestId.Approve));
    expect(approve).toHaveBeenCalledWith({ params: { id: "ap-9" }, body: {} });
  });
});
