"use client";

import {
  Button,
  CodeTile,
  Container,
  DataTable,
  Tabs as DsTabs,
  EntityHeader,
  MetricStrip,
  Monogram,
  Panel,
  Stack,
  StatusDot,
  Tab,
  TabList,
  Tag,
  Typography,
  WorkflowStepStrip,
} from "@zibby/design-system";
import { PageBreadcrumb } from "../../../components/layout/PageBreadcrumb";
import type { DotTone, StateTone, SubNavLinkComponent } from "@zibby/design-system";
import type { Agent, DepartmentId } from "@zibby/contracts";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { EmptyState } from "../../../components/EmptyState/EmptyState";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { PageContainer } from "../../../components/PageContainer/PageContainer";
import { useChat } from "../../chat";
import { useAgentsQuery } from "../../agents";
import { useCreateWorkflowMutation, useWorkflowsQuery } from "../../workflows";
import { NewWorkflowDialog } from "../../workflows/components/NewWorkflowDialog/NewWorkflowDialog";
import { DEPARTMENT_TABS, type DepartmentTab } from "../departmentTabs";
import { useDepartmentQuery, useDepartmentSubtasksQuery } from "../queries";

// Re-exported for existing call sites (the owning server page imports the
// plain module directly instead — see `departmentTabs.ts`'s own docblock).
export { DEPARTMENT_TABS, type DepartmentTab };

export enum DepartmentScreenTestId {
  ChatButton = "department-screen-chat-button",
}

export interface DepartmentScreenProps {
  departmentId: string;
  tab: DepartmentTab;
}

export function DepartmentScreen({ departmentId, tab }: DepartmentScreenProps) {
  const t = useTranslations("departmentDetail");
  const router = useRouter();
  const { open: openChat } = useChat();
  const departmentQuery = useDepartmentQuery(departmentId);
  const agentsQuery = useAgentsQuery();
  const subtasksQuery = useDepartmentSubtasksQuery(departmentId);
  const workflowsQuery = useWorkflowsQuery();

  if (departmentQuery.isError) return <QueryError onRetry={() => void departmentQuery.refetch()} />;
  if (departmentQuery.isPending || !departmentQuery.data) return <QueryLoading />;

  const department = departmentQuery.data;
  const agents = (agentsQuery.data ?? []).filter((a) => a.departments?.includes(departmentId));
  const subtasks = subtasksQuery.data ?? [];
  const openSubtasks = subtasks.filter((s) => s.state !== "done").length;
  const workflows = (workflowsQuery.data ?? []).filter((p) => p.department === departmentId);

  const blockedSubtasks = subtasks.filter((s) => s.state === "blocked").length;
  const workingSubtasks = subtasks.filter((s) => s.state === "working").length;

  const kpis = [
    {
      id: "openSubtasks",
      label: t("kpiOpenSubtasks"),
      value: openSubtasks,
      hint: blockedSubtasks > 0 ? t("kpiBlocked", { n: blockedSubtasks }) : undefined,
    },
    { id: "agents", label: t("kpiAgents"), value: agents.length },
    // Runs and spend per department are not aggregated yet: one honest placeholder, not two dead tiles.
    { id: "notYet", label: t("kpiRunsSpend"), value: "—", hint: t("kpiNotAvailable") },
  ];

  const counts: Partial<Record<DepartmentTab, number>> = {
    team: agents.length,
    subtasks: subtasks.length,
    workflows: workflows.length,
  };

  return (
    <Container padding={["300", "350"]}>
      <PageContainer>
        <Stack gap="250">
          <PageBreadcrumb
            items={[{ label: t("breadcrumbOrg"), href: "/dashboard" }, { label: department.name }]}
            linkComponent={Link as SubNavLinkComponent}
          />

          <EntityHeader
            actions={
              // O-20: no separate department transcript — the chat dock opens pre-scoped with an
              // explicit department target, which overrides the classifier.
              <Button
                data-testid={DepartmentScreenTestId.ChatButton}
                icon="bot"
                intent="primary"
                onClick={() =>
                  openChat({ kind: "department", id: department.id, name: department.name })
                }
                size="sm"
              >
                {t("chatWith", { name: department.code })}
              </Button>
            }
            eyebrow={
              <>
                <Tag>{t("kind")}</Tag>
                <Typography mono as="span" type="label">
                  {department.id}
                </Typography>
              </>
            }
            lede={
              department.tagline ? (
                <>
                  {department.tagline}
                  {department.mandate && (
                    <Typography as="span" type="note" variant="tertiary">
                      {" "}
                      {department.mandate}
                    </Typography>
                  )}
                </>
              ) : (
                department.mandate
              )
            }
            mark={<CodeTile code={department.code} />}
            summary={
              <Typography as="span" type="note" variant="secondary">
                {t("summary", {
                  agents: agents.length,
                  working: workingSubtasks,
                  open: openSubtasks,
                })}
              </Typography>
            }
            title={department.name}
            variant="team"
          />

          <MetricStrip items={kpis} size="hero" />

          <Tabs
            counts={counts}
            onChange={(next) => router.push(`/workforce/departments/${departmentId}/${next}`)}
            tab={tab}
          />

          {tab === "team" && <TeamTab agents={agents} loading={agentsQuery.isPending} />}
          {tab === "subtasks" && (
            <SubtasksTab loading={subtasksQuery.isPending} subtasks={subtasks} />
          )}
          {tab === "workflows" && (
            <WorkflowsTab departmentId={departmentId} workflows={workflows} />
          )}
          {tab === "skills" && <RegistryLinkTab kind="skills" />}
          {tab === "integrations" && <RegistryLinkTab kind="mcp" />}
          {tab === "automations" && <RegistryLinkTab kind="automations" />}
          {tab === "hooks" && <RegistryLinkTab kind="hooks" />}
        </Stack>
      </PageContainer>
    </Container>
  );
}

