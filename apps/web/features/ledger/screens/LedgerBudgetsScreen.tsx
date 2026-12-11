"use client";

import type { Route } from "next";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import {
  type DepartmentId,
  type Project,
  type ProjectBudget,
  type ProjectBudgetStatus,
  type TaskRun,
} from "@zibby/contracts";
import {
  Alert,
  Button,
  Container,
  DataTable,
  type DataTableColumn,
  Dialog,
  EmptyState,
  Grid,
  Icon,
  InlineEditableText,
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
import { toastBus } from "../../../components/Toaster/toastBus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { OperatorTokenNotice } from "../../ai-providers";
import { withCap } from "../../entity/budgetPatch";
import { useEntityT } from "../../entity/useEntityT";
import { useUpdateProjectMutation } from "../../projects/mutations";
import { useReleaseHeldTaskMutation } from "../mutations";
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
  /** Suffixed `-<taskId>`. */
  Release = "ledger-budgets-release",
  ReleaseAll = "ledger-budgets-release-all",
  /** Suffixed `-<projectId>-<daily|weekly|monthly>`. */
  Cap = "ledger-budgets-cap",
  Confirm = "ledger-budgets-confirm",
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

/** The three run-count windows a Budgets row edits; the same keys the project detail edits. */
const CAP_KEYS = { daily: "dailyRuns", weekly: "weeklyRuns", monthly: "monthlyRuns" } as const;
type CapWindow = keyof typeof CAP_KEYS;

/** A raise waiting for its confirmation (old → new). Lowering or adding saves directly. */
interface PendingRaise {
  projectId: string;
  name: string;
  label: string;
  from: number;
  to: number | undefined;
  budget: ProjectBudget;
}

/** One window cell: mono `used / cap` over a 4px bar, or `used / —` with no cap. `cap` replaces
 *  the cap number (a project row's in-place editor). */
function WindowCell({ usage, label, cap }: { usage: WindowUsage; label: string; cap?: ReactNode }) {
  if (usage.cap == null) {
    return (
      <Typography mono type="note" variant="tertiary">
        {usage.used} / {cap ?? "—"}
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
      value={
        <>
          {usage.used} / {cap ?? usage.cap}
        </>
      }
    />
  );
}

/** A confirmation for a step that spends past a limit (release, raise): small dialog, ghost
 *  Cancel, one primary confirm. Dialogs are for confirming only — the edit itself is inline. */
function ConfirmSpendDialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  pending,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      open
      actions={
        <>
          <Button intent="ghost" onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button
            data-testid={LedgerBudgetsScreenTestId.Confirm}
            intent="primary"
            loading={pending}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
      onClose={onCancel}
      title={title}
      width="sm"
    >
      <Typography size="base" type="note" variant="secondary">
        {body}
      </Typography>
    </Dialog>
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

/** Held tasks (over a cap). Each row links to its spend-past-cap approval (or the run) and has a
 *  Release behind a confirmation: the operator lets THAT task start once past today's limit
 *  (`POST /api/budget/held/:taskId/release`, one call per task — "Release all" just loops it).
 *  No cap changes. */
function HeldTasksPanel({ runs, t }: { runs: TaskRun[]; t: T }) {
  const tc = useTranslations("common");
  const release = useReleaseHeldTaskMutation();
  // The tasks the open confirmation would release (one row, or every held one).
  const [confirm, setConfirm] = useState<TaskRun[] | null>(null);
  const [failed, setFailed] = useState<unknown>(null);

  async function releaseAll(targets: TaskRun[]) {
    setFailed(null);
    for (const run of targets) {
      try {
        await release.mutateAsync({ params: { taskId: run.runId } });
      } catch (error) {
        // Stop at the first refusal (no token, paused, no longer held): say why, keep the rest.
        setFailed(error);
        break;
      }
    }
    setConfirm(null);
  }

  return (
    <Panel
      data-testid={LedgerBudgetsScreenTestId.HeldTasks}
      header={t("heldTitle")}
      headerEnd={
        runs.length > 1 ? (
          <Button
            data-testid={LedgerBudgetsScreenTestId.ReleaseAll}
            intent="ghost"
            onClick={() => setConfirm(runs)}
            size="sm"
          >
            {t("releaseAll")}
          </Button>
        ) : undefined
      }
    >
      {failed != null &&
        (isOperatorTokenError(failed) ? (
          <OperatorTokenNotice />
        ) : (
          <Alert severity="warn">{t("releaseFailed")}</Alert>
        ))}
      {confirm && (
        <ConfirmSpendDialog
          body={
            confirm.length === 1
              ? t("releaseBody", { task: confirm[0]?.title || confirm[0]?.runId || "" })
              : t("releaseAllBody", { n: confirm.length })
          }
          cancelLabel={tc("cancel")}
          confirmLabel={confirm.length === 1 ? t("release") : t("releaseAll")}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void releaseAll(confirm)}
          pending={release.isPending}
          title={confirm.length === 1 ? t("releaseTitle") : t("releaseAllTitle")}
        />
      )}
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
          {
            key: "release",
            label: "",
            width: "sm",
            align: "right",
            render: (r) => (
              <Button
                data-testid={`${LedgerBudgetsScreenTestId.Release}-${r.runId}`}
                intent="ghost"
                onClick={() => setConfirm([r])}
                size="sm"
              >
                {t("release")}
              </Button>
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
 * column is "—", per-department caps aren't built). A row links to the company or project
 * detail; a project row's run caps also edit in place here (same write as the detail, raising
 * asks first and needs the operator token). Held tasks can be released one by one, each behind
 * a confirmation.
 */
export function LedgerBudgetsScreen() {
  const t = useTranslations("ledgerBudgets");
  const tc = useTranslations("common");
  const te = useEntityT();
  // The same write the project detail uses (PATCH /api/projects/:id, raising needs the token).
  const updateProject = useUpdateProjectMutation();
  const [raise, setRaise] = useState<PendingRaise | null>(null);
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
  const projectById = new Map<string, Project>(projectList.map((p) => [p.id, p]));

  /** Save one cap of a project's OWN budget (validation as on the detail: `withCap`). The cell
   *  shows the effective cap, so "raise" compares against that; a raise or a removal asks first. */
  function saveCap(row: TableRow, window: CapWindow, label: string, raw: string) {
    const project = projectById.get(row.id);
    if (!project) return false;
    const next = withCap(project.budget, CAP_KEYS[window], raw, "int");
    if (!next) {
      toastBus.emit({ message: te("inline.capInvalid") });
      return false;
    }
    const from = row.row[window].cap;
    // A cleared override falls back to the company default (the effective cap the row shows).
    const company = companyList.find((c) => c.id === project.companyId);
    const to = next[CAP_KEYS[window]] ?? company?.budget?.[CAP_KEYS[window]];
    if (from != null && (to === undefined || to > from)) {
      setRaise({ projectId: project.id, name: row.name, label, from, to, budget: next });
      return undefined;
    }
    // The row reads the effective caps from GET /api/budget: refresh it after the write.
    return updateProject
      .mutateAsync({ params: { id: project.id }, body: { budget: next } })
      .then(() => budget.refetch());
  }

  function capEditor(row: TableRow, window: CapWindow, label: string) {
    if (row.kind !== "project" || !projectById.has(row.id)) return undefined;
    const cap = row.row[window].cap;
    return (
      <InlineEditableText
        mono
        ariaLabel={`${row.name} · ${label}`}
        data-testid={`${LedgerBudgetsScreenTestId.Cap}-${row.id}-${window}`}
        disabled={updateProject.isPending}
        inputMode="numeric"
        onSave={(raw) => saveCap(row, window, label, raw)}
        placeholder="—"
        value={cap == null ? "" : String(cap)}
      />
    );
  }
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
      render: (r) => (
        <WindowCell
          cap={capEditor(r, "daily", t("cap.day"))}
          label={t("cap.day")}
          usage={r.row.daily}
        />
      ),
    },
    {
      key: "week",
      label: t("column.week"),
      width: "lg",
      render: (r) => (
        <WindowCell
          cap={capEditor(r, "weekly", t("cap.week"))}
          label={t("cap.week")}
          usage={r.row.weekly}
        />
      ),
    },
    {
      key: "month",
      label: t("column.month"),
      width: "lg",
      render: (r) => (
        <WindowCell
          cap={capEditor(r, "monthly", t("cap.month"))}
          label={t("cap.month")}
          usage={r.row.monthly}
        />
      ),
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
                  {isOperatorTokenError(updateProject.error) && <OperatorTokenNotice />}
                  {raise && (
                    <ConfirmSpendDialog
                      body={t("raiseBody", {
                        label: raise.label,
                        name: raise.name,
                        from: raise.from,
                        to: raise.to ?? t("noCap"),
                      })}
                      cancelLabel={tc("cancel")}
                      confirmLabel={t("raiseConfirm")}
                      onCancel={() => setRaise(null)}
                      onConfirm={() =>
                        updateProject.mutate(
                          { params: { id: raise.projectId }, body: { budget: raise.budget } },
                          {
                            onSuccess: () => void budget.refetch(),
                            onSettled: () => setRaise(null),
                          },
                        )
                      }
                      pending={updateProject.isPending}
                      title={t("raiseTitle")}
                    />
                  )}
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
