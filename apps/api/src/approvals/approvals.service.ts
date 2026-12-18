import { Injectable, Optional } from "@nestjs/common";
import {
  type Approval,
  type ApprovalRunKind,
  DOWNLOAD_APPROVAL_TTL_MS,
  type DepartmentId,
  type DownloadSelection,
  OPERATOR_QUESTION_ACTION,
  type OperatorThreadReply,
  type PrReviewEvent,
} from "@zibby/contracts";
import { type Observable, Subject } from "rxjs";
import { ActivityLogService } from "../activity/activity-log.service";
import { withPathLock } from "../shared/file-storage";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import {
  ApprovalAlreadyDecidedError,
  ApprovalNotAnswerableError,
  ApprovalNotRevisableError,
  ApprovalOwnedElsewhereError,
} from "./approvals.errors";
import { ApprovalsStorageService } from "./approvals.storage.service";
import { isPrimaryInstance } from "../shared/instance-role";

/** How long a held chat call waits for the operator before its approval expires (chat gate Q8). */
export const CHAT_APPROVAL_WAIT_MS = 300_000;
/** The reason an expired chat approval is rejected with (the chat card keys on `Expired`). */
export const CHAT_APPROVAL_EXPIRED_REASON = "Expired: no decision in time.";

/** A pending `kind:"chat"` approval past its wait: nothing is holding its call any more. */
export function chatApprovalExpired(a: Approval, now = Date.now()): boolean {
  return (
    a.kind === "chat" &&
    a.status === "pending" &&
    now - Date.parse(a.requestedAt) > CHAT_APPROVAL_WAIT_MS
  );
}

/** The reason an undecided `download-batch` approval is rejected with. */
export const DOWNLOAD_APPROVAL_EXPIRED_REASON = "Expired: no decision within 24 hours.";

/** Why a pending approval can no longer be approved, or `null`. */
export function approvalExpiredReason(a: Approval, now = Date.now()): string | null {
  if (chatApprovalExpired(a, now)) return CHAT_APPROVAL_EXPIRED_REASON;
  return a.kind === "download-batch" &&
    a.status === "pending" &&
    now - Date.parse(a.requestedAt) >= DOWNLOAD_APPROVAL_TTL_MS
    ? DOWNLOAD_APPROVAL_EXPIRED_REASON
    : null;
}

/**
 * The capability the approvals service needs from a runner to act on a decision,
 * without a compile-time dependency on the concrete runner (which would be a
 * cycle: runners depend on this service to *create* approvals). Runners register
 * themselves at startup.
 */
export interface ResumableRunner {
  /**
   * Spawn an approved, previously-paused run. `approval` is the decided record —
   * todo-10: a PR-review runner reads the operator's `reviewEvent` from it.
   */
  resume(
    runId: string,
    approval?: Approval,
    /** Stage-approval only: the operator's edited copy of the gated phase's output. */
    checkpointArtifact?: string,
  ): Promise<void> | void;
  /**
   * Optional: check the operator's choices before the approval is decided. Throwing
   * `ApprovalChoiceInvalidError` leaves it pending, so the operator can correct them.
   */
  validate?(runId: string, choices: DownloadSelection): Promise<void>;
  /**
   * Terminate a rejected run without performing its action. A returned promise is awaited
   * (todo-17), so the reject response and the settled signal land after the effect.
   */
  cancel(runId: string): Promise<void> | void;
  /** Optional: re-run the gated step with the operator's change request. */
  revise?(runId: string, note: string): Promise<void> | void;
}

/**
 * todo-17 — a decision whose runner effect (resume / cancel / revise) has finished, pushed onto
 * `/api/events` as the `"approvals"` scope. The `approval-*` activity is recorded at decide time,
 * BEFORE the runner acts, so a client refetching off it alone can read the pre-decision state.
 */
export interface ApprovalSettledEvent {
  approvalId: string;
  kind: ApprovalRunKind;
  status: Approval["status"];
}

