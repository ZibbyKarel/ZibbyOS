"use client";

import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { type DepartmentId, type ProjectBudgetStatus, type TaskRun } from "@zibby/contracts";
import {
  Alert,
  Container,
  DataTable,
  type DataTableColumn,
  EmptyState,
  Grid,
  Icon,
  Meter,
  MetricStrip,
  Monogram,
  Panel,
  Stack,
  StatusDot,
  Tag,
  Typography,
} from "@zibby/design-system";
import { useDepartmentLookup } from "../../departments/useDepartmentLookup";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { formatResetIn } from "../../../components/layout/LimitsRings/formatResetIn";
import { AiUsageSection } from "../../bridge/widgets/AiUsageSection";
import { HOT_PCT } from "../../bridge/widgets/BudgetsWidget";
import { useCompaniesQuery } from "../../companies/queries";
import { useProjectsQuery } from "../../projects/queries";
import { useBudgetQuery } from "../../projects/queries/useBudgetQuery";
import { useRunsQuery } from "../../runs/queries/useRunsQuery";
import { departmentSpendToday } from "../departmentSpend";

export enum LedgerBudgetsScreenTestId {
  Root = "ledger-budgets-screen-root",
  GlobalGrid = "ledger-budgets-global-grid",
  ExhaustedNotice = "ledger-budgets-exhausted-notice",
  EntityTable = "ledger-budgets-entity-table",
  ExhaustedTag = "ledger-budgets-exhausted-tag",
  DepartmentTable = "ledger-budgets-department-table",
  AiUsage = "ledger-budgets-ai-usage",
  HeldTasks = "ledger-budgets-held-tasks",
}

interface WindowUsage {
  used: number;
  cap?: number;
  /** Usage of the capped members only — the ratio's numerator. Absent = `used` (a single row). */
  cappedUsed?: number;
}

/** Sum a set of same-shaped run-count windows. `used` is everything (shown as the number);
 *  `cap` and `cappedUsed` sum only the members WITH a cap, so an uncapped busy member never
 *  pushes the ratio towards "exhausted" (it counts toward neither side of the ratio). */
function sumUsage(rows: readonly WindowUsage[]): WindowUsage {
  let used = 0;
  let cappedUsed = 0;
  let cap: number | undefined;
  for (const row of rows) {
    used += row.used;
    if (row.cap != null) {
      cap = (cap ?? 0) + row.cap;
      cappedUsed += row.cappedUsed ?? row.used;
    }
  }
  return { used, cap, cappedUsed };
}

interface Row {
  daily: WindowUsage;
  weekly: WindowUsage;
  monthly: WindowUsage;
  /** Month-to-date dollars (ledger cost lines). */
  spentUsd: number;
  /** Tasks held over a cap, awaiting a spend-past-cap approval. */
  held: number;
}

interface ProjectRow extends Row {
  projectId: string;
  name: string;
}

/** `ProjectBudgetStatus.monthly` is optional (back-compat, M7) — default it to
 *  zero usage/no cap so every row shape going into `rollup` is whole. */
function toProjectRow(p: ProjectBudgetStatus): ProjectRow {
  return {
    projectId: p.projectId,
    name: p.name,
    daily: p.daily,
    weekly: p.weekly,
    monthly: p.monthly ?? { used: 0 },
    spentUsd: p.monthlyCost?.spentUsd ?? 0,
    held: p.held,
  };
}

function rollup(rows: readonly Row[]): Row {
  return {
    daily: sumUsage(rows.map((r) => r.daily)),
    weekly: sumUsage(rows.map((r) => r.weekly)),
    monthly: sumUsage(rows.map((r) => r.monthly)),
    spentUsd: rows.reduce((sum, r) => sum + r.spentUsd, 0),
    held: rows.reduce((sum, r) => sum + r.held, 0),
  };
}

