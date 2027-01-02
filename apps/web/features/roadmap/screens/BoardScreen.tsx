"use client";

import { BoardColumnSchema, type RoadmapBoardCard } from "@zibby/contracts";
import {
  Container,
  CountPill,
  EmptyState,
  SelectField,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { AgentBoard } from "../../blackboard/components/AgentBoard";
import { useBlackboardRecordsQuery } from "../../blackboard/queries/useBlackboardRecordsQuery";
import { issueHref } from "../../inbox/inbox";
import { useProjectsQuery } from "../../projects/queries/useProjectsQuery";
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

/**
 * `/dashboard/board`: every project's tickets in the columns the API derives for them, and
 * on the second tab the agent blackboard. The project filter is shared.
 */
export function BoardScreen() {
  const t = useTranslations("roadmap.boardPage");
  const tRun = useTranslations("runs.state");
  const router = useRouter();
  const [project, setProject] = useUrlParam("project", ALL_PROJECTS);
  const [tab, setTab] = useUrlParam("tab", "tickets");
  const { data, isPending, isError, refetch } = useRoadmapBoardQuery();
  const projectId = project === ALL_PROJECTS ? undefined : project;
  const records = useBlackboardRecordsQuery().data?.records ?? [];
  const openAsks = useBlackboardRecordsQuery(projectId).data?.counts.openAsks ?? 0;
  const registry = useProjectsQuery().data ?? [];

  const cards = data?.cards ?? [];
  const names = new Map<string, string>([
    ...registry.map((p) => [p.id, p.name] as const),
    ...cards.map((c) => [c.project.id, c.project.name] as const),
  ]);
  const projectName = (id: string) => names.get(id) ?? id;
  // Projects with tickets or with agent records.
  const projects = [
    ...new Set([
      ...cards.map((c) => c.project.id),
      ...records.flatMap((r) => (r.projectId ? [r.projectId] : [])),
    ]),
  ]
    .map((id) => [id, projectName(id)] as const)
    .sort((a, b) => a[1].localeCompare(b[1]));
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
        <Tabs onValueChange={setTab} value={tab === "agents" ? "agents" : "tickets"}>
          <TabList>
            <Tab value="tickets">{t("tabs.tickets")}</Tab>
            <Tab value="agents">
              <Stack align="center" as="span" direction="row" gap="75">
                {t("tabs.agents")}
                {openAsks > 0 && (
                  <CountPill ariaLabel={t("tabs.openAsks", { count: openAsks })}>
                    {openAsks}
                  </CountPill>
                )}
              </Stack>
            </Tab>
          </TabList>
          <TabPanel value="tickets">
            <Container padding={["200", "0"]}>{body()}</Container>
          </TabPanel>
          <TabPanel value="agents">
            <Container padding={["200", "0"]}>
              <AgentBoard projectId={projectId} projectName={projectName} />
            </Container>
          </TabPanel>
        </Tabs>
      </Stack>
    </Container>
  );
}