/** Inputs a runner supplies when it pauses a run on the approval gate. */
export interface RequestApprovalInput {
  runId: string;
  kind: ApprovalRunKind;
  skill: string;
  action: string;
  detail: string;
  risk: Approval["risk"];
  /**
   * NS2 F3c — the acting unit's owning department. Only run-path callers supply
   * it (workflow-runner from `workflow.department`, agent-runner from
   * `agent.department`); every other call site omits it — an approval with
   * no acting unit never invents an owner.
   */
  department?: DepartmentId;
  /**
   * Phase 127 — a link back to the gated item's origin (Jira/GitHub/Slack).
   * Supplied by the callers with an external origin (channel reply, triage-filed
   * Jira issue, review rule, routing proposal) — see `ApprovalSchema.sourceUrl`.
   */
  sourceUrl?: string;
  /** todo-10 — the PR-review sign-off's suggested event (see `ApprovalSchema.suggestedReviewEvent`). */
  suggestedReviewEvent?: PrReviewEvent;
}

/**
 * Orchestrates the approval gate (Phase 3): owns the durable approval store and a
 * runtime registry of runners keyed by kind. Runners call {@link requestApproval}
 * when they pause a run, and {@link register} themselves at startup so a decision
 * can be routed back to the right runner — `approve` resumes, `reject` cancels.
 */
@Injectable()
export class ApprovalsService {
  private readonly runners = new Map<ApprovalRunKind, ResumableRunner>();
  /** Approvals requested by THIS process — the only ones a secondary may decide. */
  private readonly requestedHere = new Set<string>();
  private readonly log?: ScopedLogger;
  private readonly settledSubject = new Subject<ApprovalSettledEvent>();

  constructor(
    private readonly storage: ApprovalsStorageService,
    // Optional so unit tests can `new ApprovalsService(storage)`; in the running
    // app the global LoggingModule always supplies it.
    @Optional() logger?: LoggerService,
    // Optional for the same reason; the global ActivityLogModule supplies it live.
    @Optional() private readonly activity?: ActivityLogService,
  ) {
    this.log = logger?.child(ApprovalsService.name);
  }

  /** Decisions whose runner effect has finished (succeeded or failed). */
  settled(): Observable<ApprovalSettledEvent> {
    return this.settledSubject.asObservable();
  }

  /** Run the runner's effect for a decided approval, then announce it settled either way. */
  private async applyDecision(approval: Approval, effect: () => Promise<void> | void) {
    try {
      await effect();
    } finally {
      this.settledSubject.next({
        approvalId: approval.id,
        kind: approval.kind,
        status: approval.status,
      });
    }
  }

  /** A runner registers itself so decisions on its kind can be routed back to it. */
  register(kind: ApprovalRunKind, runner: ResumableRunner): void {
    this.runners.set(kind, runner);
    this.log?.debug("runner registered for approvals", { kind });
  }

  /** Create a pending approval for a paused run. */
  async requestApproval(input: RequestApprovalInput): Promise<Approval> {
    const approval: Approval = {
      id: this.storage.newId(input.kind),
      runId: input.runId,
      kind: input.kind,
      skill: input.skill,
      action: input.action,
      detail: input.detail,
      risk: input.risk,
      status: "pending",
      requestedAt: new Date().toISOString(),
      ...(input.department ? { department: input.department } : {}),
      ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
      ...(input.suggestedReviewEvent ? { suggestedReviewEvent: input.suggestedReviewEvent } : {}),
    };
    this.log?.info("approval requested", {
      id: approval.id,
      runId: approval.runId,
      kind: approval.kind,
      action: approval.action,
      risk: approval.risk,
    });
    this.requestedHere.add(approval.id);
    // Persist before announcing: a client refetching on `approval-requested` (the run
    // feed's awaiting-approval overlay) must already find the pending approval on disk.
    const saved = await this.storage.create(approval);
    void this.activity?.record({
      kind: "approval-requested",
      summary: `approval needed: ${approval.skill} wants to ${approval.action}`,
      refs: {
        approvalId: approval.id,
        runRef: approval.runId,
        action: approval.action,
        status: approval.kind,
        // Best-effort department attribution (F2c's `refs.department`) so the
        // activity log's department lens catches the request line too.
        ...(approval.department ? { department: approval.department } : {}),
      },
    });
    return saved;
  }

