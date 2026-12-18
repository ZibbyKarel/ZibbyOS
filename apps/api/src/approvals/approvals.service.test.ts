import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApprovalAlreadyDecidedError,
  ApprovalNotAnswerableError,
  ApprovalNotFoundError,
  ApprovalNotRevisableError,
  ApprovalOwnedElsewhereError,
} from "./approvals.errors";
import { initInstanceRole, resetInstanceRoleForTest } from "../shared/instance-role";
import { ApprovalsService } from "./approvals.service";
import { ApprovalsStorageService } from "./approvals.storage.service";

describe("ApprovalsService", () => {
  let dir: string;
  let storage: ApprovalsStorageService;
  let service: ApprovalsService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "approvals-svc-"));
    storage = new ApprovalsStorageService(dir);
    await storage.onModuleInit();
    service = new ApprovalsService(storage);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const request = () =>
    service.requestApproval({
      runId: "agent-007_1_p0",
      kind: "agent",
      skill: "Agent 007",
      action: "run",
      detail: "do it",
      risk: "high",
    });

  it("records the operator's own add as already approved, silently and without resuming a runner", async () => {
    const record = vi.fn();
    const silent = new ApprovalsService(storage, undefined, {
      record,
    } as unknown as ConstructorParameters<typeof ApprovalsService>[2]);
    const resume = vi.fn();
    silent.register("download-batch", { resume, cancel: vi.fn() });
    const saved = await silent.recordOperatorApproval({
      runId: "dl_1",
      kind: "download-batch",
      skill: "downloads",
      action: "downloads.start",
      detail: "Operator added 1 file(s)",
      risk: "medium",
    });
    expect(saved.status).toBe("approved");
    expect(saved.decidedAt).toBe(saved.requestedAt);
    // Absent `decidedBy` = the operator; never ZIBBY.
    expect(saved.decidedBy).toBeUndefined();
    expect(await storage.get(saved.id)).toMatchObject({ status: "approved", runId: "dl_1" });
    expect(await silent.list("pending")).toEqual([]);
    expect(record).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "approval-requested" }),
    );
    expect(resume).not.toHaveBeenCalled();
  });

  it("creates a pending approval and lists it", async () => {
    const created = await request();
    expect(created.status).toBe("pending");
    const pending = await service.list("pending");
    expect(pending.map((a) => a.id)).toContain(created.id);
  });

  it("approve passes the edited checkpoint to the runner for a stage-approval only", async () => {
    const resume = vi.fn();
    service.register("agent", { resume, cancel: vi.fn() });
    const stage = await service.requestApproval({
      runId: "agent-007_1_p0",
      kind: "agent",
      skill: "wf",
      action: "stage-approval",
      detail: "d",
      risk: "low",
    });
    await service.approve(stage.id, { checkpointArtifact: "- [ ] a" });
    expect(resume).toHaveBeenCalledWith("agent-007_1_p0", expect.anything(), "- [ ] a");

    resume.mockClear();
    const other = await request();
    await service.approve(other.id, { checkpointArtifact: "- [ ] a" });
    expect(resume).toHaveBeenCalledWith("agent-007_1_p0", expect.anything());
  });

  it("approve resumes the registered runner exactly once and marks approved", async () => {
    const resume = vi.fn();
    const cancel = vi.fn();
    service.register("agent", { resume, cancel });
    const created = await request();

    const decided = await service.approve(created.id);
    expect(decided.status).toBe("approved");
    expect(decided.decidedAt).toBeTruthy();
    expect(resume).toHaveBeenCalledWith("agent-007_1_p0", decided);
    expect(cancel).not.toHaveBeenCalled();
  });

  // todo-17: the web refetches off the reject response / the settled signal, so both must
  // land only after the runner applied the decision (e.g. a PR gate stamp discarded).
  it("reject awaits an async cancel before resolving", async () => {
    let discarded = false;
    service.register("agent", {
      resume: vi.fn(),
      cancel: async () => {
        await new Promise((r) => setTimeout(r, 5));
        discarded = true;
      },
    });
    const created = await request();
    await service.reject(created.id);
    expect(discarded).toBe(true);
  });

  it("reject still resolves when the runner's cancel throws", async () => {
    service.register("agent", {
      resume: vi.fn(),
      cancel: () => Promise.reject(new Error("boom")),
    });
    const created = await request();
    await expect(service.reject(created.id)).resolves.toMatchObject({ status: "rejected" });
  });

  it("emits a settled signal after the runner applied approve / reject", async () => {
    const order: string[] = [];
    service.register("agent", {
      resume: async () => {
        await new Promise((r) => setTimeout(r, 5));
        order.push("resumed");
      },
      cancel: () => {
        order.push("cancelled");
      },
    });
    const seen: unknown[] = [];
    const sub = service.settled().subscribe((e) => {
      order.push("settled");
      seen.push(e);
    });
    const a = await request();
    await service.approve(a.id);
    const b = await request();
    await service.reject(b.id);
    sub.unsubscribe();
    expect(order).toEqual(["resumed", "settled", "cancelled", "settled"]);
    expect(seen).toEqual([
      { approvalId: a.id, kind: "agent", status: "approved" },
      { approvalId: b.id, kind: "agent", status: "rejected" },
    ]);
  });

  it("emits settled even when resume throws, and still rethrows", async () => {
    service.register("agent", {
      resume: () => Promise.reject(new Error("push failed")),
      cancel: vi.fn(),
    });
    const seen: unknown[] = [];
    const sub = service.settled().subscribe((e) => seen.push(e));
    const a = await request();
    await expect(service.approve(a.id)).rejects.toThrow("push failed");
    sub.unsubscribe();
    expect(seen).toHaveLength(1);
  });

  describe("secondary instance (shared data root)", () => {
    afterEach(() => {
      delete process.env.ZIBBY_ROLE;
      resetInstanceRoleForTest();
    });

    it("refuses to decide an approval another process requested, leaving it pending", async () => {
      // Requested by the "primary" (a separate service instance over the same store).
      const created = await request();
      process.env.ZIBBY_ROLE = "secondary";
      initInstanceRole({ port: 0 });
      const secondary = new ApprovalsService(storage);
      const resume = vi.fn();
      secondary.register("agent", { resume, cancel: vi.fn() });

      await expect(secondary.approve(created.id)).rejects.toBeInstanceOf(
        ApprovalOwnedElsewhereError,
      );
      await expect(secondary.reject(created.id)).rejects.toBeInstanceOf(
        ApprovalOwnedElsewhereError,
      );
      expect(resume).not.toHaveBeenCalled();
      expect((await storage.get(created.id)).status).toBe("pending");
    });

    it("still decides approvals its own runs requested", async () => {
      process.env.ZIBBY_ROLE = "secondary";
      initInstanceRole({ port: 0 });
      const resume = vi.fn();
      service.register("agent", { resume, cancel: vi.fn() });
      const created = await request();

      expect((await service.approve(created.id)).status).toBe("approved");
      expect(resume).toHaveBeenCalledOnce();
    });
  });

  describe("answer (D-ASK)", () => {
    const question = () =>
      service.requestApproval({
        runId: "wf_1.build_123_9",
        kind: "workflow-stage",
        skill: "Writer",
        action: "operator.question",
        detail: JSON.stringify({ summary: "Which env?" }),
        risk: "high",
      });

    it("approves an operator.question with the answer as reason and resumes the run", async () => {
      const resume = vi.fn();
      service.register("workflow-stage", { resume, cancel: vi.fn() });
      const created = await question();
      const answered = await service.answer(created.id, "staging");
      expect(answered.status).toBe("approved");
      expect(answered.reason).toBe("staging");
      expect(resume).toHaveBeenCalledWith("wf_1.build_123_9", answered);
    });

    it("refuses a non-question approval and leaves it pending", async () => {
      const created = await request();
      await expect(service.answer(created.id, "yes")).rejects.toBeInstanceOf(
        ApprovalNotAnswerableError,
      );
      expect((await service.get(created.id)).status).toBe("pending");
    });

    it("an already-decided question is the existing already-decided error", async () => {
      service.register("workflow-stage", { resume: vi.fn(), cancel: vi.fn() });
      const created = await question();
      await service.answer(created.id, "staging");
      await expect(service.answer(created.id, "prod")).rejects.toBeInstanceOf(
        ApprovalAlreadyDecidedError,
      );
    });
  });

  it("todo-10: approve records the operator's reviewEvent and hands the approval to the runner", async () => {
    const resume = vi.fn();
    service.register("pr-review", { resume, cancel: vi.fn() });
    const created = await service.requestApproval({
      runId: "task_r1",
      kind: "pr-review",
      skill: "code-reviewer",
      action: "github.pr.review",
      detail: "Post review",
      risk: "medium",
      suggestedReviewEvent: "REQUEST_CHANGES",
    });
    expect(created.suggestedReviewEvent).toBe("REQUEST_CHANGES");
    const decided = await service.approve(created.id, { reviewEvent: "APPROVE" });
    expect(decided.reviewEvent).toBe("APPROVE");
    expect((await service.get(created.id)).reviewEvent).toBe("APPROVE");
    expect(resume).toHaveBeenCalledWith(
      "task_r1",
      expect.objectContaining({ reviewEvent: "APPROVE" }),
    );
  });

  it("approve stores the operator's edited review document only on a PR-review gate", async () => {
    const resume = vi.fn();
    service.register("workflow-gate", { resume, cancel: vi.fn() });
    const gate = await service.requestApproval({
      runId: "wf_1",
      kind: "workflow-gate",
      skill: "PR Review",
      action: "stage-approval",
      detail: "Review it",
      risk: "low",
      suggestedReviewEvent: "COMMENT",
    });
    const decided = await service.approve(gate.id, { reviewDocument: "edited doc" });
    expect(decided.reviewDocument).toBe("edited doc");
    expect(resume).toHaveBeenCalledWith(
      "wf_1",
      expect.objectContaining({ reviewDocument: "edited doc" }),
    );
    // an approval with no review suggestion ignores it
    const other = await request();
    expect(
      (await service.approve(other.id, { reviewDocument: "x" })).reviewDocument,
    ).toBeUndefined();
  });

  it("approve stores the operator's edited message text only on a goal-message", async () => {
    const resume = vi.fn();
    service.register("goal-message", { resume, cancel: vi.fn() });
    const draft = await service.requestApproval({
      runId: "g/_/ask-bob",
      kind: "goal-message",
      skill: "goal",
      action: "message.send",
      detail: "{}",
      risk: "medium",
    });
    const decided = await service.approve(draft.id, { messageText: "edited" });
    expect(resume).toHaveBeenCalledWith(
      "g/_/ask-bob",
      expect.objectContaining({ messageText: "edited" }),
    );
    expect(decided.messageText).toBe("edited");
    const other = await request();
    expect((await service.approve(other.id, { messageText: "x" })).messageText).toBeUndefined();
  });

  it("todo-36: an own review is recorded (blank text kept) only on a PR-review sign-off", async () => {
    const resume = vi.fn();
    service.register("workflow-gate", { resume, cancel: vi.fn() });
    const gate = await service.requestApproval({
      runId: "wf_1",
      kind: "workflow-gate",
      skill: "PR Review",
      action: "stage-approval",
      detail: "Review it",
      risk: "low",
      suggestedReviewEvent: "REQUEST_CHANGES",
    });
    const decided = await service.approve(gate.id, { reviewEvent: "APPROVE", ownReview: true });
    expect(decided).toMatchObject({ ownReview: true, reviewDocument: "", reviewEvent: "APPROVE" });
    expect(resume).toHaveBeenCalledWith(
      "wf_1",
      expect.objectContaining({ ownReview: true, reviewDocument: "" }),
    );
    const other = await request();
    const plain = await service.approve(other.id, { ownReview: true });
    expect(plain.ownReview).toBeUndefined();
    expect(plain.reviewDocument).toBeUndefined();
  });

  it("approve stores the operator's replies on the approval and hands them to the runner", async () => {
    const resume = vi.fn();
    service.register("pr-address-comments", { resume, cancel: vi.fn() });
    const created = await service.requestApproval({
      runId: "task_r2",
      kind: "pr-address-comments",
      skill: "fullstack-developer",
      action: "github.pr.comment",
      detail: "Push and reply",
      risk: "medium",
    });
    const replies = [{ threadId: "PRRT_a", body: "Fixed.", resolve: true }];
    const decided = await service.approve(created.id, { replies });
    expect(decided.replies).toEqual(replies);
    expect((await service.get(created.id)).replies).toEqual(replies);
    expect(resume).toHaveBeenCalledWith("task_r2", expect.objectContaining({ replies }));
    // any other kind ignores replies
    const other = await request();
    expect((await service.approve(other.id, { replies })).replies).toBeUndefined();
  });

  it("todo-10: a reviewEvent on an approval without a suggestion is not recorded", async () => {
    const created = await request();
    const decided = await service.approve(created.id, { reviewEvent: "APPROVE" });
    expect(decided.reviewEvent).toBeUndefined();
    expect((await service.get(created.id)).reviewEvent).toBeUndefined();
  });

  it("todo-10: approve without a reviewEvent records none", async () => {
    const created = await request();
    const decided = await service.approve(created.id);
    expect(decided.reviewEvent).toBeUndefined();
  });

  it("revise routes the note to the runner and only works on a stage checkpoint", async () => {
    const revise = vi.fn();
    service.register("workflow-gate", { resume: vi.fn(), cancel: vi.fn(), revise });
    const gate = (action: string) =>
      service.requestApproval({
        runId: "wf_1",
        kind: "workflow-gate",
        skill: "Coloring Book",
        action,
        detail: "review",
        risk: "low",
      });

    const cap = await gate("spend-past-cap");
    await expect(service.revise(cap.id, "nope")).rejects.toBeInstanceOf(ApprovalNotRevisableError);
    expect((await service.get(cap.id)).status).toBe("pending");

    const stage = await gate("stage-approval");
    const decided = await service.revise(stage.id, "redo page 7");
    expect(decided).toMatchObject({ status: "revised", reason: "redo page 7" });
    expect(revise).toHaveBeenCalledWith("wf_1", "redo page 7");
  });

  it("reject cancels the run and a second decision is rejected", async () => {
    const resume = vi.fn();
    const cancel = vi.fn();
    service.register("agent", { resume, cancel });
    const created = await request();

    await service.reject(created.id);
    expect(cancel).toHaveBeenCalledWith("agent-007_1_p0");
    await expect(service.approve(created.id)).rejects.toBeInstanceOf(ApprovalAlreadyDecidedError);
  });

  it("cancelPendingForRun rejects the run's pending approval without a runner round-trip", async () => {
    const resume = vi.fn();
    const cancel = vi.fn();
    service.register("agent", { resume, cancel });
    const created = await request();

    await service.cancelPendingForRun("agent-007_1_p0");
    const got = await service.get(created.id);
    expect(got.status).toBe("rejected");
    // The caller is the runner deleting the run itself — no resume/cancel back-call.
    expect(resume).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    // Other runs' approvals are untouched and an empty match is a no-op.
    await expect(service.cancelPendingForRun("other-run")).resolves.toBeUndefined();
  });

  it("concurrent approve+reject on the same id: exactly one runner call wins, no split-brain (claim 5 — TOCTOU regression)", async () => {
    const resume = vi.fn();
    const cancel = vi.fn();
    service.register("agent", { resume, cancel });
    const created = await request();

    const results = await Promise.allSettled([
      service.approve(created.id),
      service.reject(created.id),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejectedResults = results.filter((r) => r.status === "rejected");

    // Exactly one of the two concurrent decisions wins; the other must observe the
    // already-decided state and throw, not silently succeed.
    expect(fulfilled).toHaveLength(1);
    expect(rejectedResults).toHaveLength(1);
    const loser = rejectedResults[0];
    if (loser?.status === "rejected") {
      expect(loser.reason).toBeInstanceOf(ApprovalAlreadyDecidedError);
    }

    // Exactly one runner action total — no double-spawn, no resume-after-reject.
    expect(resume.mock.calls.length + cancel.mock.calls.length).toBe(1);

    // The persisted state is single, consistent, terminal — not corrupted.
    const final = await service.get(created.id);
    expect(["approved", "rejected"]).toContain(final.status);
  });

  it("two concurrent approve calls on the same id: only the first actually resumes the run", async () => {
    const resume = vi.fn();
    const cancel = vi.fn();
    service.register("agent", { resume, cancel });
    const created = await request();

    const results = await Promise.allSettled([
      service.approve(created.id),
      service.approve(created.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("404s on an unknown id", async () => {
    await expect(service.get("nope")).rejects.toBeInstanceOf(ApprovalNotFoundError);
  });

  describe("department tagging (NS2 F3c)", () => {
    const makeActivity = () => ({ record: vi.fn().mockResolvedValue(undefined) });

    it("persists the tag and stamps it into the approval-requested activity refs", async () => {
      const activity = makeActivity();
      const tagged = new ApprovalsService(storage, undefined, activity as never);
      const created = await tagged.requestApproval({
        runId: "pipe-run-1.p0_koder",
        kind: "workflow-stage",
        skill: "Kodér",
        action: "git.push",
        detail: "push the fix branch",
        risk: "medium",
        department: "dev",
      });
      expect(created.department).toBe("dev");
      const persisted = await tagged.get(created.id);
      expect(persisted.department).toBe("dev");
      expect(activity.record).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "approval-requested",
          refs: expect.objectContaining({ department: "dev" }),
        }),
      );
    });

    it("omits the tag entirely when the caller supplies none — never invents an owner", async () => {
      const activity = makeActivity();
      const untagged = new ApprovalsService(storage, undefined, activity as never);
      const created = await untagged.requestApproval({
        runId: "machine-1",
        kind: "machine",
        skill: "system",
        action: "rename-files",
        detail: "rename",
        risk: "high",
      });
      expect(created.department).toBeUndefined();
      expect("department" in created).toBe(false);
      const refs = activity.record.mock.calls[0]?.[0]?.refs as Record<string, unknown>;
      expect("department" in refs).toBe(false);
    });

    it("announces approval-requested only once the approval is persisted", async () => {
      const activity = makeActivity();
      const svc = new ApprovalsService(storage, undefined, activity as never);
      const order: string[] = [];
      const create = storage.create.bind(storage);
      vi.spyOn(storage, "create").mockImplementation(async (a) => {
        const saved = await create(a);
        order.push("persisted");
        return saved;
      });
      activity.record.mockImplementation(async () => {
        order.push("announced");
      });
      await svc.requestApproval({
        runId: "task-1",
        kind: "pr-review",
        skill: "code-reviewer",
        action: "github.pr.review",
        detail: "post review",
        risk: "medium",
      });
      expect(order).toEqual(["persisted", "announced"]);
    });
  });

  describe("sourceUrl tagging (Phase 127)", () => {
    it("persists the source link when the caller supplies one", async () => {
      const created = await service.requestApproval({
        runId: "team/C1-100",
        kind: "channel",
        skill: "Team Slack",
        action: "channel.reply",
        detail: "draft reply",
        risk: "low",
        sourceUrl: "https://acme.slack.com/archives/C1/p100",
      });
      expect(created.sourceUrl).toBe("https://acme.slack.com/archives/C1/p100");
      const persisted = await service.get(created.id);
      expect(persisted.sourceUrl).toBe("https://acme.slack.com/archives/C1/p100");
    });

    it("omits the field entirely when the caller supplies none", async () => {
      const created = await service.requestApproval({
        runId: "team/C1-200",
        kind: "channel",
        skill: "Team Slack",
        action: "channel.reply",
        detail: "draft reply",
        risk: "low",
      });
      expect(created.sourceUrl).toBeUndefined();
      expect("sourceUrl" in created).toBe(false);
    });
  });

  it("persists durably: a fresh service over the same dir sees the approval", async () => {
    const created = await request();
    const fresh = new ApprovalsService(new ApprovalsStorageService(dir));
    const got = await fresh.get(created.id);
    expect(got.id).toBe(created.id);
  });
});