const usedOfCap = (u: WindowUsage) => u.cappedUsed ?? u.used;
const pctOf = (u: WindowUsage) => (u.cap ? Math.min(100, (usedOfCap(u) / u.cap) * 100) : 0);
const isExhausted = (u: WindowUsage) => u.cap != null && usedOfCap(u) >= u.cap;
/** Amber from the same threshold the Bridge budget rows use; exhausted stays amber too
 *  (a held budget waits for the operator — colour is state, rose is for errors). */
const toneOf = (u: WindowUsage) => (pctOf(u) >= HOT_PCT ? "hot" : "ok");

interface TableRow {
  kind: "company" | "project";
  id: string;
  name: string;
  row: Row;
  depth: number;
}

type T = ReturnType<typeof useTranslations<"ledgerBudgets">>;

/** One window cell: mono `used / cap` over a 4px bar, or `used / —` with no cap. */
function WindowCell({ usage, label }: { usage: WindowUsage; label: string }) {
  if (usage.cap == null) {
    return (
      <Typography mono type="note" variant="tertiary">
        {`${usage.used} / —`}
      </Typography>
    );
  }
  return (
    <Meter
      quiet
      barLabel={label}
      label=""
      pct={pctOf(usage)}
      tone={toneOf(usage)}
      value={`${usage.used} / ${usage.cap}`}
    />
  );
}

/** One hero window: display number with its cap, a 6px bar and the remaining caption
 *  (plus when the window resets, if the API says so). */
function WindowColumn({
  label,
  usage,
  resetsAt,
  t,
}: {
  label: string;
  usage: WindowUsage;
  resetsAt?: number;
  t: T;
}) {
  const exhausted = isExhausted(usage);
  // Lazy: Date.now() in render is lint-banned.
  const [now] = useState(() => Date.now());
  const resetIn = resetsAt != null ? formatResetIn(resetsAt, now) : null;
  const reset = resetIn ? ` · ${t("resetsIn", { time: resetIn })}` : "";
  return (
    <Stack gap="100">
      <MetricStrip
        items={[
          {
            label,
            value: usage.used,
            unit: usage.cap != null ? `/ ${usage.cap}` : undefined,
          },
        ]}
        size="hero"
      />
      {usage.cap != null ? (
        <Meter
          budget
          quiet
          barLabel={label}
          label={
            exhausted ? (
              <>
                <Icon name="pause" size="xs" /> {t("exhaustedCaption")}
                {reset}
              </>
            ) : (
              `${t("remaining", { n: Math.max(0, usage.cap - usedOfCap(usage)) })}${reset}`
            )
          }
          mark={HOT_PCT}
          pct={pctOf(usage)}
          tone={toneOf(usage)}
          value={`${Math.round(pctOf(usage))} %`}
        />
      ) : (
        <Typography type="note" variant="tertiary">
          {t("noCap")}
        </Typography>
      )}
    </Stack>
  );
}

/** Held tasks (over a cap): read-only. Each row links to its spend-past-cap approval, or to
 *  the run when there is none — releasing happens there, never from this list. */
function HeldTasksPanel({ runs, t }: { runs: TaskRun[]; t: T }) {
  return (
    <Panel data-testid={LedgerBudgetsScreenTestId.HeldTasks} header={t("heldTitle")}>
      <DataTable
        columns={[
          {
            key: "task",
            label: t("column.task"),
            width: "flex",
            render: (r) => (
              <Stack align="start" direction="row" gap="100">
                <StatusDot tone="wait" />
                <Stack gap="0">
                  <Typography truncate type="note" weight="medium">
                    {r.title}
                  </Typography>
                  <Typography type="label" variant="tertiary">
                    {r.heldReason ?? t("heldWaiting")}
                  </Typography>
                </Stack>
              </Stack>
            ),
          },
        ]}
        getRowKey={(r) => r.runId}
        rowHref={(r) =>
          r.approvalId
            ? `/activity/approvals?approval=${encodeURIComponent(r.approvalId)}`
            : `/activity/runs/${encodeURIComponent(r.runId)}`
        }
        rows={runs}
      />
    </Panel>
  );
}

