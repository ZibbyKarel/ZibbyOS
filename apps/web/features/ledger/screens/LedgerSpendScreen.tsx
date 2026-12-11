"use client";

import { useTranslations } from "next-intl";
import { type DepartmentId, type GlobalBudget, type TaskRun } from "@zibby/contracts";
import { useState } from "react";
import {
  Container,
  DataTable,
  type DataTableColumn,
  type DotTone,
  Grid,
  Meter,
  MetricStrip,
  Panel,
  Progress,
  SegmentedControl,
  Slider,
  Stack,
  StatusDot,
  Typography,
} from "@zibby/design-system";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { OperatorTokenNotice } from "../../ai-providers";
import { useBudgetConfigQuery, useUpdateBudgetConfigMutation } from "../../budget";
import { useDepartmentLookup } from "../../departments/useDepartmentLookup";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { formatResetIn } from "../../../components/layout/LimitsRings/formatResetIn";
import { useLimitsQuery } from "../../limits";
import { useRunsQuery } from "../../runs/queries/useRunsQuery";
import { departmentSpendToday, totalSpendToday } from "../departmentSpend";
import {
  type SpendDimension,
  type SpendShare,
  ledgerRows,
  spendBreakdownToday,
  spendByDay,
} from "../spendSeries";

export enum LedgerSpendScreenTestId {
  Root = "ledger-spend-screen-root",
  MeterGrid = "ledger-spend-meter-grid",
  ThresholdSliders = "ledger-spend-threshold-sliders",
  DepartmentTable = "ledger-spend-department-table",
  Breakdown = "ledger-spend-breakdown",
  OverTime = "ledger-spend-over-time",
  Ledger = "ledger-spend-ledger",
}

/** Days the "spend over time" bars cover. */
const SERIES_DAYS = 14;

const usd = (n: number) => `$${n.toFixed(2)}`;

/** Neutral bar rows: mono name, a bar relative to the largest, mono value. No colour —
 *  these are amounts, not states. */
function ShareRows({ rows, label }: { rows: SpendShare[]; label: string }) {
  const max = Math.max(0, ...rows.map((r) => r.spendUsd));
  return (
    <DataTable
      columns={[
        {
          key: "name",
          label,
          width: "md",
          render: (r) => (
            <Typography mono truncate type="note">
              {r.name}
            </Typography>
          ),
        },
        {
          key: "bar",
          label: "",
          width: "flex",
          render: (r) => (
            <Progress height="50" tone="ink" value={max > 0 ? (r.spendUsd / max) * 100 : 0} />
          ),
        },
        {
          key: "value",
          label: "",
          width: "sm",
          align: "right",
          render: (r) => (
            <Typography mono type="note">
              {usd(r.spendUsd)}
            </Typography>
          ),
        },
      ]}
      getRowKey={(r) => r.name}
      rows={rows}
    />
  );
}

type Axis = "rolling" | "weekly";
type StateKey = "ok" | "warn" | "stop";

/** Window state as a round dot: OK emerald; warning and stopped amber (they wait on the operator). */
const STATE_DOT: Record<StateKey, DotTone> = { ok: "done", warn: "wait", stop: "blocked" };

/** OK / WARNING / STOPPED state label key for one window, given the operator's
 *  own warn/pause thresholds (absent threshold ⇒ that state never triggers). */
function stateKey(usedPct: number, warnAt?: number, stopAt?: number): StateKey {
  if (stopAt != null && usedPct >= stopAt) return "stop";
  if (warnAt != null && usedPct >= warnAt) return "warn";
  return "ok";
}

