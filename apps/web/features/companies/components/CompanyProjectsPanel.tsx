"use client";

import {
  Chip,
  DataTable,
  type DataTableColumn,
  IconTile,
  MenuButton,
  Panel,
  Row,
  Typography,
} from "@zibby/design-system";
import type { Integration, Project } from "@zibby/contracts";
import { linkMenuItems } from "../../entity/linkMenuItems";
import { type EntityT } from "../../entity/useEntityT";
import { projectMarks } from "../../integrations/connectionsModel";
import { sourceIcon } from "../../integrations/kindIcon";

export enum CompanyProjectsPanelTestId {
  Root = "company-projects-panel",
}

interface Row_ {
  id: string;
  name: string;
  team?: string;
  repo?: string;
  marks: ReturnType<typeof projectMarks>;
  runs30d: number;
}

export interface CompanyProjectsPanelProps {
  companyId: string;
  projects: Project[];
  teamNames: Record<string, string>;
  integrations: Integration[];
  /** Runs started in the last 30 days, by project id. */
  runs30d: Record<string, number>;
  t: EntityT;
  onOpen: (projectId: string) => void;
  /** Projects not linked to this company yet — the "+" menu. */
  candidates: Project[];
  /** Company names by id: a candidate shows its current owner (one click moves it). */
  companyNames: Record<string, string>;
  onLink: (projectId: string) => void;
}

/** The "Projects" table of the company page: team, repo, the company's account marks, 30-day runs. */
export function CompanyProjectsPanel({
  companyId,
  projects,
  teamNames,
  integrations,
  runs30d,
  t,
  onOpen,
  candidates,
  companyNames,
  onLink,
}: CompanyProjectsPanelProps) {
  const rows: Row_[] = projects.map((p) => ({
    id: p.id,
    name: p.name,
    team: p.teamId ? teamNames[p.teamId] : undefined,
    repo: p.gitRemote
      ?.replace(/^(https?:\/\/|git@|ssh:\/\/git@)/, "")
      .replace(/:(?!\d)/, "/")
      .replace(/\.git$/, ""),
    marks: projectMarks(companyId, integrations),
    runs30d: runs30d[p.id] ?? 0,
  }));
  const columns: DataTableColumn<Row_>[] = [
    { key: "name", label: t("company.projects.project"), width: "lg", render: (r) => r.name },
    { key: "team", label: t("company.projects.team"), width: "md", render: (r) => r.team ?? "—" },
    {
      key: "repo",
      label: t("company.projects.repo"),
      width: "flex",
      render: (r) => (
        <Typography mono size="xs" type="note" variant="secondary">
          {r.repo ?? "—"}
        </Typography>
      ),
    },
    {
      key: "marks",
      label: t("company.projects.marks"),
      width: "xl",
      render: (r) => (
        <Row gap="50">
          {r.marks.map((kind) => {
            const icon = sourceIcon(kind);
            return (
              <IconTile
                alt={kind}
                filled={false}
                glyph={icon.glyph}
                key={kind}
                size="xs"
                src={icon.src}
              />
            );
          })}
        </Row>
      ),
    },
    {
      key: "runs",
      label: t("company.projects.runs"),
      width: "sm",
      render: (r) => String(r.runs30d),
    },
  ];
  return (
    <Panel
      headerRule
      data-testid={CompanyProjectsPanelTestId.Root}
      header={
        <Row gap="100">
          <Typography type="h3">{t("company.projects.title")}</Typography>
          <Chip>{rows.length}</Chip>
        </Row>
      }
      headerEnd={
        <MenuButton
          ariaLabel={t("company.projects.addExisting")}
          icon="plus"
          items={linkMenuItems(
            candidates,
            (p) => (p.companyId ? companyNames[p.companyId] : undefined),
            onLink,
            t,
          )}
        />
      }
      padding="0"
    >
      <DataTable
        columns={columns}
        empty={
          <Typography size="sm" type="note" variant="tertiary">
            {t("company.projects.empty")}
          </Typography>
        }
        getRowKey={(r) => r.id}
        onRowClick={(r) => onOpen(r.id)}
        rows={rows}
      />
    </Panel>
  );
}