  /**
   * Persist a record that is approved from the start: the durable proof that the OPERATOR started
   * an effect themselves (`decidedBy` absent = the operator). It announces nothing (no
   * `approval-requested` activity, so no "approval waiting" event) and resumes no runner: the
   * caller performs the effect itself.
   *
   * SECURITY: this mints an approved record with no decision, so it must never be reachable from
   * anything ZIBBY does on its own. Its ONE caller is `DownloadApprovalService.add()`, which is
   * reached only from operator-token routes (`POST /downloads/batches`, the collector's
   * `collectorToBatch`) and from chat tools served to an `interactive` chat turn token
   * (`ChatMcpAuthService.isInteractive`; that turn comes from `POST /api/chat/messages`, guarded
   * by the instance token, not the operator token). Run MCP servers, remote chat turns and the boot token
   * never reach it. Do not add another caller without the same review.
   */
  async recordOperatorApproval(input: RequestApprovalInput): Promise<Approval> {
    const now = new Date().toISOString();
    const approval: Approval = {
      id: this.storage.newId(input.kind),
      runId: input.runId,
      kind: input.kind,
      skill: input.skill,
      action: input.action,
      detail: input.detail,
      risk: input.risk,
      status: "approved",
      requestedAt: now,
      decidedAt: now,
    };
    this.log?.info("operator approval recorded", {
      id: approval.id,
      runId: approval.runId,
      kind: approval.kind,
      action: approval.action,
    });
    return this.storage.create(approval);
  }

  /**
   * A secondary instance (shared/instance-role) shares the approvals dir with the
   * primary but can only resume runs it spawned itself — refuse the rest before
   * the decision is written, so the card stays pending for the primary.
   */
  private assertDecidableHere(id: string): void {
    if (!isPrimaryInstance() && !this.requestedHere.has(id)) {
      throw new ApprovalOwnedElsewhereError(id);
    }
  }

  list(status?: Approval["status"]): Promise<Approval[]> {
    return this.storage
      .list()
      .then((all) => (status ? all.filter((a) => a.status === status) : all));
  }

  get(id: string): Promise<Approval> {
    return this.storage.get(id);
  }

  /**
   * Approve a pending approval and resume its gated run. `reviewEvent` — todo-10, the
   * operator's PR-review pick. `decidedBy: "autopilot"` (Phase 4) — ZIBBY
   * approved it with no operator click: stamped on the record and reported as
   * `autopilot-action`. Only server-side park sites pass it; the HTTP route never does.
   */
  async approve(
    id: string,
    opts: {
      reviewEvent?: PrReviewEvent;
      replies?: OperatorThreadReply[];
      reviewDocument?: string;
      /** todo-36 — the operator discarded ZIBBY's review; `reviewDocument` (may be blank) replaces it. */
      ownReview?: boolean;
      /** The operator's edited goal-message text (goal-message only). */
      messageText?: string;
      /** The operator's edited gated-phase output (stage-approval only; ignored otherwise). */
      checkpointArtifact?: string;
      decidedBy?: "autopilot";
      /** The operator's files and folder (download-batch only; ignored otherwise). */
      download?: DownloadSelection;
    } = {},
  ): Promise<Approval> {
    this.assertDecidableHere(id);
    // An expired approval releases nothing (a held chat call already gave up), so a late
    // approve must not record "approved": it is rejected as expired and the click gets a 409.
    const pending = await this.storage.get(id);
    const expired = approvalExpiredReason(pending);
    if (expired) {
      await this.reject(id, expired).catch((error: unknown) => {
        if (!(error instanceof ApprovalAlreadyDecidedError)) throw error;
      });
      throw new ApprovalAlreadyDecidedError(id);
    }
    const download = pending.kind === "download-batch" ? opts.download : undefined;
    if (pending.status === "pending")
      await this.runners.get(pending.kind)?.validate?.(pending.runId, download ?? {});
    const approval = await this.decide(
      id,
      "approved",
      undefined,
      opts.reviewEvent,
      opts.replies,
      opts.decidedBy,
      opts.reviewDocument,
      opts.ownReview,
      opts.messageText,
      download,
    );
    if (opts.decidedBy === "autopilot") {
      void this.activity?.record({
        kind: "autopilot-action",
        summary: `autonomy approved: ${approval.skill} · ${approval.action}`,
        refs: {
          approvalId: id,
          runRef: approval.runId,
          action: approval.action,
          decision: "approved",
        },
      });
    }
    this.log?.info("approval approved; resuming run", {
      id,
      runId: approval.runId,
      kind: approval.kind,
    });
    const checkpointArtifact =
      approval.action === "stage-approval" ? opts.checkpointArtifact : undefined;
    await this.applyDecision(approval, () =>
      this.runners
        .get(approval.kind)
        ?.resume(
          approval.runId,
          approval,
          ...(checkpointArtifact === undefined ? [] : [checkpointArtifact]),
        ),
    );
    return approval;
  }

