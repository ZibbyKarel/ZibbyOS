"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import type { Approval } from "@zibby/contracts";
import { useDownloadBatchesQuery } from "../queries";

export interface DownloadApprovalText {
  agent: string;
  kind: string;
  action: string;
  request: string;
}

/**
 * What the operator reads for a `download-batch` approval. The approval's own fields are codes and
 * English text, so the words come from the batch behind it (`runId`). `null` for other kinds.
 */
export function useDownloadApprovalText(approvals: readonly Pick<Approval, "kind">[]) {
  const t = useTranslations("downloads.approval");
  const { data: batches } = useDownloadBatchesQuery({
    enabled: approvals.some((a) => a.kind === "download-batch"),
  });

  return useCallback(
    (approval: Pick<Approval, "kind" | "runId">): DownloadApprovalText | null => {
      if (approval.kind !== "download-batch") return null;
      const batch = batches?.find((b) => b.id === approval.runId);
      // Started: the files that were picked. Otherwise everything that was on offer.
      const picked = batch?.items.filter((i) => i.acceptedAt !== null).length;
      return {
        agent: t("agent"),
        kind: t("kind"),
        action: t("action"),
        request: batch
          ? t("request", {
              count: picked || batch.items.length,
              destination: batch.destination,
            })
          : t("requestUnknown"),
      };
    },
    [batches, t],
  );
}
