"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import type { DownloadBatch, DownloadProviderInfo } from "@zibby/contracts";
import {
  Button,
  Checkbox,
  Container,
  Stack,
  TextInputField,
  Typography,
} from "@zibby/design-system";
import { apiErrorMessage } from "../../../state/apiErrorMessage";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { formatBytes, totalSize } from "../downloads";
import { useApproveDownloadBatchMutation, useRejectDownloadBatchMutation } from "../mutations";
import { invalidateDownloads } from "../mutations/invalidateDownloads";

export enum DownloadProposalFormTestId {
  Root = "download-proposal",
  Item = "download-proposal-item",
  Destination = "download-proposal-destination",
  Total = "download-proposal-total",
  Expiry = "download-proposal-expiry",
  Approve = "download-proposal-approve",
  Reject = "download-proposal-reject",
  Problem = "download-proposal-problem",
}

export interface DownloadProposalFormProps {
  batch: DownloadBatch;
  providers: readonly DownloadProviderInfo[];
  /** Called after the decision was stored (a sheet closes itself). */
  onDecided?: () => void;
  /** The surrounding card already shows the batch title. */
  hideTitle?: boolean;
}

const statusOf = (error: unknown) =>
  typeof error === "object" && error !== null && "status" in error ? error.status : undefined;

/**
 * A proposed batch waiting for the operator: which files, into which folder. Approving here is
 * the only thing that starts a download. File names are remote text and render as text only.
 */
export function DownloadProposalForm({
  batch,
  providers,
  onDecided,
  hideTitle = false,
}: DownloadProposalFormProps) {
  const t = useTranslations("downloads");
  const tApprovals = useTranslations("approvals");
  const locale = useLocale();
  const queryClient = useQueryClient();
  const approve = useApproveDownloadBatchMutation();
  const reject = useRejectDownloadBatchMutation();
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [destination, setDestination] = useState(batch.destination);
  const [problem, setProblem] = useState<string | null>(null);

  const offered = batch.items.filter((i) => i.state === "proposed");
  const selected = offered.filter((i) => !unchecked.has(i.id));
  const total = totalSize(selected);
  const folder = destination.trim();
  const busy = approve.isPending || reject.isPending;
  const approvalId = batch.approvalId;

  const failed = (error: unknown) => {
    const status = statusOf(error);
    // Decided or expired elsewhere: show what is true now.
    if (status === 409) invalidateDownloads(queryClient);
    setProblem(
      isOperatorTokenError(error)
        ? tApprovals("operatorTokenMissing")
        : status === 409
          ? t("proposal.decided")
          : status === 422
            ? t("proposal.refused", { message: apiErrorMessage(error) ?? "" })
            : t("proposal.failed"),
    );
  };

  const decide = (outcome: "approve" | "reject") => {
    if (!approvalId) return;
    setProblem(null);
    const options = { onSuccess: () => onDecided?.(), onError: failed };
    if (outcome === "reject") reject.mutate({ params: { id: approvalId }, body: {} }, options);
    else
      approve.mutate(
        {
          params: { id: approvalId },
          body: {
            selectedItemIds: selected.map((i) => i.id),
            ...(folder !== batch.destination ? { destination: folder } : {}),
          },
        },
        options,
      );
  };

  return (
    <Container data-testid={DownloadProposalFormTestId.Root} padding={["125", "150"]}>
      <Stack direction="col" gap="125">
        {!hideTitle && (
          <Typography wrapAnywhere size="sm" type="note" weight="semibold">
            {batch.title}
          </Typography>
        )}
        <Stack as="ul" direction="col" gap="100">
          {batch.items.map((item) => {
            const open = item.state === "proposed";
            const provider = providers.find((p) => p.id === item.providerId);
            const meta = [
              item.size === null ? t("unknownSize") : formatBytes(item.size, locale),
              provider?.name ?? item.providerId,
              ...(open ? [] : [t(`reason.${item.error?.reason ?? "operator"}`)]),
            ];
            return (
              <Stack
                align="start"
                as="li"
                data-testid={`${DownloadProposalFormTestId.Item}-${item.id}`}
                direction="row"
                gap="100"
                key={item.id}
              >
                <Checkbox
                  checked={open && !unchecked.has(item.id)}
                  disabled={!open || busy}
                  label={item.name}
                  onChange={(next) =>
                    setUnchecked((current) => {
                      const changed = new Set(current);
                      if (next) changed.delete(item.id);
                      else changed.add(item.id);
                      return changed;
                    })
                  }
                  size="sm"
                />
                <Container grow minW0>
                  <Stack direction="col" gap="25">
                    <Typography
                      wrapAnywhere
                      size="sm"
                      type="note"
                      variant={open ? "primary" : "tertiary"}
                    >
                      {item.name}
                    </Typography>
                    <Typography size="xs" type="note" variant="tertiary">
                      {meta.join(" · ")}
                    </Typography>
                  </Stack>
                </Container>
              </Stack>
            );
          })}
        </Stack>
        <TextInputField
          data-testid={DownloadProposalFormTestId.Destination}
          disabled={busy}
          label={t("proposal.destination")}
          onChange={(e) => setDestination(e.target.value)}
          value={destination}
        />
        <Stack direction="col" gap="25">
          <Typography data-testid={DownloadProposalFormTestId.Total} size="sm" type="note">
            {t("proposal.total", {
              count: selected.length,
              size: formatBytes(total.bytes, locale),
            })}
            {total.unknown > 0 ? ` ${t("proposal.unknownSizes", { count: total.unknown })}` : ""}
          </Typography>
          {batch.expiresAt ? (
            <Typography
              data-testid={DownloadProposalFormTestId.Expiry}
              size="xs"
              type="note"
              variant="tertiary"
            >
              {t("proposal.expires", {
                when: new Date(batch.expiresAt).toLocaleString(locale, {
                  dateStyle: "medium",
                  timeStyle: "short",
                }),
              })}
            </Typography>
          ) : null}
        </Stack>
        {problem ? (
          <Typography
            wrapAnywhere
            data-testid={DownloadProposalFormTestId.Problem}
            role="alert"
            size="sm"
            tone="bad"
            type="note"
          >
            {problem}
          </Typography>
        ) : null}
        <Stack wrap direction="row" gap="100">
          <Button
            data-testid={DownloadProposalFormTestId.Approve}
            disabled={busy || selected.length === 0 || folder === "" || !approvalId}
            intent="primary"
            loading={approve.isPending}
            onClick={() => decide("approve")}
            size="sm"
          >
            {t("proposal.approve")}
          </Button>
          <Button
            data-testid={DownloadProposalFormTestId.Reject}
            disabled={busy || !approvalId}
            intent="secondary"
            loading={reject.isPending}
            onClick={() => decide("reject")}
            size="sm"
          >
            {t("proposal.reject")}
          </Button>
        </Stack>
      </Stack>
    </Container>
  );
}
