"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  Button,
  DetailTable,
  Panel,
  Row,
  SelectField,
  Stack,
  StatusDot,
  Typography,
} from "@zibby/design-system";
import type { Category, PrOpenMode, Project } from "@zibby/contracts";
import { Controller, FormTextArea, FormTextInput, useFormControls } from "@zibby/forms";
import { EntityLogoField } from "../../../components/EntityLogoField/EntityLogoField";
import { KeyValueEditor, type KeyValueRow } from "./KeyValueEditor";

/** The `SelectField` security value for "no category" — a category name can never be empty. */
const NO_CATEGORY = "";

/** The core project record fields this panel edits (name/category/desc/logo/budget/env). */
export interface ProjectBasicsBody {
  name: string;
  desc?: string;
  category?: string;
  /** Git remote URL — where ZIBBY clones this project from on another machine (Phase 76/77). */
  gitRemote?: string;
  /** Changed logo only: a data URI to set, `null` to clear; absent = leave as is. */
  logo?: string | null;
  budget?: {
    dailyRuns?: number;
    weeklyRuns?: number;
    monthlyRuns?: number;
    /** Per-project run-slot cap (live again — docs/plans/remove-employees.md). */
    maxConcurrent?: number;
    /** Phase 12: dollar caps, same windows as the run-count caps above. */
    dailyCostCapUsd?: number;
    weeklyCostCapUsd?: number;
    monthlyCostCapUsd?: number;
  };
  env?: Record<string, string>;
  /** NS2 F0b — draft-PR mode; omitted when `"ready"` (today's default behavior). */
  prOpenMode?: PrOpenMode;
  /** Integration branch; `null` clears a stored one (back to the remote default), absent leaves unchanged. */
  baseBranch?: string | null;
  /** Check-run names the PR inbox ignores for CI state; `[]` clears, absent leaves unchanged. */
  ciIgnoredChecks?: string[];
  /**
   * TODO 11 — health monitoring. A `{ url, intervalSec }` sets it; `null` clears an
   * existing one (`UpdateProjectSchema` accepts null); absent when none was ever set.
   */
  healthCheck?: { url: string; intervalSec: number } | null;
}

export const HEALTH_INTERVAL_DEFAULT_SEC = 300;
export const HEALTH_INTERVAL_MIN_SEC = 30;
export const HEALTH_INTERVAL_MAX_SEC = 3600;

/** Parse the interval field: blank → default; an integer in range → itself; else `null` (invalid). */
function toHealthInterval(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return HEALTH_INTERVAL_DEFAULT_SEC;
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number.parseInt(trimmed, 10);
  return n >= HEALTH_INTERVAL_MIN_SEC && n <= HEALTH_INTERVAL_MAX_SEC ? n : null;
}

export interface ProjectBasicsPanelProps {
  /** The project being edited; undefined when creating a new one. */
  project?: Project;
  isNew: boolean;
  categories: Category[];
  saving?: boolean;
  /** Persist the core fields (create when `isNew`, otherwise update). */
  onSave: (body: ProjectBasicsBody) => void;
  /** Remove the project (existing projects only); the parent confirms first. */
  onDelete?: () => void;
}

/** Build an ordered env row list from the entity's record (kept stable for inputs). */
function toRows(record: Record<string, string> | undefined): KeyValueRow[] {
  return Object.entries(record ?? {}).map(([key, value]) => ({ key, value }));
}

