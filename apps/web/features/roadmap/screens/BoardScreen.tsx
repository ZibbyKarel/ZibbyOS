"use client";

import { BoardColumnSchema, type RoadmapBoardCard } from "@zibby/contracts";
import { Container, EmptyState, SelectField, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { issueHref } from "../../inbox/inbox";
import { useUrlParam } from "../../useUrlParam";
import { phaseName } from "../../workflows/components/WorkflowEditor/PhaseCard";
import { BoardColumns } from "../components/BoardColumns";
import { RoadmapCard } from "../components/RoadmapCard";
import { useRoadmapBoardQuery } from "../queries/useRoadmapBoardQuery";

export enum BoardScreenTestId {
  Root = "board-root",
  Empty = "board-empty",
}

/** `SelectField` has no empty value, so the unfiltered board has one of its own. */
const ALL_PROJECTS = "all";

/** `/dashboard/board`: every project's tickets in the columns the API derives for them. */
export function BoardScreen() {
  const t = useTranslations("roadmap.boardPage");
  const tRun = useTranslations("runs.state");
  const router = useRouter();
  const [project, setProject] = useUrlParam("project", ALL_PROJECTS);
  const { data, isPending, isError, refetch } = useRoadmapBoardQuery();

  const cards = data?.cards ?? [];
  const projects = [...new Map(cards.map((c) => [c.project.id, c.project.name]))].sort((a, b) =>
    a[1].localeCompare(b[1]),
  );
  const shown = project === ALL_PROJECTS ? cards : cards.filter((c) => c.project.id === project);

  const statusOf = (card: RoadmapBoardCard) => {
    if (card.needsYou) return t(`needsYou.${card.needsYou}`);
    if (card.run?.status !== "running") return undefined;
    const phase = card.run.phaseId && phaseName(card.run.phaseId);
    return [tRun(card.run.status), phase].filter(Boolean).join(" · ");
  };

  const body = () => {
    if (isPending) return <QueryLoading />;
    if (isError && !data) return <QueryError onRetry={() => void refetch()} />;
    if (cards.length === 0) {
      return (
        <EmptyState
          body={t("emptyBody")}
          data-testid={BoardScreenTestId.Empty}
          title={t("empty")}
        />
      );
    }
    return (
      <BoardColumns
        columns={BoardColumnSchema.options.map((column) => {
          const inColumn = shown.filter((c) => c.column === column);
          return {
            id: column,
            label: t(`columns.${column}`),
            count: inColumn.length,
            cards: inColumn.map((card) => {
              const open = () => router.push(issueHref(card) as Route);
              return (
                <RoadmapCard
                  blockers={card.blockedBy}
                  column={card.column}
                  dependents={[]}
                  epic={card.epic}
                  item={card}
                  key={`${card.project.id}/${card.id}`}
                  onHoverChange={() => undefined}
                  onSelect={open}
                  onSelectDependency={open}
                  projectName={card.project.name}
                  status={statusOf(card)}
                />
              );
            }),
          };
        })}
        layout="scroll"
      />
    );
  };

  return (
    <Container data-testid={BoardScreenTestId.Root} padding={["300", "350"]}>
      <Stack gap="250">
        <Stack wrap align="end" direction="row" gap="200" justify="between">
          <Typography type="h1">{t("title")}</Typography>
          <Container width="16rem">
            <SelectField
              label={t("project")}
              onValueChange={setProject}
              options={[
                { value: ALL_PROJECTS, label: t("allProjects") },
                ...projects.map(([value, label]) => ({ value, label })),
              ]}
              value={project}
            />
          </Container>
        </Stack>
        {body()}
      </Stack>
    </Container>
  );
}
