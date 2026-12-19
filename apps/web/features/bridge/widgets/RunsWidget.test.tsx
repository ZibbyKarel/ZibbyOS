import { BoardSectionTestId, ProgressTestId, StatusRailTestId } from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen, within } from "../../../test/render";
import type { BridgeWidget } from "../grid/layout";
import type { BridgeWidgetProps } from "./registry";
import { RunsWidget, RunsWidgetTestId } from "./RunsWidget";

const d = vi.hoisted(() => ({
  live: [] as unknown[],
  archived: [] as unknown[],
  liveAt: 0,
  archivedAt: 0,
  approvals: [] as unknown[],
  archivedArgs: [] as unknown[][],
  approve: vi.fn(),
  actions: { pause: vi.fn(), resume: vi.fn(), stop: vi.fn() },
}));
vi.mock("../../runs/useRunActions", () => ({
  useRunActions: () => ({
    ...d.actions,
    pausing: false,
    resuming: false,
    stopping: false,
  }),
}));

vi.mock("../../runs/useLiveRuns", () => ({
  useLiveRunsSnapshot: () => ({ runs: d.live, updatedAt: d.liveAt }),
  useInvalidateOnTerminalRun: () => undefined,
}));
vi.mock("../../runs/queries/useRecentArchivedRunsQuery", () => ({
  useRecentArchivedRunsQuery: (...args: unknown[]) => (
    d.archivedArgs.push(args),
    {
      data: d.archived,
      isPending: false,
      dataUpdatedAt: d.archivedAt,
    }
  ),
}));
vi.mock("../../workflows", () => ({ useWorkflowsQuery: () => ({ data: [] }) }));
vi.mock("../../approvals/useApprovalMachineName", () => ({
  useApprovalMachineName: () => "Home Mac",
}));
vi.mock("../../approvals", () => ({
  useApprovalsQuery: () => ({ data: d.approvals }),
  useApproveMutation: () => ({ mutate: d.approve, isPending: false }),
  useRejectMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

const widget: BridgeWidget = { id: "w-r", type: "runs", x: 0, y: 0, w: 4, h: 8 };
const props: BridgeWidgetProps = {
  widget,
  adding: false,
  onEmptyChange: vi.fn(),
  onCountChange: vi.fn(),
  selection: null,
  onOpen: vi.fn(),
  epicClosed: {},
  onEpicToggle: vi.fn(),
};
const run = (runId: string, status: string) => ({
  runId,
  status,
  kind: "task",
  owner: "wf",
  project: "p",
  title: runId,
  startedAt: "2026-10-27T10:00:00Z",
});
const key = (runId: string) => `${widget.id}:${runId}`;

beforeEach(() => {
  d.live = [run("a", "running"), run("b", "awaiting-approval")];
  d.archived = [run("c", "error"), run("d", "done")];
  d.liveAt = 0;
  d.archivedAt = 0;
  d.approvals = [];
});
const dot = (id: string) =>
  within(
    screen
      .getAllByTestId(StatusRailTestId.Item)
      .find((r) => r.getAttribute("data-rk") === key(id))!,
  ).getByTestId(StatusRailTestId.Dot);

describe("RunsWidget", () => {
  // todo-12: automation runs belong to the Automation runs widget — unless they wait on the operator.
  it("hides automation runs except the parked / awaiting-approval ones, and counts the rest", () => {
    const auto = { automationId: "nightly" };
    d.live = [
      run("a", "running"),
      { ...run("ar", "running"), ...auto },
      { ...run("as", "scheduled"), kind: "scheduled", ...auto, startedAt: "2099-01-01T00:00:00Z" },
      { ...run("ap", "parked"), ...auto },
      { ...run("aa", "awaiting-approval"), ...auto },
    ];
    d.archived = [];
    renderWithProviders(<RunsWidget {...props} />);
    expect(
      screen.getAllByTestId(StatusRailTestId.Item).map((r) => r.getAttribute("data-rk")),
    ).toEqual([key("a"), key("ap"), key("aa")]);
    expect(props.onCountChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ count: 3, you: 2 }),
    );
    expect(d.archivedArgs.at(-1)).toEqual([10, { excludeAutomations: true }]);
  });

  it("lists finished runs by finish time, latest first (todo-21)", () => {
    d.live = [];
    d.archived = [
      {
        ...run("B", "done"),
        startedAt: "2026-10-27T11:00:00Z",
        taskOutcomeFinishedAt: "2026-10-27T11:30:00Z",
      },
      {
        ...run("A", "done"),
        startedAt: "2026-10-27T10:00:00Z",
        taskOutcomeFinishedAt: "2026-10-27T12:00:00Z",
      },
    ];
    renderWithProviders(<RunsWidget {...props} />);
    expect(
      screen.getAllByTestId(StatusRailTestId.Item).map((r) => r.getAttribute("data-rk")),
    ).toEqual([key("A"), key("B")]);
  });

  // todo-16: the old task queue widget's runs sit in the Active group, below the running ones.
  describe("queued runs in the Active group (todo-16)", () => {
    beforeEach(() => {
      d.live = [
        { ...run("q", "queued"), taskId: "t-q" },
        run("a", "running"),
        { ...run("s", "scheduled"), kind: "scheduled" },
        { ...run("h", "held"), taskId: "t-h" },
        run("b", "awaiting-approval"),
      ];
      d.archived = [];
    });
    const rowKeys = () =>
      screen.getAllByTestId(StatusRailTestId.Item).map((r) => r.getAttribute("data-rk"));

    it("lists running, then parked, then queued runs under overline sections", () => {
      renderWithProviders(<RunsWidget {...props} />);
      expect(screen.getAllByTestId(BoardSectionTestId.Label).map((h) => h.textContent)).toEqual([
        "Aktivní",
        "Zaparkováno",
        "Ve frontě",
      ]);
      expect(rowKeys()).toEqual(["a", "b", "q", "s", "h"].map(key));
    });

    it("marks queued rows with their waiting state and counts them", () => {
      renderWithProviders(<RunsWidget {...props} />);
      for (const id of ["q", "s", "h"])
        expect(screen.getByTestId(`${RunsWidgetTestId.Queued}-${key(id)}`)).toBeInTheDocument();
      for (const id of ["a", "b"])
        expect(screen.queryByTestId(`${RunsWidgetTestId.Queued}-${key(id)}`)).toBeNull();
      expect(screen.getByTestId(`${RunsWidgetTestId.Queued}-${key("q")}`)).toHaveTextContent(
        "ve frontě",
      );
      expect(props.onCountChange).toHaveBeenLastCalledWith(expect.objectContaining({ count: 5 }));
    });

    it("a queued row opens the standard run detail", async () => {
      renderWithProviders(<RunsWidget {...props} />);
      const row = screen
        .getAllByTestId(StatusRailTestId.Item)
        .find((r) => r.getAttribute("data-rk") === key("s"));
      await userEvent.click(row as HTMLElement);
      expect(props.onOpen).toHaveBeenLastCalledWith({
        kind: "run",
        id: "s",
        widgetId: widget.id,
        key: key("s"),
        href: "/activity/runs/s",
      });
    });
  });

  it("shows a progress bar only for the running run", () => {
    renderWithProviders(<RunsWidget {...props} />);
    expect(screen.getAllByTestId(new RegExp(`^${RunsWidgetTestId.Progress}-`))).toHaveLength(1);
    const bar = screen.getByTestId(`${RunsWidgetTestId.Progress}-${key("a")}`);
    expect(within(bar).getByTestId(ProgressTestId.Root)).toBeInTheDocument();
    for (const id of ["b", "c", "d"])
      expect(screen.queryByTestId(`${RunsWidgetTestId.Progress}-${key(id)}`)).toBeNull();
  });

  it("shows only the elapsed time under a running bar without phases (no phase count)", () => {
    vi.useFakeTimers({ now: Date.parse("2026-10-27T10:03:12Z"), toFake: ["Date"] });
    try {
      renderWithProviders(<RunsWidget {...props} />);
      const meta = screen.getByTestId(`${RunsWidgetTestId.Meta}-${key("a")}`);
      expect(meta).toHaveTextContent("3m 12s");
      expect(meta).not.toHaveTextContent(/phase|fáz/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("colours the state dot by state", () => {
    renderWithProviders(<RunsWidget {...props} />);
    expect(dot("a")).toHaveAttribute("data-state", "working");
    expect(dot("b")).toHaveAttribute("data-state", "blocked");
    expect(dot("c")).toHaveAttribute("data-state", "error");
    expect(dot("d")).toHaveAttribute("data-state", "done");
  });

  it("a waiting-for-you run is an amber block counted for you; its approval is decided inline", () => {
    d.approvals = [{ id: "ap1", runId: "b", action: "pr.merge", summary: "Merge the fix" }];
    renderWithProviders(<RunsWidget {...props} />);
    expect(screen.getByTestId(StatusRailTestId.Park)).toHaveTextContent("Merge the fix");
    expect(screen.getByTestId(`${RunsWidgetTestId.Approve}-${key("b")}`)).toBeInTheDocument();
    expect(screen.getByTestId(`${RunsWidgetTestId.Reject}-${key("b")}`)).toBeInTheDocument();
    expect(props.onCountChange).toHaveBeenLastCalledWith(expect.objectContaining({ you: 1 }));
  });

  it("the armed approve button names the machine (todo-40)", async () => {
    d.approvals = [{ id: "ap1", runId: "b", action: "pr.merge", summary: "Merge the fix" }];
    renderWithProviders(<RunsWidget {...props} />);
    await userEvent.click(screen.getByTestId(`${RunsWidgetTestId.Approve}-${key("b")}`));
    expect(screen.getByText("Stiskni znovu pro potvrzení na stroji Home Mac")).toBeInTheDocument();
  });

  it("clicking a parked run with an approval opens the approval sheet; Detail opens the run sheet", async () => {
    d.approvals = [{ id: "ap1", runId: "b", action: "pr.merge", summary: "Merge the fix" }];
    vi.mocked(props.onOpen).mockClear();
    renderWithProviders(<RunsWidget {...props} />);
    await userEvent.click(
      within(screen.getByTestId(StatusRailTestId.Park)).getByTestId(StatusRailTestId.Item),
    );
    expect(props.onOpen).toHaveBeenCalledTimes(1);
    expect(props.onOpen).toHaveBeenLastCalledWith(
      // The row's own key: the sheet anchors to that row and renders nothing without a match.
      expect.objectContaining({ kind: "approval", id: "ap1", widgetId: widget.id, key: key("b") }),
    );
    vi.mocked(props.onOpen).mockClear();
    await userEvent.click(screen.getByTestId(`${RunsWidgetTestId.Detail}-${key("b")}`));
    expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: "run", id: "b" }));
  });

  it("a parked run without an approval shows in the parked block with its failed phase and opens the run", async () => {
    d.live = [
      { ...run("p", "parked"), parked: { phaseId: "cast", attempts: 2, failureFile: "/f.md" } },
    ];
    // The archive lists the parked run too, and is fresher — the live feed still wins.
    d.archived = [run("p", "parked")];
    d.archivedAt = 10;
    renderWithProviders(<RunsWidget {...props} />);
    const park = screen.getByTestId(StatusRailTestId.Park);
    expect(screen.getByTestId(StatusRailTestId.ParkWhy)).toHaveTextContent(
      "Fáze cast selhala po 2 pokusech",
    );
    expect(screen.getAllByTestId(StatusRailTestId.Item)).toHaveLength(1);
    expect(props.onCountChange).toHaveBeenLastCalledWith(expect.objectContaining({ you: 1 }));
    vi.mocked(props.onOpen).mockClear();
    await userEvent.click(within(park).getByTestId(StatusRailTestId.Item));
    expect(props.onOpen).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "run", id: "p", href: "/activity/runs/p" }),
    );
  });

  it("the Detail action opens the run sheet", async () => {
    renderWithProviders(<RunsWidget {...props} />);
    expect(screen.queryByTestId(`${RunsWidgetTestId.Approve}-${key("b")}`)).toBeNull();
    await userEvent.click(screen.getByTestId(`${RunsWidgetTestId.Detail}-${key("b")}`));
    expect(props.onOpen).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "run", id: "b", key: key("b") }),
    );
  });

  it("with nothing running the Now line says so and names the next scheduled start", () => {
    vi.useFakeTimers({ now: Date.parse("2026-10-27T09:49:00Z"), toFake: ["Date"] });
    try {
      d.live = [{ ...run("s", "scheduled"), kind: "scheduled" }];
      d.archived = [];
      renderWithProviders(<RunsWidget {...props} />);
      expect(screen.getByTestId(StatusRailTestId.Now)).toHaveTextContent("Teď nic neběží");
      expect(screen.getByTestId(StatusRailTestId.NowAside)).toHaveTextContent("další za 11 min");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a section collapses", async () => {
    renderWithProviders(<RunsWidget {...props} />);
    const finished = screen
      .getAllByTestId(BoardSectionTestId.Root)
      .find((h) => h.textContent?.startsWith("Dokončené"));
    await userEvent.click(finished as HTMLElement);
    expect(
      screen.queryAllByTestId(StatusRailTestId.Item).map((r) => r.getAttribute("data-rk")),
    ).toEqual(["a", "b"].map(key));
  });

  // todo-16: the live feed and the archive are fetched at different moments, so one run can sit
  // in both. The fresher snapshot decides which row shows; a tie goes to the archive.
  describe("a run in both the live feed and the archive (todo-16)", () => {
    const rows = () =>
      screen
        .getAllByTestId(StatusRailTestId.Item)
        .filter((r) => r.getAttribute("data-rk") === key("x"));

    it("a fresher archive (done) drops the stale live 'waiting for you' row", () => {
      d.live = [run("x", "awaiting-approval")];
      d.archived = [run("x", "done")];
      d.liveAt = 1_000;
      d.archivedAt = 2_000;
      renderWithProviders(<RunsWidget {...props} />);
      expect(rows()).toHaveLength(1);
      expect(dot("x")).toHaveAttribute("data-state", "done");
    });

    it("a fresher live feed keeps a real pending gate over a stale archived 'done'", () => {
      // The gate stamp lands after the run's `done`: the archive caught `done` first.
      d.live = [run("x", "awaiting-approval")];
      d.archived = [run("x", "done")];
      d.liveAt = 2_000;
      d.archivedAt = 1_000;
      renderWithProviders(<RunsWidget {...props} />);
      expect(rows()).toHaveLength(1);
      expect(dot("x")).toHaveAttribute("data-state", "blocked");
    });

    it("on a tie the archive wins", () => {
      d.live = [run("x", "awaiting-approval")];
      d.archived = [run("x", "done")];
      d.liveAt = 1_000;
      d.archivedAt = 1_000;
      renderWithProviders(<RunsWidget {...props} />);
      expect(rows()).toHaveLength(1);
      expect(dot("x")).toHaveAttribute("data-state", "done");
    });
  });

  describe("hover controls on a running card (todo #25)", () => {
    it("a workflow gets Pause and Stop; clicking them never opens the card", async () => {
      const onOpen = vi.fn();
      d.live = [{ ...run("w", "running"), kind: "workflow" }];
      renderWithProviders(<RunsWidget {...props} onOpen={onOpen} />);
      await userEvent.click(screen.getByTestId(`${RunsWidgetTestId.Pause}-${key("w")}`));
      expect(d.actions.pause).toHaveBeenCalledWith(expect.objectContaining({ runId: "w" }));
      // Stop confirms first, like the run detail.
      await userEvent.click(screen.getByTestId(`${RunsWidgetTestId.Stop}-${key("w")}`));
      expect(d.actions.stop).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole("button", { name: "Zastavit běh" }));
      expect(d.actions.stop).toHaveBeenCalledWith(expect.objectContaining({ runId: "w" }));
      expect(onOpen).not.toHaveBeenCalled();
    });

    it("a pending pause offers Resume instead of Pause; an agent only Stop", async () => {
      d.live = [
        { ...run("p", "running"), kind: "workflow", pauseRequested: true },
        { ...run("g", "running"), kind: "agent" },
      ];
      renderWithProviders(<RunsWidget {...props} />);
      expect(screen.queryByTestId(`${RunsWidgetTestId.Pause}-${key("p")}`)).toBeNull();
      await userEvent.click(screen.getByTestId(`${RunsWidgetTestId.Resume}-${key("p")}`));
      expect(d.actions.resume).toHaveBeenCalledWith(expect.objectContaining({ runId: "p" }));
      expect(screen.queryByTestId(`${RunsWidgetTestId.Pause}-${key("g")}`)).toBeNull();
      expect(screen.getByTestId(`${RunsWidgetTestId.Stop}-${key("g")}`)).toHaveAccessibleName(
        "Zastavit: g",
      );
    });

    it("a finished card gets a labelled Run again that re-runs fresh", async () => {
      d.archived = [run("f", "done")];
      renderWithProviders(<RunsWidget {...props} />);
      const btn = screen.getByTestId(`${RunsWidgetTestId.Rerun}-${key("f")}`);
      expect(btn).toHaveAccessibleName(expect.stringContaining(": f"));
      await userEvent.click(btn);
      expect(d.actions.resume).toHaveBeenCalledWith(expect.objectContaining({ runId: "f" }), {
        mode: "fresh",
      });
    });
  });
});
