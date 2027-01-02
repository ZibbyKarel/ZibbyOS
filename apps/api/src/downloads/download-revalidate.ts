import * as path from "node:path";
import type { Logger } from "@nestjs/common";
import { type DownloadBatch, type DownloadItem, type DownloadReason } from "@zibby/contracts";
import { type ApprovalsService } from "../approvals/approvals.service";
import { resolveFolder, sanitizeFileName } from "./destination";
import { FINISHED, folderOf, iso, setItem } from "./download-item";
import { type DownloadProvider } from "./providers/provider";

export interface RevalidateContext {
  home: string;
  logger: Logger;
  approvals: ApprovalsService;
  provider: (id: string) => DownloadProvider | undefined;
  deniedRoots: () => Promise<string[]>;
}

/**
 * Check a batch read from disk as if it came from a stranger (a run agent may have written the
 * file): acceptance needs an approved `download-batch` approval of this very batch, and every
 * item must still be one the proposal could have produced. What fails is parked as `failed`
 * and never accepted. Returns whether anything changed.
 */
export async function revalidateBatch(
  batch: DownloadBatch,
  context: RevalidateContext,
): Promise<boolean> {
  const { home, logger } = context;
  const now = iso(Date.now());
  let changed = false;
  const reject = (item: DownloadItem, reason: DownloadReason, message: string) => {
    const keep = FINISHED.has(item.state) && item.state !== "done";
    setItem(item, {
      state: keep ? item.state : "failed",
      acceptedAt: null,
      wait: null,
      bytesPerSec: null,
      error: { reason, message },
      finishedAt: item.finishedAt ?? now,
    });
    changed = true;
  };
  const refuseAll = (reason: DownloadReason, message: string) => {
    for (const item of batch.items)
      if (item.acceptedAt !== null || !FINISHED.has(item.state)) reject(item, reason, message);
  };

  const denied = await context.deniedRoots();
  const destination = await resolveFolder(batch.destination, home, denied).catch(() => null);
  if (destination !== batch.destination) {
    logger.warn(`Download batch ${batch.id}: the stored folder is not allowed`);
    refuseAll("destination-denied", "the stored folder is not an allowed one");
    return changed;
  }
  if (
    batch.items.some((i) => i.acceptedAt !== null) &&
    !(await approvedBatch(batch, context.approvals))
  ) {
    logger.warn(`Download batch ${batch.id} claims a start no approval backs, parked`);
    refuseAll("start-failed", "no approved approval of this batch was found");
    return changed;
  }
  for (const item of batch.items) {
    if (item.destination !== undefined) {
      const own = await resolveFolder(item.destination, home, denied).catch(() => null);
      if (own !== item.destination) {
        logger.warn(`Download batch ${batch.id}, item ${item.id}: its folder is not allowed`);
        reject(item, "destination-denied", "the item's folder is not an allowed one");
        continue;
      }
    }
    const problem = itemProblem(batch, item, context.provider);
    if (problem === null) continue;
    logger.warn(`Download batch ${batch.id}, item ${item.id}: ${problem}`);
    reject(item, "start-failed", problem);
  }
  return changed;
}

/** Why a stored item cannot be one this service wrote, or `null`. */
function itemProblem(
  batch: DownloadBatch,
  item: DownloadItem,
  providerOf: RevalidateContext["provider"],
): string | null {
  if (item.name !== sanitizeFileName(item.name)) return "the stored file name is not a safe one";
  const provider = providerOf(item.providerId);
  if (provider) {
    let matches = false;
    try {
      matches = provider.matches(new URL(item.url));
    } catch {
      // not a URL
    }
    if (!matches) return "the stored link does not belong to its provider";
  }
  const { partPath, path: finished } = item;
  const folder = folderOf(batch, item);
  if (partPath !== null && (path.dirname(partPath) !== folder || !partPath.endsWith(".part")))
    return "the partial file lies outside the folder";
  if (finished !== null && path.dirname(finished) !== folder)
    return "the finished file lies outside the folder";
  return null;
}

/** Whether the batch's own approval exists, is of this batch and was approved. */
async function approvedBatch(batch: DownloadBatch, approvals: ApprovalsService): Promise<boolean> {
  if (batch.approvalId === null) return false;
  const approval = await approvals.get(batch.approvalId).catch(() => null);
  return (
    approval !== null &&
    approval.id === batch.approvalId &&
    approval.kind === "download-batch" &&
    approval.runId === batch.id &&
    approval.status === "approved" &&
    approval.decidedAt !== undefined
  );
}
