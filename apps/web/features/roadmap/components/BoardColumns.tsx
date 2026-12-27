"use client";

import { Card, Container, Grid, Panel, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

export enum RoadmapBoardTestId {
  Root = "roadmap-board",
  Header = "roadmap-board-header",
  EpicDetail = "roadmap-board-epic-detail",
  Column = "roadmap-column",
  ColumnBody = "roadmap-column-body",
  ColumnEmpty = "roadmap-column-empty",
  Scroller = "roadmap-board-scroller",
}

export interface BoardColumnView {
  id: string;
  label: string;
  count: number;
  cards: ReactNode;
}

export interface BoardColumnsProps {
  columns: BoardColumnView[];
  /** `grid`: three equal columns (a project's board). `scroll`: a row that scrolls sideways. */
  layout: "grid" | "scroll";
}

const COLUMN_MAX_HEIGHT = { grid: "28rem", scroll: "70vh" } as const;
const SCROLL_COLUMN_WIDTH = "15rem";

export function BoardColumns({ columns, layout }: BoardColumnsProps) {
  const t = useTranslations("roadmap.board");

  const panels = columns.map((column) => (
    <Panel
      data-testid={RoadmapBoardTestId.Column}
      /* Label and count sit together on the left, as in the mock — the
         count is a property OF the label ("TO DO 12"), and pushing it to
         the far edge (`headerEnd`) read as an unrelated second field. */
      header={
        <Stack align="baseline" direction="row" gap="100">
          <Typography size="xs" type="label">
            {column.label}
          </Typography>
          <Typography mono size="xs" type="note" variant="tertiary">
            {column.count}
          </Typography>
        </Stack>
      }
      key={column.id}
    >
      <Container
        data-testid={RoadmapBoardTestId.ColumnBody}
        maxHeight={COLUMN_MAX_HEIGHT[layout]}
        overflowY="auto"
        padding="150"
      >
        <Stack gap="100">
          {column.count === 0 ? (
            <Card
              background="surface"
              borderStyle="dashed"
              data-testid={RoadmapBoardTestId.ColumnEmpty}
              radius="sm"
            >
              <Container padding="150">
                <Typography mono align="center" size="xs" type="note" variant="tertiary">
                  {t("empty")}
                </Typography>
              </Container>
            </Card>
          ) : (
            column.cards
          )}
        </Stack>
      </Container>
    </Panel>
  ));

  if (layout === "grid") {
    return (
      <Grid cols={3} gap="150">
        {panels}
      </Grid>
    );
  }
  return (
    <Container
      aria-label={t("columnsAria")}
      data-testid={RoadmapBoardTestId.Scroller}
      overflowX="auto"
      role="region"
      tabIndex={0}
    >
      <Stack align="stretch" direction="row" gap="150">
        {panels.map((panel) => (
          <Container grow key={panel.key} shrink={false} width={SCROLL_COLUMN_WIDTH}>
            {panel}
          </Container>
        ))}
      </Stack>
    </Container>
  );
}
