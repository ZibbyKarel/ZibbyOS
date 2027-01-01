import { fireEvent, renderWithProviders as render, screen, within } from "../../../test/render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { DiffstatListTestId } from "@zibby/design-system";
import type { DashboardApproval } from "../../approvals/approval";
import type { RunView } from "../run";
import type { RunArtifact } from "../useRunArtifacts";
import {
  RunApprovalBanner,
  RunErrorBanner,
  RunFeedBannersTestId,
  RunParkedBanner,
  RunQuestionBanner,
  RunStuckBanner,
} from "./RunFeedBanners";

const { approveMutate, rejectMutate, reviseMutate, answerMutate } = vi.hoisted(() => ({
  answerMutate: vi.fn(),
  reviseMutate: vi.fn(),
  approveMutate: vi.fn(),
  rejectMutate: vi.fn(),
}));
vi.mock("../../approvals", () => ({
  useApproveMutation: () => ({ mutate: approveMutate, isPending: false }),
  useRejectMutation: () => ({ mutate: rejectMutate, isPending: false }),
  useReviseMutation: () => ({ mutate: reviseMutate, isPending: false }),
  useAnswerApprovalMutation: () => ({ mutate: answerMutate, isPending: false }),
}));

vi.mock("../../approvals/useApprovalMachineName", () => ({
  useApprovalMachineName: () => "Home Mac",
}));

const approval: DashboardApproval = {
  id: "ap-1",
  runId: "delivery_42.coder",
  kind: "workflow-stage",
  skill: "coder",
  action: "stage-approval",
  detail: "Review the produced file",
  text: "Review the produced file",
  risk: "medium",
  status: "pending",
  requestedAt: "2026-10-20T10:00:00Z",
};

/** The HoldButton's rAF loop, driven synchronously past the hold duration (DS test pattern). */
function mockFrames(frameTime: number) {
  let now = 0;
  let first = true;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    if (first) {
      first = false;
      now = frameTime;
      cb(now);
    }
    return 1;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
}

function renderApproval(
  over: Partial<DashboardApproval> = {},
  diffstat?: RunView["diffstat"],
  reviseOpen = false,
  extra: { onOpenDetail?: () => void; output?: Exclude<RunArtifact, { kind: "pr" }> } = {},
) {
  render(
    <RunApprovalBanner
      approval={{ ...approval, ...over }}
      diffstat={diffstat}
      onToggleRevise={vi.fn()}
      reviseOpen={reviseOpen}
      {...extra}
    />,
  );
}

