"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button, Panel, Stack, Typography } from "@zibby/design-system";
import type { Company } from "@zibby/contracts";
import { FormTextInput, useFormControls } from "@zibby/forms";
import { EntityLogoField } from "../../../components/EntityLogoField/EntityLogoField";

/** The core company record fields this panel edits (name/desc/default budget). */
export interface CompanyBasicsBody {
  name: string;
  desc?: string;
  /** Changed logo only: a data URI to set, `null` to clear; absent = leave as is. */
  logo?: string | null;
  budget?: {
    dailyRuns?: number;
    weeklyRuns?: number;
    monthlyRuns?: number;
    dailyCostCapUsd?: number;
    weeklyCostCapUsd?: number;
    monthlyCostCapUsd?: number;
    maxConcurrent?: number;
    wipLimit?: number;
    ticketMaxAttempts?: number;
    ticketCostCapUsd?: number;
  };
}

export interface CompanyBasicsPanelProps {
  /** The company being edited; undefined when creating a new one. */
  company?: Company;
  isNew: boolean;
  saving?: boolean;
  /** Persist the core fields (create when `isNew`, otherwise update). */
  onSave: (body: CompanyBasicsBody) => void;
  /** Remove the company (existing companies only); the parent confirms first. */
  onDelete?: () => void;
}