/**
 * ZB-10 / `/governance/budgets` — the run-cap windows summed over every project (from the
 * existing `GET /api/budget` readout), one companies-and-projects table and the department
 * overview (runs/spend today, rolled up client-side from the unified run feed — O-06; the caps
 * column is "—", per-department caps aren't built). Read-only: a row links to the company or
 * project detail, where its caps are edited. Nothing here releases a held task.
 */
export function LedgerBudgetsScreen() {
  const t = useTranslations("ledgerBudgets");
  const departments = useDepartmentLookup();
  const budget = useBudgetQuery();
  const companies = useCompaniesQuery();
  const projects = useProjectsQuery();
  const runs = useRunsQuery();

  const isPending = budget.isPending || companies.isPending || projects.isPending || runs.isPending;
  const isError = budget.isError || companies.isError || projects.isError || runs.isError;

  const projectRows = (budget.data?.projects ?? []).map(toProjectRow);
  const companyList = companies.data ?? [];
  const projectList = projects.data ?? [];

  const companyIdByProject = new Map(projectList.map((p) => [p.id, p.companyId ?? undefined]));
  const knownCompanies = new Set(companyList.map((c) => c.id));

  const global = rollup(projectRows);

  const projectEntry = (p: ProjectRow, depth: number): TableRow => ({
    kind: "project",
    id: p.projectId,
    name: p.name,
    row: p,
    depth,
  });
  const tableRows: TableRow[] = [
    ...companyList.flatMap((c) => {
      const members = projectRows.filter((p) => companyIdByProject.get(p.projectId) === c.id);
      if (members.length === 0) return [];
      return [
        { kind: "company" as const, id: c.id, name: c.name, row: rollup(members), depth: 0 },
        ...members.map((p) => projectEntry(p, 1)),
      ];
    }),
    // Projects outside any known company still get a row (they had their own grid before).
    ...projectRows
      .filter((p) => !knownCompanies.has(companyIdByProject.get(p.projectId) ?? ""))
      .map((p) => projectEntry(p, 0)),
  ];

  const deptSpend = departmentSpendToday(runs.runs);
  const heldRuns = runs.runs.filter((r) => r.status === "held");
  const resets = budget.data?.windowResets;

  const entityColumns: DataTableColumn<TableRow>[] = [
    {
      key: "name",
      label: t("column.name"),
      width: "flex",
      render: (r) =>
        r.kind === "company" ? (
          <Stack align="center" direction="row" gap="100">
            <Monogram name={r.name} size="sm" />
            <Typography truncate type="note" weight="medium">
              {r.name}
            </Typography>
          </Stack>
        ) : (
          <Stack wrap align="center" direction="row" gap="100">
            <Typography mono truncate type="note">
              {r.name}
            </Typography>
            {r.row.held > 0 ? (
              <span data-testid={LedgerBudgetsScreenTestId.ExhaustedTag}>
                <Tag icon="pause" tone="warn">
                  {t("exhaustedHeld")}
                </Tag>
              </span>
            ) : null}
          </Stack>
        ),
    },
    {
      key: "today",
      label: t("column.today"),
      width: "lg",
      render: (r) => <WindowCell label={t("cap.day")} usage={r.row.daily} />,
    },
    {
      key: "week",
      label: t("column.week"),
      width: "lg",
      render: (r) => <WindowCell label={t("cap.week")} usage={r.row.weekly} />,
    },
    {
      key: "month",
      label: t("column.month"),
      width: "lg",
      render: (r) => <WindowCell label={t("cap.month")} usage={r.row.monthly} />,
    },
    {
      key: "spend",
      label: t("column.spendMonth"),
      width: "md",
      align: "right",
      render: (r) => (
        <Typography mono type="note">
          ${r.row.spentUsd.toFixed(2)}
        </Typography>
      ),
    },
  ];

  const departmentColumns: DataTableColumn<DepartmentId>[] = [
    {
      key: "code",
      label: t("column.code"),
      width: "xs",
      render: (id) => (
        <Typography mono type="note" variant="tertiary">
          {departments.code(id)}
        </Typography>
      ),
    },
    {
      key: "name",
      label: t("column.department"),
      width: "flex",
      render: (id) => <Typography type="note">{departments.name(id)}</Typography>,
    },
    {
      key: "runsToday",
      label: t("column.runsToday"),
      width: "md",
      align: "right",
      render: (id) => (
        <Typography mono type="note">
          {deptSpend.get(id)?.runs ?? 0}
        </Typography>
      ),
    },
    {
      key: "spendToday",
      label: t("column.spendToday"),
      width: "md",
      align: "right",
      render: (id) => (
        <Typography mono type="note">
          ${(deptSpend.get(id)?.spendUsd ?? 0).toFixed(2)}
        </Typography>
      ),
    },
    {
      key: "dailyCap",
      label: t("column.dailyCap"),
      width: "md",
      align: "right",
      render: () => (
        <Typography mono type="note" variant="tertiary">
          —
        </Typography>
      ),
    },
  ];

  return (
    <Container data-testid={LedgerBudgetsScreenTestId.Root} padding={["300", "350"]}>
      <Stack gap="250">
        <Stack gap="50">
          <Typography type="pageTitle">{t("title")}</Typography>
          <Container maxWidth="720px">
            <Typography type="body" variant="secondary">
              {t("lede")}
            </Typography>
          </Container>
        </Stack>

        {isPending ? (
          <QueryLoading />
        ) : isError ? (
          <QueryError
            onRetry={() => {
              void budget.refetch();
              void companies.refetch();
              void projects.refetch();
              void runs.refetch();
            }}
          />
        ) : (
          <>
            {isExhausted(global.daily) && (
              <Alert data-testid={LedgerBudgetsScreenTestId.ExhaustedNotice} severity="warn">
                {global.held > 0
                  ? t("exhaustedNotice", { n: global.held })
                  : t("exhaustedNoticeNoHeld")}
              </Alert>
            )}

            <Panel padding={["250", "300"]}>
              <Grid cols={1} data-testid={LedgerBudgetsScreenTestId.GlobalGrid} gap="400" md={3}>
                <WindowColumn
                  label={t("cap.day")}
                  resetsAt={resets?.daily}
                  t={t}
                  usage={global.daily}
                />
                <WindowColumn
                  label={t("meta.week")}
                  resetsAt={resets?.weekly}
                  t={t}
                  usage={global.weekly}
                />
                <WindowColumn
                  label={t("meta.month")}
                  resetsAt={resets?.monthly}
                  t={t}
                  usage={global.monthly}
                />
              </Grid>
            </Panel>

            <Grid gap="250" sidebar="right">
              <Stack gap="250">
                <Panel header={t("sectionCompaniesProjects")}>
                  {tableRows.length === 0 ? (
                    <EmptyState
                      body={t("emptyProjects")}
                      icon="stack"
                      title={t("emptyProjectsTitle")}
                    />
                  ) : (
                    <div data-testid={LedgerBudgetsScreenTestId.EntityTable}>
                      <DataTable
                        columns={entityColumns}
                        getRowDepth={(r) => r.depth}
                        getRowKey={(r) => `${r.kind}:${r.id}`}
                        rowHref={(r) =>
                          r.kind === "company"
                            ? (`/companies/${r.id}` as Route)
                            : (`/projects/${r.id}` as Route)
                        }
                        rows={tableRows}
                      />
                    </div>
                  )}
                </Panel>

                <Panel
                  data-testid={LedgerBudgetsScreenTestId.DepartmentTable}
                  header={t("sectionDepartments")}
                  headerEnd={t("departmentsNote")}
                >
                  <DataTable
                    columns={departmentColumns}
                    getRowKey={(id) => id}
                    rows={departments.list.map((d) => d.id)}
                  />
                </Panel>
              </Stack>

              <Stack gap="250">
                {heldRuns.length > 0 && <HeldTasksPanel runs={heldRuns} t={t} />}
                <Panel
                  data-testid={LedgerBudgetsScreenTestId.AiUsage}
                  header={t("sectionAiUsage")}
                  padding={["150", "200"]}
                >
                  <AiUsageSection />
                </Panel>
              </Stack>
            </Grid>
          </>
        )}
      </Stack>
    </Container>
  );
}