describe("RunApprovalBanner", () => {
  beforeEach(() => {
    approveMutate.mockClear();
    rejectMutate.mockClear();
  });
  afterEach(() => vi.restoreAllMocks());

  it("a stage approval offers REVISE", () => {
    renderApproval();
    expect(screen.getByTestId(RunFeedBannersTestId.Revise)).toBeInTheDocument();
  });

  it("an open revise shows the note field; sending calls revise with the note", async () => {
    renderApproval({}, undefined, true);
    const send = screen.getByTestId(RunFeedBannersTestId.ReviseSend);
    expect(send).toBeDisabled();
    await userEvent.type(screen.getByTestId(RunFeedBannersTestId.ReviseNote), " tighten tests ");
    await userEvent.click(send);
    expect(reviseMutate).toHaveBeenCalledWith(
      { params: { id: "ap-1" }, body: { note: "tighten tests" } },
      expect.anything(),
    );
  });

  it("a closed revise shows no note field", () => {
    renderApproval();
    expect(screen.queryByTestId(RunFeedBannersTestId.ReviseNote)).not.toBeInTheDocument();
  });

  it("a git.push approval does not", () => {
    renderApproval({ action: "git.push" });
    expect(screen.queryByTestId(RunFeedBannersTestId.Revise)).not.toBeInTheDocument();
  });

  it("holding approve fires the approve mutation", () => {
    mockFrames(5000);
    renderApproval();
    fireEvent.pointerDown(screen.getByTestId(RunFeedBannersTestId.Hold));
    expect(approveMutate).toHaveBeenCalledOnce();
    expect(approveMutate.mock.calls[0]?.[0]).toEqual({ params: { id: "ap-1" }, body: {} });
  });

  it("the armed hold button names the machine (todo-40)", async () => {
    renderApproval();
    await userEvent.click(screen.getByTestId(RunFeedBannersTestId.Hold));
    expect(screen.getByText("Stiskni znovu pro potvrzení na stroji Home Mac")).toBeInTheDocument();
  });

  it("reject confirms, then fires the reject mutation with the approval id", async () => {
    renderApproval();
    await userEvent.click(screen.getByTestId(RunFeedBannersTestId.Reject));
    expect(rejectMutate).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Zamítnout" }));
    expect(rejectMutate).toHaveBeenCalledWith({ params: { id: "ap-1" }, body: {} });
  });

  it("clicking the card opens the approval detail", async () => {
    const onOpenDetail = vi.fn();
    renderApproval({}, undefined, false, { onOpenDetail });
    await userEvent.click(screen.getByTestId(RunFeedBannersTestId.Approval));
    expect(onOpenDetail).toHaveBeenCalledOnce();
  });

  it("the title opens the detail for keyboard users", async () => {
    const onOpenDetail = vi.fn();
    renderApproval({}, undefined, false, { onOpenDetail });
    screen.getByTestId(RunFeedBannersTestId.Title).focus();
    await userEvent.keyboard("{Enter}");
    expect(onOpenDetail).toHaveBeenCalledOnce();
  });

  it("the action buttons, revise form and reject dialog never open the detail", async () => {
    const onOpenDetail = vi.fn();
    renderApproval({}, undefined, true, { onOpenDetail });
    await userEvent.click(screen.getByTestId(RunFeedBannersTestId.Revise));
    await userEvent.click(screen.getByTestId(RunFeedBannersTestId.ReviseNote));
    await userEvent.click(screen.getByTestId(RunFeedBannersTestId.Reject));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Zrušit" }),
    );
    expect(onOpenDetail).not.toHaveBeenCalled();
  });

  it("a file output is opened through its own opener", async () => {
    const onOpenDetail = vi.fn();
    const openFile = vi.fn();
    renderApproval({}, undefined, false, {
      onOpenDetail,
      output: { kind: "file", label: "audit.md", open: openFile },
    });
    const button = screen.getByTestId(RunFeedBannersTestId.Output);
    expect(button).toHaveAccessibleName("Otevřít audit.md");
    await userEvent.click(button);
    expect(openFile).toHaveBeenCalledOnce();
    expect(onOpenDetail).not.toHaveBeenCalled();
  });

  it("a folder output is labelled as a folder", () => {
    renderApproval({}, undefined, false, {
      output: { kind: "folder", label: "wf_1/", open: vi.fn() },
    });
    expect(screen.getByTestId(RunFeedBannersTestId.Output)).toHaveAccessibleName("Otevřít složku");
  });

  it("no output, no output button", () => {
    renderApproval({}, undefined, false, { onOpenDetail: vi.fn() });
    expect(screen.queryByTestId(RunFeedBannersTestId.Output)).not.toBeInTheDocument();
  });

  it("a diffstat renders one row per file", () => {
    renderApproval(
      {},
      {
        additions: 12,
        deletions: 3,
        files: [
          { path: "src/a.ts", additions: 10, deletions: 1 },
          { path: "src/b.ts", additions: 2, deletions: 2 },
        ],
      },
    );
    const diff = screen.getByTestId(RunFeedBannersTestId.Diff);
    expect(within(diff).getAllByTestId(new RegExp(`^${DiffstatListTestId.Row}-`))).toHaveLength(2);
  });
});

