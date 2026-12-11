"use client";

import type { SubtaskSummary } from "@zibby/contracts";
import { useAgentSymbol } from "../../agents";
import {
  AgentBadge,
  ApprovalCard,
  Button,
  Container,
  DataTable,
  type DataTableColumn,
  EmptyState,
  EntityHeader,
  Grid,
  IconTile,
  Markdown,
  Panel,
  Stack,
  StatePill,
  StatusDot,
  Tab,
  TabList,
  Tabs,
  Tag,
  Typography,
} from "@zibby/design-system";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { compactAgo } from "../../../utils/time";
import { useApprovalsQuery, useApproveMutation, useRejectMutation } from "../../approvals";
import { HIGH_RISK_TYPES, formatWaited } from "../../approvals/approval";
import { useDepartmentRosterQuery } from "../../departments/queries";
import { useDepartmentLookup } from "../../departments/useDepartmentLookup";
import { RunDetail, type RunDetailView, RunHeaderActions } from "../../runs/components/RunDetail";
import { useTaskRunQuery } from "../../runs/queries/useTaskRunQuery";
import { approvalForRun } from "../../runs/run";
import { MODE_TONE, deriveRunMode } from "../../runs/runDetailModel";
import { useTaskQuery } from "../queries";

export enum TaskDetailScreenTestId {
  Tabs = "task-detail-tabs",
  Subtasks = "task-detail-subtasks",
}

/** The Task tab, or one of the selected run's own views (hosted here, not inside the run). */
type TaskView = "task" | RunDetailView;

export interface TaskDetailScreenProps {
  taskId: string;
}

/**
 * `/work/tasks/[id]` — the run page's skeleton for a task: the shared detail header, then
 * tabs. "Task" holds the brief, the subtasks as a dense table (click a row to select it),
 * the selected subtask's department team and its pending approvals; Live / Input / Output
 * are the selected subtask's run ({@link RunDetail}), present only once it has one.
 */
