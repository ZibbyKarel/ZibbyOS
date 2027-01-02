"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { Route } from "next";
import type { KnowledgeBaseSource, UpdateTeamInput } from "@zibby/contracts";
import {
  Chip,
  ConfirmDeleteButton,
  Container,
  EntityHeader,
  IconTile,
  InlineEditableText,
  Panel,
  Row,
  Stack,
  type SubNavLinkComponent,
  Typography,
} from "@zibby/design-system";
import { PageBreadcrumb } from "../../../components/layout/PageBreadcrumb";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { slug } from "../../../utils/slug";
import { useCompaniesQuery } from "../../companies";
import { EntityPickerSheet } from "../../entity/components/EntityPickerSheet";
import { useEntityT } from "../../entity/useEntityT";
import { useIntegrationsQuery } from "../../integrations";
import { EntityConnections } from "../../integrations/components/EntityConnections";
import { buildConnections } from "../../integrations/connectionsModel";
import { accountHref } from "../../integrations/accountHref";
import { useTeamKbNotesQuery } from "../../knowledge/queries";
import { useProjectsQuery } from "../../projects";
import { useUpdateProjectMutation } from "../../projects/mutations";
import { EditableEntityLogo } from "../../../components/EntityLogoField/EditableEntityLogo";
import { TeamKbFeed } from "../components/TeamKbFeed";
import { TeamProjectCards } from "../components/TeamProjectCards";
import { type TeamBasicsBody, TeamBasicsPanel } from "../components/TeamBasicsPanel";
import { TeamKnowledgeBasePanel } from "../components/TeamKnowledgeBasePanel";
import { TeamSettingsPanel } from "../components/TeamSettingsPanel";
import { useCreateTeamMutation, useDeleteTeamMutation, useUpdateTeamMutation } from "../mutations";
import { useTeamKbDigestQuery, useTeamQuery, useTeamsQuery } from "../queries";

export interface TeamDetailScreenProps {
  /** The team to edit; omitted when creating a new one (the `/teams/new` route). */
  teamId?: string;
}

/**
 * `/teams/[id]` (ZB-06) — moved from `/teams/[id]` and re-skinned:
 * `MetricStrip` (projects), the linked-projects `DataTable`, and
 * `ConfirmDeleteButton` for delete. A team has no contacts/budget of its own
 * (`TeamSchema` carries neither — those stay company-only, D-003), so this
 * mirrors `CompanyDetailScreen` minus those two panels.
 */
