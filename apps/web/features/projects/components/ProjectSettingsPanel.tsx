"use client";

import { useTranslations } from "next-intl";
import {
  DetailTable,
  type DetailTableRow,
  Dropdown,
  InlineEditableText,
  Panel,
} from "@zibby/design-system";
import type { Category, Project, ProjectBudget, UpdateProjectInput } from "@zibby/contracts";
import { toastBus } from "../../../components/Toaster/toastBus";
import { withCap } from "../../entity/budgetPatch";
import { useEntityT } from "../../entity/useEntityT";

const HEALTH_INTERVAL_DEFAULT_SEC = 300;

const BUDGET_CAPS = [
  ["dailyRuns", "int", "budgetDailyRuns"],
  ["weeklyRuns", "int", "budgetWeeklyRuns"],
  ["monthlyRuns", "int", "budgetMonthlyRuns"],
  ["maxConcurrent", "int", "budgetMaxConcurrent"],
  ["dailyCostCapUsd", "usd", "budgetDailyCostCapUsd"],
  ["weeklyCostCapUsd", "usd", "budgetWeeklyCostCapUsd"],
  ["monthlyCostCapUsd", "usd", "budgetMonthlyCostCapUsd"],
] as const satisfies readonly (readonly [keyof ProjectBudget, "int" | "usd", string])[];

/** `KEY=value` lines → record: split on the first `=`, blank keys dropped. */
function parseEnv(raw: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const eq = line.indexOf("=");
    const key = (eq === -1 ? line : line.slice(0, eq)).trim();
    if (key) env[key] = eq === -1 ? "" : line.slice(eq + 1).trim();
  }
  return env;
}

export interface ProjectSettingsPanelProps {
  project: Project;
  categories: Category[];
  /** True while a project update is in flight — whole-object cells (budget, health) lock. */
  saving: boolean;
  /** One-key PATCH of the edited field (`budget` / `healthCheck` sent whole). */
  onSave: (body: UpdateProjectInput) => void;
}

/** The project fields with no home in the header, each edited in place (was the edit form). */
export function ProjectSettingsPanel({
  project,
  categories,
  saving,
  onSave,
}: ProjectSettingsPanelProps) {
  const t = useTranslations("projects.fields");
  const th = useTranslations("projects.health");
  const te = useEntityT();
  const none = te("inline.none");
  const health = project.healthCheck;

  function text(
    field: string,
    label: string,
    value: string,
    save: (v: string) => void,
    opts: { mono?: boolean; multiline?: boolean; disabled?: boolean; numeric?: "int" | "usd" } = {},
  ): DetailTableRow {
    return {
      cells: [
        label,
        <InlineEditableText
          ariaLabel={label}
          data-testid={`project-setting-${field}`}
          disabled={opts.disabled}
          inputMode={opts.numeric ? (opts.numeric === "int" ? "numeric" : "decimal") : undefined}
          key={field}
          mono={opts.mono}
          multiline={opts.multiline}
          onSave={save}
          placeholder={none}
          value={value}
        />,
      ],
    };
  }

  function select<T extends string>(
    field: string,
    label: string,
    value: T,
    options: { value: T; label: string }[],
    save: (v: T) => void,
    placeholder?: string,
  ): DetailTableRow {
    return {
      cells: [
        label,
        <Dropdown<T>
          aria-label={label}
          key={field}
          onChange={(v) => v !== value && save(v)}
          options={options}
          placeholder={placeholder}
          size="xs"
          value={value}
          variant="field"
        />,
      ],
    };
  }

  const rows: DetailTableRow[] = [
    // Required by the schema: a cleared remote reverts (InlineEditableText `required` semantics).
    text(
      "gitRemote",
      t("gitRemote"),
      project.gitRemote ?? "",
      (v) => v && onSave({ gitRemote: v }),
      {
        mono: true,
      },
    ),
    text(
      "baseBranch",
      t("baseBranch"),
      project.baseBranch ?? "",
      (v) => onSave({ baseBranch: v || null }),
      {
        mono: true,
      },
    ),
    select(
      "prOpenMode",
      t("prOpenMode"),
      project.prOpenMode ?? "ready",
      [
        { value: "ready", label: t("prOpenModeReady") },
        { value: "draft", label: t("prOpenModeDraft") },
      ],
      (prOpenMode) => onSave({ prOpenMode }),
    ),
    text(
      "ciIgnoredChecks",
      t("ciIgnoredChecks"),
      (project.ciIgnoredChecks ?? []).join("\n"),
      (v) =>
        onSave({
          ciIgnoredChecks: v
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean),
        }),
      { mono: true, multiline: true },
    ),
    text(
      "healthUrl",
      th("urlLabel"),
      health?.url ?? "",
      (v) =>
        onSave({
          healthCheck: v
            ? { url: v, intervalSec: health?.intervalSec ?? HEALTH_INTERVAL_DEFAULT_SEC }
            : null,
        }),
      { mono: true, disabled: saving },
    ),
    text(
      "healthInterval",
      th("intervalLabel"),
      health ? String(health.intervalSec) : "",
      (v) => {
        const n = /^\d+$/.test(v) ? Number.parseInt(v, 10) : Number.NaN;
        if (!health || !(n >= 30 && n <= 3600)) {
          toastBus.emit({ message: th("intervalInvalid") });
          return;
        }
        onSave({ healthCheck: { url: health.url, intervalSec: n } });
      },
      { disabled: saving || !health, numeric: "int" },
    ),
  ];

  if (categories.length > 0) {
    // Only real categories: "none" is just the placeholder (category was never clearable).
    rows.push(
      select(
        "category",
        t("category"),
        project.category ?? "",
        categories.map((c) => ({ value: c.name, label: c.name })),
        (category) => onSave({ category }),
        t("categoryNone"),
      ),
    );
  }

  for (const [key, kind, label] of BUDGET_CAPS) {
    const cap = project.budget?.[key];
    rows.push(
      text(
        key,
        t(label),
        cap === undefined ? "" : String(cap),
        (raw) => {
          const budget = withCap(project.budget, key, raw, kind);
          if (budget) onSave({ budget });
        },
        { disabled: saving, numeric: kind },
      ),
    );
  }

  rows.push(
    text(
      "env",
      te("project.env"),
      Object.entries(project.env ?? {})
        .map(([k, v]) => `${k}=${v}`)
        .join("\n"),
      (v) => onSave({ env: parseEnv(v) }),
      { mono: true, multiline: true },
    ),
  );

  return (
    <Panel header={te("project.settings")} padding="200">
      <DetailTable rows={rows} variant="kv" />
    </Panel>
  );
}
