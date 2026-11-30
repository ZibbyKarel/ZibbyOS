"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Card, Container, IconTile, Rail, Stack, Typography } from "@zibby/design-system";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { useNow } from "../../../hooks/useNow";
import { compactAgo } from "../../../utils/time";
import { useSystemConfigQuery } from "../../system";
import { useCancelScheduledTaskMutation } from "../../tasks/mutations";
import { useResumeTaskRunMutation, useStopTaskRunMutation } from "../mutations";
import {
  getRecentArchivedRunsQueryKey,
  useRecentArchivedRunsQuery,
} from "../queries/useRecentArchivedRunsQuery";
import { useRunGlyphMap, useRunsQuery } from "../queries/useRunsQuery";
import { onRunEvent } from "../runEvents";
import {
  type RunView,
  isCancellableRun,
  isStoppableRun,
  runGlyph,
  runStateTone,
  runTitle,
} from "../run";
import { RunOutcomeBadge } from "./RunOutcomeBadge";
import { RunStateBadge } from "./RunStateBadge";

export enum TasksDockPanelTestId {
  Card = "running-rail-card",
  Stop = "running-rail-stop",
  Cancel = "running-rail-cancel",
  Restart = "running-rail-restart",
  DoneCard = "tasks-dock-done-card",
  DonePr = "tasks-dock-done-pr",
  ArchiveLink = "tasks-dock-archive-link",
}

const LIVE_STATES = new Set([
  "pending",
  "running",
  "awaiting-approval",
  // Parked after exhausted retries: no process, but it holds a run slot and waits on the operator.
  "parked",
  "paused-limit",
  "queued",
  "scheduled",
  "held",
]);

const TERMINAL_STATES = new Set(["done", "error", "interrupted", "parked"]);
const DEFAULT_DONE_LIMIT = 20;

/** The live (running or waiting) runs — the one source for both the list and the dock badge. */
export function useLiveRuns(): RunView[] {
  return useLiveRunsSnapshot().runs;
}

/** {@link useLiveRuns} plus when the feed was fetched — for merging with another feed (todo-16). */
export function useLiveRunsSnapshot(): { runs: RunView[]; updatedAt: number } {
  const { runs, dataUpdatedAt } = useRunsQuery();
  return { runs: runs.filter((r) => LIVE_STATES.has(r.status)), updatedAt: dataUpdatedAt };
}

/** Where a card leads: the task detail when the run came from a task, else the run detail. */
export function runningRunHref(run: RunView): Route {
  const taskId = run.kind === "scheduled" ? run.runId : run.taskId;
  return (taskId ? `/work/tasks/${taskId}` : `/activity/runs/${run.runId}`) as Route;
}

/**
 * "Running and queued" — every live run as a card that opens its task detail,
 * with Stop and (agent runs) Restart. Restart = stop, then the backend's re-run
 * of the interrupted agent run (`--resume` of its session).
 */
function RunningSection() {
  const t = useTranslations("shell");
  const tRuns = useTranslations("runs");
  const router = useRouter();
  const live = useLiveRuns();
  const glyphById = useRunGlyphMap();
  const stopRun = useStopTaskRunMutation();
  const resumeRun = useResumeTaskRunMutation();
  const cancelTask = useCancelScheduledTaskMutation();

  const stop = (run: RunView) => stopRun.mutate({ params: { runId: run.runId }, body: {} });
  const restart = (run: RunView) =>
    stopRun.mutate(
      { params: { runId: run.runId }, body: {} },
      { onSuccess: () => resumeRun.mutate({ params: { runId: run.runId }, body: {} }) },
    );
  const busy = (run: RunView) =>
    (stopRun.isPending && stopRun.variables?.params.runId === run.runId) ||
    (resumeRun.isPending && resumeRun.variables?.params.runId === run.runId) ||
    (cancelTask.isPending && cancelTask.variables?.params.id === run.runId);

  return (
    <Rail
      count={live.length}
      empty={
        <Typography type="note" variant="tertiary">
          {t("runningEmpty")}
        </Typography>
      }
      title={t("dockRunning")}
    >
      {live.length === 0
        ? undefined
        : live.map((run) => {
            const tone = runStateTone(run.status);
            const stoppable = isStoppableRun(run);
            return (
              <Card
                interactive
                data-testid={TasksDockPanelTestId.Card}
                edge={tone}
                key={run.runId}
                living={run.status === "running"}
                onClick={() => router.push(runningRunHref(run))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && e.target === e.currentTarget)
                    router.push(runningRunHref(run));
                }}
                role="link"
                tabIndex={0}
              >
                <Container padding="150">
                  <Stack gap="100">
                    <Stack align="center" direction="row" gap="100">
                      <IconTile glyph={runGlyph(run, glyphById)} size="sm" />
                      <Container grow minW0>
                        <Typography mono truncate type="note" weight="bold">
                          {runTitle(run)}
                        </Typography>
                      </Container>
                    </Stack>
                    <Stack align="center" direction="row" gap="50" justify="between">
                      <Stack align="center" direction="row" gap="50">
                        <RunStateBadge label={tRuns(`state.${run.status}`)} status={run.status} />
                        {run.runOutcome === "needs-decision" && (
                          <RunOutcomeBadge outcome="needs-decision" />
                        )}
                      </Stack>
                      {isCancellableRun(run) && (
                        <Button
                          aria-label={tRuns("cancelTask")}
                          data-testid={TasksDockPanelTestId.Cancel}
                          disabled={busy(run)}
                          icon="stop"
                          intent="ghost"
                          onClick={(e) => {
                            e.stopPropagation();
                            cancelTask.mutate({ params: { id: run.runId } });
                          }}
                          size="sm"
                        />
                      )}
                      {stoppable && (
                        <Stack direction="row" gap="50">
                          {run.kind === "agent" && (
                            <Button
                              aria-label={t("runningRestart")}
                              data-testid={TasksDockPanelTestId.Restart}
                              disabled={busy(run)}
                              icon="retry"
                              intent="ghost"
                              onClick={(e) => {
                                e.stopPropagation();
                                restart(run);
                              }}
                              size="sm"
                            />
                          )}
                          <Button
                            aria-label={t("runningStop")}
                            data-testid={TasksDockPanelTestId.Stop}
                            disabled={busy(run)}
                            icon="stop"
                            intent="ghost"
                            onClick={(e) => {
                              e.stopPropagation();
                              stop(run);
                            }}
                            size="sm"
                          />
                        </Stack>
                      )}
                    </Stack>
                  </Stack>
                </Container>
              </Card>
            );
          })}
    </Rail>
  );
}

