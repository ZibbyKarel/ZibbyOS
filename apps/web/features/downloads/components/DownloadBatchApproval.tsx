"use client";

import { useTranslations } from "next-intl";
import { Container, TextLink, Typography } from "@zibby/design-system";
import Link from "next/link";
import type { SubNavLinkComponent } from "@zibby/design-system";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { isProposal } from "../downloads";
import { useDownloadBatchQuery, useDownloadProvidersQuery } from "../queries";
import { DownloadProposalForm } from "./DownloadProposalForm";

export enum DownloadBatchApprovalTestId {
  Settled = "download-batch-approval-settled",
}

export interface DownloadBatchApprovalProps {
  /** A `download-batch` approval's `runId`. */
  batchId: string;
  onDecided?: () => void;
}

/** A `download-batch` approval wherever approvals are decided: the same files and folder form. */
export function DownloadBatchApproval({ batchId, onDecided }: DownloadBatchApprovalProps) {
  const t = useTranslations("downloads.proposal");
  const { data: batch, isError, refetch } = useDownloadBatchQuery(batchId);
  const { data: providers = [] } = useDownloadProvidersQuery();

  if (isError) return <QueryError onRetry={() => void refetch()} size="inline" />;
  if (!batch) return <QueryLoading />;
  if (!isProposal(batch))
    return (
      <Container data-testid={DownloadBatchApprovalTestId.Settled} padding={["125", "150"]}>
        <Typography size="sm" type="note" variant="secondary">
          {t("settled")}{" "}
          <TextLink href="/work/downloads" linkComponent={Link as SubNavLinkComponent}>
            {t("openPage")}
          </TextLink>
        </Typography>
      </Container>
    );
  // Keyed so that switching to another approval starts with its own selection and folder.
  return (
    <DownloadProposalForm
      batch={batch}
      key={batch.approvalId ?? batch.id}
      onDecided={onDecided}
      providers={providers}
    />
  );
}
