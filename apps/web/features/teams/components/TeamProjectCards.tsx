"use client";

import Link from "next/link";
import type { Route } from "next";
import {
  Chip,
  Grid,
  IconTile,
  MenuButton,
  Panel,
  Row,
  Stack,
  Typography,
} from "@zibby/design-system";
import type { Integration, Project } from "@zibby/contracts";
import { linkMenuItems } from "../../entity/linkMenuItems";
import type { EntityT } from "../../entity/useEntityT";
import { projectMarks } from "../../integrations/connectionsModel";
import { sourceIcon } from "../../integrations/kindIcon";
import { ProjectCiStatusChip } from "../../projects/components/ProjectCiStatusChip";

export enum TeamProjectCardsTestId {
  Root = "team-project-cards",
  Card = "team-project-card",
}

export interface TeamProjectCardsProps {
  title: string;
  projects: Project[];
  integrations: Integration[];
  t: EntityT;
  onOpen: (projectId: string) => void;
  /** Projects not in this team yet — the "+" menu. */
  candidates: Project[];
  /** Team names by id: a candidate shows its current team (one click moves it). */
  teamNames: Record<string, string>;
  onLink: (projectId: string) => void;
}

/** Member projects as entity cards: name, repo, the company's account marks and CI. */
export function TeamProjectCards({
  title,
  projects,
  integrations,
  t,
  onOpen,
  candidates,
  teamNames,
  onLink,
}: TeamProjectCardsProps) {
  return (
    <Panel
      headerRule
      data-testid={TeamProjectCardsTestId.Root}
      header={
        <Row gap="100">
          <Typography type="h3">{title}</Typography>
          <Chip>{projects.length}</Chip>
        </Row>
      }
      headerEnd={
        <MenuButton
          ariaLabel={t("company.projects.addExisting")}
          icon="plus"
          items={linkMenuItems(
            candidates,
            (p) => (p.teamId ? teamNames[p.teamId] : undefined),
            onLink,
            t,
          )}
        />
      }
      padding="200"
    >
      {projects.length === 0 ? (
        <Typography size="sm" type="note" variant="tertiary">
          {t("company.projects.empty")}
        </Typography>
      ) : (
        <Grid cols={1} gap="150" lg={3} md={2}>
          {projects.map((p) => (
            <Link
              data-testid={TeamProjectCardsTestId.Card}
              href={`/projects/${p.id}` as Route}
              key={p.id}
              onClick={(e) => {
                e.preventDefault();
                onOpen(p.id);
              }}
            >
              <Panel padding="150">
                <Stack gap="100">
                  <Typography type="label">{p.name}</Typography>
                  <Typography mono size="xs" type="note" variant="tertiary">
                    {p.gitRemote
                      ?.replace(/^(https?:\/\/|git@)/, "")
                      .replace(/:(?!\d)/, "/")
                      .replace(/\.git$/, "") ?? "—"}
                  </Typography>
                  <Row gap="100" justify="between">
                    <Row gap="50">
                      {projectMarks(p.companyId, integrations).map((kind) => {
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
                    <ProjectCiStatusChip projectId={p.id} />
                  </Row>
                </Stack>
              </Panel>
            </Link>
          ))}
        </Grid>
      )}
    </Panel>
  );
}
