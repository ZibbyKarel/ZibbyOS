"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { ChatWidget, DownloadBatch } from "@zibby/contracts";
import { Button, Container, CountPill, Typography } from "@zibby/design-system";
import { DownloadItemRow } from "../../downloads/components/DownloadItemRow";
import { DownloadProposalForm } from "../../downloads/components/DownloadProposalForm";
import {
  activeEntries,
  entryKey,
  isFinished,
  isProposal,
  queuePositions,
} from "../../downloads/downloads";
import { useCancelDownloadBatchMutation } from "../../downloads/mutations";
import {
  useDownloadBatchQuery,
  useDownloadBatchesQuery,
  useDownloadCollectorQuery,
  useDownloadProvidersQuery,
} from "../../downloads/queries";
import { ChatWidgetFrame, widgetStatus } from "./ChatWidgetFrame";

export enum DownloadsWidgetCardTestId {
  Root = "downloads-widget-card",
  CancelAll = "downloads-widget-cancel-all",
  Settled = "downloads-widget-settled",
}

export interface DownloadsWidgetCardProps {
  widget: Extract<ChatWidget, { kind: "downloads" }>;
}

const DEFAULT_ROWS = 5;

/** What happened to a proposal that stopped waiting while its card was open. */
function settledOutcome(batch: DownloadBatch): "expired" | "rejected" | "approved" {
  const reasons = batch.items.map((i) => i.error?.reason);
  if (batch.startedAt !== null) return "approved";
  if (reasons.includes("expired")) return "expired";
  if (reasons.includes("rejected")) return "rejected";
  return "approved";
}

/**
 * `downloads` — one batch (its proposal to approve, or its files live), or without a `batchId`
 * the running downloads and the proposals that await approval.
 */
export function DownloadsWidgetCard({ widget }: DownloadsWidgetCardProps) {
  const t = useTranslations("downloads");
  const batchId = widget.batchId ?? null;
  const one = useDownloadBatchQuery(batchId);
  // Always loaded: the queue positions count every batch, not only this one.
  const all = useDownloadBatchesQuery();
  const { data: providers = [] } = useDownloadProvidersQuery();
  // Links wait in the collector for the whole queue, not for one batch. The list needs the operator
  // token; without it (or on any failure) the badge is simply absent.
  const collector = useDownloadCollectorQuery({ enabled: !batchId });
  const collected = batchId || collector.isError ? 0 : (collector.data?.entries.length ?? 0);
  const cancelBatch = useCancelDownloadBatchMutation();
  const [expanded, setExpanded] = useState(false);
  // Once this card has shown a proposal, deciding it elsewhere must not just make it vanish.
  const [sawProposal, setSawProposal] = useState(false);

  const query = batchId ? one : all;
  const batch = batchId ? one.data : undefined;
  const proposals = batch
    ? [batch].filter(isProposal)
    : batchId
      ? []
      : (all.data ?? []).filter(isProposal);
  const entries = batch
    ? isProposal(batch)
      ? []
      : batch.items.map((item) => ({ batch, item }))
    : batchId
      ? []
      : activeEntries(all.data ?? []);
  if (batch && isProposal(batch) && !sawProposal) setSawProposal(true);
  const settled = sawProposal && batch && !isProposal(batch) ? settledOutcome(batch) : null;
  const positions = queuePositions(all.data ?? []);
  const shown = expanded ? entries : entries.slice(0, DEFAULT_ROWS);
  const hidden = entries.length - shown.length;
  const count = batch ? batch.items.length : entries.length + proposals.length;

  return (
    <ChatWidgetFrame
      chip={
        collected > 0 ? (
          <CountPill ariaLabel={t("card.collectorCount", { count: collected })}>
            {collected}
          </CountPill>
        ) : undefined
      }
      count={count}
      emptyText={t("card.empty")}
      icon="file"
      onRetry={() => void query.refetch()}
      openHref="/work/downloads"
      rootTestId={DownloadsWidgetCardTestId.Root}
      status={widgetStatus({ isPending: query.isPending, isError: query.isError, count })}
      title={widget.title ?? batch?.title ?? t("title")}
      tone={proposals.length > 0 ? "blocked" : undefined}
    >
      {proposals.map((p) => (
        <DownloadProposalForm
          batch={p}
          hideTitle={Boolean(batch) && !widget.title}
          key={p.id}
          providers={providers}
        />
      ))}
      {settled ? (
        <Container key="settled" padding={["125", "150"]}>
          <Typography
            data-testid={DownloadsWidgetCardTestId.Settled}
            role="status"
            size="sm"
            type="note"
            variant="secondary"
          >
            {t(`proposal.settledBy.${settled}`)}
          </Typography>
        </Container>
      ) : null}
      {shown.map((entry) => (
        <DownloadItemRow
          {...entry}
          key={entryKey(entry)}
          position={positions.get(entryKey(entry))}
          providers={providers}
          showBatch={!batchId}
        />
      ))}
      {hidden > 0 ? (
        <Container key="more" padding={["75", "150"]}>
          <Button intent="ghost" onClick={() => setExpanded(true)} size="sm">
            {t("card.more", { count: hidden })}
          </Button>
        </Container>
      ) : null}
      {batch && !isProposal(batch) && batch.items.some((i) => !isFinished(i)) ? (
        <Container key="cancel-all" padding={["75", "150"]}>
          <Button
            data-testid={DownloadsWidgetCardTestId.CancelAll}
            disabled={cancelBatch.isPending}
            intent="ghost"
            onClick={() => cancelBatch.mutate({ params: { id: batch.id }, body: {} })}
            size="sm"
          >
            {t("card.cancelAll")}
          </Button>
        </Container>
      ) : null}
    </ChatWidgetFrame>
  );
}
