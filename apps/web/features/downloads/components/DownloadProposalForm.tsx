"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import {
  type DownloadBatch,
  type DownloadProviderInfo,
  parseMagnet,
  shortHash,
  trackerHosts,
} from "@zibby/contracts";
import { Button, Checkbox, Container, Stack, Typography } from "@zibby/design-system";
import { DirectoryPickerField } from "../../web/components/DirectoryPickerField";
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { REENCODED_PROVIDERS, formatBytes, sizeLabel, totalSize } from "../downloads";
import { isFolderRefusal } from "../folderRefusal";
import { useApproveDownloadBatchMutation, useRejectDownloadBatchMutation } from "../mutations";
import { invalidateDownloads } from "../mutations/invalidateDownloads";
import { ProviderIcon } from "./ProviderIcon";

export enum DownloadProposalFormTestId {
  Root = "download-proposal",
  Item = "download-proposal-item",
  Unverified = "download-proposal-unverified",
  Host = "download-proposal-host",
  Trackers = "download-proposal-trackers",
  Reencoded = "download-proposal-reencoded",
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
    const status = apiErrorStatus(error);
    // Decided or expired elsewhere: show what is true now.
    if (status === 409) invalidateDownloads(queryClient);
    setProblem(
      isOperatorTokenError(error)
        ? tApprovals("operatorTokenMissing")
        : status === 409
          ? t("proposal.decided")
          : status === 422
            ? t(isFolderRefusal(error) ? "proposal.folderRefused" : "proposal.refused")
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
            // Until the metadata gives a size, a magnet's name is only what its link claims.
            const magnet = item.size === null ? parseMagnet(item.url) : null;
            const { hosts, ignored } = trackerHosts(magnet?.trackers ?? []);
            // A direct link says nothing about its site, and nobody may have looked it up yet.
            const direct = item.providerId === "direct";
            const meta = [
              sizeLabel(item, locale, t),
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
                    <Stack align="center" direction="row" gap="75">
                      <ProviderIcon providerId={item.providerId} />
                      <Typography size="xs" type="note" variant="tertiary">
                        {meta.join(" · ")}
                      </Typography>
                    </Stack>
                    {direct ? (
                      // Its own element: a file name could spell a host.
                      <Typography
                        wrapAnywhere
                        data-testid={DownloadProposalFormTestId.Host}
                        size="xs"
                        type="note"
                        variant="secondary"
                      >
                        {t("proposal.host", { host: new URL(item.url).host })}
                      </Typography>
                    ) : null}
                    {hosts.length > 0 ? (
                      <Typography
                        wrapAnywhere
                        data-testid={DownloadProposalFormTestId.Trackers}
                        size="xs"
                        type="note"
                        variant="tertiary"
                      >
                        {t("proposal.trackers", { hosts: hosts.join(", ") })}
                        {ignored > 0
                          ? ` ${t("proposal.trackersIgnored", { count: ignored })}`
                          : null}
                      </Typography>
                    ) : null}
                    {REENCODED_PROVIDERS.has(item.providerId) ? (
                      <Typography
                        data-testid={DownloadProposalFormTestId.Reencoded}
                        size="xs"
                        type="note"
                        variant="tertiary"
                      >
                        {t("reencoded")}
                      </Typography>
                    ) : null}
                    {direct && item.size === null ? (
                      <Typography
                        data-testid={DownloadProposalFormTestId.Unverified}
                        size="xs"
                        tone="warn"
                        type="note"
                      >
                        {t("proposal.directUnverified")}
                      </Typography>
                    ) : null}
                    {magnet ? (
                      <Typography
                        wrapAnywhere
                        data-testid={DownloadProposalFormTestId.Unverified}
                        size="xs"
                        tone="warn"
                        type="note"
                      >
                        {t("proposal.torrentUnverified", { hash: shortHash(magnet.infoHash) })}
                      </Typography>
                    ) : null}
                  </Stack>
                </Container>
              </Stack>
            );
          })}
        </Stack>
        <DirectoryPickerField
          data-testid={DownloadProposalFormTestId.Destination}
          disabled={busy}
          label={t("proposal.destination")}
          onChange={setDestination}
          value={destination}
        />
        <Stack direction="col" gap="25">
          <Typography data-testid={DownloadProposalFormTestId.Total} size="sm" type="note">
            {total.unknown === 0
              ? t("proposal.total", {
                  count: selected.length,
                  size: formatBytes(total.bytes, locale),
                })
              : total.unknown === selected.length
                ? t("proposal.totalUnknown", { count: selected.length })
                : t("proposal.totalAtLeast", {
                    count: selected.length,
                    size: formatBytes(total.bytes, locale),
                    unknown: total.unknown,
                  })}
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
