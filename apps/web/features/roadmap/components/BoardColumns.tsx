"use client";

import { Button, Card, Container, Grid, Panel, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

export enum RoadmapBoardTestId {
  Root = "roadmap-board",
  Header = "roadmap-board-header",
  EpicDetail = "roadmap-board-epic-detail",
  Column = "roadmap-column",
  ColumnBody = "roadmap-column-body",
  ColumnEmpty = "roadmap-column-empty",
  Scroller = "roadmap-board-scroller",
  MoreLeft = "roadmap-board-more-left",
  MoreRight = "roadmap-board-more-right",
}

export interface BoardColumnView {
  id: string;
  label: string;
  count: number;
  cards: ReactNode;
}

export interface BoardColumnsProps {
  columns: BoardColumnView[];
  /** `grid`: equal columns, three or four (a project's board). `scroll`: a row that scrolls sideways. */
  layout: "grid" | "scroll";
}

const COLUMN_MAX_HEIGHT = { grid: "28rem", scroll: "70vh" } as const;
const SCROLL_COLUMN_WIDTH = "15rem";

export function BoardColumns({ columns, layout }: BoardColumnsProps) {
  const t = useTranslations("roadmap.board");
  const scroller = useRef<HTMLElement>(null);
  const [hidden, setHidden] = useState({ left: 0, right: 0 });

  // How many columns are cut off on each side.
  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const view = el.getBoundingClientRect();
    const boxes = [...(el.firstElementChild?.children ?? [])].map((c) => c.getBoundingClientRect());
    const left = boxes.filter((b) => b.left < view.left - 1).length;
    const right = boxes.filter((b) => b.right > view.right + 1).length;
    // A button about to go away hands its focus to the board.
    const active = document.activeElement?.getAttribute("data-testid");
    if (
      (!left && active === RoadmapBoardTestId.MoreLeft) ||
      (!right && active === RoadmapBoardTestId.MoreRight)
    ) {
      el.focus();
    }
    setHidden((h) => (h.left === left && h.right === right ? h : { left, right }));
  }, []);
  useEffect(measure);
  useEffect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure]);

  const page = (direction: 1 | -1) => {
    const el = scroller.current;
    el?.scrollBy({ left: direction * el.clientWidth * 0.8, behavior: "smooth" });
  };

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
      <Grid cols={columns.length === 4 ? 4 : 3} gap="150">
        {panels}
      </Grid>
    );
  }
  return (
    <Stack gap="100">
      {(hidden.left > 0 || hidden.right > 0) && (
        <Stack align="center" direction="row" gap="100" justify="end">
          {hidden.left > 0 && (
            <Button
              data-testid={RoadmapBoardTestId.MoreLeft}
              intent="ghost"
              onClick={() => page(-1)}
              size="sm"
            >
              {t("moreLeft", { count: hidden.left })}
            </Button>
          )}
          {hidden.right > 0 && (
            <Button
              data-testid={RoadmapBoardTestId.MoreRight}
              intent="ghost"
              onClick={() => page(1)}
              size="sm"
            >
              {t("moreRight", { count: hidden.right })}
            </Button>
          )}
        </Stack>
      )}
      <Container
        aria-label={t("columnsAria")}
        data-testid={RoadmapBoardTestId.Scroller}
        onScroll={measure}
        overflowX="auto"
        ref={scroller}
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
    </Stack>
  );
}