export function LedgerSpendScreen() {
  const t = useTranslations("ledgerSpend");
  const departments = useDepartmentLookup();
  const limits = useLimitsQuery();
  const config = useBudgetConfigQuery();
  const updateConfig = useUpdateBudgetConfigMutation();
  const runs = useRunsQuery();
  const [dimension, setDimension] = useState<SpendDimension>("engine");

  const isPending = limits.isPending || config.isPending || runs.isPending;
  const isError = limits.isError || config.isError || runs.isError;

  const now = new Date();
  const spendToday = totalSpendToday(runs.runs, now);
  const deptSpend = departmentSpendToday(runs.runs, now);
  const maxDeptSpend = Math.max(
    0,
    ...departments.list.map((d) => deptSpend.get(d.id)?.spendUsd ?? 0),
  );

  const breakdown = spendBreakdownToday(runs.runs, dimension, now);
  const series = spendByDay(runs.runs, SERIES_DAYS, now).map((d) => ({
    name: d.day,
    spendUsd: d.spendUsd,
  }));
  const ledger = ledgerRows(runs.runs);

  const ledgerColumns: DataTableColumn<TaskRun>[] = [
    {
      key: "time",
      label: t("ledger.time"),
      width: "md",
      render: (r) => (
        <Typography mono type="note" variant="tertiary">
          {r.startedAt.slice(0, 16).replace("T", " ")}
        </Typography>
      ),
    },
    {
      key: "task",
      label: t("ledger.task"),
      width: "flex",
      render: (r) => (
        <Typography truncate type="note">
          {r.title || r.runId}
        </Typography>
      ),
    },
    {
      key: "project",
      label: t("ledger.project"),
      width: "md",
      render: (r) => (
        <Typography mono truncate type="note" variant="secondary">
          {r.projectId || r.project || "—"}
        </Typography>
      ),
    },
    {
      key: "engine",
      label: t("ledger.engine"),
      width: "md",
      render: (r) => (
        <Typography mono truncate type="note" variant="secondary">
          {[r.engine ?? "claude", r.engineModel].filter(Boolean).join(" · ")}
        </Typography>
      ),
    },
    {
      key: "spend",
      label: t("ledger.spend"),
      width: "sm",
      align: "right",
      render: (r) => (
        <Typography mono type="note">
          {usd(r.costUsd ?? 0)}
        </Typography>
      ),
    },
  ];

  /** Slider→mutation: replace the whole config with one field changed — the API
   *  has no per-field PATCH, `PUT /api/budget/config` always replaces it whole. */
  function setField(field: keyof GlobalBudget, value: number) {
    updateConfig.mutate({ body: { ...config.data, [field]: value } });
  }

  /** One hero window: label with the state as dot + word, the % used, a bar marked at the
   *  operator's warn threshold and the reset caption. State comes only from the thresholds. */
  function meter(axis: Axis) {
    const window = limits.data?.[axis];
    const usedPct = window?.usedPct ?? 0;
    const warnAt = config.data?.[axis === "rolling" ? "warnAtRollingPct" : "warnAtWeeklyPct"];
    const stopAt = config.data?.[axis === "rolling" ? "pauseAtRollingPct" : "pauseAtWeeklyPct"];
    const key = stateKey(usedPct, warnAt, stopAt);
    const resetIn = window ? formatResetIn(window.resetsAt, now.getTime()) : null;
    const label = t(`meter.${axis}`);
    return (
      <Stack gap="100">
        <MetricStrip
          items={[
            {
              id: axis,
              label,
              value: Math.round(usedPct),
              unit: "%",
              action: (
                <Stack align="center" direction="row" gap="75">
                  <StatusDot tone={STATE_DOT[key]} />
                  <Typography type="note">{t(`state.${key}`)}</Typography>
                </Stack>
              ),
            },
          ]}
          size="hero"
        />
        <Meter
          budget
          quiet
          barLabel={label}
          label={resetIn ? t("resetsIn", { time: resetIn }) : t("resetUnknown")}
          mark={warnAt ?? stopAt}
          pct={usedPct}
          tone={key === "ok" ? "ok" : "hot"}
          value=""
        />
      </Stack>
    );
  }

  const columns: DataTableColumn<DepartmentId>[] = [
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
      width: "md",
      render: (id) => <Typography type="note">{departments.name(id)}</Typography>,
    },
    {
      key: "bar",
      label: t("column.spend"),
      width: "flex",
      render: (id) => (
        <Progress
          height="50"
          tone="ink"
          value={maxDeptSpend > 0 ? ((deptSpend.get(id)?.spendUsd ?? 0) / maxDeptSpend) * 100 : 0}
        />
      ),
    },
    {
      key: "value",
      label: t("column.value"),
      width: "sm",
      align: "right",
      render: (id) => (
        <Typography mono type="note">
          ${(deptSpend.get(id)?.spendUsd ?? 0).toFixed(2)}
        </Typography>
      ),
    },
  ];

  return (
    <Container data-testid={LedgerSpendScreenTestId.Root} padding={["300", "350"]}>
      <Stack gap="250">
        <Stack gap="50">
          <Typography type="pageTitle">{t("heading")}</Typography>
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
              void limits.refetch();
              void config.refetch();
              void runs.refetch();
            }}
          />
        ) : (
          <>
            <Panel padding={["250", "300"]}>
              <Grid cols={1} data-testid={LedgerSpendScreenTestId.MeterGrid} gap="400" md={3}>
                <MetricStrip
                  items={[
                    {
                      id: "today",
                      label: t("todayLabel"),
                      value: `$${spendToday.toFixed(2)}`,
                    },
                  ]}
                  size="hero"
                />
                {meter("rolling")}
                {meter("weekly")}
              </Grid>
            </Panel>

            <Grid gap="250" sidebar="right">
              <Panel
                data-testid={LedgerSpendScreenTestId.DepartmentTable}
                header={t("sectionDepartments")}
              >
                <DataTable
                  columns={columns}
                  getRowKey={(id) => id}
                  rows={departments.list.map((d) => d.id)}
                />
              </Panel>

              <Panel header={t("sectionThresholds")} padding={["150", "200"]}>
                <Stack data-testid={LedgerSpendScreenTestId.ThresholdSliders} gap="200">
                  <Slider
                    caption={t("warnCaption")}
                    format={(v) => `${v}%`}
                    label={t("warnRolling")}
                    max={100}
                    min={0}
                    onChange={(v) => setField("warnAtRollingPct", v)}
                    value={config.data?.warnAtRollingPct ?? 0}
                  />
                  <Slider
                    caption={t("warnCaption")}
                    format={(v) => `${v}%`}
                    label={t("warnWeekly")}
                    max={100}
                    min={0}
                    onChange={(v) => setField("warnAtWeeklyPct", v)}
                    value={config.data?.warnAtWeeklyPct ?? 0}
                  />
                  <Slider
                    caption={t("stopCaption")}
                    format={(v) => `${v}%`}
                    label={t("stopRolling")}
                    max={100}
                    min={0}
                    onChange={(v) => setField("pauseAtRollingPct", v)}
                    value={config.data?.pauseAtRollingPct ?? 0}
                  />
                  <Slider
                    caption={t("stopCaption")}
                    format={(v) => `${v}%`}
                    label={t("stopWeekly")}
                    max={100}
                    min={0}
                    onChange={(v) => setField("pauseAtWeeklyPct", v)}
                    value={config.data?.pauseAtWeeklyPct ?? 0}
                  />
                  {/* Raising or removing a threshold needs the operator token. */}
                  {isOperatorTokenError(updateConfig.error) && <OperatorTokenNotice />}
                </Stack>
              </Panel>
            </Grid>

            <Grid gap="250" sidebar="right">
              <Panel data-testid={LedgerSpendScreenTestId.Ledger} header={t("sectionLedger")}>
                <DataTable
                  columns={ledgerColumns}
                  empty={t("ledger.empty")}
                  getRowKey={(r) => r.runId}
                  rowHref={(r) => `/activity/runs/${encodeURIComponent(r.runId)}`}
                  rows={ledger}
                />
              </Panel>

              <Stack gap="250">
                <Panel
                  data-testid={LedgerSpendScreenTestId.Breakdown}
                  header={t("sectionBreakdown")}
                  headerEnd={
                    <SegmentedControl
                      ariaLabel={t("sectionBreakdown")}
                      items={[
                        { value: "engine", label: t("dimension.engine") },
                        { value: "project", label: t("dimension.project") },
                      ]}
                      onChange={(v) => setDimension(v as SpendDimension)}
                      size="sm"
                      value={dimension}
                    />
                  }
                >
                  {breakdown.length === 0 ? (
                    <Container padding={["150", "200"]}>
                      <Typography type="note" variant="tertiary">
                        {t("breakdownEmpty")}
                      </Typography>
                    </Container>
                  ) : (
                    <ShareRows label={t(`dimension.${dimension}`)} rows={breakdown} />
                  )}
                </Panel>

                <Panel data-testid={LedgerSpendScreenTestId.OverTime} header={t("sectionOverTime")}>
                  <ShareRows label={t("ledger.day")} rows={series} />
                </Panel>
              </Stack>
            </Grid>
          </>
        )}
      </Stack>
    </Container>
  );
}
