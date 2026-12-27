"use client";

import { type BoardColumn, BoardColumnSchema } from "@zibby/contracts";
import {
  Container,
  CountGrid,
  type CountGridItem,
  Stack,
  type SubNavLinkComponent,
  TextLink,
} from "@zibby/design-system";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { QueryError } from "../../../components/LoadError/QueryError";
import { useRoadmapBoardQuery } from "../../roadmap/queries/useRoadmapBoardQuery";
import type { BridgeWidgetProps } from "./registry";
import { useWidgetReport } from "./useWidgetReport";

export enum BoardWidgetTestId {
  Column = "board-widget-column",
}

const TONE: Record<BoardColumn, CountGridItem["tone"]> = {
  "needs-you": "warn",
  todo: "idle",
  "in-progress": "run",
  review: "run",
  testing: "run",
  "awaiting-merge": "idle",
  done: "ok",
};

/** What waits for the operator first, then the other columns in flow order. */
const ORDER: readonly BoardColumn[] = [
  "needs-you",
  ...BoardColumnSchema.options.filter((column) => column !== "needs-you"),
];

/** The cross-project board at a glance: a count per column and the way to it. */
export function BoardWidget({ onEmptyChange, onCountChange }: BridgeWidgetProps) {
  const t = useTranslations("bridge.widgets.board");
  const tColumns = useTranslations("roadmap.boardPage.columns");
  const { data, isPending, isError, refetch } = useRoadmapBoardQuery();
  const cards = data?.cards ?? [];
  const inColumn = (column: BoardColumn) => cards.filter((c) => c.column === column).length;

  useWidgetReport(
    {
      loading: isPending,
      count: isPending ? undefined : cards.length - inColumn("done"),
      you: inColumn("needs-you"),
      failed: isError,
    },
    { onEmptyChange, onCountChange },
  );

  if (isError) return <QueryError onRetry={() => void refetch()} variant="block" />;

  return (
    <Container padding="150">
      <Stack gap="100">
        <CountGrid
          items={ORDER.map((column) => ({
            id: column,
            label: tColumns(column),
            value: inColumn(column),
            tone: TONE[column],
            href: "/dashboard/board",
            testId: `${BoardWidgetTestId.Column}-${column}`,
          }))}
          linkComponent={Link as SubNavLinkComponent}
        />
        <TextLink href="/dashboard/board" linkComponent={Link as SubNavLinkComponent}>
          {t("open")}
        </TextLink>
      </Stack>
    </Container>
  );
}