/** Parse a budget field: a positive integer, or undefined when blank/invalid. */
function toPositiveInt(raw: string): number | undefined {
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** Parse a dollar-cap field: a positive number, or undefined when blank/invalid. */
function toPositiveFloat(raw: string): number | undefined {
  const n = Number.parseFloat(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

type CompanyEditValues = {
  name: string;
  desc: string;
  budgetDailyRuns: string;
  budgetWeeklyRuns: string;
  budgetMonthlyRuns: string;
  budgetDailyCostCapUsd: string;
  budgetWeeklyCostCapUsd: string;
  budgetMonthlyCostCapUsd: string;
  budgetWipLimit: string;
  budgetTicketMaxAttempts: string;
  budgetTicketCostCapUsd: string;
};

/**
 * The core-record editor for a company (name, description, default budget).
 * Lives on the company detail page — there is no company dialog; the same panel
 * creates a new company (`isNew`) and edits an existing one. Mount with
 * `key={company?.id ?? "new"}` so switching companies resets the captured form
 * defaults. Mirrors `ProjectBasicsPanel`, trimmed to the fields a company owns
 * (no category/env — those are project-only).
 */
export function CompanyBasicsPanel({
  company,
  isNew,
  saving,
  onSave,
  onDelete,
}: CompanyBasicsPanelProps) {
  const t = useTranslations("companies");
  const [logo, setLogo] = useState<string | undefined>(company?.logo);

  const { renderForm, submit, form } = useFormControls<CompanyEditValues>({
    defaultValues: {
      name: company?.name ?? "",
      desc: company?.desc ?? "",
      budgetDailyRuns: company?.budget?.dailyRuns != null ? String(company.budget.dailyRuns) : "",
      budgetWeeklyRuns:
        company?.budget?.weeklyRuns != null ? String(company.budget.weeklyRuns) : "",
      budgetMonthlyRuns:
        company?.budget?.monthlyRuns != null ? String(company.budget.monthlyRuns) : "",
      budgetDailyCostCapUsd:
        company?.budget?.dailyCostCapUsd != null ? String(company.budget.dailyCostCapUsd) : "",
      budgetWeeklyCostCapUsd:
        company?.budget?.weeklyCostCapUsd != null ? String(company.budget.weeklyCostCapUsd) : "",
      budgetMonthlyCostCapUsd:
        company?.budget?.monthlyCostCapUsd != null ? String(company.budget.monthlyCostCapUsd) : "",
      budgetWipLimit: company?.budget?.wipLimit != null ? String(company.budget.wipLimit) : "",
      budgetTicketMaxAttempts:
        company?.budget?.ticketMaxAttempts != null ? String(company.budget.ticketMaxAttempts) : "",
      budgetTicketCostCapUsd:
        company?.budget?.ticketCostCapUsd != null ? String(company.budget.ticketCostCapUsd) : "",
    },
    onSubmit: (values) => {
      const dailyRuns = toPositiveInt(values.budgetDailyRuns);
      const weeklyRuns = toPositiveInt(values.budgetWeeklyRuns);
      const monthlyRuns = toPositiveInt(values.budgetMonthlyRuns);
      const dailyCostCapUsd = toPositiveFloat(values.budgetDailyCostCapUsd);
      const weeklyCostCapUsd = toPositiveFloat(values.budgetWeeklyCostCapUsd);
      const monthlyCostCapUsd = toPositiveFloat(values.budgetMonthlyCostCapUsd);
      // `maxConcurrent` has no field here: carried over so a save never drops it.
      const caps = Object.fromEntries(
        Object.entries({
          maxConcurrent: company?.budget?.maxConcurrent,
          dailyRuns,
          weeklyRuns,
          monthlyRuns,
          dailyCostCapUsd,
          weeklyCostCapUsd,
          monthlyCostCapUsd,
          wipLimit: toPositiveInt(values.budgetWipLimit),
          ticketMaxAttempts: toPositiveInt(values.budgetTicketMaxAttempts),
          ticketCostCapUsd: toPositiveFloat(values.budgetTicketCostCapUsd),
        }).filter(([, value]) => value != null),
      ) as NonNullable<CompanyBasicsBody["budget"]>;
      const budget = Object.keys(caps).length > 0 ? caps : undefined;
      onSave({
        name: values.name.trim(),
        desc: values.desc.trim() || undefined,
        ...(logo !== company?.logo ? { logo: logo ?? null } : {}),
        budget,
      });
    },
  });

  const [watchedName] = form.watch(["name"]);
  const canSave = (watchedName ?? "").trim().length > 0;

  return renderForm(
    <Panel
      header={t("profile.basics.title")}
      headerEnd={
        <Button
          data-testid="save-basics"
          disabled={!canSave || saving}
          icon={isNew ? "plus" : "check"}
          intent="primary"
          onClick={() => void submit()}
          size="sm"
        >
          {isNew ? t("create") : t("save")}
        </Button>
      }
      padding="200"
    >
      <Stack gap="200">
        {isNew && (
          <Typography size="sm" type="note" variant="tertiary">
            {t("profile.basics.newHint")}
          </Typography>
        )}

        <FormTextInput<CompanyEditValues>
          autoFocus
          label={t("fields.name")}
          name="name"
          placeholder={t("fields.namePlaceholder")}
        />

        <EntityLogoField
          fallback={(watchedName ?? "").slice(0, 2)}
          name={watchedName}
          onChange={setLogo}
          value={logo}
        />

        <FormTextInput<CompanyEditValues>
          label={t("fields.desc")}
          name="desc"
          placeholder={t("fields.descPlaceholder")}
        />

        <Stack gap="75">
          <Typography mono size="sm" type="note" variant="secondary">
            {t("fields.budget")}
          </Typography>
          <Typography size="xs" type="note" variant="tertiary">
            {t("fields.budgetHint")}
          </Typography>
          <Stack direction="row" gap="150">
            <FormTextInput<CompanyEditValues>
              inputMode="numeric"
              label={t("fields.budgetDailyRuns")}
              name="budgetDailyRuns"
              placeholder="—"
            />
            <FormTextInput<CompanyEditValues>
              inputMode="numeric"
              label={t("fields.budgetWeeklyRuns")}
              name="budgetWeeklyRuns"
              placeholder="—"
            />
            <FormTextInput<CompanyEditValues>
              inputMode="numeric"
              label={t("fields.budgetMonthlyRuns")}
              name="budgetMonthlyRuns"
              placeholder="—"
            />
          </Stack>
          <Stack direction="row" gap="150">
            <FormTextInput<CompanyEditValues>
              inputMode="decimal"
              label={t("fields.budgetDailyCostCapUsd")}
              name="budgetDailyCostCapUsd"
              placeholder="—"
            />
            <FormTextInput<CompanyEditValues>
              inputMode="decimal"
              label={t("fields.budgetWeeklyCostCapUsd")}
              name="budgetWeeklyCostCapUsd"
              placeholder="—"
            />
            <FormTextInput<CompanyEditValues>
              inputMode="decimal"
              label={t("fields.budgetMonthlyCostCapUsd")}
              name="budgetMonthlyCostCapUsd"
              placeholder="—"
            />
          </Stack>
          <Stack direction="row" gap="150">
            <FormTextInput<CompanyEditValues>
              inputMode="numeric"
              label={t("fields.budgetWipLimit")}
              name="budgetWipLimit"
              placeholder="—"
            />
            <FormTextInput<CompanyEditValues>
              inputMode="numeric"
              label={t("fields.budgetTicketMaxAttempts")}
              name="budgetTicketMaxAttempts"
              placeholder="—"
            />
            <FormTextInput<CompanyEditValues>
              inputMode="decimal"
              label={t("fields.budgetTicketCostCapUsd")}
              name="budgetTicketCostCapUsd"
              placeholder="—"
            />
          </Stack>
        </Stack>

        {!isNew && onDelete && (
          <Stack align="start" direction="row">
            <Button
              data-testid="delete-company"
              icon="x"
              intent="danger"
              onClick={onDelete}
              size="sm"
            >
              {t("delete")}
            </Button>
          </Stack>
        )}
      </Stack>
    </Panel>,
  );
}
