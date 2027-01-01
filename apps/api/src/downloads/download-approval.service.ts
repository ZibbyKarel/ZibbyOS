import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import type {
  Approval,
  CreateDownloadBatch,
  DownloadBatch,
  DownloadReason,
  DownloadSelection,
} from "@zibby/contracts";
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
/** After a restart only batches that ended this recently are recorded late. */
const RECENT_END_MS = 60 * 60_000;

interface EndCounts {
  done: number;
  failed: number;
  cancelled: number;
  /** Why the first failed file failed; only used when exactly one did. */
  message: string;
}

/** One sentence (English fallback + code + params) for how a batch ended. */
function endSummary({ done, failed, cancelled, message }: EndCounts): {
  status: "done" | "failed" | "cancelled";
  key: string;
  summary: string;
  params: Record<string, string | number>;
} {
  if (failed === 0 && cancelled === 0)
    return {
      status: "done",
      key: "downloads.finished",
      summary: `downloaded ${done} file(s)`,
      params: { count: done },
    };
  if (done === 0 && failed === 0)
    return {
      status: "cancelled",
      key: "downloads.cancelled",
      summary: `downloads cancelled: ${cancelled} file(s)`,
      params: { count: cancelled },
    };
  if (failed === 0)
    return {
      status: "cancelled",
      key: "downloads.finishedCancelled",
      summary: `finished downloads: ${done} done, ${cancelled} cancelled`,
      params: { done, cancelled },
    };
  if (cancelled === 0 && failed === 1)
    return {
      status: "failed",
      key: "downloads.finishedOneFailed",
      summary: `finished downloads: ${done} done, 1 failed (${message})`,
      params: { done, message },
    };
  if (cancelled === 0)
    return {
      status: "failed",
      key: "downloads.finishedFailed",
      summary: `finished downloads: ${done} done, ${failed} failed`,
      params: { done, failed },
    };
  return {
    status: "failed",
    key: "downloads.finishedMixed",
    summary: `finished downloads: ${done} done, ${failed} failed, ${cancelled} cancelled`,
    params: { done, failed, cancelled },
  };
}

const isOpen = (b: DownloadBatch) =>
  b.startedAt === null && b.items.some((i) => i.state === "proposed");

/**
 * The `download-batch` approval's effect, like `MachineService` for machine actions: approving
 * starts the selected files exactly once, rejecting or 24 h without a decision cancels the batch.
 * The batch file is the durable record. This is the only caller of `DownloadsService.start`.
 *
 * {@link add} is the operator's own add: no approval wait, straight to the end of the queue.
 */
