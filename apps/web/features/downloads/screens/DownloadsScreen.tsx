"use client";

import { type ReactNode, useState } from "react";
import { useTranslations } from "next-intl";
import {
  Button,
  Card,
  Container,
  Divider,
  EmptyState,
  Stack,
  Typography,
} from "@zibby/design-system";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { PageContainer } from "../../../components/PageContainer/PageContainer";
import { DownloadCollector } from "../components/DownloadCollector";
import { DownloadItemRow } from "../components/DownloadItemRow";
import { DownloadLinksForm } from "../components/DownloadLinksForm";
import { DownloadProposalForm } from "../components/DownloadProposalForm";
import {
  type DownloadEntry,
  activeEntries,
  entryKey,
  historyEntries,
  isProposal,
  queuePositions,
} from "../downloads";
import { useDownloadBatchesQuery, useDownloadProvidersQuery } from "../queries";

export enum DownloadsScreenTestId {
  Active = "downloads-active",
  Approval = "downloads-approval",
  History = "downloads-history",
  More = "downloads-history-more",
}

const HISTORY_PAGE = 30;

function Section({
  title,
  hint,
  testId,
  children,
}: {
  title: string;
  hint?: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <Stack data-testid={testId} direction="col" gap="125">
      <Stack direction="col" gap="25">
        <Typography type="h2">{title}</Typography>
        {hint ? (
          <Typography type="note" variant="tertiary">
            {hint}
          </Typography>
        ) : null}
      </Stack>
      {children}
    </Stack>
  );
}

/** `/work/downloads` — paste links, approve proposals, watch the queue, look back. */
export function DownloadsScreen() {
  const t = useTranslations("downloads");
  const { data: batches = [], isPending, isError, refetch } = useDownloadBatchesQuery();
  const { data: providers = [] } = useDownloadProvidersQuery();
  const [limit, setLimit] = useState(HISTORY_PAGE);

  const proposals = batches.filter(isProposal);
  const active = activeEntries(batches);
  const history = historyEntries(batches);
  const positions = queuePositions(batches);
  const limits = providers
    .map((p) => t("page.providerLimit", { name: p.name, count: p.maxParallel }))
    .join(", ");

  const list = (entries: DownloadEntry[]) => (
    <Card clip background="panel" borderTone="line-2" radius="xl">
      <Stack as="ul" direction="col">
        {entries.map((entry, i) => (
          <Stack as="li" direction="col" key={entryKey(entry)}>
            {i > 0 && <Divider />}
            <DownloadItemRow
              {...entry}
              showBatch
              position={positions.get(entryKey(entry))}
              providers={providers}
            />
          </Stack>
        ))}
      </Stack>
    </Card>
  );

  return (
    <Container padding={["300", "350"]}>
      <PageContainer>
        <Stack direction="col" gap="300">
          <Typography type="h1">{t("title")}</Typography>
          <Section title={t("page.add")}>
            <DownloadLinksForm />
          </Section>
          <DownloadCollector />

          {isPending ? (
            <QueryLoading />
          ) : isError ? (
            <QueryError onRetry={() => void refetch()} />
          ) : (
            <>
              <Section testId={DownloadsScreenTestId.Approval} title={t("page.approval")}>
                {proposals.length === 0 ? (
                  <EmptyState size="inline" title={t("page.noApproval")} />
                ) : (
                  proposals.map((p) => (
                    <Card background="panel" borderTone="line-2" key={p.id} radius="xl">
                      <DownloadProposalForm batch={p} providers={providers} />
                    </Card>
                  ))
                )}
              </Section>

              <Section
                hint={limits ? t("page.queueHint", { limits }) : undefined}
                testId={DownloadsScreenTestId.Active}
                title={t("page.active")}
              >
                {active.length === 0 ? (
                  <EmptyState size="inline" title={t("page.noActive")} />
                ) : (
                  list(active)
                )}
              </Section>

              <Section testId={DownloadsScreenTestId.History} title={t("page.history")}>
                {history.length === 0 ? (
                  <EmptyState size="inline" title={t("page.noHistory")} />
                ) : (
                  list(history.slice(0, limit))
                )}
                {history.length > limit ? (
                  <Stack direction="row">
                    <Button
                      data-testid={DownloadsScreenTestId.More}
                      intent="ghost"
                      onClick={() => setLimit(limit + HISTORY_PAGE)}
                      size="sm"
                    >
                      {t("card.more", { count: history.length - limit })}
                    </Button>
                  </Stack>
                ) : null}
              </Section>
            </>
          )}
        </Stack>
      </PageContainer>
    </Container>
  );
}