/** Route-driven top tab row — `value`/`onValueChange` controlled, since the
 * active tab is the `[tab]` route segment, not internal `Tabs` state. */
function Tabs({
  tab,
  counts,
  onChange,
}: {
  tab: DepartmentTab;
  /** Mono count per tab — only where a real number exists (not the registry stubs). */
  counts: Partial<Record<DepartmentTab, number>>;
  onChange: (t: DepartmentTab) => void;
}) {
  const t = useTranslations("departmentDetail");
  return (
    <DsTabs onValueChange={(v) => onChange(v as DepartmentTab)} value={tab}>
      <TabList>
        {DEPARTMENT_TABS.map((key) => (
          <Tab key={key} value={key}>
            {t(`tabs.${key}`)}
            {counts[key] !== undefined && (
              <>
                {" "}
                <Typography mono as="span" type="label">
                  {counts[key]}
                </Typography>
              </>
            )}
          </Tab>
        ))}
      </TabList>
    </DsTabs>
  );
}

function TeamTab({ agents, loading }: { agents: Agent[]; loading: boolean }) {
  const t = useTranslations("departmentDetail");
  if (loading) return <QueryLoading />;
  if (agents.length === 0) {
    return (
      <EmptyState
        description={t("team.emptyDescription")}
        glyph="bot"
        title={t("team.emptyTitle")}
      />
    );
  }
  return (
    <Panel header={t("team.title")}>
      <DataTable
        columns={[
          {
            key: "name",
            label: t("team.colName"),
            width: "flex",
            render: (a) => (
              <Stack align="center" direction="row" gap="100">
                <Monogram name={a.displayName ?? a.name ?? a.id} size="sm" />
                <Stack gap="0">
                  <Typography truncate type="note" weight="medium">
                    {a.displayName ?? a.name ?? a.id}
                  </Typography>
                  {(a.title ?? a.description) && (
                    <Typography truncate type="label" variant="tertiary">
                      {a.title ?? a.description}
                    </Typography>
                  )}
                </Stack>
              </Stack>
            ),
          },
        ]}
        getRowKey={(a) => a.id}
        rowHref={(a) => `/workforce/agents/${a.id}`}
        rows={agents}
      />
    </Panel>
  );
}

/** Subtask state → round dot tone (same six states, colour = state). */
const SUBTASK_DOT: Record<string, DotTone> = {
  working: "working",
  thinking: "thinking",
  blocked: "blocked",
  error: "error",
  done: "done",
  idle: "idle",
};

