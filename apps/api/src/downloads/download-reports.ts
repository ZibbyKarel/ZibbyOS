import { type DownloadItem, parseMagnet, trackerHosts } from "@zibby/contracts";
import { type ActivityLogService } from "../activity/activity-log.service";
import { formatSize, hostOf } from "./download-item";
import { type DownloadProvider } from "./providers/provider";
import { unverifiedNote } from "./unverified-magnet";

/* What the queue says about items: activity entries and the approval text. */

type ActivityEntry = Parameters<ActivityLogService["record"]>[0];

/** A file that failed for good or needs the operator. */
export function problemEntry(batchId: string, item: DownloadItem): ActivityEntry {
  const message = (item.error?.message ?? "no reason given").slice(0, 200);
  const reason = item.error?.reason ?? "unknown";
  const needsOperator = item.state === "needs-operator";
  return {
    kind: "download-batch",
    summary: `${needsOperator ? "download needs the operator" : "download failed"}: ${item.name}: ${message}`,
    summaryKey: needsOperator ? "downloads.itemNeedsOperator" : "downloads.itemFailed",
    summaryParams: { name: item.name.slice(0, 200), message, reason },
    refs: {
      runRef: batchId,
      itemId: item.id,
      action: "downloads.item",
      status: item.state,
    },
  };
}

/** A restart from zero. */
export function restartEntry(
  batchId: string,
  itemId: string,
  {
    name,
    reason,
    message,
    host,
    bytesBefore,
    resumeAttempted,
  }: {
    name: string;
    reason: string;
    message: string;
    host: string;
    bytesBefore: number;
    resumeAttempted: boolean;
  },
): ActivityEntry {
  return {
    kind: "download-batch",
    summary: `download restarted from zero: ${name}: ${reason} (${message}), ${bytesBefore} bytes lost, host ${host}, resume ${resumeAttempted ? "attempted" : "not attempted"}`,
    summaryKey: "downloads.itemRestarted",
    summaryParams: {
      name,
      reason,
      message,
      host,
      bytesBefore,
      lost: formatSize(bytesBefore),
      resumeAttempted: resumeAttempted ? "yes" : "no",
    },
    refs: {
      runRef: batchId,
      itemId,
      action: "downloads.restart",
      status: reason,
    },
  };
}

/**
 * The approval `detail` line(s) of one item. The name of a provider that takes any site says nothing,
 * so its host goes on a line of its own, above: a file name is remote text and could spell a host.
 * The same for the trackers of a magnet: the operator approves whom ZIBBY contacts.
 */
export function approvalLines(
  item: DownloadItem,
  provider: DownloadProvider | undefined,
): string[] {
  const line =
    `${item.name} · ${formatSize(item.size)} · ${provider?.name ?? item.providerId}` +
    unverifiedNote(item);
  if (provider?.anyHost) return [`From ${hostOf(item.url)}:`, line];
  const { hosts, ignored } = trackerHosts(parseMagnet(item.url)?.trackers ?? []);
  const rest = ignored > 0 ? ` … (${ignored} more ignored, never contacted)` : "";
  return hosts.length > 0 ? [`Trackers: ${hosts.join(", ")}${rest}`, line] : [line];
}
