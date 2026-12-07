"use client";

import { useTranslations } from "next-intl";
import {
  DetailTable,
  type DetailTableRow,
  Dropdown,
  InlineEditableText,
  Panel,
} from "@zibby/design-system";
import type { Team, UpdateTeamInput } from "@zibby/contracts";
import { useCompaniesQuery } from "../../companies";
import { useCompanyIntegrationsQuery } from "../../integrations/queries";
import { useEntityT } from "../../entity/useEntityT";

/** "No company" option value — a real id can never be empty. */
const NO_COMPANY = "";

export interface TeamSettingsPanelProps {
  team: Team;
  /** One-key PATCH of the edited field. */
  onSave: (body: UpdateTeamInput) => void | Promise<unknown>;
}

/** The team fields with no home in the header, each edited in place: company, code owner, board. */
export function TeamSettingsPanel({ team, onSave }: TeamSettingsPanelProps) {
  const t = useTranslations("teams.fields");
  const te = useEntityT();
  const { data: companies = [] } = useCompaniesQuery();
  const { data: companyIntegrations = [] } = useCompanyIntegrationsQuery(team.companyId ?? "");
  const hasJira = companyIntegrations.some((i) => i.kind === "jira");
  const companyId = team.companyId ?? NO_COMPANY;

  const rows: DetailTableRow[] = [
    {
      cells: [
        t("company"),
        <Dropdown
          aria-label={t("company")}
          key="company"
          // A failed save already toasts via the MutationCache; just don't leave it unhandled.
          onChange={(v) =>
            v !== companyId &&
            void Promise.resolve(onSave({ companyId: v || null })).catch(() => undefined)
          }
          options={[
            { value: NO_COMPANY, label: t("companyNone") },
            ...companies.map((c) => ({ value: c.id, label: c.name })),
          ]}
          size="xs"
          value={companyId}
          variant="field"
        />,
      ],
    },
    {
      cells: [
        t("slug"),
        <InlineEditableText
          mono
          ariaLabel={t("slug")}
          data-testid="team-slug"
          key="slug"
          onSave={(v) => onSave({ slug: v || null })}
          placeholder={t("slugPlaceholder")}
          value={team.slug ?? ""}
        />,
      ],
    },
  ];
  if (hasJira) {
    rows.push({
      cells: [
        t("board"),
        <InlineEditableText
          mono
          ariaLabel={t("board")}
          data-testid="team-board"
          key="board"
          onSave={(v) => onSave({ board: v || null })}
          placeholder={te("inline.none")}
          value={team.board ?? ""}
        />,
      ],
    });
  }

  return (
    <Panel header={te("team.settings")} padding="200">
      <DetailTable rows={rows} variant="kv" />
    </Panel>
  );
}
