"use client";

import {
  Button,
  Container,
  EmptyState,
  SelectField,
  Stack,
  Typography,
} from "@zibby/design-system";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { useNow } from "../../../hooks/useNow";
import { BoardColumns } from "../../roadmap/components/BoardColumns";
import { useClearUrlParams, useUrlParam } from "../../useUrlParam";
import {
  BOARD_COLUMNS,
  BOARD_WINDOWS,
  DEFAULT_WINDOW,
  buildBoard,
  isBoardWindow,
  threadHref,
} from "../board";
import { useBlackboardRecordsQuery } from "../queries/useBlackboardRecordsQuery";
import { BlackboardCard } from "./BlackboardCard";

export enum AgentBoardTestId {
  Empty = "agent-board-empty",
  FilterEmpty = "agent-board-filter-empty",
  Older = "agent-board-older",
}

export interface AgentBoardProps {
  /** The shared project filter; `undefined` is every project. */
  projectId?: string;
  projectName: (id: string) => string;
}

/** The "Agenti" tab: what runs wrote on the board, in four columns. */
export function AgentBoard({ projectId, projectName }: AgentBoardProps) {
  const t = useTranslations("blackboard");
  const router = useRouter();
  const now = useNow(30_000);
  const [param, setWindow] = useUrlParam("window", DEFAULT_WINDOW);
  const window = isBoardWindow(param) ? param : DEFAULT_WINDOW;
  const clearParams = useClearUrlParams();
  const all = useBlackboardRecordsQuery();
  const { data, isPending, refetch } = useBlackboardRecordsQuery(projectId);

  const body = () => {
    if (isPending) return <QueryLoading />;
    if (!data) return <QueryError onRetry={() => void refetch()} />;
    const board = buildBoard(data.records, window, now);
    if (data.records.length === 0 && (!projectId || all.data?.records.length === 0)) {
      return (
        <EmptyState body={t("emptyBody")} data-testid={AgentBoardTestId.Empty} title={t("empty")} />
      );
    }
    if (board.shown === 0) {
      return (
        <EmptyState
          action={
            (projectId || window !== DEFAULT_WINDOW) && (
              <Button onClick={() => clearParams(["project", "window"])}>{t("clearFilter")}</Button>
            )
          }
          body={t("filterEmptyBody")}
          data-testid={AgentBoardTestId.FilterEmpty}
          title={t("filterEmpty")}
        />
      );
    }
    return (
      <Stack gap="100">
        <BoardColumns
          columns={BOARD_COLUMNS.map((column) => ({
            id: column,
            label: t(`columns.${column}`),
            count: board.columns[column].length,
            cards: board.columns[column].map((record) => (
              <BlackboardCard
                key={record.id}
                now={now}
                onOpen={() => router.push(threadHref(record.id) as Route)}
                projectName={record.projectId && projectName(record.projectId)}
                record={record}
              />
            )),
          }))}
          layout="scroll"
        />
        {board.older > 0 && (
          <Typography data-testid={AgentBoardTestId.Older} size="xs" type="note" variant="tertiary">
            {t("older", { count: board.older })}
          </Typography>
        )}
      </Stack>
    );
  };

  return (
    <Stack gap="200">
      <Stack direction="row" justify="end">
        <Container width="12rem">
          <SelectField
            label={t("window")}
            onValueChange={setWindow}
            options={BOARD_WINDOWS.map((value) => ({ value, label: t(`windows.${value}`) }))}
            value={window}
          />
        </Container>
      </Stack>
      {body()}
    </Stack>
  );
}
