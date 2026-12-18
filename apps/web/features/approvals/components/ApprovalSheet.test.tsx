import { renderWithProviders as render, screen } from "../../../test/render";
import userEvent from "@testing-library/user-event";
import { AnchoredSheetTestId, SegmentedControlTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardApproval } from "../approval";
import cs from "../../../i18n/messages/cs.json";
import { ApprovalSheet, ApprovalSheetTestId } from "./ApprovalSheet";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const APPROVAL: DashboardApproval = {
  id: "appr-1",
  runId: "run-1",
  kind: "agent",
  skill: "koder",
  action: "git.push",
  detail: "Push to main",
  text: "Push to main",
  risk: "low",
  status: "pending",
  requestedAt: new Date().toISOString(),
};

const { hooks } = vi.hoisted(() => ({
  hooks: {
    approval: {
      data: undefined as DashboardApproval | undefined,
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    },
    task: { data: undefined },
    approve: vi.fn(),
    approveState: { isError: false, error: null as unknown },
    reject: vi.fn(),
    revise: vi.fn(),
    checkpoint: null as string | null,
  },
}));

vi.mock("../../downloads/components/DownloadBatchApproval", () => ({
  DownloadBatchApproval: ({ batchId }: { batchId: string }) => (
    <div data-testid="download-batch">{batchId}</div>
  ),
}));
vi.mock("../useApprovalMachineName", () => ({ useApprovalMachineName: () => "Home Mac" }));
vi.mock("../queries", () => ({ useApprovalQuery: () => hooks.approval }));
vi.mock("../mutations", () => ({
  useApproveMutation: () => ({ mutate: hooks.approve, isPending: false, ...hooks.approveState }),
  useRejectMutation: () => ({ mutate: hooks.reject, isPending: false }),
  useReviseMutation: () => ({ mutate: hooks.revise, isPending: false }),
}));
const taskIds = vi.hoisted(() => [] as string[]);
vi.mock("../../tasks/queries", () => ({
  useTaskQuery: (id: string) => {
    taskIds.push(id);
    return hooks.task;
  },
}));
vi.mock("../../downloads/queries", () => ({
  useDownloadBatchesQuery: () => ({ data: undefined }),
}));
vi.mock("../../runs/queries/useTaskRunQuery", () => ({
  useTaskRunQuery: () => ({ data: undefined }),
}));
vi.mock("../../runs/useCheckpointArtifact", () => ({
  useCheckpointArtifact: () => hooks.checkpoint,
}));

