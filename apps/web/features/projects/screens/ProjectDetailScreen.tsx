"use client";

import type { ProjectAutonomyPolicy, ProjectPerson, UpdateProjectInput } from "@zibby/contracts";
import {
  Alert,
  Button,
  Container,
  Divider,
  Tabs as DsTabs,
  EntityHeader,
  Grid,
  IconTile,
  InlineEditableText,
  Panel,
  Pressable,
  SelectField,
  Stack,
  Tab,
  TabList,
  Tag,
  TextInputField,
  TextLink,
  Toggle,
  Tooltip,
  Typography,
} from "@zibby/design-system";
import { PageBreadcrumb } from "../../../components/layout/PageBreadcrumb";
import type { SubNavLinkComponent } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { Route } from "next";
import { useState } from "react";
import { ConfirmDeleteDialog } from "../../../components/ConfirmDeleteDialog/ConfirmDeleteDialog";
import { EditableEntityLogo } from "../../../components/EntityLogoField/EditableEntityLogo";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { PageContainer } from "../../../components/PageContainer/PageContainer";
import { slug } from "../../../utils/slug";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { OperatorTokenNotice } from "../../ai-providers";
import { useCompaniesQuery } from "../../companies";
import { useEntityT } from "../../entity/useEntityT";
import { accountHref } from "../../integrations/accountHref";
import { EntityConnections } from "../../integrations/components/EntityConnections";
import { buildConnections } from "../../integrations/connectionsModel";
import { useTeamsQuery } from "../../teams";
import { ProjectOverviewKpis, ProjectRunPulse } from "../components/ProjectOverviewKpis";
import { InboxPanel } from "../../integrations/components/InboxPanel";
import { RoadmapPanel } from "../../roadmap/components/RoadmapPanel";
import { type ProjectBasicsBody, ProjectBasicsPanel } from "../components/ProjectBasicsPanel";
import { ProjectHealthPanel } from "../components/ProjectHealthPanel";
import { ProjectCiStatusChip } from "../components/ProjectCiStatusChip";
import { ProjectCompanyPanel } from "../components/ProjectCompanyPanel";
import { ProjectIntegrationActivityPanel } from "../components/ProjectIntegrationActivityPanel";
import { ProjectIntegrationsPanel } from "../components/ProjectIntegrationsPanel";
import {
  ProjectPrCountBadge,
  ProjectPullRequestsPanel,
} from "../components/ProjectPullRequestsPanel";
import { ProjectRunSummary } from "../components/ProjectRunSummary";
import { ProjectSecretsPanel } from "../components/ProjectSecretsPanel";
import { ProjectSettingsPanel } from "../components/ProjectSettingsPanel";
import { ProjectTeamPanel } from "../components/ProjectTeamPanel";
import { PROJECT_TABS, type ProjectTab } from "../projectTabs";
import {
  useCloneProjectMutation,
  useCreateProjectMutation,
  useDeleteProjectMutation,
  useDeleteProjectSecretsMutation,
  useSetProjectSecretsMutation,
  useUpdateProjectMutation,
  useUpdateProjectProfileMutation,
} from "../mutations";
import {
  useProjectCategoriesQuery,
  useProjectLocalStateQuery,
  useProjectProfileQuery,
  useProjectQuery,
  useResolvedProjectQuery,
} from "../queries";

// ---------------------------------------------------------------------------
// Autonomy action vocabulary
// ---------------------------------------------------------------------------

/**
 * Curated action-verb vocabulary offered in the autonomy policy multi-selects.
 * Mirrors the gate's ask-floor actions plus the routine verbs ZIBBY can handle on
 * its own. The schema stores free-form strings, so a project's already-saved custom
 * verbs are unioned in at render time (see {@link actionOptions}) — never dropped.
 */