describe("RunQuestionBanner", () => {
  it("renders the question as text, never HTML", () => {
    render(<RunQuestionBanner agentName="coder" question="Use <b>bold</b> here?" />);
    const banner = screen.getByTestId(RunFeedBannersTestId.Question);
    expect(banner).toHaveTextContent("Use <b>bold</b> here?");
    expect(banner.querySelector("b")).toBeNull();
  });

  it("answers inline when it knows the approval", async () => {
    render(<RunQuestionBanner agentName="coder" approvalId="ap-9" question="Which DB?" />);
    expect(screen.getByTestId(RunFeedBannersTestId.AnswerSend)).toBeDisabled();
    await userEvent.type(screen.getByTestId(RunFeedBannersTestId.Answer), "Postgres{Enter}");
    expect(answerMutate).toHaveBeenCalledWith(
      { params: { id: "ap-9" }, body: { answer: "Postgres" } },
      expect.anything(),
    );
  });

  it("without an approval id there is no inline answer", () => {
    render(<RunQuestionBanner agentName="coder" question="Which DB?" />);
    expect(screen.queryByTestId(RunFeedBannersTestId.Answer)).not.toBeInTheDocument();
  });
});

describe("RunErrorBanner", () => {
  it("shows the reason and re-runs", async () => {
    const onRerun = vi.fn();
    render(<RunErrorBanner onRerun={onRerun} reason="fal 500" />);
    expect(screen.getByTestId(RunFeedBannersTestId.Error)).toHaveTextContent("fal 500");
    await userEvent.click(screen.getByTestId(RunFeedBannersTestId.Rerun));
    expect(onRerun).toHaveBeenCalledOnce();
  });
});

describe("RunParkedBanner", () => {
  it("names the stage and attempts", () => {
    const run = {
      runId: "delivery_42",
      kind: "workflow",
      owner: "delivery",
      status: "parked",
      pct: null,
      title: "",
      prompt: "",
      project: "",
      startedAt: "2026-10-20T10:00:00Z",
      logBase: null,
      parked: { phaseId: "coder", attempts: 3, failureFile: "/x" },
    } satisfies RunView;
    render(<RunParkedBanner run={run} />);
    expect(screen.getByTestId(RunFeedBannersTestId.Parked)).toHaveTextContent("3/3");
  });

  it("offers a Skip phase button only when onSkip is given", async () => {
    const run = {
      runId: "delivery_42",
      kind: "workflow",
      owner: "delivery",
      status: "parked",
      pct: null,
      title: "",
      prompt: "",
      project: "",
      startedAt: "2026-10-20T10:00:00Z",
      logBase: null,
      parked: { phaseId: "coder", attempts: 3, failureFile: "/x" },
    } satisfies RunView;
    const { rerender } = render(<RunParkedBanner run={run} />);
    expect(screen.queryByTestId(RunFeedBannersTestId.SkipPhase)).toBeNull();
    const onSkip = vi.fn();
    rerender(<RunParkedBanner onSkip={onSkip} run={run} />);
    await userEvent.click(screen.getByTestId(RunFeedBannersTestId.SkipPhase));
    expect(onSkip).toHaveBeenCalledTimes(1);
  });
});

describe("RunStuckBanner", () => {
  it("shows the gave-up banner in Czech", () => {
    render(
      <RunStuckBanner
        stuck={{ restarts: 2, idleMinutes: 120, gaveUpAt: "2027-01-01T00:00:00.000Z" }}
      />,
    );
    const banner = screen.getByTestId(RunFeedBannersTestId.Stuck);
    expect(banner).toHaveTextContent("potřebuje tě");
    expect(banner).not.toHaveTextContent("stopped:");
  });

  it("names the silence and the attempt while restarting", () => {
    render(<RunStuckBanner stuck={{ restarts: 1, idleMinutes: 30, pendingRestart: true }} />);
    expect(screen.getByTestId(RunFeedBannersTestId.Stuck)).toHaveTextContent(
      "Běh se 30 min nepohnul — restartuji ho (1. pokus).",
    );
  });
});