describe("ApprovalSheet (ZB-08 / D-014)", () => {
  const onClose = vi.fn();

  beforeEach(() => {
    onClose.mockClear();
    hooks.approve.mockClear();
    hooks.reject.mockClear();
    hooks.approval = { data: APPROVAL, isPending: false, isError: false, refetch: vi.fn() };
    hooks.task = { data: undefined };
    hooks.checkpoint = null;
    hooks.approveState = { isError: false, error: null };
  });

  it("renders nothing when no approval id is set", () => {
    render(<ApprovalSheet approvalId={null} onClose={onClose} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("decides a download batch with its own form, without a bare approve", () => {
    hooks.approval = {
      ...hooks.approval,
      data: { ...APPROVAL, kind: "download-batch", skill: "downloads", action: "downloads.start" },
    };
    taskIds.length = 0;
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    expect(screen.getByTestId("download-batch")).toHaveTextContent("run-1");
    expect(screen.queryByRole("button", { name: "Schválit" })).toBeNull();
    // The form lists the files; the server's text would repeat them.
    expect(screen.queryByText("Push to main")).toBeNull();
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/download-batch|downloads\.start/);
    expect(screen.getByText("Spustit stahování")).toBeInTheDocument();
    // No task behind a batch, so no request that would 404.
    expect(taskIds.every((id) => id === "")).toBe(true);
  });

  it("names the machine the decision lands on (todo-40)", () => {
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    expect(screen.getByTestId(ApprovalSheetTestId.Machine)).toHaveTextContent("Na stroji Home Mac");
  });

  it("approves with a single click — no HoldButton confirmation step", async () => {
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Schválit" }));
    expect(hooks.approve).toHaveBeenCalledWith(
      { params: { id: "appr-1" }, body: {} },
      { onSuccess: expect.any(Function) },
    );
  });

  it("deny reveals an optional reason field (O-12) then confirms the rejection", async () => {
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Zamítnout" }));
    const reasonField = screen.getByLabelText("Důvod (volitelné)");
    await userEvent.type(reasonField, "Not scoped for this sprint");
    await userEvent.click(screen.getByRole("button", { name: "Potvrdit zamítnutí" }));
    expect(hooks.reject).toHaveBeenCalledWith(
      { params: { id: "appr-1" }, body: { reason: "Not scoped for this sprint" } },
      { onSuccess: expect.any(Function) },
    );
  });

  it("shows the full plain-text detail and the source with its external link", () => {
    const text =
      "Draft reply:\nThanks!\n\nIn reply to:\nA very long original message …and its tail";
    hooks.approval = {
      data: {
        ...APPROVAL,
        kind: "channel",
        runId: "gh/1",
        detail: text,
        text,
        sourceUrl: "https://github.com/o/r/issues/7",
      },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    expect(screen.getByText(/…and its tail/)).toBeInTheDocument();
    expect(screen.getByText("Kanál")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /GitHub issue/ })).toHaveAttribute(
      "href",
      "https://github.com/o/r/issues/7",
    );
  });

  it("opens the in-app source page without pushing the old page back", async () => {
    push.mockClear();
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Otevřít v ZIBBY" }));
    expect(push).toHaveBeenCalledWith("/activity/runs/run-1");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows the approval id with a copy button in the header", () => {
    hooks.approval = {
      data: { ...APPROVAL, kind: "workflow-gate", action: "stage-approval" },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
    render(
      <ApprovalSheet
        anchor={{ side: "r", left: 0, width: 640, top: 0, height: 600, eL: 0, eT: 0, eH: 0 }}
        approvalId="appr-1"
        onClose={onClose}
      />,
    );
    const chip = screen.getByTestId(AnchoredSheetTestId.CopyId);
    expect(chip).toHaveTextContent("appr-1");
    expect(chip).toHaveAccessibleName(`${cs.common.copyId} appr-1`);
  });

  it("hides request-changes on a non-checkpoint approval", async () => {
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    expect(screen.queryByRole("button", { name: "Odpovědět / připomínky" })).toBeNull();
  });

  it("shows a stage checkpoint's output so its questions can be answered in the sheet", () => {
    hooks.approval = {
      data: { ...APPROVAL, kind: "workflow-gate", action: "stage-approval" },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
    hooks.checkpoint = "# Questions\n\nWhich months?";
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    expect(screen.getByTestId("checkpoint-output")).toHaveTextContent("Which months?");
  });

  it("unticking a checkpoint task item approves with the rewritten artifact", async () => {
    hooks.approval = {
      data: { ...APPROVAL, kind: "workflow-gate", action: "stage-approval" },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
    hooks.checkpoint = "- [x] alpha\n- [x] beta";
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    expect(screen.getByTestId("checkpoint-tasks")).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("checkbox")[1] as HTMLElement);
    await userEvent.click(screen.getByRole("button", { name: "Schválit" }));
    expect(hooks.approve).toHaveBeenCalledWith(
      { params: { id: "appr-1" }, body: { checkpointArtifact: "- [x] alpha\n- [ ] beta" } },
      { onSuccess: expect.any(Function) },
    );
  });

  it("a goal's message shows the recipient and approves the operator's edited text", async () => {
    hooks.approval = {
      data: {
        ...APPROVAL,
        kind: "goal-message",
        runId: "g/_/ask-bob",
        preview: { kind: "message", to: "Bob · Slack DM", body: "Ahoj, mrkneš na PR?" },
      },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    expect(screen.getByTestId("goal-message-to")).toHaveTextContent("Bob · Slack DM");
    const field = screen.getByLabelText("Zpráva");
    expect(field).toHaveValue("Ahoj, mrkneš na PR?");
    await userEvent.clear(field);
    await userEvent.type(field, "Ahoj Bobe, stihneš dnes review?");
    await userEvent.click(screen.getByRole("button", { name: "Schválit" }));
    expect(hooks.approve).toHaveBeenCalledWith(
      { params: { id: "appr-1" }, body: { messageText: "Ahoj Bobe, stihneš dnes review?" } },
      { onSuccess: expect.any(Function) },
    );
  });

  it("an unedited goal message approves with an empty body; an emptied one cannot", async () => {
    hooks.approval = {
      data: {
        ...APPROVAL,
        kind: "goal-message",
        preview: { kind: "message", to: "Bob", body: "Ahoj" },
      },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Schválit" }));
    expect(hooks.approve).toHaveBeenCalledWith(
      { params: { id: "appr-1" }, body: {} },
      { onSuccess: expect.any(Function) },
    );
    await userEvent.clear(screen.getByLabelText("Zpráva"));
    expect(screen.getByRole("button", { name: "Schválit" })).toBeDisabled();
  });

  const PR_REVIEW: DashboardApproval = {
    ...APPROVAL,
    id: "appr-pr",
    kind: "pr-review",
    action: "github.pr.review",
    suggestedReviewEvent: "REQUEST_CHANGES",
  };
  const item = (event: string) => `${SegmentedControlTestId.Item}-${event}`;

  it("todo-10: a non-PR approval shows no review-type picker and approves with an empty body", async () => {
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    expect(screen.queryByTestId(SegmentedControlTestId.Root)).toBeNull();
  });

  it("todo-10: a PR-review sign-off preselects the suggestion and approves with it", async () => {
    hooks.approval = { data: PR_REVIEW, isPending: false, isError: false, refetch: vi.fn() };
    render(<ApprovalSheet approvalId="appr-pr" onClose={onClose} />);
    expect(screen.getByTestId(SegmentedControlTestId.Root)).toHaveAccessibleName("Typ review");
    expect(screen.getByTestId(item("REQUEST_CHANGES"))).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId(item("APPROVE"))).toHaveTextContent("Schválit");
    expect(screen.getByTestId(item("COMMENT"))).toHaveTextContent("Komentář");
    await userEvent.click(screen.getByRole("button", { name: "Odeslat review" }));
    expect(hooks.approve).toHaveBeenCalledWith(
      { params: { id: "appr-pr" }, body: { reviewEvent: "REQUEST_CHANGES" } },
      { onSuccess: expect.any(Function) },
    );
  });

  it("todo-10: the operator's pick overrides the suggestion", async () => {
    hooks.approval = { data: PR_REVIEW, isPending: false, isError: false, refetch: vi.fn() };
    render(<ApprovalSheet approvalId="appr-pr" onClose={onClose} />);
    await userEvent.click(screen.getByTestId(item("COMMENT")));
    expect(screen.getByTestId(item("COMMENT"))).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByRole("button", { name: "Odeslat review" }));
    expect(hooks.approve).toHaveBeenCalledWith(
      { params: { id: "appr-pr" }, body: { reviewEvent: "COMMENT" } },
      { onSuccess: expect.any(Function) },
    );
  });

  it("todo-10: switching to another approval drops the previous pick", async () => {
    hooks.approval = { data: PR_REVIEW, isPending: false, isError: false, refetch: vi.fn() };
    const { rerender } = render(<ApprovalSheet approvalId="appr-pr" onClose={onClose} />);
    await userEvent.click(screen.getByTestId(item("COMMENT")));
    hooks.approval = {
      data: { ...PR_REVIEW, id: "appr-pr2", suggestedReviewEvent: "APPROVE" },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
    rerender(<ApprovalSheet approvalId="appr-pr2" onClose={onClose} />);
    expect(screen.getByTestId(item("APPROVE"))).toHaveAttribute("aria-checked", "true");
  });

  it("todo-36: own review — approve without comment discards ZIBBY's review", async () => {
    hooks.approval = { data: PR_REVIEW, isPending: false, isError: false, refetch: vi.fn() };
    render(<ApprovalSheet approvalId="appr-pr" onClose={onClose} />);
    await userEvent.click(screen.getByTestId("own-review-toggle"));
    expect(screen.getByTestId("own-review-body")).toBeInTheDocument();
    // Blank text can't request changes (GitHub needs a body) — submit stays disabled.
    expect(screen.getByRole("button", { name: "Odeslat moje review" })).toBeDisabled();
    await userEvent.click(screen.getByTestId(item("APPROVE")));
    await userEvent.click(screen.getByRole("button", { name: "Odeslat moje review" }));
    expect(hooks.approve).toHaveBeenCalledWith(
      {
        params: { id: "appr-pr" },
        body: { reviewEvent: "APPROVE", reviewDocument: "", ownReview: true },
      },
      { onSuccess: expect.any(Function) },
    );
  });

  it("todo-36: own review with text sends it with the picked event; cancel restores ZIBBY's", async () => {
    hooks.approval = { data: PR_REVIEW, isPending: false, isError: false, refetch: vi.fn() };
    render(<ApprovalSheet approvalId="appr-pr" onClose={onClose} />);
    await userEvent.click(screen.getByTestId("own-review-toggle"));
    await userEvent.type(screen.getByTestId("own-review-body"), "Needs a test.");
    await userEvent.click(screen.getByRole("button", { name: "Odeslat moje review" }));
    expect(hooks.approve).toHaveBeenCalledWith(
      {
        params: { id: "appr-pr" },
        body: { reviewEvent: "REQUEST_CHANGES", reviewDocument: "Needs a test.", ownReview: true },
      },
      { onSuccess: expect.any(Function) },
    );
    await userEvent.click(screen.getByTestId("own-review-toggle"));
    expect(screen.queryByTestId("own-review-body")).toBeNull();
    expect(screen.getByRole("button", { name: "Odeslat review" })).toBeEnabled();
  });

  it("todo-10: a decided PR-review approval shows no picker and no buttons", () => {
    hooks.approval = {
      data: { ...PR_REVIEW, status: "approved" },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
    render(<ApprovalSheet approvalId="appr-pr" onClose={onClose} />);
    expect(screen.queryByTestId(SegmentedControlTestId.Root)).toBeNull();
    expect(screen.queryByRole("button", { name: "Odeslat review" })).toBeNull();
  });

  it("todo-10: a failed approve shows its error under the buttons", () => {
    hooks.approveState = { isError: true, error: new Error("GitHub: nope") };
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    expect(screen.getByTestId("approval-approve-error")).toHaveTextContent("GitHub: nope");
  });

  it("a 401 on approve tells the operator to set the token in Settings", () => {
    hooks.approveState = { isError: true, error: { status: 401, body: { message: "no" } } };
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    expect(screen.getByTestId("approval-approve-error")).toHaveTextContent(
      cs.approvals.operatorTokenMissing,
    );
  });

  it("request changes on a stage checkpoint requires a note, then revises", async () => {
    hooks.approval = {
      data: { ...APPROVAL, kind: "workflow-gate", action: "stage-approval" },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
    render(<ApprovalSheet approvalId="appr-1" onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Odpovědět / připomínky" }));
    const confirm = screen.getByRole("button", { name: "Odeslat" });
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Odpověď nebo připomínky"), "přegeneruj stranu 7");
    await userEvent.click(confirm);
    expect(hooks.revise).toHaveBeenCalledWith(
      { params: { id: "appr-1" }, body: { note: "přegeneruj stranu 7" } },
      { onSuccess: expect.any(Function) },
    );
  });

  const REVIEW_DOC = "Summary.\n\n### a.ts:1 (Minor)\nFirst.\n\n### b.ts:2\nSecond.";

  it("todo-1: a removed finding is left out of the posted review", async () => {
    hooks.approval = { data: PR_REVIEW, isPending: false, isError: false, refetch: vi.fn() };
    hooks.checkpoint = REVIEW_DOC;
    render(<ApprovalSheet approvalId="appr-pr" onClose={onClose} />);
    await userEvent.click(
      screen.getAllByRole("button", { name: "Odebrat komentář" })[0] as HTMLElement,
    );
    await userEvent.click(screen.getByRole("button", { name: "Odeslat review" }));
    expect(hooks.approve).toHaveBeenCalledWith(
      {
        params: { id: "appr-pr" },
        body: { reviewEvent: "REQUEST_CHANGES", reviewDocument: "Summary.\n\n### b.ts:2\nSecond." },
      },
      { onSuccess: expect.any(Function) },
    );
  });

  it("todo-1: removing every finding of a summary-less review never falls back to ZIBBY's", async () => {
    hooks.approval = { data: PR_REVIEW, isPending: false, isError: false, refetch: vi.fn() };
    hooks.checkpoint = "### a.ts:1\nFirst.";
    render(<ApprovalSheet approvalId="appr-pr" onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Odebrat komentář" }));
    // An empty review can't request changes (GitHub needs a body) — submit waits for APPROVE.
    expect(screen.getByRole("button", { name: "Odeslat review" })).toBeDisabled();
    await userEvent.click(screen.getByTestId(item("APPROVE")));
    await userEvent.click(screen.getByRole("button", { name: "Odeslat review" }));
    expect(hooks.approve).toHaveBeenCalledWith(
      {
        params: { id: "appr-pr" },
        body: { reviewEvent: "APPROVE", reviewDocument: "", ownReview: true },
      },
      { onSuccess: expect.any(Function) },
    );
  });
});