  /** Reject a pending approval and terminate its gated run (no action taken). */
  async reject(id: string, reason?: string): Promise<Approval> {
    this.assertDecidableHere(id);
    const approval = await this.decide(id, "rejected", reason);
    this.log?.info("approval rejected; cancelling run", {
      id,
      runId: approval.runId,
      kind: approval.kind,
    });
    // The decision is already persisted, so a failing cancel is logged, not thrown.
    await this.applyDecision(approval, () =>
      this.runners.get(approval.kind)?.cancel(approval.runId),
    ).catch((error: unknown) =>
      this.log?.warn("runner cancel failed after reject", {
        id,
        runId: approval.runId,
        err: error instanceof Error ? error.message : String(error),
      }),
    );
    return approval;
  }

  /**
   * Answer an agent's `ask_operator` question (D-ASK): approve it with the answer as
   * `reason`, then resume the run the same way `approve` does — the held tool call
   * proceeds and `RunMcpController` hands the stored answer back to the agent. Only
   * an `operator.question` approval is answerable; the check runs before `decide`,
   * so a refused answer leaves the approval pending. A `goal-decision` is answerable too: the
   * answer (a candidate id) is stored as `reason` and read back by its runner.
   */
  async answer(id: string, answer: string): Promise<Approval> {
    this.assertDecidableHere(id);
    const pending = await this.storage.get(id);
    if (pending.action !== OPERATOR_QUESTION_ACTION && pending.kind !== "goal-decision")
      throw new ApprovalNotAnswerableError(id);
    const approval = await this.decide(id, "approved", answer);
    this.log?.info("question answered; resuming run", {
      id,
      runId: approval.runId,
      kind: approval.kind,
    });
    await this.applyDecision(approval, () =>
      this.runners.get(approval.kind)?.resume(approval.runId, approval),
    );
    return approval;
  }

  /**
   * "Request changes": send a workflow stage checkpoint back for rework. Only a
   * `stage-approval` gate is revisable (a spend cap has nothing to rework); the
   * check runs before `decide`, so a refused revise leaves the approval pending.
   */
  async revise(id: string, note: string): Promise<Approval> {
    this.assertDecidableHere(id);
    const pending = await this.storage.get(id);
    const runner = this.runners.get(pending.kind);
    if (pending.action !== "stage-approval" || !runner?.revise) {
      throw new ApprovalNotRevisableError(id);
    }
    const approval = await this.decide(id, "revised", note);
    this.log?.info("approval revised; re-running gated step", {
      id,
      runId: approval.runId,
      kind: approval.kind,
    });
    await this.applyDecision(approval, () => runner.revise?.(approval.runId, note));
    return approval;
  }

