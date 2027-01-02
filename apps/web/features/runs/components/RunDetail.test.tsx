import { fireEvent, renderWithProviders as render, screen, within } from "../../../test/render";
import userEvent from "@testing-library/user-event";
import { OPERATOR_QUESTION_ACTION } from "@zibby/contracts";
import { FieldTestId, MenuButtonTestId, RailSplitTestId, TabsTestId } from "@zibby/design-system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardApproval } from "../../approvals/approval";
import type { RunView } from "../run";
import { LOG_MODE_STORAGE_KEY } from "../useLogMode";
import { RunComposerTestId } from "./RunComposer";
import { RunDetail, RunDetailTestId } from "./RunDetail";
import { RunDetailActionsTestId } from "./RunDetailActions";
import { RunDetailHeaderTestId } from "./RunDetailHeader";
import { RunFeedBannersTestId } from "./RunFeedBanners";
import { RunLiveFeedTestId } from "./RunLiveFeed";
import { RunOutputViewTestId } from "./RunOutputView";
import { RunStageRailTestId } from "./RunStageRail";

const { remoteRef, phoneRef } = vi.hoisted(() => ({
  remoteRef: { current: false },
  phoneRef: { current: false },
}));
vi.mock("../../../hooks/useIsPhone", () => ({ useIsPhone: () => phoneRef.current }));
vi.mock("../../../state/desktopTarget", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../state/desktopTarget")>()),
  isRemoteMode: () => remoteRef.current,
}));

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { queueRef, stubMutation } = vi.hoisted(() => ({
  queueRef: { current: [] as DashboardApproval[] },
  stubMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../approvals", () => ({
  useApprovalsQuery: () => ({ data: queueRef.current }),
  useApproveMutation: stubMutation,
  useRejectMutation: stubMutation,
  useReviseMutation: stubMutation,
  useAnswerApprovalMutation: stubMutation,
}));
vi.mock("../../tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../tasks")>()),
  useNewTask: () => ({ open: vi.fn(), close: vi.fn(), isOpen: false }),
}));
vi.mock("../../workflows", () => ({
  useWorkflowsQuery: () => ({
    data: [{ id: "delivery", phases: [{ id: "plan" }, { id: "build", loop: { maxRetries: 2 } }] }],
  }),
}));
vi.mock("../../projects", () => ({ useProjectsQuery: () => ({ data: [] }) }));
vi.mock("../../departments/useDepartmentLookup", () => ({
  useDepartmentLookup: () => ({ name: (id: string) => id, code: (id: string) => id }),
}));
vi.mock("../mutations", () => ({
  useAssignRunProjectMutation: stubMutation,
  useOpenTaskRunFolderMutation: stubMutation,
  useSendTaskRunMessageMutation: stubMutation,
}));
vi.mock("../useRunActions", () => ({
  useRunActions: () => ({
    stop: vi.fn(),
    stopping: false,
    pause: vi.fn(),
    pausing: false,
    resume: vi.fn(),
    resuming: false,
    remove: vi.fn(),
    deleting: false,
  }),
}));
vi.mock("../useRunLogStream", () => ({
  useRunLogStream: () => ({ text: "", done: false }),
  useStageRunLogStream: () => ({ text: "", done: false }),
}));
vi.mock("../queries/useStageRunLogQuery", () => ({
  useStageRunLogQuery: () => ({ data: undefined }),
}));
vi.mock("../queries/useRunArtifactQuery", () => ({
  useRunArtifactQuery: (_id: string, name: string) => ({
    data:
      name === "summary.md" ? { content: "---\noutcome: failed\n---\nSummary body" } : undefined,
  }),
}));
vi.mock("../queries/useTaskRunFilesQuery", () => ({
  getTaskRunFilesQueryKey: (id: string) => ["files", id],
  useTaskRunFilesQuery: () => ({ data: undefined }),
}));
vi.mock("./RunBlockedBy", () => ({
  RunBlockedBy: () => <div data-testid="run-blocked-by" />,
}));
vi.mock("./LoopDetailPanel", () => ({
  LoopDetailPanel: () => <div data-testid="loop-detail" />,
}));