/** Collapse env rows back to a record, dropping blank keys (last wins on collision). */
function fromRows(rows: KeyValueRow[]): Record<string, string> | undefined {
  const entries = rows
    .map((r): [string, string] => [r.key.trim(), r.value])
    .filter(([key]) => key.length > 0);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

type ProjectEditValues = {
  name: string;
  desc: string;
  category: string;
  gitRemote: string;
  /** NS2 F0b — draft-PR mode; `"ready"` (default) or `"draft"`. */
  prOpenMode: PrOpenMode;
  /** Integration branch; empty = the remote's default branch. */
  baseBranch: string;
  /** One ignored CI check per line. */
  ciIgnoredChecks: string;
  healthUrl: string;
  healthIntervalSec: string;
  budgetDailyRuns: string;
  budgetWeeklyRuns: string;
  budgetMonthlyRuns: string;
  budgetMaxConcurrent: string;
  budgetDailyCostCapUsd: string;
  budgetWeeklyCostCapUsd: string;
  budgetMonthlyCostCapUsd: string;
};

/** The `/projects/new` wizard steps, in order; the last one reviews and creates. */
const WIZARD_STEPS = ["basics", "repository", "limits", "review"] as const;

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

/**
 * The core-record editor for a project (name, category, description, budget
 * and env vars). Lives on the project detail page — there is
 * no project dialog; the same panel creates a new project (`isNew`, as a four-step wizard over
 * the same fields: basics → repository → limits and environment → review) and edits an
 * existing one (one form). Mount with `key={project?.id ?? "new"}` so switching projects
 * resets the captured form defaults.
 */
export function ProjectBasicsPanel({
  project,
  isNew,
  categories,
  saving,
  onSave,
  onDelete,
}: ProjectBasicsPanelProps) {
  const t = useTranslations("projects");
  const tHealth = useTranslations("projects.health");
  const [envRows, setEnvRows] = useState<KeyValueRow[]>(toRows(project?.env));
  const [logo, setLogo] = useState<string | undefined>(project?.logo);
  // `/projects/new` is a stepped wizard over the same fields; edit mode stays one form.
  const [step, setStep] = useState(0);
  const { renderForm, submit, form } = useFormControls<ProjectEditValues>({
    defaultValues: {
      name: project?.name ?? "",
      desc: project?.desc ?? "",
      category: project?.category ?? categories[0]?.name ?? "",
      gitRemote: project?.gitRemote ?? "",
      prOpenMode: project?.prOpenMode ?? "ready",
      baseBranch: project?.baseBranch ?? "",
      ciIgnoredChecks: (project?.ciIgnoredChecks ?? []).join("\n"),
      healthUrl: project?.healthCheck?.url ?? "",
      healthIntervalSec: String(project?.healthCheck?.intervalSec ?? HEALTH_INTERVAL_DEFAULT_SEC),
      budgetDailyRuns: project?.budget?.dailyRuns != null ? String(project.budget.dailyRuns) : "",
      budgetWeeklyRuns:
        project?.budget?.weeklyRuns != null ? String(project.budget.weeklyRuns) : "",
      budgetMonthlyRuns:
        project?.budget?.monthlyRuns != null ? String(project.budget.monthlyRuns) : "",
      budgetMaxConcurrent:
        project?.budget?.maxConcurrent != null ? String(project.budget.maxConcurrent) : "",
      budgetDailyCostCapUsd:
        project?.budget?.dailyCostCapUsd != null ? String(project.budget.dailyCostCapUsd) : "",
      budgetWeeklyCostCapUsd:
        project?.budget?.weeklyCostCapUsd != null ? String(project.budget.weeklyCostCapUsd) : "",
      budgetMonthlyCostCapUsd:
        project?.budget?.monthlyCostCapUsd != null ? String(project.budget.monthlyCostCapUsd) : "",
    },
    onSubmit: (values) => {
      const healthUrl = values.healthUrl.trim();
      const intervalSec = toHealthInterval(values.healthIntervalSec);
      if (healthUrl && intervalSec == null) {
        form.setError("healthIntervalSec", { message: tHealth("intervalInvalid") });
        // The interval field lives on the repository step — go back so the error shows.
        if (isNew) setStep(WIZARD_STEPS.indexOf("repository"));
        return;
      }
      // Wizard: Next / Enter only advance until the review step; the name gates the first step.
      if (isNew && step < WIZARD_STEPS.length - 1) {
        if (values.name.trim()) setStep(step + 1);
        return;
      }
      const dailyRuns = toPositiveInt(values.budgetDailyRuns);
      const weeklyRuns = toPositiveInt(values.budgetWeeklyRuns);
      const monthlyRuns = toPositiveInt(values.budgetMonthlyRuns);
      const maxConcurrent = toPositiveInt(values.budgetMaxConcurrent);
      const dailyCostCapUsd = toPositiveFloat(values.budgetDailyCostCapUsd);
      const weeklyCostCapUsd = toPositiveFloat(values.budgetWeeklyCostCapUsd);
      const monthlyCostCapUsd = toPositiveFloat(values.budgetMonthlyCostCapUsd);
      const budget =
        dailyRuns != null ||
        weeklyRuns != null ||
        monthlyRuns != null ||
        maxConcurrent != null ||
        dailyCostCapUsd != null ||
        weeklyCostCapUsd != null ||
        monthlyCostCapUsd != null
          ? {
              ...(dailyRuns != null ? { dailyRuns } : {}),
              ...(weeklyRuns != null ? { weeklyRuns } : {}),
              ...(monthlyRuns != null ? { monthlyRuns } : {}),
              ...(maxConcurrent != null ? { maxConcurrent } : {}),
              ...(dailyCostCapUsd != null ? { dailyCostCapUsd } : {}),
              ...(weeklyCostCapUsd != null ? { weeklyCostCapUsd } : {}),
              ...(monthlyCostCapUsd != null ? { monthlyCostCapUsd } : {}),
            }
          : undefined;
      const healthCheck = healthUrl
        ? { url: healthUrl, intervalSec: intervalSec ?? HEALTH_INTERVAL_DEFAULT_SEC }
        : project?.healthCheck
          ? null
          : undefined;
      const ciIgnoredChecks = values.ciIgnoredChecks
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      onSave({
        name: values.name.trim(),
        desc: values.desc.trim() || undefined,
        category: values.category || undefined,
        gitRemote: values.gitRemote.trim() || undefined,
        ...(logo !== project?.logo ? { logo: logo ?? null } : {}),
        budget,
        env: fromRows(envRows),
        prOpenMode: values.prOpenMode === "draft" ? "draft" : undefined,
        // `null` only when clearing a stored branch — absent keys are dropped on the wire
        baseBranch: values.baseBranch.trim() || (project?.baseBranch ? null : undefined),
        // `[]` only when clearing a stored list — absent keys are dropped on the wire
        ciIgnoredChecks:
          ciIgnoredChecks.length > 0
            ? ciIgnoredChecks
            : project?.ciIgnoredChecks?.length
              ? []
              : undefined,
        ...(healthCheck !== undefined ? { healthCheck } : {}),
      });
    },
  });

  const watchedName = form.watch("name");
  const canSave = (watchedName ?? "").trim().length > 0;

  const nameField = (
    <>
      <FormTextInput<ProjectEditValues>
        autoFocus
        label={t("fields.name")}
        name="name"
        placeholder={t("fields.namePlaceholder")}
      />
    </>
  );
  const repoFields = (
    <>
      <FormTextInput<ProjectEditValues>
        hint={t("fields.gitRemoteHint")}
        label={t("fields.gitRemote")}
        name="gitRemote"
        placeholder="git@github.com:org/repo.git"
      />

      <Controller<ProjectEditValues, "prOpenMode">
        control={form.control}
        name="prOpenMode"
        render={({ field }) => (
          <SelectField
            hint={t("fields.prOpenModeHint")}
            label={t("fields.prOpenMode")}
            onValueChange={(v) => field.onChange(v === "draft" ? "draft" : "ready")}
            options={[
              { value: "ready", label: t("fields.prOpenModeReady") },
              { value: "draft", label: t("fields.prOpenModeDraft") },
            ]}
            value={field.value}
          />
        )}
      />

      <FormTextInput<ProjectEditValues>
        hint={t("fields.baseBranchHint")}
        label={t("fields.baseBranch")}
        name="baseBranch"
        placeholder="develop"
      />

      <FormTextArea<ProjectEditValues>
        hint={t("fields.ciIgnoredChecksHint")}
        label={t("fields.ciIgnoredChecks")}
        name="ciIgnoredChecks"
        rows={3}
      />

      <Stack direction="row" gap="150">
        <FormTextInput<ProjectEditValues>
          hint={tHealth("urlHint")}
          label={tHealth("urlLabel")}
          name="healthUrl"
          placeholder="https://example.com/health"
        />
        <FormTextInput<ProjectEditValues>
          hint={tHealth("intervalHint")}
          inputMode="numeric"
          label={tHealth("intervalLabel")}
          name="healthIntervalSec"
          placeholder="300"
        />
      </Stack>
    </>
  );
  const categoryField = (
    <>
      {categories.length > 0 && (
        <Controller<ProjectEditValues, "category">
          control={form.control}
          name="category"
          render={({ field }) => (
            <SelectField
              label={t("fields.category")}
              onValueChange={(v) => field.onChange(v || undefined)}
              options={[
                { value: NO_CATEGORY, label: t("fields.categoryNone") },
                ...categories.map((c) => ({ value: c.name, label: c.name })),
              ]}
              value={field.value ?? NO_CATEGORY}
            />
          )}
        />
      )}
    </>
  );
  const descField = (
    <>
      <FormTextInput<ProjectEditValues>
        label={t("fields.desc")}
        name="desc"
        placeholder={t("fields.descPlaceholder")}
      />
    </>
  );
  const logoField = (
    <>
      <Stack gap="75">
        <Typography mono size="sm" type="note" variant="secondary">
          {t("fields.logo")}
        </Typography>
        <EntityLogoField
          fallback={(watchedName ?? "").slice(0, 2)}
          name={watchedName}
          onChange={setLogo}
          value={logo}
        />
      </Stack>
    </>
  );
  const budgetFields = (
    <>
      <Stack gap="75">
        <Typography mono size="sm" type="note" variant="secondary">
          {t("fields.budget")}
        </Typography>
        <Typography size="xs" type="note" variant="tertiary">
          {t("fields.budgetHint")}
        </Typography>
        <Stack direction="row" gap="150">
          <FormTextInput<ProjectEditValues>
            inputMode="numeric"
            label={t("fields.budgetDailyRuns")}
            name="budgetDailyRuns"
            placeholder="—"
          />
          <FormTextInput<ProjectEditValues>
            inputMode="numeric"
            label={t("fields.budgetWeeklyRuns")}
            name="budgetWeeklyRuns"
            placeholder="—"
          />
          <FormTextInput<ProjectEditValues>
            inputMode="numeric"
            label={t("fields.budgetMonthlyRuns")}
            name="budgetMonthlyRuns"
            placeholder="—"
          />
        </Stack>
        <Stack direction="row" gap="150">
          <FormTextInput<ProjectEditValues>
            hint={t("fields.budgetMaxConcurrentHint")}
            inputMode="numeric"
            label={t("fields.budgetMaxConcurrent")}
            name="budgetMaxConcurrent"
            placeholder="—"
          />
        </Stack>
        <Stack direction="row" gap="150">
          <FormTextInput<ProjectEditValues>
            inputMode="decimal"
            label={t("fields.budgetDailyCostCapUsd")}
            name="budgetDailyCostCapUsd"
            placeholder="—"
          />
          <FormTextInput<ProjectEditValues>
            inputMode="decimal"
            label={t("fields.budgetWeeklyCostCapUsd")}
            name="budgetWeeklyCostCapUsd"
            placeholder="—"
          />
          <FormTextInput<ProjectEditValues>
            inputMode="decimal"
            label={t("fields.budgetMonthlyCostCapUsd")}
            name="budgetMonthlyCostCapUsd"
            placeholder="—"
          />
        </Stack>
      </Stack>
    </>
  );
  const envFields = (
    <>
      <Stack gap="75">
        <Typography mono size="sm" type="note" variant="secondary">
          {t("fields.env")}
        </Typography>
        <Typography size="xs" type="note" variant="tertiary">
          {t("fields.envHint")}
        </Typography>
        <KeyValueEditor
          addLabel={t("fields.envAdd")}
          keyLabel={t("fields.envKey")}
          keyPlaceholder="NODE_ENV"
          onChange={setEnvRows}
          removeLabel={t("fields.envRemove")}
          rows={envRows}
          testIdPrefix="project-env"
          valueLabel={t("fields.envValue")}
          valuePlaceholder="production"
        />
      </Stack>
    </>
  );

  if (isNew) {
    const v = form.watch();
    const last = WIZARD_STEPS.length - 1;
    const budget = [
      [t("fields.budgetDailyRuns"), v.budgetDailyRuns],
      [t("fields.budgetWeeklyRuns"), v.budgetWeeklyRuns],
      [t("fields.budgetMonthlyRuns"), v.budgetMonthlyRuns],
      [t("fields.budgetMaxConcurrent"), v.budgetMaxConcurrent],
      [t("fields.budgetDailyCostCapUsd"), v.budgetDailyCostCapUsd],
      [t("fields.budgetWeeklyCostCapUsd"), v.budgetWeeklyCostCapUsd],
      [t("fields.budgetMonthlyCostCapUsd"), v.budgetMonthlyCostCapUsd],
    ]
      .filter(([, value]) => value?.trim())
      .map(([label, value]) => `${label}: ${value}`);
    // Review: what will be created. Env values are never echoed — keys only.
    const review: [string, string | undefined][] = [
      [t("fields.name"), v.name],
      [t("fields.category"), v.category],
      [t("fields.desc"), v.desc],
      [t("fields.gitRemote"), v.gitRemote],
      [
        t("fields.prOpenMode"),
        v.prOpenMode === "draft" ? t("fields.prOpenModeDraft") : t("fields.prOpenModeReady"),
      ],
      [t("fields.baseBranch"), v.baseBranch],
      [tHealth("urlLabel"), v.healthUrl],
      [t("fields.budget"), budget.join(" · ")],
      [
        t("fields.env"),
        envRows
          .map((r) => r.key.trim())
          .filter(Boolean)
          .join(", "),
      ],
    ];
    const stepBody = [
      <>
        {nameField}
        {categoryField}
        {descField}
        {logoField}
      </>,
      repoFields,
      <>
        {budgetFields}
        {envFields}
      </>,
      <DetailTable
        key="review"
        rows={review.map(([label, value]) => ({ cells: [label, value?.trim() || "—"] }))}
      />,
    ][step];
    return renderForm(
      <Panel data-testid="new-project-wizard" header={t("profile.basics.title")} padding="200">
        <Stack gap="200">
          <Typography size="sm" type="note" variant="tertiary">
            {t("profile.basics.newHint")}
          </Typography>
          <Row wrap align="center" data-testid="new-project-steps" gap="150">
            {WIZARD_STEPS.map((key, i) => (
              <Row align="center" data-current={i === step || undefined} gap="75" key={key}>
                <StatusDot size="100" tone={i < step ? "done" : i === step ? "blocked" : "idle"} />
                <Typography size="sm" type="note" variant={i === step ? "primary" : "tertiary"}>
                  {i + 1} · {t(`wizard.steps.${key}`)}
                </Typography>
              </Row>
            ))}
          </Row>
          {stepBody}
          <Row gap="100" justify="end">
            {step > 0 && (
              <Button
                data-testid="new-project-back"
                intent="ghost"
                onClick={() => setStep(step - 1)}
                size="sm"
              >
                {t("wizard.back")}
              </Button>
            )}
            {step < last ? (
              <Button
                data-testid="new-project-next"
                disabled={!canSave}
                intent="primary"
                onClick={() => void submit()}
                size="sm"
              >
                {t("wizard.next")}
              </Button>
            ) : (
              <Button
                data-testid="save-basics"
                disabled={!canSave || saving}
                icon="plus"
                intent="primary"
                onClick={() => void submit()}
                size="sm"
              >
                {t("create")}
              </Button>
            )}
          </Row>
        </Stack>
      </Panel>,
    );
  }

  return renderForm(
    <Panel
      header={t("profile.basics.title")}
      headerEnd={
        <Button
          data-testid="save-basics"
          disabled={!canSave || saving}
          icon="check"
          intent="primary"
          onClick={() => void submit()}
          size="sm"
        >
          {t("save")}
        </Button>
      }
      padding="200"
    >
      <Stack gap="200">
        {nameField}
        {repoFields}
        {categoryField}
        {descField}
        {logoField}
        {budgetFields}
        {envFields}

        {onDelete && (
          <Stack align="start" direction="row">
            <Button icon="x" intent="danger" onClick={onDelete} size="sm">
              {t("delete")}
            </Button>
          </Stack>
        )}
      </Stack>
    </Panel>,
  );
}