  /**
   * Resolve any pending approval that belongs to `runId` as rejected, WITHOUT
   * routing the decision back to the runner. Called by a runner that is deleting
   * the run itself (the run is already being torn down), so the queue doesn't keep
   * a pending card for a run that no longer exists.
   */
  async cancelPendingForRun(runId: string): Promise<void> {
    const pending = await this.list("pending");
    for (const approval of pending.filter((a) => a.runId === runId)) {
      await this.decide(approval.id, "rejected").catch(() => {});
      this.log?.info("pending approval cancelled with its run", { id: approval.id, runId });
    }
  }

  /**
   * Phase 127 follow-up — patch a still-pending approval's `sourceUrl` in place,
   * touching nothing else (not `status`/`decidedAt`). Used only by
   * `SourceLinkBackfillService` to retroactively link approvals parked before
   * Phase 127 shipped, once their underlying `ChannelItem` gains a `url`. Same
   * per-id lock as {@link decide} so a concurrent decision can't race the patch;
   * a no-longer-pending or already-linked approval is left untouched.
   */
  async patchSourceUrl(id: string, sourceUrl: string): Promise<void> {
    await withPathLock(`approval:${id}`, async () => {
      const approval = await this.storage.get(id);
      if (approval.status !== "pending" || approval.sourceUrl) return;
      await this.storage.update({ ...approval, sourceUrl });
    });
  }

  /**
   * TOCTOU guard (Phase 8.2 pattern): a read-check-write on the shared approval
   * file races another concurrent `decide` on the same id (two operators, or a
   * double-click) — both could pass the `!== "pending"` check before either
   * writes, both persist a terminal status, and both routes to the runner
   * (`approve`/`reject` only call it AFTER `decide` returns). `withPathLock`
   * serializes calls per `id` (unrelated approvals stay fully concurrent); the
   * loser re-reads inside the lock after the winner's write and correctly throws
   * `ApprovalAlreadyDecidedError`, so it never reaches its runner call. Not
   * reentrant — this is the only call site, and it never re-enters the lock.
   */
  private decide(
    id: string,
    status: Exclude<Approval["status"], "pending">,
    reason?: string,
    reviewEvent?: PrReviewEvent,
    replies?: OperatorThreadReply[],
    decidedBy?: "autopilot",
    reviewDocument?: string,
    ownReview?: boolean,
    messageText?: string,
    download?: DownloadSelection,
  ): Promise<Approval> {
    return withPathLock(`approval:${id}`, async () => {
      const approval = await this.storage.get(id);
      if (approval.status !== "pending") throw new ApprovalAlreadyDecidedError(id);
      const decided: Approval = {
        ...approval,
        status,
        decidedAt: new Date().toISOString(),
        ...(reason ? { reason } : {}),
        // todo-10: only a PR-review sign-off (it carries a suggestion) records a pick.
        ...(reviewEvent && approval.suggestedReviewEvent ? { reviewEvent } : {}),
        // The operator's edited thread replies — only a pr-address-comments push approval takes them.
        ...(replies && approval.kind === "pr-address-comments" ? { replies } : {}),
        // The operator's edited review text — only a PR-review gate (it carries a suggestion) takes it.
        ...(reviewDocument?.trim() && approval.suggestedReviewEvent ? { reviewDocument } : {}),
        // todo-36: the operator's own review replaces ZIBBY's — kept even blank (approve, no comment).
        ...(ownReview && approval.suggestedReviewEvent
          ? { ownReview: true as const, reviewDocument: reviewDocument ?? "" }
          : {}),
        // The operator's edited message text — only a goal-message approval takes it.
        ...(messageText?.trim() && approval.kind === "goal-message" ? { messageText } : {}),
        ...(download?.selectedItemIds ? { selectedItemIds: download.selectedItemIds } : {}),
        ...(download?.destination ? { destination: download.destination } : {}),
        ...(decidedBy ? { decidedBy } : {}),
      };
      void this.activity?.record({
        kind: `approval-${status}`,
        summary: `approval ${status}: ${approval.skill} · ${approval.action}`,
        refs: { approvalId: id, runRef: approval.runId, decision: status, status: approval.kind },
      });
      return this.storage.update(decided);
    });
  }
}