const workflowRun: RunView = {
  runId: "delivery_42",
  kind: "workflow",
  owner: "delivery",
  status: "running",
  pct: null,
  title: "",
  prompt: "",
  project: "",
  startedAt: "2026-10-20T10:00:00Z",
  logBase: null,
  taskTitle: "Fix the run detail",
  currentStage: "build",
  stageRuns: [],
};

const approval = {
  id: "ap_1",
  runId: "delivery_42.build_1",
  action: "stage-approval",
  skill: "coder",
  risk: "medium",
  requestedAt: "2026-10-20T10:05:00Z",
  summary: "Hand off the build",
  detail: "",
} as unknown as DashboardApproval;

afterEach(() => localStorage.removeItem(LOG_MODE_STORAGE_KEY));
beforeEach(() => {
  localStorage.removeItem(LOG_MODE_STORAGE_KEY);
  queueRef.current = [];
  remoteRef.current = false;
  phoneRef.current = false;
});

describe("RunDetail on a phone", () => {
  it("shows a four-cell summary and pins the primary actions to a bottom bar", () => {
    phoneRef.current = true;
    render(<RunDetail run={workflowRun} />);
    expect(
      screen
        .getByTestId(RunDetailHeaderTestId.Metrics)
        .querySelectorAll("[data-testid^='metric-strip-item-']"),
    ).toHaveLength(4);
    const bar = screen.getByTestId(RunDetailTestId.PhoneActionBar);
    // The same action component (handlers, confirmations) — one Stop, in the bar only.
    expect(bar).toContainElement(screen.getByTestId(`${RunDetailActionsTestId.Action}-stop`));
    expect(screen.getAllByTestId(`${RunDetailActionsTestId.Action}-stop`)).toHaveLength(1);
  });

  it("has no bottom bar on desktop or inside a sheet", () => {
    render(<RunDetail run={workflowRun} />);
    expect(screen.queryByTestId(RunDetailTestId.PhoneActionBar)).toBeNull();
    phoneRef.current = true;
    render(<RunDetail embedded run={workflowRun} />);
    expect(screen.queryByTestId(RunDetailTestId.PhoneActionBar)).toBeNull();
  });
});

