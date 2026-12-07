"use client";

import type { ReactNode } from "react";
import type { Company } from "@zibby/contracts";
import { Grid, InlineEditableText, Meter, Panel, Stack, Typography } from "@zibby/design-system";
import { type CompanyUsage, pctOf } from "../companyUsage";
import type { EntityT } from "../../entity/useEntityT";
import { withCap } from "../../entity/budgetPatch";
import { toastBus } from "../../../components/Toaster/toastBus";

export enum CompanyCapsPanelTestId {
  Root = "company-caps-panel",
  /** Suffixed `-<window>-<runs|spend>`. */
  Cap = "company-caps-cap",
}

type Budget = NonNullable<Company["budget"]>;

export interface CompanyCapsPanelProps {
  usage: CompanyUsage;
  budget: Company["budget"];
  /** True while a company update is in flight — the caps lock so two quick edits can't race. */
  saving: boolean;
  t: EntityT;
  /** The whole merged budget (never a one-key object: storage merges shallowly). */
  onSaveBudget: (next: Budget) => void | Promise<unknown>;
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US").replace(/,/g, " ")}`;

/** Daily / weekly / monthly caps with live usage (design "Budget caps"); caps edit in place. */
export function CompanyCapsPanel({
  usage,
  budget,
  saving,
  t,
  onSaveBudget,
}: CompanyCapsPanelProps) {
  function cap(window: string, axis: "runs" | "spend", current: number | undefined) {
    const key = (axis === "runs" ? `${window}Runs` : `${window}CostCapUsd`) as keyof Budget;
    return (
      <InlineEditableText
        ariaLabel={`${t(`company.caps.${window}`)} · ${t(`company.caps.${axis}`)}`}
        data-testid={`${CompanyCapsPanelTestId.Cap}-${window}-${axis}`}
        disabled={saving}
        inputMode={axis === "runs" ? "numeric" : "decimal"}
        onSave={(raw) => {
          const next = withCap(budget, key, raw, axis === "runs" ? "int" : "usd");
          if (next) return onSaveBudget(next);
          toastBus.emit({ message: t("inline.capInvalid") });
          return false;
        }}
        placeholder="—"
        value={current === undefined ? "" : String(current)}
      />
    );
  }

  return (
    <Panel
      headerRule
      data-testid={CompanyCapsPanelTestId.Root}
      header={<Typography type="h3">{t("company.caps.title")}</Typography>}
      padding="200"
    >
      <Stack gap="150">
        <Grid align="center" cols={3} gap="100">
          <span />
          <Typography size="xs" type="note" variant="tertiary">
            {t("company.caps.runs")}
          </Typography>
          <Typography size="xs" type="note" variant="tertiary">
            {t("company.caps.spend")}
          </Typography>
          {usage.rows.map((r) => (
            <CapRowCells cap={cap} key={r.window} row={r} t={t} />
          ))}
        </Grid>
        <Typography size="xs" type="note" variant="tertiary">
          {t("company.caps.note")}
        </Typography>
      </Stack>
    </Panel>
  );
}

function CapRowCells({
  row,
  t,
  cap,
}: {
  row: CompanyUsage["rows"][number];
  t: EntityT;
  cap: (window: string, axis: "runs" | "spend", current: number | undefined) => ReactNode;
}) {
  return (
    <>
      <Typography size="sm" type="note" variant="secondary">
        {t(`company.caps.${row.window}`)}
      </Typography>
      <Meter
        quiet
        label=""
        pct={pctOf(row.runsUsed, row.runsCap)}
        value={
          <>
            {row.runsUsed} / {cap(row.window, "runs", row.runsCap)}
          </>
        }
      />
      <Meter
        quiet
        label=""
        pct={pctOf(row.spendUsed, row.spendCap)}
        value={
          <>
            {usd(row.spendUsed)} / {row.spendCap !== undefined && "$"}
            {cap(row.window, "spend", row.spendCap)}
          </>
        }
      />
    </>
  );
}

export { usd as formatUsd };
