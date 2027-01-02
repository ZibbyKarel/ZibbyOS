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
import { UploadTorrentDialog } from "../components/UploadTorrentDialog";
import { DownloadQueueControls } from "../components/DownloadQueueControls";
import { ChangeDestinationDialog } from "../components/ChangeDestinationDialog";
import { RemoveDownloadsDialog } from "../components/RemoveDownloadsDialog";
import {
  type DownloadEntry,
  activeEntries,
  canResume,
  entryKey,
  historyEntries,
  isFinished,
  overallEntries,
  overallProgress,
} from "../downloads";
import { isFolderRefusal } from "../folderRefusal";
import {
  useCancelDownloadMutation,
  useClearDoneDownloadsMutation,
  usePauseDownloadMutation,
  useRemoveDownloadsMutation,
  useResumeDownloadMutation,
  useRetryDownloadMutation,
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
  Upload = "downloads-upload",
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
  HistoryRemove = "downloads-history-remove",
  ClearDone = "downloads-clear-done",
  RemoveNotice = "downloads-remove-notice",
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
  action,
  children,
}: {
  title: string;
  hint?: string;
  testId?: string;
  /** Sits on the heading's row. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Stack data-testid={testId} direction="col" gap="125">
      <Stack direction="col" gap="25">
        <Row align="center" gap="100" justify="between">
          <Typography type="h2">{title}</Typography>
          {action}
        </Row>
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
  const [limit, setLimit] = useState(HISTORY_PAGE);
  const [tab, setTab] = useUrlParam("tab", "progress");
  const [adding, setAdding] = useState(false);
  const [uploading, setUploading] = useState(false);
  const pauseItem = usePauseDownloadMutation();
  const resumeItem = useResumeDownloadMutation();
  const cancelItem = useCancelDownloadMutation();
  const retryItem = useRetryDownloadMutation();
  const moveItem = useSetItemDestinationMutation();
  const clearDone = useClearDoneDownloadsMutation();
  const removeItems = useRemoveDownloadsMutation();
  const [removing, setRemoving] = useState<DownloadEntry[] | null>(null);
  /** What a removal left behind: kept records and files. */
  const [removeNotes, setRemoveNotes] = useState<string[]>([]);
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
  const runClearDone = async () => {
    setBulkError(null);
    setMoveProblem(null);
    setRemoveNotes([]);
    setBulkBusy(true);
    try {
      await clearDone.mutateAsync({ body: {} });
    } catch (error) {
      setBulkError(error);
    } finally {
      setBulkBusy(false);
    }
  };
  const runRemove = async (deleteFiles: boolean, targets: DownloadEntry[]) => {
    setBulkError(null);
    setMoveProblem(null);
    setRemoveNotes([]);
    setBulkBusy(true);
    try {
      const { body } = await removeItems.mutateAsync({
        body: {
          items: targets.map(({ batch, item }) => ({ batchId: batch.id, itemId: item.id })),
          deleteFiles,
        },
      });
      const { failed, kept } = body;
      setRemoveNotes([
        ...(failed.length > 0
          ? [
              t("page.removeFailed", { failed: failed.length, total: targets.length }),
              ...failed.map((f) => `${f.name}: ${f.message}`),
            ]
          : []),
        ...(kept > 0 ? [t("page.removeKept", { count: kept })] : []),
      ]);
      // What could not be removed stays picked.
      setPicked(new Set(failed.map((f) => `${f.batchId}/${f.itemId}`)));
    } catch (error) {
      setBulkError(error);
    } finally {
      setBulkBusy(false);
      setRemoving(null);
    }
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
    const resumable = chosen.filter(({ item }) => canResume(item));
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
                resumable,
                () => void runBulk((v) => resumeItem.mutateAsync(v), resumable),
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
            <>
              {action(
                t("row.retry"),
                DownloadsScreenTestId.HistoryRetry,
                chosen.filter(retryable),
                () => void runBulk((v) => retryItem.mutateAsync(v), chosen.filter(retryable)),
              )}
              {action(t("page.removeLinks"), DownloadsScreenTestId.HistoryRemove, chosen, () =>
                setRemoving(chosen),
              )}
            </>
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
              <DownloadQueueControls />
              <Button
                data-testid={DownloadsScreenTestId.Upload}
                icon="plus"
                intent="ghost"
                onClick={() => setUploading(true)}
                size="sm"
              >
                {t("page.upload")}
              </Button>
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
          {removeNotes.length > 0 ? (
            <Stack data-testid={DownloadsScreenTestId.RemoveNotice} direction="col" gap="25">
              {removeNotes.map((note, i) => (
                <Typography key={i} role="alert" size="xs" tone="warn" type="note">
                  {note}
                </Typography>
              ))}
            </Stack>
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

                  <Section
                    action={
                      <Button
                        data-testid={DownloadsScreenTestId.ClearDone}
                        disabled={bulkBusy || !history.some(({ item }) => item.state === "done")}
                        intent="ghost"
                        onClick={() => void runClearDone()}
                        size="sm"
                      >
                        {t("page.clearDone")}
                      </Button>
                    }
                    testId={DownloadsScreenTestId.History}
                    title={t("page.history")}
                  >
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
        <UploadTorrentDialog onClose={() => setUploading(false)} open={uploading} />
        {removing ? (
          <RemoveDownloadsDialog
            busy={bulkBusy}
            count={removing.length}
            onClose={() => setRemoving(null)}
            onRemove={(deleteFiles) => void runRemove(deleteFiles, removing)}
          />
        ) : null}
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
