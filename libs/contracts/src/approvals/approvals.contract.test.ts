import { describe, expect, it } from "vitest";
import { ApprovalSchema, PrThreadReplySchema, approvalsContract } from "../index";

describe("approvalsContract", () => {
  it("exposes list/get/approve/reject under /api/approvals", () => {
    expect(approvalsContract.listPendingApprovals.path).toBe("/api/approvals");
    expect(approvalsContract.getApproval.path).toBe("/api/approvals/:id");
    expect(approvalsContract.approveApproval.path).toBe("/api/approvals/:id/approve");
    expect(approvalsContract.rejectApproval.path).toBe("/api/approvals/:id/reject");
    expect(approvalsContract.approveApproval.method).toBe("POST");
  });

  it("approveApproval takes an optional reviewEvent (todo-10), still accepting an empty body", () => {
    const body = approvalsContract.approveApproval.body;
    expect(body.safeParse(undefined).success).toBe(true);
    expect(body.safeParse({}).success).toBe(true);
    expect(body.safeParse({ reviewEvent: "APPROVE" }).success).toBe(true);
    expect(body.safeParse({ reviewEvent: "REQUEST_CHANGES" }).success).toBe(true);
    expect(body.safeParse({ reviewEvent: "COMMENT" }).success).toBe(true);
    expect(body.safeParse({ reviewEvent: "MERGE" }).success).toBe(false);
  });

  it("todo-36: an own review (ownReview) may be blank only when it approves", () => {
    const body = approvalsContract.approveApproval.body;
    expect(body.safeParse({ ownReview: true, reviewEvent: "APPROVE" }).success).toBe(true);
    expect(
      body.safeParse({ ownReview: true, reviewEvent: "COMMENT", reviewDocument: "Mine" }).success,
    ).toBe(true);
    expect(body.safeParse({ ownReview: true, reviewEvent: "COMMENT" }).success).toBe(false);
    expect(
      body.safeParse({ ownReview: true, reviewEvent: "REQUEST_CHANGES", reviewDocument: "  " })
        .success,
    ).toBe(false);
    expect(body.safeParse({ ownReview: true }).success).toBe(false);
  });

  it("rejectApproval takes an optional reason (ZB-08 deny-with-reason), still accepting an empty body", () => {
    const body = approvalsContract.rejectApproval.body;
    expect(body.safeParse({}).success).toBe(true);
    expect(body.safeParse(undefined).success).toBe(true);
    expect(body.safeParse({ reason: "Not now" }).success).toBe(true);
    expect(body.safeParse({ reason: "" }).success).toBe(false);
  });
});

describe("reviseApproval", () => {
  it("posts a required, non-blank note to /api/approvals/:id/revise", () => {
    expect(approvalsContract.reviseApproval.path).toBe("/api/approvals/:id/revise");
    const body = approvalsContract.reviseApproval.body;
    expect(body.safeParse({ note: "redo page 7" }).success).toBe(true);
    expect(body.safeParse({ note: "   " }).success).toBe(false);
    expect(body.safeParse({}).success).toBe(false);
  });
});

describe("approval schema", () => {
  const base = {
    id: "agent_1_ab",
    runId: "agent-007_1_p0",
    kind: "agent",
    skill: "Agent 007",
    action: "run",
    detail: "do the thing",
    risk: "high",
    status: "pending",
    requestedAt: new Date().toISOString(),
  };

  it("todo-10: carries an optional suggested and chosen review event", () => {
    expect(
      ApprovalSchema.safeParse({
        ...base,
        kind: "pr-review",
        suggestedReviewEvent: "REQUEST_CHANGES",
      }).success,
    ).toBe(true);
    expect(ApprovalSchema.safeParse({ ...base, reviewEvent: "APPROVE" }).success).toBe(true);
    expect(ApprovalSchema.safeParse({ ...base, reviewEvent: "approve" }).success).toBe(false);
  });

  it("accepts a pending approval and an approved one with decidedAt", () => {
    expect(ApprovalSchema.safeParse(base).success).toBe(true);
    expect(
      ApprovalSchema.safeParse({ ...base, status: "approved", decidedAt: new Date().toISOString() })
        .success,
    ).toBe(true);
  });

  it("rejects an unknown kind or risk", () => {
    expect(ApprovalSchema.safeParse({ ...base, kind: "wizard" }).success).toBe(false);
    expect(ApprovalSchema.safeParse({ ...base, risk: "extreme" }).success).toBe(false);
  });

  it("accepts the budget-override kind 'task' (Phase 8.1)", () => {
    expect(
      ApprovalSchema.safeParse({ ...base, kind: "task", action: "spend-past-cap" }).success,
    ).toBe(true);
  });

  it("accepts the chat kind (inline chat approvals)", () => {
    expect(
      ApprovalSchema.safeParse({ ...base, kind: "chat", runId: "conv_1/0123456789abcdef" }).success,
    ).toBe(true);
  });

  describe("department (NS2 F3c)", () => {
    it("accepts a department-tagged approval", () => {
      const parsed = ApprovalSchema.safeParse({ ...base, department: "dev" });
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.department).toBe("dev");
    });

    it("is omissible — every pre-existing approval re-parses untouched", () => {
      const parsed = ApprovalSchema.safeParse(base);
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.department).toBeUndefined();
    });

    it("rejects an id outside the closed department enum", () => {
      expect(ApprovalSchema.safeParse({ ...base, department: "Warp Drive" }).success).toBe(false);
    });
  });

  describe("sourceUrl (Phase 127)", () => {
    it("accepts a link back to the item's origin", () => {
      const parsed = ApprovalSchema.safeParse({
        ...base,
        sourceUrl: "https://github.com/acme/repo/issues/42",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.sourceUrl).toBe("https://github.com/acme/repo/issues/42");
      }
    });

    it("is omissible — every pre-existing approval re-parses untouched", () => {
      const parsed = ApprovalSchema.safeParse(base);
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.sourceUrl).toBeUndefined();
    });
  });
});

describe("operator thread replies", () => {
  it("approveApproval accepts an optional checkpointArtifact", () => {
    const body = approvalsContract.approveApproval.body;
    expect(body.safeParse({ checkpointArtifact: "- [ ] a" }).success).toBe(true);
    expect(body.safeParse({ checkpointArtifact: "x".repeat(200_001) }).success).toBe(false);
  });

  it("approveApproval accepts replies with a valid threadId and empty body", () => {
    const body = approvalsContract.approveApproval.body;
    expect(
      body.safeParse({ replies: [{ threadId: "PRRT_a", body: "", resolve: true }] }).success,
    ).toBe(true);
    expect(body.safeParse({ replies: [{ threadId: "x", body: "", resolve: true }] }).success).toBe(
      false,
    );
  });

  it("PrThreadReplySchema allows an empty body but caps at 500", () => {
    expect(PrThreadReplySchema.safeParse({ threadId: "PRRT_a", body: "" }).success).toBe(true);
    expect(
      PrThreadReplySchema.safeParse({ threadId: "PRRT_a", body: "x".repeat(501) }).success,
    ).toBe(false);
  });
});