export function TaskDetailScreen({ taskId }: TaskDetailScreenProps) {
  const t = useTranslations("tasksWork");
  const tRun = useTranslations("runs.detail.view");
  const symbolOf = useAgentSymbol();
  const departments = useDepartmentLookup();
  const router = useRouter();
  const pathname = usePathname();
  const [now] = useState(() => Date.now());
  const [view, setView] = useState<TaskView>("task");

  const { data: task, isPending, isError, refetch } = useTaskQuery(taskId);
  const { data: approvals = [] } = useApprovalsQuery();
  const approve = useApproveMutation();
  const reject = useRejectMutation();
  const openApprovalSheet = (id: string) => router.push(`${pathname}?approval=${id}` as Route);

  const [selectedIndex, setSelectedIndex] = useState(0);
  const selected: SubtaskSummary | undefined = task?.subtasks[selectedIndex];

  const selectedRunRef = selected?.runRef ?? (task?.subtasks.length ? undefined : task?.runRef);
  const {
    data: selectedRun,
    isPending: runPending,
    isError: runError,
  } = useTaskRunQuery(selectedRunRef ?? null);

  const rosterQuery = useDepartmentRosterQuery(selected?.department ?? "");

  // Approvals whose run/task the selected subtask (or the task itself) owns.
  const relatedApprovals = approvals.filter(
    (a) => a.runId === (selectedRunRef ?? task?.id) || a.runId === task?.id,
  );

  if (isPending) {
    return (
      <Container padding={["300", "350"]}>
        <QueryLoading />
      </Container>
    );
  }

  if (isError || !task) {
    return (
      <Container padding={["300", "350"]}>
        <QueryError onRetry={() => void refetch()} />
      </Container>
    );
  }

  const title = task.title || task.text.slice(0, 120);
  // A run view without a run falls back to the Task tab (e.g. another subtask got selected).
  const shown: TaskView = selectedRun ? view : "task";

  const columns: DataTableColumn<SubtaskSummary>[] = [
    {
      key: "subtask",
      label: t("detail.colSubtask"),
      width: "flex",
      render: (s) => (
        <Typography type="note" weight={s === selected ? "semibold" : undefined}>
          {t("detail.subtaskHeader", { id: task.subtasks.indexOf(s) + 1 })}
        </Typography>
      ),
    },
    {
      key: "state",
      label: t("filter.state"),
      width: "md",
      render: (s) => <StatePill label={t(`state.${s.state}`)} state={s.state} />,
    },
    {
      key: "assigned",
      label: t("detail.colAssigned"),
      width: "lg",
      render: (s) => (
        <Typography truncate type="note" variant={s.department ? undefined : "tertiary"}>
          {s.department ? departments.name(s.department) : t("detail.unassigned")}
        </Typography>
      ),
    },
    {
      key: "step",
      label: t("detail.colStep"),
      width: "sm",
      align: "right",
      render: (s) => (s.step != null ? <Tag>{t("detail.step", { n: s.step })}</Tag> : null),
    },
  ];

  const runBody = !selectedRunRef ? (
    <EmptyState body={t("detail.noRunBody")} title={t("detail.noRunTitle")} />
  ) : runPending ? (
    <QueryLoading />
  ) : runError || !selectedRun ? (
    <QueryError />
  ) : null;

  return (
    <Container padding={["0", "350", "300", "350"]}>
      <Stack gap="200">
        <EntityHeader
          actions={selectedRun ? <RunHeaderActions run={selectedRun} /> : undefined}
          lede={
            <Typography type="label">
              {t("detail.created", { time: compactAgo(task.createdAt, now) })}
            </Typography>
          }
          mark={<IconTile glyph="flow" size="lg" tone="neutral" />}
          title={title}
          variant="detail"
        />

        <Container data-testid={TaskDetailScreenTestId.Tabs}>
          <Tabs onValueChange={(v) => setView(v as TaskView)} value={shown}>
            <TabList>
              <Tab value="task">{t("detail.tabTask")}</Tab>
              {selectedRun && (
                <Tab value="live">
                  {/* The run's state stays visible from the Task tab, as on the run page. */}
                  <Stack inline align="center" direction="row" gap="75">
                    <StatusDot
                      size="75"
                      tone={
                        MODE_TONE[
                          deriveRunMode(selectedRun, approvalForRun(approvals, selectedRun))
                        ]
                      }
                    />
                    {tRun("live")}
                  </Stack>
                </Tab>
              )}
              {selectedRun && <Tab value="log">{tRun("log")}</Tab>}
              {selectedRun && <Tab value="input">{tRun("input")}</Tab>}
              {selectedRun && <Tab value="output">{tRun("output")}</Tab>}
            </TabList>
          </Tabs>
        </Container>

        {shown !== "task" && selectedRun ? (
          <RunDetail embedded onViewChange={setView} run={selectedRun} view={shown} />
        ) : (
          <Stack gap="200">
            {task.text && task.text !== title && <Markdown escapeHtml source={task.text} />}

            {task.subtasks.length > 0 && (
              <Container data-testid={TaskDetailScreenTestId.Subtasks}>
                <DataTable
                  columns={columns}
                  getRowKey={(s) => s.taskId}
                  onRowClick={(s) => setSelectedIndex(task.subtasks.indexOf(s))}
                  rows={task.subtasks}
                />
              </Container>
            )}

            {runBody}

            {(selected || relatedApprovals.length > 0) && (
              <Grid cols={1} gap="200" md={2}>
                {selected && (
                  <Panel header={t("detail.roster")} padding={["150", "200"]}>
                    {rosterQuery.data && rosterQuery.data.agents.length > 0 ? (
                      <Stack wrap direction="row" gap="150">
                        {rosterQuery.data.agents.map((a) => (
                          <Stack inline align="center" direction="row" gap="75" key={a.id}>
                            <AgentBadge glyph={symbolOf(a.id).glyph} size="mini" />
                            <Typography as="span" type="note">
                              {a.name ?? a.id}
                            </Typography>
                          </Stack>
                        ))}
                      </Stack>
                    ) : (
                      <Typography type="note" variant="tertiary">
                        {t("detail.noRoster")}
                      </Typography>
                    )}
                  </Panel>
                )}

                {relatedApprovals.length > 0 && (
                  <Panel header={t("detail.approvalsHeader")} padding="100">
                    <Stack gap="100">
                      {relatedApprovals.map((a) => (
                        <ApprovalCard
                          agentName={a.skill}
                          density="row"
                          glyph={symbolOf(a.skill).glyph}
                          highRisk={a.riskType != null && HIGH_RISK_TYPES.has(a.riskType)}
                          key={a.id}
                          meta={a.kind}
                          onApprove={() => approve.mutate({ params: { id: a.id }, body: {} })}
                          onDeny={() => reject.mutate({ params: { id: a.id }, body: {} })}
                          onOpen={() => openApprovalSheet(a.id)}
                          request={a.detail}
                          taskRef={a.runId}
                          waited={formatWaited(a.requestedAt)}
                        />
                      ))}
                    </Stack>
                  </Panel>
                )}
              </Grid>
            )}
          </Stack>
        )}

        <Stack direction="row">
          <Button intent="ghost" onClick={() => router.push("/activity/runs" as Route)} size="sm">
            {t("detail.back")}
          </Button>
        </Stack>
      </Stack>
    </Container>
  );
}
