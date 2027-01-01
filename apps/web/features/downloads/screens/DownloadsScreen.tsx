"use client";

import { type ReactNode, useState } from "react";
import { useTranslations } from "next-intl";
import type { DownloadItemState, DownloadProviderInfo } from "@zibby/contracts";
import {
  Button,
  Card,
  Checkbox,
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
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useUrlParam } from "../../useUrlParam";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { PageContainer } from "../../../components/PageContainer/PageContainer";
import { DownloadCollector } from "../components/DownloadCollector";
import { DownloadItemRow } from "../components/DownloadItemRow";
import { AddLinksDialog } from "../components/AddLinksDialog";
import { ChangeDestinationDialog } from "../components/ChangeDestinationDialog";
import {
  type DownloadEntry,
  activeEntries,
  entryKey,
  historyEntries,
  isFinished,
  overallEntries,
  overallProgress,
  stopLosesProgress,
} from "../downloads";
import { isFolderRefusal } from "../folderRefusal";
import {
  useCancelDownloadMutation,
  usePauseDownloadMutation,
  useResumeDownloadMutation,
  useRetryDownloadMutation,
  useSetDownloadControlMutation,
  useSetItemDestinationMutation,
} from "../mutations";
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
  QueueSelectAll = "downloads-queue-select-all",
  QueuePause = "downloads-queue-pause",
  QueueResume = "downloads-queue-resume",
  QueueSkip = "downloads-queue-skip",
  HistorySelectAll = "downloads-history-select-all",
  HistoryRetry = "downloads-history-retry",
  QueueDestination = "downloads-queue-destination",
  HistoryDestination = "downloads-history-destination",
  BulkWarning = "downloads-bulk-warning",
  BulkConfirm = "downloads-bulk-confirm",
  BulkProblem = "downloads-bulk-problem",
}

const HISTORY_PAGE = 30;

const PAUSABLE: ReadonlySet<DownloadItemState> = new Set([
  "queued",
  "waiting",
  "resolving",
  "downloading",
]);
const retryable = ({ item }: DownloadEntry) =>
  item.acceptedAt !== null && (item.state === "failed" || item.state === "cancelled");
/** Pausing would throw away bytes. ponytail: ignores account-mode resume, like `stopLosesProgress`. */
const losesProgress = ({ item }: DownloadEntry, providers: readonly DownloadProviderInfo[]) =>
  providers.find((p) => p.id === item.providerId)?.resumable !== true &&
  (item.state === "downloading" || item.state === "resolving" || item.receivedBytes > 0);