const AUTONOMY_ACTIONS = [
  "reply",
  "create_task",
  "summarize",
  "investigate",
  "draft",
  "run_workflow",
  "post_status",
  "send_email",
  "pr.open",
  "git.push",
  "git.force_push",
  "pr.merge",
  "gh.api_write",
  "delete",
  "purchase",
  "payment",
  "jira.create_issue",
] as const;

/** Curated verbs first, then any custom values already on the policy, de-duped. */
function actionOptions(current: string[]): { value: string; label: string }[] {
  const values = Array.from(new Set<string>([...AUTONOMY_ACTIONS, ...current]));
  return values.map((value) => ({ value, label: value }));
}

// ---------------------------------------------------------------------------
// Person row editor
// ---------------------------------------------------------------------------

interface PersonRowProps {
  person: ProjectPerson;
  nameLabel: string;
  roleLabel: string;
  commsStyleLabel: string;
  commsStyleHelp: string;
  commsStylePlaceholder: string;
  removeLabel: string;
  vipLabel: string;
  namePlaceholder: string;
  rolePlaceholder: string;
  onChange: (p: ProjectPerson) => void;
  onRemove: () => void;
}

function PersonRow({
  person,
  nameLabel,
  roleLabel,
  commsStyleLabel,
  commsStyleHelp,
  commsStylePlaceholder,
  removeLabel,
  vipLabel,
  namePlaceholder,
  rolePlaceholder,
  onChange,
  onRemove,
}: PersonRowProps) {
  return (
    <Stack align="end" direction="row" gap="100">
      <TextInputField
        data-testid="person-name"
        label={nameLabel}
        onChange={(e) => onChange({ ...person, name: e.target.value })}
        placeholder={namePlaceholder}
        value={person.name}
      />
      <TextInputField
        data-testid="person-role"
        label={roleLabel}
        onChange={(e) => onChange({ ...person, role: e.target.value })}
        placeholder={rolePlaceholder}
        value={person.role}
      />
      <TextInputField
        data-testid="person-comms-style"
        label={commsStyleLabel}
        labelHint={
          <Tooltip content={commsStyleHelp}>
            <Button aria-label={commsStyleHelp} icon="help" intent="ghost" size="sm" />
          </Tooltip>
        }
        onChange={(e) => onChange({ ...person, comms_style: e.target.value || undefined })}
        placeholder={commsStylePlaceholder}
        value={person.comms_style ?? ""}
      />
      <Stack align="center" direction="row" gap="75">
        <Toggle
          checked={person.vip ?? false}
          data-testid="person-vip"
          label={vipLabel}
          onChange={(checked) => onChange({ ...person, vip: checked || undefined })}
          size="sm"
        />
        <Typography mono size="xs" type="note" variant="secondary">
          VIP
        </Typography>
      </Stack>
      <Button aria-label={removeLabel} icon="x" intent="ghost" onClick={onRemove} size="sm" />
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Main screen
// ---------------------------------------------------------------------------

export interface ProjectDetailScreenProps {
  /** The project to edit; omitted when creating a new one (the `/projects/new` route). */
  projectId?: string;
  /** The active tab — the `[tab]` route segment; omitted (or ignored) in `isNew` mode. */
  tab?: ProjectTab;
}

/**
 * `/projects/[id]/[tab]` (ZB-06) — moved from `/projects/[id]?tab=` and
 * re-skinned: the header is the `Container`/`Breadcrumb`/`h1` shell shared with
 * Companies/Teams, and the 5 real tabs (overview/profile/secrets/integrations/
 * roadmap, O-14) are kept, now route-driven instead of query-driven (mirrors
 * `DepartmentScreen`'s `[tab]` pattern). The roadmap tab gains the "Level
 * mapping" panel that used to live only on the settings "tasks" tab — the
 * component itself stays shared (ZB-11 still renders it in
 * `/system/settings/general`), only a second call site is added here.
 */
export function ProjectDetailScreen({ projectId, tab = "overview" }: ProjectDetailScreenProps) {
  const t = useTranslations("projects.profile");
  const tp = useTranslations("projects");
  const tk = useTranslations();
  const te = useEntityT();
  const router = useRouter();
  const [now] = useState(() => Date.now());
  const { data: allTeams = [] } = useTeamsQuery();
  const searchParams = useSearchParams();

  // New-project mode: there is no id yet, so the id-keyed queries stay inert and
  // only the basics panel renders (the rest needs a persisted project first).
  const isNew = !projectId;
  const id = projectId ?? "";

  // The `secrets` tab id stays (links keep working); it reads "Environment" (design audit).
  const tabLabel = (key: ProjectTab) =>
    key === "secrets" ? te("project.tabs.secrets") : t(`tabs.${key}`);

  const setTab = (next: ProjectTab) =>
    router.push((next === "overview" ? `/projects/${id}` : `/projects/${id}/${next}`) as Route);

  const projectQ = useProjectQuery(id, { enabled: !isNew });
  const profileQ = useProjectProfileQuery(id, { enabled: !isNew });
  const localStateQ = useProjectLocalStateQuery(id, { enabled: !isNew });
  // The accounts serving this project — resolved server-side (company first, then personal).
  const resolvedQ = useResolvedProjectQuery(id, { enabled: !isNew });
  const { data: categories = [] } = useProjectCategoriesQuery();
  const { data: companies = [] } = useCompaniesQuery();
  const updateProfile = useUpdateProjectProfileMutation(id);
  const createProject = useCreateProjectMutation();
  const updateProject = useUpdateProjectMutation();
  const deleteProject = useDeleteProjectMutation();
  const setSecrets = useSetProjectSecretsMutation();
  const deleteSecrets = useDeleteProjectSecretsMutation();
  const cloneProject = useCloneProjectMutation();

  // Controlled state — null means "follow server data"
  const [people, setPeople] = useState<ProjectPerson[] | null>(null);
  const effectivePeople: ProjectPerson[] = people ?? profileQ.data?.identity?.people ?? [];

  const [autonomy, setAutonomy] = useState<ProjectAutonomyPolicy | null>(null);
  const effectiveAutonomy: ProjectAutonomyPolicy = autonomy ?? profileQ.data?.autonomy_policy ?? {};

  const [confirmDelete, setConfirmDelete] = useState(false);

  const isSaving = updateProfile.isPending;

  if (!isNew && projectQ.isError) return <QueryError onRetry={() => void projectQ.refetch()} />;
  if (!isNew && projectQ.isPending) return <QueryLoading />;

  // In new mode the id-keyed query is inert; never read its data — the basics panel
  // starts empty and creates the record.
  const project = isNew ? undefined : projectQ.data;

  // `/projects/new?companyId=<id>` pre-links the created project to a
  // company (the company detail's "Create new project" action). A dangling id
  // resolves as "no company" downstream, so we don't validate it here — just
  // surface the pending link so the operator sees it before saving.
  const linkCompanyId = isNew ? searchParams.get("companyId") || undefined : undefined;
  const linkCompanyName = companies.find((c) => c.id === linkCompanyId)?.name ?? linkCompanyId;

  // Create only: the basics form renders solely on `/new`; existing records edit in place.
  function saveBasics(body: ProjectBasicsBody) {
    const newId = slug(body.name) || `project-${Date.now()}`;
    // A brand-new project has nothing to clear — `null` is update-only.
    const { healthCheck, logo, baseBranch, ...rest } = body;
    createProject.mutate(
      {
        body: {
          ...rest,
          ...(logo ? { logo } : {}),
          ...(healthCheck ? { healthCheck } : {}),
          ...(baseBranch ? { baseBranch } : {}),
          id: newId,
          ...(linkCompanyId ? { companyId: linkCompanyId } : {}),
        },
      },
      { onSuccess: () => router.replace(`/projects/${newId}` as Route) },
    );
  }

  /** In-place edits: the Promise lets `InlineEditableText` keep the draft when the PATCH fails. */
  function update(body: UpdateProjectInput) {
    return updateProject.mutateAsync({ params: { id }, body });
  }

  function saveTeam() {
    const cleanPeople = effectivePeople.filter((p) => p.name.trim() && p.role.trim());
    updateProfile.mutate(
      { params: { id }, body: { identity: { people: cleanPeople } } },
      { onSuccess: () => setPeople(null) },
    );
  }

  function saveAutonomy() {
    const canDoAlone = (effectiveAutonomy.can_do_alone ?? []).filter(Boolean);
    const alwaysAsk = (effectiveAutonomy.always_ask ?? []).filter(Boolean);
    updateProfile.mutate(
      {
        params: { id },
        body: {
          autonomy_policy: {
            ...effectiveAutonomy,
            can_do_alone: canDoAlone.length > 0 ? canDoAlone : undefined,
            always_ask: alwaysAsk.length > 0 ? alwaysAsk : undefined,
          },
        },
      },
      { onSuccess: () => setAutonomy(null) },
    );
  }

  // Explicit label map avoids dynamic key interpolation (not supported by next-intl types).
  const respondAsLabels: Record<"autonomous" | "draft_only", string> = {
    autonomous: t("autonomy.autonomous"),
    draft_only: t("autonomy.draftOnly"),
  };

  // The core record — also the only thing `/projects/new` shows.
  const basicsPanel = (
    <ProjectBasicsPanel
      categories={categories}
      isNew={isNew}
      key={project?.id ?? "new"}
      onSave={saveBasics}
      project={project}
      saving={createProject.isPending}
    />
  );

  const teamPanel = (
    <Panel
      header={t("team.title")}
      headerEnd={
        <Button
          data-testid="save-team"
          disabled={isSaving}
          icon="check"
          intent="primary"
          onClick={saveTeam}
          size="sm"
        >
          {tk("common.save")}
        </Button>
      }
      padding="200"
    >
      <Stack gap="150">
        {effectivePeople.length === 0 && (
          <Typography size="sm" type="note" variant="tertiary">
            {t("team.empty")}
          </Typography>
        )}
        {effectivePeople.map((person, i) => (
          <PersonRow
            commsStyleHelp={t("team.commsStyleHelp")}
            commsStyleLabel={t("team.commsStyle")}
            commsStylePlaceholder={t("team.commsStylePlaceholder")}
            key={i}
            nameLabel={t("team.name")}
            namePlaceholder={t("team.namePlaceholder")}
            onChange={(p) => setPeople(effectivePeople.map((prev, j) => (j === i ? p : prev)))}
            onRemove={() => setPeople(effectivePeople.filter((_, j) => j !== i))}
            person={person}
            removeLabel={t("team.remove")}
            roleLabel={t("team.role")}
            rolePlaceholder={t("team.rolePlaceholder")}
            vipLabel={t("team.vip")}
          />
        ))}
        <Stack align="start" direction="row">
          <Button
            data-testid="add-person"
            icon="plus"
            intent="ghost"
            onClick={() => setPeople([...effectivePeople, { name: "", role: "" }])}
            size="sm"
          >
            {t("team.add")}
          </Button>
        </Stack>
      </Stack>
    </Panel>
  );

  const autonomyPanel = (
    <Panel
      header={t("autonomy.title")}
      headerEnd={
        <Button
          data-testid="save-autonomy"
          disabled={isSaving}
          icon="check"
          intent="primary"
          onClick={saveAutonomy}
          size="sm"
        >
          {tk("common.save")}
        </Button>
      }
      padding="200"
    >
      <Stack gap="200">
        <Stack gap="75">
          <Typography mono size="sm" type="note" variant="secondary">
            {t("autonomy.respondAs")}
          </Typography>
          <Stack direction="row" gap="75">
            {(["autonomous", "draft_only"] as const).map((val) => (
              <Pressable
                key={val}
                onClick={() =>
                  setAutonomy({
                    ...effectiveAutonomy,
                    respond_as: effectiveAutonomy.respond_as === val ? undefined : val,
                  })
                }
              >
                <Tag tone={effectiveAutonomy.respond_as === val ? "neutral" : "idle"}>
                  {respondAsLabels[val]}
                </Tag>
              </Pressable>
            ))}
          </Stack>
        </Stack>

        <Stack align="center" direction="row" gap="150">
          <Toggle
            checked={effectiveAutonomy.vip_escalation ?? false}
            data-testid="vip-escalation"
            label={t("autonomy.vipEscalation")}
            onChange={(checked) =>
              setAutonomy({ ...effectiveAutonomy, vip_escalation: checked || undefined })
            }
            size="sm"
          />
          <Typography mono size="sm" type="note" variant="secondary">
            {t("autonomy.vipEscalation")}
          </Typography>
        </Stack>

        <Stack gap="75">
          <Typography size="xs" type="note" variant="tertiary">
            {t("autonomy.canDoAloneHint")}
          </Typography>
          <SelectField
            multi
            showSelectAll
            deselectAllLabel={t("autonomy.deselectAll")}
            label={t("autonomy.canDoAlone")}
            onValueChange={(can_do_alone) => setAutonomy({ ...effectiveAutonomy, can_do_alone })}
            options={actionOptions(effectiveAutonomy.can_do_alone ?? [])}
            placeholder={t("autonomy.actionsPlaceholder")}
            removeLabel={t("autonomy.removeAction")}
            selectAllLabel={t("autonomy.selectAll")}
            value={effectiveAutonomy.can_do_alone ?? []}
          />
        </Stack>

        <Stack gap="75">
          <Typography size="xs" type="note" variant="tertiary">
            {t("autonomy.alwaysAskHint")}
          </Typography>
          <SelectField
            multi
            showSelectAll
            deselectAllLabel={t("autonomy.deselectAll")}
            label={t("autonomy.alwaysAsk")}
            onValueChange={(always_ask) => setAutonomy({ ...effectiveAutonomy, always_ask })}
            options={actionOptions(effectiveAutonomy.always_ask ?? [])}
            placeholder={t("autonomy.actionsPlaceholder")}
            removeLabel={t("autonomy.removeAction")}
            selectAllLabel={t("autonomy.selectAll")}
            value={effectiveAutonomy.always_ask ?? []}
          />
        </Stack>
      </Stack>
    </Panel>
  );

  // THIS machine's local-clone resolution. A present clone from the cloneRoot
  // (rather than the canonical `path`) gets a subtle chip; an absent one gets a
  // prominent warning banner + a clone action (disabled without gitRemote —
  // there's nothing to clone from).
  const localState = localStateQ.data;
  const cloneTarget = localState ? `${localState.cloneRoot}/${id}` : "";
  const showMissingCloneBanner = !isNew && !!localState && !localState.present;
  const showClonedFromCloneRoot =
    !isNew && localState?.present && localState.source === "cloneRoot";

  const connections = buildConnections(resolvedQ.data?.integrations ?? [], "inherited", now);
  const companyName = companies.find((c) => c.id === project?.companyId)?.name;

  return (
    <Container padding={["300", "350"]}>
      <PageContainer>
        <Stack gap="250">
          <PageBreadcrumb
            items={[
              { label: tp("title"), href: "/projects" },
              isNew || tab === "overview"
                ? { label: isNew ? tp("newProject") : (project?.name ?? "") }
                : { label: project?.name ?? "", href: `/projects/${id}` },
              ...(isNew || tab === "overview" ? [] : [{ label: tabLabel(tab) }]),
            ]}
            linkComponent={Link as SubNavLinkComponent}
          />

          {isNew && <Typography type="h1">{tp("newProject")}</Typography>}

          {!isNew && project && (
            <EntityHeader
              actions={
                <Button
                  aria-label={tp("delete")}
                  data-testid="project-delete"
                  icon="trash"
                  intent="ghost"
                  onClick={() => setConfirmDelete(true)}
                  size="sm"
                />
              }
              aside={<ProjectRunPulse projectId={id} />}
              chips={
                <>
                  <ProjectCiStatusChip projectId={id} />
                  <ProjectPrCountBadge projectId={id} />
                  {showClonedFromCloneRoot && (
                    <Tag data-testid="cloned-from-clone-root" tone="neutral">
                      {tp("localState.clonedFromCloneRoot")}
                    </Tag>
                  )}
                  {showMissingCloneBanner && <Tag tone="warn">{te("project.noLocalClone")}</Tag>}
                </>
              }
              lede={
                <InlineEditableText
                  multiline
                  ariaLabel={tp("fields.desc")}
                  data-testid="project-desc"
                  onSave={(desc) => update({ desc })}
                  placeholder={te("inline.descPlaceholder")}
                  value={project.desc ?? ""}
                />
              }
              // The lg IconTile uses the `sm` radius, so the overlay does too.
              mark={
                <EditableEntityLogo
                  onChange={(logo) => updateProject.mutate({ params: { id }, body: { logo } })}
                  radius="sm"
                  src={project.logo}
                >
                  <IconTile glyph="grid" size="lg" src={project.logo} />
                </EditableEntityLogo>
              }
              summary={
                <Typography size="sm" type="note" variant="secondary">
                  {te("project.summary", { total: connections.tiles.length })}
                  {connections.down.length > 0 && (
                    <>
                      {" · "}
                      <Typography as="span" size="sm" tone="bad" type="note">
                        {te("project.down", { count: connections.down.length })}
                      </Typography>
                    </>
                  )}
                </Typography>
              }
              title={
                <InlineEditableText
                  required
                  ariaLabel={tp("fields.name")}
                  data-testid="project-name"
                  onSave={(name) => update({ name })}
                  value={project.name}
                />
              }
              titleMeta={project.gitRemote
                ?.replace(/^(https?:\/\/|git@)/, "")
                .replace(/:(?!\d)/, "/")
                .replace(/\.git$/, "")}
              variant="project"
            />
          )}

          {!isNew && project && (
            <EntityConnections
              canConnect={false}
              companyName={companyName}
              model={connections}
              onConnect={() => undefined}
              onOpen={(i) => router.push(accountHref(i))}
              ribbon={[
                ...(project.companyId
                  ? [
                      {
                        kind: "company" as const,
                        label: companyName ?? project.companyId,
                        icon: "building" as const,
                        onSelect: () => router.push(`/companies/${project.companyId}` as Route),
                      },
                    ]
                  : []),
                ...(project.teamId
                  ? [
                      {
                        kind: "team" as const,
                        label:
                          allTeams.find((x) => x.id === project.teamId)?.name ?? project.teamId,
                        icon: "users" as const,
                        onSelect: () => router.push(`/teams/${project.teamId}` as Route),
                      },
                    ]
                  : []),
                {
                  kind: "project" as const,
                  label: project.name,
                  icon: "grid" as const,
                  current: true,
                },
              ]}
            />
          )}

          {showMissingCloneBanner && (
            <Alert
              data-testid="local-state-missing-banner"
              severity="warn"
              title={tp("localState.missingTitle")}
            >
              <Stack gap="150">
                <Typography size="sm" type="note">
                  {tp("localState.missingBody", {
                    target: localState?.resolvedPath ?? cloneTarget,
                  })}
                </Typography>
                {!project?.gitRemote && (
                  <Typography size="xs" type="note" variant="tertiary">
                    {tp("localState.needRemote")}
                  </Typography>
                )}
                <Stack align="start" direction="row">
                  <Button
                    data-testid="clone-project"
                    disabled={!project?.gitRemote}
                    icon="branch"
                    intent="primary"
                    loading={cloneProject.isPending}
                    onClick={() => cloneProject.mutate({ params: { id }, body: {} })}
                    size="sm"
                  >
                    {cloneProject.isPending
                      ? tp("localState.cloning")
                      : tp("localState.cloneButton")}
                  </Button>
                </Stack>
              </Stack>
            </Alert>
          )}

          {isNew ? (
            <Stack gap="300">
              {linkCompanyId && (
                <Tag data-testid="new-project-linked-to">
                  {t("newProjectLinkedTo", { company: linkCompanyName ?? linkCompanyId })}
                </Tag>
              )}
              {basicsPanel}
            </Stack>
          ) : project ? (
            <>
              <DsTabs onValueChange={(v) => setTab(v as ProjectTab)} value={tab}>
                <TabList>
                  {PROJECT_TABS.map((key) => (
                    <Tab key={key} value={key}>
                      {tabLabel(key)}
                    </Tab>
                  ))}
                </TabList>
              </DsTabs>

              {/* Compact overview (design audit): KPIs, then main | side. Monitoring is a link to
                  the Environment tab, where the health panel lives. */}
              {tab === "overview" && (
                <Stack gap="300">
                  <ProjectOverviewKpis
                    integrations={{
                      total: connections.tiles.length,
                      down: connections.down.length,
                    }}
                    projectId={id}
                  />
                  <Grid gap="300" sidebar="right">
                    <Stack gap="300">
                      <ProjectPullRequestsPanel projectId={id} />
                      <ProjectRunSummary projectId={id} />
                      <ProjectSettingsPanel
                        categories={categories}
                        onSave={update}
                        project={project}
                        saving={updateProject.isPending}
                      />
                      {/* Raising or removing a cap needs the operator token (401 → where to set it). */}
                      {isOperatorTokenError(updateProject.error) && <OperatorTokenNotice />}
                    </Stack>
                    <Stack gap="300">
                      <ProjectCompanyPanel companyId={project.companyId} projectId={id} />
                      <ProjectTeamPanel projectId={id} teamId={project.teamId} />
                      <TextLink
                        data-testid="project-monitoring-link"
                        href={`/projects/${id}/secrets`}
                        linkComponent={Link as SubNavLinkComponent}
                      >
                        {tp("overview.monitoringLink")}
                      </TextLink>
                    </Stack>
                  </Grid>
                </Stack>
              )}

              {tab === "profile" && (
                <Stack gap="300">
                  {teamPanel}
                  <Divider />
                  {autonomyPanel}
                </Stack>
              )}

              {tab === "secrets" && (
                <Stack gap="300">
                  <ProjectHealthPanel healthCheck={project.healthCheck} projectId={id} />
                  <ProjectSecretsPanel
                    hasSecrets={project.hasSecrets}
                    onClear={() => deleteSecrets.mutate({ params: { id } })}
                    onSet={(secrets) => setSecrets.mutate({ params: { id }, body: secrets })}
                    saving={setSecrets.isPending || deleteSecrets.isPending}
                  />
                </Stack>
              )}

              {tab === "integrations" && (
                <Stack gap="300">
                  {/* The accounts serving this project (read-only) + its routing rules */}
                  <ProjectIntegrationsPanel
                    gitRemote={project.gitRemote}
                    projectId={id}
                    routing={project.integrationRouting}
                  />
                  {/* This project's recent channel items */}
                  <InboxPanel projectId={id} />
                  {/* What the project's integrations processed + outcome */}
                  <ProjectIntegrationActivityPanel projectId={id} />
                </Stack>
              )}

              {tab === "roadmap" && <RoadmapPanel projectId={id} />}
            </>
          ) : null}
        </Stack>
      </PageContainer>

      {confirmDelete && project && (
        <ConfirmDeleteDialog
          body={tp("deleteBody", { name: project.name })}
          cancelLabel={tk("common.cancel")}
          confirmLabel={tp("delete")}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() =>
            deleteProject.mutate(
              { params: { id } },
              {
                onSuccess: () => {
                  setConfirmDelete(false);
                  router.push("/projects" as Route);
                },
              },
            )
          }
          pending={deleteProject.isPending}
          title={tp("deleteTitle")}
        />
      )}
    </Container>
  );
}
