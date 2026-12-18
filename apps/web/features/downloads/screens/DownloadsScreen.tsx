"use client";

import { type ReactNode, useState } from "react";
import { useTranslations } from "next-intl";
import {
  Button,
  Card,
  Container,
  Divider,
  EmptyState,
  ProgressRing,
  Row,
  Stack,
  Tab,
  TabList,
  Tabs,
  Typography,
} from "@zibby/design-system";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useUrlParam } from "../../useUrlParam";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { PageContainer } from "../../../components/PageContainer/PageContainer";
import { DownloadCollector } from "../components/DownloadCollector";
import { DownloadItemRow } from "../components/DownloadItemRow";
import { AddLinksDialog } from "../components/AddLinksDialog";
import {
  type DownloadEntry,
  activeEntries,
  entryKey,
  historyEntries,
  overallEntries,
  overallProgress,
  queuePositions,
  stopLosesProgress,
} from "../downloads";
import { useSetDownloadControlMutation } from "../mutations";
import {
  useDownloadBatchesQuery,
  useDownloadControlQuery,
  useDownloadProvidersQuery,
} from "../queries";

export enum DownloadsScreenTestId {
  Active = "downloads-active",
  Add = "downloads-add",
  History = "downloads-history",
  More = "downloads-history-more",
  Overall = "downloads-overall",
  Start = "downloads-start",
  Stop = "downloads-stop",
  StopConfirm = "downloads-stop-confirm",
  StopBack = "downloads-stop-back",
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

/** `/work/downloads` — paste links into the collector, watch the queue, look back. */
export function DownloadsScreen() {
  const t = useTranslations("downloads");
  const tApprovals = useTranslations("approvals");
  const { data: batches = [], isPending, isError, refetch } = useDownloadBatchesQuery();
  const { data: providers = [] } = useDownloadProvidersQuery();
  const { data: control } = useDownloadControlQuery();
  const setControl = useSetDownloadControlMutation();
  const [confirming, setConfirming] = useState(false);
  const [limit, setLimit] = useState(HISTORY_PAGE);
  const [tab, setTab] = useUrlParam("tab", "progress");
  const [adding, setAdding] = useState(false);

  const active = activeEntries(batches);
  const history = historyEntries(batches);
  const positions = queuePositions(batches);
  // The ring follows the batches that still have something running or waiting.
  const overall = overallProgress(overallEntries(batches));
  const limits = providers
    .map((p) => t("page.providerLimit", { name: p.name, count: p.maxParallel }))
    .join(", ");

  const stopped = control?.stopped === true;
  const setStopped = (value: boolean) => {
    setConfirming(false);
    setControl.mutate({ body: { stopped: value } });
  };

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
          <Row align="center" gap="200" justify="between">
            <Typography type="h1">{t("title")}</Typography>
            <Row align="center" gap="100">
              <ProgressRing label={t("page.overall")} size="lg" value={overall.ratio * 100} />
              <Typography
                data-testid={DownloadsScreenTestId.Overall}
                type="note"
                variant="secondary"
              >
                {t("page.overallFiles", { done: overall.done, total: overall.total })}
              </Typography>
              {stopped ? (
                <Typography type="note" variant="secondary">
                  {t("page.stopped")}
                </Typography>
              ) : null}
              {confirming ? (
                <>
                  <Typography role="alert" size="xs" tone="warn" type="note">
                    {t("page.stopWarning")}
                  </Typography>
                  <Button
                    data-testid={DownloadsScreenTestId.StopConfirm}
                    disabled={setControl.isPending}
                    intent="ghost"
                    onClick={() => setStopped(true)}
                    size="sm"
                  >
                    {t("page.stopAnyway")}
                  </Button>
                  <Button
                    data-testid={DownloadsScreenTestId.StopBack}
                    intent="ghost"
                    onClick={() => setConfirming(false)}
                    size="sm"
                  >
                    {t("page.stopBack")}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    data-testid={DownloadsScreenTestId.Start}
                    disabled={!stopped || setControl.isPending}
                    icon="play"
                    intent="ghost"
                    onClick={() => setStopped(false)}
                    size="sm"
                  >
                    {t("page.startDownloads")}
                  </Button>
                  <Button
                    data-testid={DownloadsScreenTestId.Stop}
                    disabled={control === undefined || stopped || setControl.isPending}
                    icon="stop"
                    intent="ghost"
                    onClick={() =>
                      stopLosesProgress(batches, providers) ? setConfirming(true) : setStopped(true)
                    }
                    size="sm"
                  >
                    {t("page.stopAll")}
                  </Button>
                </>
              )}
              <Button
                data-testid={DownloadsScreenTestId.Add}
                icon="plus"
                intent="primary"
                onClick={() => setAdding(true)}
                size="sm"
              >
                {t("page.add")}
              </Button>
            </Row>
          </Row>
          {setControl.error ? (
            <Typography role="alert" size="xs" tone="bad" type="note">
              {isOperatorTokenError(setControl.error)
                ? tApprovals("operatorTokenMissing")
                : t("row.failed")}
            </Typography>
          ) : null}
          <Tabs onValueChange={setTab} value={tab === "collector" ? "collector" : "progress"}>
            <TabList>
              <Tab value="progress">{t("page.tabProgress")}</Tab>
              <Tab value="collector">{t("page.tabCollector")}</Tab>
            </TabList>
          </Tabs>
          {tab === "collector" ? (
            <DownloadCollector />
          ) : (
            <>
              {isPending ? (
                <QueryLoading />
              ) : isError ? (
                <QueryError onRetry={() => void refetch()} />
              ) : (
                <>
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
            </>
          )}
        </Stack>
        <AddLinksDialog
          onAdded={() => setTab("collector")}
          onClose={() => setAdding(false)}
          open={adding}
        />
      </PageContainer>
    </Container>
  );
}
