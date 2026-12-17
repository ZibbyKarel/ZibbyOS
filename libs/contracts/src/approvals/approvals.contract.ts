import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { ErrorSchema } from "../common.schema";
import { DownloadSelectionSchema } from "../downloads/download.schema";
import { OperatorThreadReplySchema } from "../tasks/task.schema";
import { AnswerApprovalSchema, ApprovalSchema, PrReviewEventSchema } from "./approval.schema";

const c = initContract();

/** Header carrying the operator-only credential that authorizes deciding an approval. */
export const OPERATOR_TOKEN_HEADER = "x-zibby-operator-token";

const ApprovalIdParam = z.object({ id: z.string().min(1) });

/**
 * The approval gate (Phase 3). A gated run pauses at `awaiting-approval` and a
 * pending {@link ApprovalSchema} is created; a human approves (the run resumes) or
 * rejects (the run terminates without performing its action). Polled, like runs.
 */
export const approvalsContract = c.router(
  {
    listPendingApprovals: {
      method: "GET",
      path: "/approvals",
      query: z.object({ status: z.enum(["pending", "approved", "rejected"]).optional() }),
      responses: { 200: z.array(ApprovalSchema) },
      summary: "List approvals (defaults to all; filter by status)",
    },
    getApproval: {
      method: "GET",
      path: "/approvals/:id",
      pathParams: ApprovalIdParam,
      responses: { 200: ApprovalSchema, 404: ErrorSchema },
      summary: "Get a single approval by id",
    },
    approveApproval: {
      method: "POST",
      path: "/approvals/:id/approve",
      pathParams: ApprovalIdParam,
      // todo-10: the operator's pick of the GitHub review event on a PR-review sign-off.
      // Optional and additive — a caller that posts `{}` (or nothing) gets COMMENT.
      body: z
        .object({
          reviewEvent: PrReviewEventSchema.optional(),
          reviewDocument: z.string().max(60_000).optional(),
          // todo-36: the operator discarded ZIBBY's review; `reviewDocument` (may be blank) is
          // the whole review. GitHub needs a body for anything but APPROVE.
          ownReview: z.boolean().optional(),
          replies: z.array(OperatorThreadReplySchema).max(100).optional(),
          // A goal message's text as the operator edited it (goal-message only; blank = the draft).
          messageText: z.string().max(4000).optional(),
          // Stage-approval only: the gated phase's produced file as the operator edited it
          // (e.g. unticked task-list items); written back before the run resumes.
          checkpointArtifact: z.string().max(200_000).optional(),
          // Download batch only: the files to download and, optionally, another folder.
          ...DownloadSelectionSchema.shape,
        })
        .refine((b) => !b.ownReview || !!b.reviewDocument?.trim() || b.reviewEvent === "APPROVE", {
          message: "an own review without text can only approve",
          path: ["reviewDocument"],
        })
        .optional(),
      // 422 = the operator's choices are refused (download batch); the approval stays pending.
      responses: {
        200: ApprovalSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
      },
      summary: "Approve a pending approval (resumes the gated run)",
    },
    rejectApproval: {
      method: "POST",
      path: "/approvals/:id/reject",
      pathParams: ApprovalIdParam,
      // O-12: an optional operator note on the denial, additive alongside the
      // pre-existing empty body — a caller that still posts `{}` is unaffected.
      body: z.object({ reason: z.string().min(1).max(500).optional() }).optional(),
      responses: { 200: ApprovalSchema, 401: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema },
      summary: "Reject a pending approval (terminates the gated run, no action taken)",
    },
    reviseApproval: {
      method: "POST",
      path: "/approvals/:id/revise",
      pathParams: ApprovalIdParam,
      // "Request changes" on a workflow stage checkpoint: the gated phase re-runs
      // with the note as operator guidance, then parks at the same gate again.
      body: z.object({ note: z.string().trim().min(1).max(4000) }),
      responses: { 200: ApprovalSchema, 401: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema },
      summary: "Send a pending stage checkpoint back for rework with an operator note",
    },
    answerApproval: {
      method: "POST",
      path: "/approvals/:id/answer",
      pathParams: ApprovalIdParam,
      body: AnswerApprovalSchema,
      responses: { 200: ApprovalSchema, 401: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema },
      summary: "Answer an agent's operator.question approval (stores the answer, resumes the run)",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type ApprovalsContract = typeof approvalsContract;