describe("RunDetail", () => {
  it("a running workflow renders header, rail, live feed and composer", () => {
    render(<RunDetail run={workflowRun} />);
    expect(screen.getByTestId(RunDetailTestId.Root)).toBeInTheDocument();
    expect(screen.getByTestId(RunDetailHeaderTestId.Root)).toBeInTheDocument();
    expect(screen.getByTestId(RunStageRailTestId.Root)).toBeInTheDocument();
    expect(screen.getByTestId(`${RunStageRailTestId.Stage}-build`)).toBeInTheDocument();
    expect(screen.getByTestId(RunLiveFeedTestId.Root)).toBeInTheDocument();
    expect(screen.getByTestId(RunComposerTestId.Root)).toBeInTheDocument();
  });

  it("the live tab has a Focus mode switch bound to the shared log mode", async () => {
    render(<RunDetail run={workflowRun} />);
    const toggle = screen.getByTestId(RunDetailTestId.FocusToggle);
    expect(toggle).toHaveRole("switch");
    expect(toggle).toHaveAccessibleName("Focus mode");
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId(RunDetailTestId.LiveViewport)).toContainElement(toggle);
    // sticky: stays at the visible top of the scrolling body; in flow, so it never covers the feed
    const bar = screen.getByTestId(RunDetailTestId.FocusBar);
    expect(bar).toContainElement(toggle);
    expect(bar).toHaveStyle({ position: "sticky" });
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(localStorage.getItem(LOG_MODE_STORAGE_KEY)).toBe("full");
    // the visible text is the switch's own label: clicking it toggles too
    const label = within(bar).getByTestId(FieldTestId.Label);
    expect(label).toHaveTextContent("Focus mode");
    await userEvent.click(label);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByTestId(`${TabsTestId.Tab}-input`));
    expect(screen.queryByTestId(RunDetailTestId.FocusToggle)).not.toBeInTheDocument();
  });

  it("toggling focus mode while following re-pins the log to the tail", async () => {
    render(<RunDetail run={workflowRun} />);
    const body = screen.getByTestId(RailSplitTestId.Body);
    Object.defineProperty(body, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(body, "clientHeight", { value: 400, configurable: true });
    body.scrollTop = 0;
    await userEvent.click(screen.getByTestId(RunDetailTestId.FocusToggle));
    expect(body.scrollTop).toBe(1000);
  });

  it("the live log shows a jump arrow once scrolled up; clicking it returns to the tail", async () => {
    render(<RunDetail run={workflowRun} />);
    expect(screen.queryByTestId(RunDetailTestId.JumpToEnd)).not.toBeInTheDocument();
    const body = screen.getByTestId(RailSplitTestId.Body);
    Object.defineProperty(body, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(body, "clientHeight", { value: 400, configurable: true });
    body.scrollTop = 300;
    fireEvent.scroll(body);
    const jump = await screen.findByTestId(RunDetailTestId.JumpToEnd);
    expect(jump).toHaveAccessibleName("Přejít na konec logu");
    await userEvent.click(jump);
    expect(body.scrollTop).toBe(1000);
    expect(screen.queryByTestId(RunDetailTestId.JumpToEnd)).not.toBeInTheDocument();
  });

  it("a finished run opens on OUTPUT with the summary; the operator's tab choice sticks", async () => {
    render(<RunDetail run={{ ...workflowRun, status: "done" }} />);
    expect(screen.getByTestId(RunOutputViewTestId.Summary)).toHaveTextContent("Summary body");
    expect(screen.queryByTestId(RunLiveFeedTestId.Root)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(`${TabsTestId.Tab}-live`));
    expect(screen.getByTestId(RunLiveFeedTestId.Root)).toBeInTheDocument();
  });

  it("offers only the live, input and output tabs", () => {
    render(<RunDetail run={workflowRun} />);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Živě",
      "Vstup",
      "Výstup",
    ]);
  });

  it("a done delivery run with a PR output links the PR exactly once", () => {
    const url = "https://github.com/a/b/pull/9";
    render(
      <RunDetail
        run={{
          ...workflowRun,
          status: "done",
          prOutput: { url, additions: 1, deletions: 0, files: [] },
        }}
      />,
    );
    expect(screen.getAllByTestId(RunDetailHeaderTestId.OutputPrLink)).toHaveLength(1);
    expect(screen.queryByTestId(RunOutputViewTestId.Open)).not.toBeInTheDocument();
  });

  it("the ··· menu offers the run folder locally but not in remote mode", async () => {
    const done = { ...workflowRun, status: "done" } as const;
    const { unmount } = render(<RunDetail run={done} />);
    await userEvent.click(screen.getAllByTestId(MenuButtonTestId.Trigger)[0]!);
    expect(screen.getByTestId(`${MenuButtonTestId.Item}-openFolder`)).toBeInTheDocument();
    unmount();
    remoteRef.current = true;
    render(<RunDetail run={done} />);
    await userEvent.click(screen.getAllByTestId(MenuButtonTestId.Trigger)[0]!);
    expect(screen.queryByTestId(`${MenuButtonTestId.Item}-openFolder`)).not.toBeInTheDocument();
  });

  it("a running run defaults to LIVE", () => {
    render(<RunDetail run={workflowRun} />);
    expect(screen.getByTestId(RunLiveFeedTestId.Root)).toBeInTheDocument();
    expect(screen.queryByTestId(RunOutputViewTestId.Root)).not.toBeInTheDocument();
  });

  it("switching to OUTPUT renders the output view", async () => {
    render(<RunDetail run={workflowRun} />);
    await userEvent.click(screen.getByTestId(`${TabsTestId.Tab}-output`));
    expect(screen.getByTestId(RunOutputViewTestId.Root)).toBeInTheDocument();
    expect(screen.queryByTestId(RunLiveFeedTestId.Root)).not.toBeInTheDocument();
  });

  it("an awaiting-approval run with its approval shows the approval banner", () => {
    queueRef.current = [approval];
    render(<RunDetail run={{ ...workflowRun, status: "awaiting-approval" }} />);
    expect(screen.getByTestId(RunFeedBannersTestId.Approval)).toBeInTheDocument();
  });

  it("an operator question shows the question banner and the composer answers it", () => {
    queueRef.current = [{ ...approval, action: OPERATOR_QUESTION_ACTION }];
    render(<RunDetail run={{ ...workflowRun, status: "awaiting-approval" }} />);
    expect(screen.getByTestId(RunFeedBannersTestId.Question)).toBeInTheDocument();
    expect(screen.getByTestId(RunComposerTestId.Send)).toHaveTextContent("Odpovědět ↵");
  });

  it("a parked run shows exactly one banner, the parked one, above the log", () => {
    render(
      <RunDetail
        run={{
          ...workflowRun,
          status: "parked",
          parked: { phaseId: "build", attempts: 3, failureFile: "/x" },
        }}
      />,
    );
    expect(screen.getByTestId(RunFeedBannersTestId.Parked)).toBeInTheDocument();
    expect(screen.getAllByTestId(/^run-banner-(approval|question|parked|error)$/)).toHaveLength(1);
    expect(screen.getByTestId(RunLiveFeedTestId.Root)).not.toContainElement(
      screen.getByTestId(RunFeedBannersTestId.Parked),
    );
  });

  it("a running run has no banner", () => {
    render(<RunDetail run={workflowRun} />);
    expect(screen.queryAllByTestId(/^run-banner-/)).toHaveLength(0);
    expect(screen.queryByTestId(RunDetailTestId.BannerSlot)).not.toBeInTheDocument();
  });

  it("renders the banner in the one banner slot and a five-cell summary strip", () => {
    render(
      <RunDetail
        run={{
          ...workflowRun,
          status: "parked",
          parked: { phaseId: "build", attempts: 3, failureFile: "/x" },
        }}
      />,
    );
    expect(screen.getByTestId(RunDetailTestId.BannerSlot)).toContainElement(
      screen.getByTestId(RunFeedBannersTestId.Parked),
    );
    expect(
      screen
        .getByTestId(RunDetailHeaderTestId.Metrics)
        .querySelectorAll("[data-testid^='metric-strip-item-']"),
    ).toHaveLength(5);
  });

  it("keeps the operator's todos in the rail column on the sheet's OUTPUT tab", () => {
    render(
      <RunDetail
        embedded
        run={{
          ...workflowRun,
          status: "done",
          operatorTodos: { phase: "build", artifact: "handoff.md", items: ["Rotate the key"] },
        }}
      />,
    );
    expect(screen.getByTestId("rail-split-rail")).toContainElement(
      screen.getByTestId("operator-todos"),
    );
  });

  it("a paused run offers RESUME", () => {
    render(<RunDetail run={{ ...workflowRun, status: "paused" }} />);
    expect(screen.getByTestId(`${RunDetailActionsTestId.Action}-resume`)).toBeInTheDocument();
  });

  it("a loop run renders the loop panel in LIVE", () => {
    render(<RunDetail run={{ ...workflowRun, kind: "loop", owner: "g1" }} />);
    expect(screen.getByTestId("loop-detail")).toBeInTheDocument();
    // the loop panel has no tool log to fold, so no Focus-mode switch
    expect(screen.queryByTestId(RunDetailTestId.FocusToggle)).not.toBeInTheDocument();
  });
});

describe("RunDetail waiting on a sub-run", () => {
  it("shows the sub-run blocks instead of its own parked banner and skip", () => {
    render(
      <RunDetail
        run={{
          ...workflowRun,
          status: "parked",
          parked: { phaseId: "cast", attempts: 2, failureFile: "/f" },
          blockedBy: [{ runId: "c1", workflowId: "build", name: "Build" }],
        }}
      />,
    );
    expect(screen.getByTestId("run-blocked-by")).toBeInTheDocument();
    expect(screen.queryByTestId(RunFeedBannersTestId.Parked)).not.toBeInTheDocument();
  });
});