@Injectable()
export class DownloadApprovalService
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy, ResumableRunner
{
  private readonly logger = new Logger(DownloadApprovalService.name);
  private timer: NodeJS.Timeout | undefined;
  private unsubscribe: () => void = () => undefined;
  /** Writes started by an end-of-batch record; shutdown waits for them so none lands after teardown. */
  private readonly pending = new Set<Promise<unknown>>();
  /** Link keys of the `.torrent` files being added right now. */
  private readonly uploading = new Set<string>();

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
    this.unsubscribe = this.events.onChange((id) => {
      this.schedule();
      this.recordEnd(id);
    });
    await this.recordRecentEnds();
    await this.expireOverdue();
  }

  async onModuleDestroy(): Promise<void> {
    this.unsubscribe();
    clearTimeout(this.timer);
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  private track(work: Promise<unknown>): void {
    const tracked: Promise<unknown> = work
      .catch((error: unknown) =>
        this.logger.error(`Download batch record failed: ${String(error)}`),
      )
      .finally(() => this.pending.delete(tracked));
    this.pending.add(tracked);
  }

  // --- operator add ---

  /**
   * The operator adds links: they go straight to the end of the queue, with no approval wait. The
   * start proof is an approval record that is approved from the start
   * (`ApprovalsService.recordOperatorApproval`), written right before the batch, so a restart's
   * revalidation keeps the batch and a crash before the start is finished by {@link reconcile}.
   *
   * SECURITY: callers must be the operator: the operator-token routes (`POST /downloads/batches`,
   * the collector's `toBatch`) and the chat tool served to an interactive chat turn only. Never a
   * run, a remote chat turn or anything ZIBBY does on its own: those go through `propose`.
   *
   * Throws `DownloadInvalidError` for an unsupported link or a refused folder (no record is left),
   * and when none of the links can be downloaded; a failed start cancels the batch and rethrows.
   */
  async add(
    input: CreateDownloadBatch,
    /** Runs once the batch is stored, right before its start; when it throws the batch is closed. */
    beforeStart?: (batch: DownloadBatch) => Promise<void>,
  ): Promise<DownloadBatch> {
    const created = await this.downloads.createBatch(input, undefined, {
      approve: async (batch) => {
        const items = batch.items.filter((i) => i.state === "proposed");
        const approval = await this.approvals.recordOperatorApproval({
          runId: batch.id,
          kind: "download-batch",
          skill: "downloads",
          action: "downloads.start",
          risk: "medium",
          detail: [
            `Operator added ${items.length} file(s) to ${batch.destination}`,
            ...items.flatMap((i) => this.downloads.approvalLines(i)),
          ].join("\n"),
        });
        return approval.id;
      },
    });
    // Files whose lookup already failed get their entry now (a later failure records its own).
    for (const item of created.items)
      if (item.state === "failed") this.downloads.recordProblem(created, item);
    if (!created.items.some((i) => i.state === "proposed")) {
      // Every link failed its lookup: those items are finished already, nothing is left to cancel.
      const why = created.items[0]?.error?.message ?? "no reason given";
      throw new DownloadInvalidError(`None of the links can be downloaded (${why})`);
    }
    try {
      await beforeStart?.(created);
      const batch = await this.downloads.start(created.id, {});
      const count = batch.items.filter((i) => i.acceptedAt !== null).length;
      this.record(
        batch.id,
        "started",
        `started downloading ${count} file(s)`,
        "downloads.started",
        {
          count,
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const now = await this.downloads.get(created.id).catch(() => null);
      // Cancelled or closed meanwhile: not ours to undo or report.
      if (!now || !isOpen(now)) return this.downloads.get(created.id);
      await this.close(created.id, "start-failed", message);
      this.record(
        created.id,
        "failed",
        `download could not start: ${message}`,
        "downloads.startFailed",
        { message },
      );
      throw error;
    }
    return this.downloads.get(created.id);
  }

  /**
   * The operator adds a `.torrent` file: one magnet item like any other, whose metadata is already
   * in staging. SECURITY: the operator-token route only, like {@link add}; agents have no way here.
   *
   * Throws `DownloadInvalidError` for a file that cannot be downloaded and `DownloadConflictError`
   * for a torrent that is already in the queue; neither leaves a batch.
   */
  async addTorrent(input: {
    torrent: Uint8Array;
    destination?: string;
    selectedFiles?: number[];
  }): Promise<DownloadBatch> {
    const { magnet, name, torrentFile, layout, selection } = await this.downloads.readTorrent(
      input.torrent,
      input.selectedFiles,
    );
    // Every file chosen is stored as no choice at all.
    const selectedFiles = selection.fileCount < layout.fileCount ? selection.files : undefined;
    const key = this.downloads.linkKey(magnet);
    // A double click: the first batch is not stored yet, so `readTorrent` could not see it.
    if (this.uploading.has(key))
      throw new DownloadConflictError("This torrent is being added right now");
    this.uploading.add(key);
    try {
      return await this.add({ urls: [magnet], destination: input.destination }, (batch) =>
        this.downloads.seedTorrent(batch.id, name, torrentFile, selection, selectedFiles),
      );
    } finally {
      this.uploading.delete(key);
    }
  }

  // --- end of a batch ---

  private recordEnd(batchId: string): void {
    this.track(
      this.downloads
        .claimEnd(batchId)
        .then((batch) => {
          if (batch) this.recordEndOf(batch);
        })
        .catch((error: unknown) =>
          this.logger.error(
            `Could not record the end of download batch ${batchId}: ${String(error)}`,
          ),
        ),
    );
  }

  /**
   * A batch that ended while ZIBBY went down has no claim yet. Only recent ones are looked at, so the
   * history from before this entry existed is not reported all at once.
   */
  private async recordRecentEnds(): Promise<void> {
    const since = Date.now() - RECENT_END_MS;
    for (const batch of await this.downloads.list()) {
      const last = Math.max(0, ...batch.items.map((i) => Date.parse(i.finishedAt ?? "") || 0));
      if (batch.startedAt !== null && !batch.endRecordedAt && last >= since)
        this.recordEnd(batch.id);
    }
  }

  private recordEndOf(batch: DownloadBatch): void {
    const mine = batch.items.filter((i) => i.acceptedAt !== null);
    const done = mine.filter((i) => i.state === "done").length;
    const failed = mine.filter((i) => i.state === "failed");
    const cancelled = mine.filter((i) => i.state === "cancelled").length;
    const message = (failed[0]?.error?.message ?? "no reason given").slice(0, 200);
    const text = endSummary({ done, failed: failed.length, cancelled, message });
    this.record(batch.id, text.status, text.summary, text.key, text.params, "downloads.end");
  }

  private async reconcile(batch: DownloadBatch, approval: Approval | undefined): Promise<void> {
    if (!approval) return this.downloads.requestApproval(batch.id);
    if (approval.status === "approved") {
      // The batch parked this very approval; one that merely names the batch decides nothing.
      if (batch.approvalId !== approval.id) {
        this.logger.warn(`Approved approval ${approval.id} is not the one of batch ${batch.id}`);
        return this.close(batch.id, "start-failed", "the approval does not belong to this batch");
      }
      if (!this.downloads.trustsFiles())
        return this.close(
          batch.id,
          "start-failed",
          "without the agent sandbox an approval file proves nothing; add the links again",
        );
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
    status: "started" | "failed" | "done" | "cancelled",
    summary: string,
    summaryKey: string,
    summaryParams: Record<string, string | number>,
    action = "downloads.start",
  ): void {
    this.track(
      Promise.resolve(
        this.activity.record({
          kind: "download-batch",
          summary,
          summaryKey,
          summaryParams,
          refs: { runRef: batchId, action, status },
        }),
      ),
    );
  }
}
