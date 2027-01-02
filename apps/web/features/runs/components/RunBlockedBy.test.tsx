import { fireEvent, renderWithProviders as render, screen, within } from "../../../test/render";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardApproval } from "../../approvals/approval";
import type { RunView } from "../run";
import { RunBlockedBy, RunBlockedByTestId } from "./RunBlockedBy";
import { RunFeedBannersTestId } from "./RunFeedBanners";

const { runs, queue, resume, skipParked, answer } = vi.hoisted(() => ({
  runs: { current: {} as Record<string, RunView> },
  queue: { current: [] as DashboardApproval[] },
  resume: vi.fn(),
  skipParked: vi.fn(),
  answer: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../queries/useTaskRunQuery", () => ({
  useTaskRunQuery: (id: string) => ({ data: runs.current[id] }),
}));
vi.mock("../../approvals", () => {
  const idle = () => ({ mutate: vi.fn(), isPending: false });
  return {
    useApprovalsQuery: () => ({ data: queue.current }),
    useApproveMutation: idle,
    useRejectMutation: idle,
    useReviseMutation: idle,
    useAnswerApprovalMutation: () => ({ mutate: answer, isPending: false }),
  };
});
vi.mock("../useRunActions", () => ({
  useRunActions: () => ({ resume, skipParked, resuming: false, skipping: false }),
}));
vi.mock("../useRunArtifacts", () => ({ useRunArtifacts: () => [] }));
vi.mock("../../workflows", () => ({ useWorkflowsQuery: () => ({ data: [] }) }));
vi.mock("./RunComposer", () => ({ RunComposer: () => null }));

const child = (runId: string, patch: Partial<RunView>): RunView => ({
  runId,
  kind: "workflow",
  owner: "build",
  status: "parked",
  pct: null,
  title: "",
  prompt: "",
  project: "",
  startedAt: "2026-10-20T10:00:00Z",
  logBase: null,
  ...patch,
});

const blocked = (runId: string) => ({ runId, workflowId: "build", name: "Build", phaseId: "cast" });
const block = (id: string) => within(screen.getByTestId(`${RunBlockedByTestId.Block}-${id}`));

beforeEach(() => {
  vi.clearAllMocks();
  queue.current = [];
});

describe("RunBlockedBy", () => {
  it("continues and skips each parked sub-run by its own id", () => {
    const parked = { phaseId: "cast", attempts: 2, failureFile: "/f" };
    runs.current = { c1: child("c1", { parked }), c2: child("c2", { parked }) };
    render(<RunBlockedBy blockedBy={[blocked("c1"), blocked("c2")]} />);

    fireEvent.click(block("c2").getByTestId(RunBlockedByTestId.Continue));
    expect(resume).toHaveBeenCalledWith(runs.current.c2, { mode: "continue" });
    fireEvent.click(block("c1").getByTestId(RunFeedBannersTestId.SkipPhase));
    expect(skipParked).toHaveBeenCalledWith(runs.current.c1);
  });

  it("decides with the sub-run's approval", () => {
    runs.current = { c1: child("c1", { status: "awaiting-approval" }) };
    queue.current = [
      {
        id: "ap_child",
        runId: "c1.cast_1",
        action: "operator.question",
        skill: "coder",
        summary: "Which one?",
        detail: "",
      } as unknown as DashboardApproval,
    ];
    render(<RunBlockedBy blockedBy={[blocked("c1")]} />);

    fireEvent.change(block("c1").getByRole("textbox"), { target: { value: "the first" } });
    fireEvent.click(block("c1").getByTestId(RunFeedBannersTestId.AnswerSend));
    expect(answer).toHaveBeenCalledWith(
      { params: { id: "ap_child" }, body: { answer: "the first" } },
      expect.anything(),
    );
  });
});