type ItemVars = { params: { id: string; itemId: string }; body: Record<string, never> };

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
  const pauseItem = usePauseDownloadMutation();
  const resumeItem = useResumeDownloadMutation();
  const cancelItem = useCancelDownloadMutation();
  const retryItem = useRetryDownloadMutation();
  const moveItem = useSetItemDestinationMutation();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState<unknown>(null);
  const [moving, setMoving] = useState<DownloadEntry[] | null>(null);
  const [moveProblem, setMoveProblem] = useState<{
    failed: number;
    total: number;
    error: unknown;
  } | null>(null);

  const active = activeEntries(batches);
  const history = historyEntries(batches);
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

  // Bulk controls: client-side loops over the per-item routes, applied to the picked rows the state allows.
  const runBulk = async (run: (vars: ItemVars) => Promise<unknown>, targets: DownloadEntry[]) => {
    setBulkConfirm(false);
    setBulkError(null);
    setMoveProblem(null);
    setBulkBusy(true);
    try {
      for (const { batch, item } of targets) {
        await run({ params: { id: batch.id, itemId: item.id }, body: {} });
      }
      setPicked(new Set());
    } catch (error) {
      setBulkError(error);
    } finally {
      setBulkBusy(false);
    }
  };
  // Unlike `runBulk`, one refused file (a running torrent) does not stop the rest.
  const runMove = async (destination: string, targets: DownloadEntry[]) => {
    setBulkError(null);
    setMoveProblem(null);
    setBulkBusy(true);
    let failed = 0;
    let error: unknown = null;
    for (const { batch, item } of targets) {
      try {
        await moveItem.mutateAsync({
          params: { id: batch.id, itemId: item.id },
          body: { destination },
        });
      } catch (caught) {
        failed += 1;
        error = caught;
      }
    }
    if (failed === 0) setPicked(new Set());
    else setMoveProblem({ failed, total: targets.length, error });
    setBulkBusy(false);
    setMoving(null);
  };
  const pickAll = (entries: DownloadEntry[], next: boolean) =>
    setPicked((current) => {
      const changed = new Set(current);
      for (const entry of entries) {
        if (next) changed.add(entryKey(entry));
        else changed.delete(entryKey(entry));
      }
      return changed;
    });

  const toolbar = (kind: "queue" | "history", entries: DownloadEntry[]) => {
    const chosen = entries.filter((e) => picked.has(entryKey(e)));
    const action = (
      label: string,
      testId: string,
      targets: DownloadEntry[],
      onClick: () => void,
    ) => (
      <Button
        data-testid={testId}
        disabled={targets.length === 0 || bulkBusy}
        intent="ghost"
        onClick={onClick}
        size="sm"
      >
        {label}
      </Button>
    );
    const pausable = chosen.filter(({ item }) => PAUSABLE.has(item.state));
    const pauseAll = () => void runBulk((v) => pauseItem.mutateAsync(v), pausable);
    // A proposal's folder is chosen in its approval.
    const movable = chosen.filter(({ item }) => item.acceptedAt !== null);
    const changeFolder = action(
      t("page.changeDestination"),
      kind === "queue"
        ? DownloadsScreenTestId.QueueDestination
        : DownloadsScreenTestId.HistoryDestination,
      movable,
      () => setMoving(movable),
    );
    return (
      <Stack direction="col" gap="75">
        <Stack wrap align="center" direction="row" gap="100">
          <span
            data-testid={
              kind === "queue"
                ? DownloadsScreenTestId.QueueSelectAll
                : DownloadsScreenTestId.HistorySelectAll
            }
          >
            <Checkbox
              checked={entries.length > 0 && chosen.length === entries.length}
              disabled={bulkBusy}
              label={t("page.selectAll", { count: entries.length })}
              onChange={(next) => pickAll(entries, next)}
              size="sm"
            />
          </span>
          <Typography size="sm" type="note" variant="tertiary">
            {t("page.selected", { count: chosen.length })}
          </Typography>
          {kind === "queue" ? (
            <>
              {action(t("row.pause"), DownloadsScreenTestId.QueuePause, pausable, () =>
                pausable.some((e) => losesProgress(e, providers))
                  ? setBulkConfirm(true)
                  : pauseAll(),
              )}
              {action(
                t("row.resume"),
                DownloadsScreenTestId.QueueResume,
                chosen.filter(({ item }) => item.state === "paused"),
                () =>
                  void runBulk(
                    (v) => resumeItem.mutateAsync(v),
                    chosen.filter(({ item }) => item.state === "paused"),
                  ),
              )}
              {action(
                t("row.skip"),
                DownloadsScreenTestId.QueueSkip,
                chosen.filter(({ item }) => !isFinished(item)),
                () =>
                  void runBulk(
                    (v) => cancelItem.mutateAsync(v),
                    chosen.filter(({ item }) => !isFinished(item)),
                  ),
              )}
            </>
          ) : (
            action(
              t("row.retry"),
              DownloadsScreenTestId.HistoryRetry,
              chosen.filter(retryable),
              () => void runBulk((v) => retryItem.mutateAsync(v), chosen.filter(retryable)),
            )
          )}
          {changeFolder}
        </Stack>
        {kind === "queue" && bulkConfirm ? (
          <Stack wrap align="center" direction="row" gap="100">
            <Typography
              data-testid={DownloadsScreenTestId.BulkWarning}
              role="alert"
              size="xs"
              tone="warn"
              type="note"
            >
              {t("row.pauseWarning")}
            </Typography>
            <Button
              data-testid={DownloadsScreenTestId.BulkConfirm}
              disabled={bulkBusy}
              intent="ghost"
              onClick={pauseAll}
              size="sm"
            >
              {t("row.pauseAnyway")}
            </Button>
            <Button intent="ghost" onClick={() => setBulkConfirm(false)} size="sm">
              {t("row.keep")}
            </Button>
          </Stack>
        ) : null}
      </Stack>
    );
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
              onPick={(next) => pickAll([entry], next)}
              picked={picked.has(entryKey(entry))}
              providers={providers}
            />
          </Stack>
        ))}
      </Stack>
    </Card>
  );

  const problemError = moveProblem ? moveProblem.error : bulkError;
  const bulkProblem = !problemError
    ? null
    : isOperatorTokenError(problemError)
      ? tApprovals("operatorTokenMissing")
      : moveProblem
        ? isFolderRefusal(problemError)
          ? t("proposal.folderRefused")
          : t("page.destinationPartial", {
              failed: moveProblem.failed,
              total: moveProblem.total,
            })
        : apiErrorStatus(problemError) === 409
          ? t("row.conflict")
          : t("row.failed");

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
          {bulkProblem ? (
            <Typography
              data-testid={DownloadsScreenTestId.BulkProblem}
              role="alert"
              size="xs"
              tone="bad"
              type="note"
            >
              {bulkProblem}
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
                      <>
                        {toolbar("queue", active)}
                        {list(active)}
                      </>
                    )}
                  </Section>

                  <Section testId={DownloadsScreenTestId.History} title={t("page.history")}>
                    {history.length === 0 ? (
                      <EmptyState size="inline" title={t("page.noHistory")} />
                    ) : (
                      <>
                        {toolbar("history", history.slice(0, limit))}
                        {list(history.slice(0, limit))}
                      </>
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
        {moving ? (
          <ChangeDestinationDialog
            busy={bulkBusy}
            count={moving.length}
            onClose={() => setMoving(null)}
            onSave={(folder) => void runMove(folder, moving)}
          />
        ) : null}
      </PageContainer>
    </Container>
  );
}