export function TeamDetailScreen({ teamId }: TeamDetailScreenProps) {
  const t = useTranslations("teams");
  const te = useEntityT();
  const router = useRouter();

  const isNew = !teamId;
  const id = teamId ?? "";

  const teamQ = useTeamQuery(id, { enabled: !isNew });
  const projectsQ = useProjectsQuery();
  const createTeam = useCreateTeamMutation();
  const updateTeam = useUpdateTeamMutation();
  const deleteTeam = useDeleteTeamMutation();
  const updateProject = useUpdateProjectMutation();
  const teamsQ = useTeamsQuery();

  const [now] = useState(() => Date.now());
  const [pickingProject, setPickingProject] = useState(false);
  const integrationsQ = useIntegrationsQuery();
  const { data: companies = [] } = useCompaniesQuery();
  const digestQ = useTeamKbDigestQuery(isNew ? undefined : id);
  const notesQ = useTeamKbNotesQuery(isNew ? null : id);
  const isSaving = updateTeam.isPending;

  if (!isNew && teamQ.isError) return <QueryError onRetry={() => void teamQ.refetch()} />;
  if (!isNew && teamQ.isPending) return <QueryLoading />;

  const team = isNew ? undefined : teamQ.data;

  // Create only: the basics form renders solely on `/new`; existing records edit in place.
  function saveBasics(body: TeamBasicsBody) {
    const newId = slug(body.name) || `team-${Date.now()}`;
    createTeam.mutate(
      {
        body: {
          ...body,
          logo: body.logo ?? undefined,
          companyId: body.companyId ?? undefined,
          slug: body.slug ?? undefined,
          board: body.board ?? undefined,
          id: newId,
        },
      },
      { onSuccess: () => router.replace(`/teams/${newId}` as Route) },
    );
  }

  /** In-place edits: the Promise lets `InlineEditableText` keep the draft when the PATCH fails. */
  function update(body: UpdateTeamInput) {
    return updateTeam.mutateAsync({ params: { id }, body });
  }

  function saveKnowledgeBase(knowledgeBase: KnowledgeBaseSource | null) {
    updateTeam.mutate({ params: { id }, body: { knowledgeBase } });
  }

  const memberProjects = (projectsQ.data ?? []).filter((p) => p.teamId === id);
  const company = companies.find((c) => c.id === team?.companyId);
  const companyAccounts = (integrationsQ.data ?? []).filter(
    (i) => team?.companyId && i.companyId === team.companyId,
  );
  const model = buildConnections(companyAccounts, "inherited", now);
  const kb = team?.knowledgeBase;
  const noteCount = notesQ.data?.length;
  const feed = [...(digestQ.data?.decisions ?? []), ...(digestQ.data?.questions ?? [])]
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))
    .slice(0, 5);

  return (
    <Container padding={["300", "350"]}>
      <Stack gap="250">
        <PageBreadcrumb
          items={[
            { label: t("title"), href: "/teams" },
            { label: isNew ? t("newTeam") : (team?.name ?? "") },
          ]}
          linkComponent={Link as SubNavLinkComponent}
        />

        {isNew && <Typography type="h1">{t("newTeam")}</Typography>}

        {!isNew && team && (
          <EntityHeader
            actions={
              <Row gap="100">
                <ConfirmDeleteButton
                  confirmLabel={t("deleteTitle")}
                  label={t("delete")}
                  onConfirm={() =>
                    deleteTeam.mutate(
                      { params: { id } },
                      { onSuccess: () => router.push("/teams" as Route) },
                    )
                  }
                />
              </Row>
            }
            aside={
              kb ? (
                <Panel padding="150">
                  <Stack gap="50">
                    <Row gap="100">
                      <Typography type="label">{te("team.vault.title")}</Typography>
                      {/* "indexed" = the KB graph actually loaded, never a static badge. */}
                      {noteCount !== undefined && <Chip tone="ok">{te("team.vault.indexed")}</Chip>}
                    </Row>
                    <Typography mono size="xs" type="note" variant="secondary">
                      {kb.path}
                    </Typography>
                    <Row gap="150">
                      {noteCount !== undefined && (
                        <Typography mono size="xs" type="note">
                          {te("team.vault.notes", { count: noteCount })}
                        </Typography>
                      )}
                      {kb.gitRemote && (
                        <Typography mono size="xs" type="note" variant="tertiary">
                          {kb.gitRemote}
                        </Typography>
                      )}
                    </Row>
                  </Stack>
                </Panel>
              ) : undefined
            }
            eyebrow={
              <>
                <Chip>{te("team.kind")}</Chip>
                {company && (
                  <Typography size="xs" type="note">
                    {company.name}
                  </Typography>
                )}
                {team.slug && (
                  <Typography mono size="xs" type="note" variant="tertiary">
                    {te("team.codeOwner", { slug: team.slug })}
                  </Typography>
                )}
              </>
            }
            lede={
              <InlineEditableText
                multiline
                ariaLabel={t("fields.desc")}
                data-testid="team-desc"
                onSave={(desc) => update({ desc })}
                placeholder={te("inline.descPlaceholder")}
                value={team.desc ?? ""}
              />
            }
            mark={
              <EditableEntityLogo
                onChange={(logo) => updateTeam.mutate({ params: { id }, body: { logo } })}
                radius="full"
                src={team.logo}
              >
                <IconTile glyph="users" shape="circle" size="lg" src={team.logo} />
              </EditableEntityLogo>
            }
            summary={
              <Typography size="sm" type="note" variant="secondary">
                {te("connections.summary", { connected: model.connected })}
                {model.down.length > 0 && (
                  <>
                    {" · "}
                    <Typography as="span" size="sm" tone="bad" type="note">
                      {te("project.down", { count: model.down.length })}
                    </Typography>
                  </>
                )}
              </Typography>
            }
            title={
              <InlineEditableText
                required
                ariaLabel={t("fields.name")}
                data-testid="team-name"
                onSave={(name) => update({ name })}
                value={team.name}
              />
            }
            variant="team"
          />
        )}

        {!isNew && team && (
          <EntityConnections
            canConnect={false}
            companyName={company?.name}
            model={model}
            onConnect={() => undefined}
            onOpen={(i) => router.push(accountHref(i))}
            ribbon={[
              ...(company
                ? [
                    {
                      kind: "company" as const,
                      label: company.name,
                      icon: "building" as const,
                      onSelect: () => router.push(`/companies/${company.id}` as Route),
                    },
                  ]
                : []),
              { kind: "team" as const, label: team.name, icon: "users" as const, current: true },
              {
                kind: "project" as const,
                label: te("company.ribbon.projects", { count: memberProjects.length }),
                icon: "grid" as const,
                onSelect: memberProjects.length ? () => setPickingProject(true) : undefined,
              },
            ]}
          />
        )}

        {!isNew && team && (
          <EntityPickerSheet
            items={memberProjects.map((p) => ({
              id: p.id,
              label: p.name,
              href: `/projects/${p.id}`,
            }))}
            onClose={() => setPickingProject(false)}
            open={pickingProject}
            title={te("pickProject")}
          />
        )}

        {isNew && (
          <TeamBasicsPanel
            isNew={isNew}
            key={team?.id ?? "new"}
            onSave={saveBasics}
            saving={createTeam.isPending}
            team={team}
          />
        )}

        {!isNew && team && (
          <>
            <TeamProjectCards
              candidates={(projectsQ.data ?? []).filter(
                (p) => p.teamId !== id && !p.system?.derived,
              )}
              integrations={integrationsQ.data ?? []}
              onLink={(pid) => updateProject.mutate({ params: { id: pid }, body: { teamId: id } })}
              onOpen={(pid) => router.push(`/projects/${pid}` as Route)}
              projects={memberProjects}
              t={te}
              teamNames={Object.fromEntries((teamsQ.data ?? []).map((tm) => [tm.id, tm.name]))}
              title={t("memberProjects.title")}
            />

            <TeamKbFeed items={feed} t={te} />

            <TeamSettingsPanel onSave={update} team={team} />

            <TeamKnowledgeBasePanel
              key={`kb-${team.id}-${team.knowledgeBase ? "set" : "none"}`}
              knowledgeBase={team.knowledgeBase}
              onSave={saveKnowledgeBase}
              saving={isSaving}
            />
          </>
        )}
      </Stack>
    </Container>
  );
}
