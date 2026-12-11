"use client";

import type { SubtaskSummary } from "@zibby/contracts";
import { useAgentSymbol } from "../../agents";
import {
  AgentBadge,
  ApprovalCard,
  Button,
  ChainRouteStrip,
  type ChainRouteStripStep,
  Container,
  EmptyState,
  Grid,
  Panel,
  Stack,
  StatePill,
  Tag,
  Typography,
} from "@zibby/design-system";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { compactAgo } from "../../../utils/time";
import { useApprovalsQuery, useApproveMutation, useRejectMutation } from "../../approvals";
import { HIGH_RISK_TYPES, formatWaited } from "../../approvals/approval";
import { useDepartmentRosterQuery } from "../../departments/queries";
import { type DepartmentLookup } from "../../departments/departmentLookup";
import { useDepartmentLookup } from "../../departments/useDepartmentLookup";
import { RunDetail } from "../../runs/components/RunDetail";
import { useTaskRunQuery } from "../../runs/queries/useTaskRunQuery";
import { useTaskQuery } from "../queries";

function stepFor(
  subtask: SubtaskSummary,
  index: number,
  departments: DepartmentLookup,
): ChainRouteStripStep {
  return {
    code: (subtask.department ?? "?").toUpperCase(),
    name: subtask.department ? departments.name(subtask.department) : `Sub ${index + 1}`,
    state: subtask.state,
  };
}

export interface TaskDetailScreenProps {
  taskId: string;
}

/**
 * `/work/tasks/[id]` — ZB-04b: a full `ChainRouteStrip` over the task's
 * subtasks (click a step to select it), the selected subtask's department +
 * roster + its dispatched run (reusing {@link RunDetail} verbatim, same
 * pattern as `features/archive/Screen.tsx`), pending approvals for it, and the
 * task's attachments. ZB-05a hasn't wired chain dispatch yet, so a single-step
 * "chain" of just the parent itself is the common case today.
 */
export function TaskDetailScreen({ taskId }: TaskDetailScreenProps) {
  const t = useTranslations("tasksWork");
  const symbolOf = useAgentSymbol();
  const departments = useDepartmentLookup();
  const router = useRouter();
  const pathname = usePathname();
  const [now] = useState(() => Date.now());

  const { data: task, isPending, isError, refetch } = useTaskQuery(taskId);
  const { data: approvals = [] } = useApprovalsQuery();
  const approve = useApproveMutation();
  const reject = useRejectMutation();
  const openApprovalSheet = (id: string) => router.push(`${pathname}?approval=${id}` as Route);

  const [selectedIndex, setSelectedIndex] = useState(0);

  const steps = useMemo(
    () => (task ? task.subtasks.map((s, i) => stepFor(s, i, departments)) : []),
    [task, departments],
  );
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

  return (
    <Stack>
      {!selectedRunRef ? (
        <Container padding={["300", "350"]}>
          <Stack gap="200">
            <Typography type="h1">{task.title || task.text.slice(0, 120)}</Typography>
            <EmptyState body={t("detail.noRunBody")} title={t("detail.noRunTitle")} />
          </Stack>
        </Container>
      ) : runPending ? (
        <Container padding={["300", "350"]}>
          <QueryLoading />
        </Container>
      ) : runError || !selectedRun ? (
        <Container padding={["300", "350"]}>
          <QueryError />
        </Container>
      ) : (
        <RunDetail run={selectedRun} />
      )}

      <Container padding={["300", "350"]}>
        <Stack gap="200">
          {steps.length > 0 && (
            <Panel padding="300">
              <ChainRouteStrip
                onStepClick={setSelectedIndex}
                size="full"
                steps={steps.map((s, i) => ({ ...s, selected: i === selectedIndex }))}
              />
            </Panel>
          )}

          {(selected || relatedApprovals.length > 0) && (
            <Grid gap="200" sidebar={relatedApprovals.length > 0 ? "right" : undefined}>
              {selected && (
                <Grid cols={1} gap="200" md={2}>
                  <Panel
                    header={t("detail.subtaskHeader", { id: selectedIndex + 1 })}
                    padding={["150", "200"]}
                  >
                    <Stack wrap align="center" direction="row" gap="100">
                      <StatePill label={t(`state.${selected.state}`)} state={selected.state} />
                      <Typography type="note">
                        {selected.department
                          ? departments.name(selected.department)
                          : t("detail.unassigned")}
                      </Typography>
                      {selected.step != null && (
                        <Tag tone="neutral">{t("detail.step", { n: selected.step })}</Tag>
                      )}
                    </Stack>
                  </Panel>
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
                </Grid>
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

          <Typography type="label">
            {t("detail.created", { time: compactAgo(task.createdAt, now) })}
          </Typography>

          <Button intent="ghost" onClick={() => router.push("/activity/runs" as Route)} size="sm">
            {t("detail.back")}
          </Button>
        </Stack>
      </Container>
    </Stack>
  );
}