function SubtasksTab({
  subtasks,
  loading,
}: {
  subtasks: ReturnType<typeof useDepartmentSubtasksQuery>["data"];
  loading: boolean;
}) {
  const t = useTranslations("departmentDetail");
  const list = subtasks ?? [];
  if (loading) return <QueryLoading />;
  if (list.length === 0) {
    return (
      <EmptyState
        description={t("subtasks.emptyDescription")}
        glyph="flow"
        title={t("subtasks.emptyTitle")}
      />
    );
  }
  return (
    <Panel header={t("tabs.subtasks")}>
      <DataTable
        columns={[
          {
            key: "taskId",
            label: t("subtasks.colTask"),
            width: "flex",
            render: (s) => (
              <Typography mono truncate type="note">
                {s.taskId}
              </Typography>
            ),
          },
          {
            key: "step",
            label: t("subtasks.colStep"),
            width: "xs",
            render: (s) => (
              <Typography mono type="note" variant="tertiary">
                {s.step ?? "—"}
              </Typography>
            ),
          },
          {
            key: "state",
            label: t("subtasks.colState"),
            width: "lg",
            render: (s) => (
              <Stack align="center" direction="row" gap="75">
                <StatusDot tone={SUBTASK_DOT[s.state] ?? "idle"} />
                <Typography type="note" variant={s.state === "done" ? "secondary" : "primary"}>
                  {t(`state.${s.state}`)}
                </Typography>
              </Stack>
            ),
          },
        ]}
        getRowKey={(s) => `${s.taskId}-${s.step ?? 0}`}
        rows={list}
      />
    </Panel>
  );
}

function WorkflowsTab({
  departmentId,
  workflows,
}: {
  departmentId: string;
  workflows: ReturnType<typeof useWorkflowsQuery>["data"];
}) {
  const t = useTranslations("departmentDetail");
  const tWorkflows = useTranslations("workflows");
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const { data: agents = [] } = useAgentsQuery();
  const createWorkflow = useCreateWorkflowMutation();
  const list = workflows ?? [];
  return (
    <Panel
      header={t("tabs.workflows")}
      headerEnd={
        <Button icon="plus" intent="secondary" onClick={() => setAdding(true)} size="sm">
          {tWorkflows("addWorkflow")}
        </Button>
      }
    >
      {adding && (
        <NewWorkflowDialog
          agents={agents}
          defaultOwnerDepartment={departmentId as DepartmentId}
          error={createWorkflow.error}
          isPending={createWorkflow.isPending}
          onClose={() => setAdding(false)}
          onCreate={(body) =>
            createWorkflow.mutate(
              { body },
              {
                onSuccess: () => {
                  setAdding(false);
                  router.push(
                    `/workforce/departments/${departmentId}/workflows/${body.id}` as Route,
                  );
                },
              },
            )
          }
        />
      )}
      {list.length === 0 ? (
        <EmptyState
          description={t("workflows.emptyDescription")}
          glyph="flow"
          title={t("workflows.emptyTitle")}
        />
      ) : (
        <DataTable
          columns={[
            {
              key: "name",
              label: t("workflows.colName"),
              width: "xl",
              render: (p) => (
                <Typography truncate type="note" weight="medium">
                  {p.name}
                </Typography>
              ),
            },
            {
              key: "steps",
              label: t("workflows.colSteps"),
              width: "flex",
              render: (p) => (
                <WorkflowStepStrip
                  phases={p.phases.map((ph) => ({
                    label: ph.agent ?? ph.id ?? "?",
                    state: "idle" as StateTone,
                  }))}
                />
              ),
            },
          ]}
          getRowKey={(p) => p.id}
          rowHref={(p) => `/workforce/departments/${departmentId}/workflows/${p.id}`}
          rows={list}
        />
      )}
    </Panel>
  );
}

/** ZB-11: a link out to the global registry (skills/mcp/hooks now live at
 * `/system/registries/<kind>`; system automations stay at `/work/automations` —
 * out of ZB-11's scope) rather than a derived "bound in" list on this tab
 * itself — the derived list now lives ON the registry table (O-09), as a
 * "Bound in" column linking back here. */
function RegistryLinkTab({ kind }: { kind: "skills" | "mcp" | "automations" | "hooks" }) {
  const t = useTranslations("departmentDetail");
  const router = useRouter();
  const REGISTRY_ROUTE: Record<typeof kind, Route> = {
    skills: "/system/registries/skills" as Route,
    mcp: "/system/registries/mcp" as Route,
    hooks: "/system/registries/hooks" as Route,
    automations: "/work/automations",
  };
  return (
    <EmptyState
      actionLabel={t("registryLink")}
      description={t("registryDescription")}
      glyph="server"
      onAction={() => router.push(REGISTRY_ROUTE[kind])}
      title={t("registryTitle")}
    />
  );
}
