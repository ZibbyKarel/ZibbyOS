import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import type { Approval, DownloadBatch, DownloadReason, DownloadSelection } from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import {
  ApprovalAlreadyDecidedError,
  ApprovalChoiceInvalidError,
} from "../approvals/approvals.errors";
import {
  ApprovalsService,
  DOWNLOAD_APPROVAL_EXPIRED_REASON,
  type ResumableRunner,
  approvalExpiredReason,
} from "../approvals/approvals.service";
import { isPrimaryInstance } from "../shared/instance-role";
import { DownloadEventsService } from "./download-events.service";
import {
  DownloadConflictError,
  DownloadInvalidError,
  DownloadNotFoundError,
} from "./downloads.errors";
import { DownloadsService } from "./downloads.service";

/** Look again at least this often, so a sleeping Mac cannot stretch the deadline much. */
const MAX_TIMER_MS = 60 * 60_000;
const RETRY_MS = 60_000;

const isOpen = (b: DownloadBatch) =>
  b.startedAt === null && b.items.some((i) => i.state === "proposed");

/**
 * The `download-batch` approval's effect, like `MachineService` for machine actions: approving
 * starts the selected files exactly once, rejecting or 24 h without a decision cancels the batch.
 * The batch file is the durable record. This is the only caller of `DownloadsService.start`.
 */
@Injectable()
export class DownloadApprovalService
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy, ResumableRunner
{
  private readonly logger = new Logger(DownloadApprovalService.name);
  private timer: NodeJS.Timeout | undefined;
  private unsubscribe: () => void = () => undefined;

  constructor(
    private readonly downloads: DownloadsService,
    private readonly approvals: ApprovalsService,
    private readonly activity: ActivityLogService,
    private readonly events: DownloadEventsService,
  ) {}

  onModuleInit(): void {
    this.approvals.register("download-batch", this);
  }

  /** Finish what a crash interrupted between a decision and its effect, then watch deadlines. */
  async onApplicationBootstrap(): Promise<void> {
    if (!isPrimaryInstance()) return;
    const open = (await this.downloads.list()).filter(isOpen);
    if (open.length > 0) {
      const approvals = (await this.approvals.list()).filter((a) => a.kind === "download-batch");
      for (const batch of open)
        await this.reconcile(
          batch,
          approvals.find((a) => a.runId === batch.id),
        ).catch((error: unknown) =>
          this.logger.error(`Could not reconcile download batch ${batch.id}: ${String(error)}`),
        );
    }
    this.unsubscribe = this.events.onChange(() => this.schedule());
    await this.expireOverdue();
  }

  onModuleDestroy(): void {
    this.unsubscribe();
    clearTimeout(this.timer);
  }

  private async reconcile(batch: DownloadBatch, approval: Approval | undefined): Promise<void> {
    if (!approval) return this.downloads.requestApproval(batch.id);
    if (approval.status === "approved") {
      // The batch parked this very approval; one that merely names the batch decides nothing.
      if (batch.approvalId !== approval.id) {
        this.logger.warn(`Approved approval ${approval.id} is not the one of batch ${batch.id}`);
        return this.close(batch.id, "start-failed", "the approval does not belong to this batch");
      }
      return this.resume(batch.id, approval);
    }
    if (approval.status !== "pending") return this.cancel(batch.id, approval.reason);
    if (batch.approvalId !== approval.id) this.downloads.linkApproval(batch, approval);
  }

  // --- deadline ---

  /** Reject every overdue proposal; rejecting routes back to {@link cancel}. */
  async expireOverdue(): Promise<void> {
    for (const batch of (await this.downloads.list()).filter(isOpen)) {
      if (batch.approvalId === null || Date.parse(batch.expiresAt ?? "") > Date.now()) continue;
      const approval = await this.approvals.get(batch.approvalId).catch(() => null);
      if (!approval) {
        // Its approval file is gone, so nobody can decide it any more.
        await this.cancel(batch.id);
        continue;
      }
      const reason = approvalExpiredReason(approval);
      if (!reason) continue;
      await this.approvals.reject(batch.approvalId, reason).catch((error: unknown) => {
        if (!(error instanceof ApprovalAlreadyDecidedError))
          this.logger.error(`Could not expire download batch ${batch.id}: ${String(error)}`);
      });
    }
    this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.expireOverdue().catch((error: unknown) =>
        this.logger.error(`Download expiry check failed: ${String(error)}`),
      );
    }, this.untilNextDeadline());
    this.timer.unref();
  }

  private untilNextDeadline(): number {
    const next = this.downloads.nextExpiry();
    if (next === null) return MAX_TIMER_MS;
    const left = next - Date.now();
    // Overdue and still open: it could not be settled just now, do not spin on it.
    return left > 0 ? Math.min(MAX_TIMER_MS, left) : RETRY_MS;
  }

  // --- ResumableRunner ---

  async validate(batchId: string, choices: DownloadSelection): Promise<void> {
    try {
      await this.downloads.checkStart(batchId, choices);
    } catch (error) {
      if (
        error instanceof DownloadInvalidError ||
        error instanceof DownloadConflictError ||
        error instanceof DownloadNotFoundError
      )
        throw new ApprovalChoiceInvalidError(error.message);
      throw error;
    }
  }

  /** Approved: start once. A repeated or late call changes nothing; a failed start cancels. */
  async resume(batchId: string, approval?: Approval): Promise<void> {
    const before = await this.downloads.get(batchId).catch(() => null);
    if (approval?.status !== "approved" || !before || !isOpen(before)) {
      this.logger.warn(`Download batch ${batchId} is not waiting for its approval, skipped`);
      return;
    }
    try {
      const batch = await this.downloads.start(batchId, {
        selectedItemIds: approval.selectedItemIds,
        destination: approval.destination,
      });
      const count = batch.items.filter((i) => i.acceptedAt !== null).length;
      this.record(batchId, "started", `started downloading ${count} file(s)`, "downloads.started", {
        count,
      });
    } catch (error) {
      const now = await this.downloads.get(batchId).catch(() => null);
      // Somebody else's start or cancel got there first: not ours to undo.
      if (!now || !isOpen(now)) return;
      const message = error instanceof Error ? error.message : String(error);
      await this.close(batchId, "start-failed", message);
      this.record(
        batchId,
        "failed",
        `approved download could not start: ${message}`,
        "downloads.startFailed",
        { message },
      );
    }
  }

  async cancel(batchId: string, why?: string): Promise<void> {
    const batch = await this.downloads.get(batchId).catch(() => null);
    if (!batch || !isOpen(batch)) return;
    const expired =
      why === DOWNLOAD_APPROVAL_EXPIRED_REASON ||
      (batch.expiresAt !== null && Date.parse(batch.expiresAt) <= Date.now());
    if (expired) await this.close(batchId, "expired", "nobody decided within 24 hours");
    else await this.close(batchId, "rejected", "the operator rejected the download");
  }

  private async close(batchId: string, reason: DownloadReason, message: string): Promise<void> {
    await this.downloads.cancelBatch(batchId, { reason, message });
  }

  private record(
    batchId: string,
    status: "started" | "failed",
    summary: string,
    summaryKey: string,
    summaryParams: Record<string, string | number>,
  ): void {
    void this.activity.record({
      kind: "download-batch",
      summary,
      summaryKey,
      summaryParams,
      refs: { runRef: batchId, action: "downloads.start", status },
    });
  }
}
