"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { Container, EmptyState, Stack, type StateTone, Typography } from "@zibby/design-system";
import { EntityRunList } from "../../runs/components/EntityRunList";
import { RUN_STATE, runTitle } from "../../runs/run";
import { useRunsQuery } from "../../runs/queries";
import { QueryError } from "../../../components/LoadError/QueryError";

export enum GoalRunsPanelTestId {
  Root = "goal-runs",
  Empty = "goal-runs-empty",
}

export interface GoalRunsPanelProps {
  goalId: string;
  /** Opens the run detail (page route, or the Bridge run sheet). */
  onOpen: (runId: string) => void;
}

const BADGE_TONE: Record<string, StateTone> = {
  run: "working",
  warn: "blocked",
  ok: "done",
  bad: "error",
};

/**
 * Every task / run the goal's engine started (`goalId` on the run), newest first, all of them in
 * a scroll box. Client-side filter of the shared runs feed: `GET /tasks/runs` is already the
 * complete, unpaginated feed every screen holds, so a server filter would only add a round trip.
 */
export function GoalRunsPanel({ goalId, onOpen }: GoalRunsPanelProps) {
  const t = useTranslations("goals.runs");
  const tr = useTranslations("runs.state");
  const { runs, isPending, isError, refetch } = useRunsQuery();
  const rows = useMemo(
    () =>
      runs
        .filter((r) => r.goalId === goalId)
        .map((r) => ({
          id: r.runId,
          label: runTitle(r),
          stateLabel: tr(r.status),
          tone: BADGE_TONE[RUN_STATE[r.status].badge] ?? "idle",
          startedAt: r.startedAt,
        })),
    [runs, goalId, tr],
  );
  return (
    <Stack data-testid={GoalRunsPanelTestId.Root} gap="150">
      <Typography type="h3">{t("title")}</Typography>
      {isError ? (
        <QueryError onRetry={() => void refetch()} />
      ) : isPending ? null : rows.length === 0 ? (
        <EmptyState
          body={t("emptyBody")}
          data-testid={GoalRunsPanelTestId.Empty}
          icon="flow"
          title={t("emptyTitle")}
        />
      ) : (
        <Container maxHeight="24rem" overflowY="auto">
          <EntityRunList onOpen={onOpen} rows={rows} />
        </Container>
      )}
    </Stack>
  );
}