/** Refetch the "Hotové" list whenever a run event reports a terminal status. */
export function useInvalidateOnTerminalRun(limit: number) {
  const qc = useQueryClient();
  useEffect(
    () =>
      onRunEvent((event) => {
        if (event.status && TERMINAL_STATES.has(event.status))
          void qc.invalidateQueries({ queryKey: getRecentArchivedRunsQueryKey(limit) });
      }),
    [qc, limit],
  );
}

/** "Done" — the newest N archived runs, each leading to its task detail. */
function DoneSection() {
  const t = useTranslations("shell");
  const tRuns = useTranslations("runs");
  const router = useRouter();
  const now = useNow(60_000);
  const { data: config } = useSystemConfigQuery();
  const limit = config?.dockDoneTasksLimit ?? DEFAULT_DONE_LIMIT;
  useInvalidateOnTerminalRun(limit);
  const { data: runs, isPending, isError, refetch } = useRecentArchivedRunsQuery(limit);

  return (
    <Rail
      count={runs?.length}
      empty={
        isPending ? (
          <QueryLoading />
        ) : isError ? (
          <QueryError onRetry={() => void refetch()} />
        ) : (
          <Typography type="note" variant="tertiary">
            {t("dockDoneEmpty")}
          </Typography>
        )
      }
      title={t("dockDone")}
    >
      {!runs || runs.length === 0 ? undefined : (
        <>
          {runs.map((run) => (
            <Card
              interactive
              data-testid={TasksDockPanelTestId.DoneCard}
              edge={runStateTone(run.status)}
              key={run.runId}
              onClick={() => router.push(runningRunHref(run))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && e.target === e.currentTarget)
                  router.push(runningRunHref(run));
              }}
              role="link"
              tabIndex={0}
            >
              <Container padding="150">
                <Stack gap="100">
                  <Typography mono truncate type="note" weight="bold">
                    {runTitle(run)}
                  </Typography>
                  <Stack align="center" direction="row" gap="100" justify="between">
                    <Stack align="center" direction="row" gap="50">
                      <RunStateBadge label={tRuns(`state.${run.status}`)} status={run.status} />
                      {run.runOutcome === "needs-decision" && (
                        <RunOutcomeBadge outcome="needs-decision" />
                      )}
                    </Stack>
                    <Stack align="center" direction="row" gap="100">
                      {run.prOutput && (
                        <Stack
                          align="center"
                          data-testid={TasksDockPanelTestId.DonePr}
                          direction="row"
                          gap="50"
                        >
                          <Typography
                            tone="ok"
                            type="data"
                          >{`+${run.prOutput.additions}`}</Typography>
                          <Typography
                            tone="bad"
                            type="data"
                          >{`−${run.prOutput.deletions}`}</Typography>
                        </Stack>
                      )}
                      <Typography type="note" variant="tertiary">
                        {compactAgo(run.taskOutcomeFinishedAt ?? run.startedAt, now)}
                      </Typography>
                    </Stack>
                  </Stack>
                </Stack>
              </Container>
            </Card>
          ))}
          <Container padding="150">
            <Link data-testid={TasksDockPanelTestId.ArchiveLink} href={"/activity/runs" as Route}>
              <Typography type="note" variant="secondary">
                {t("dockArchiveLink")}
              </Typography>
            </Link>
          </Container>
        </>
      )}
    </Rail>
  );
}

/** The dock's "Tasks" panel: live runs on top, recently finished below. */
export function TasksDockPanel() {
  return (
    <Stack direction="col">
      <Container shrink={false}>
        <RunningSection />
      </Container>
      <Container shrink={false}>
        <DoneSection />
      </Container>
    </Stack>
  );
}
