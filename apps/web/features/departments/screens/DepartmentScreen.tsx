"use client";

import {
  Button,
  Card,
  Container,
  DataTable,
  Tabs as DsTabs,
  MetricStrip,
  Stack,
  Tab,
  TabList,
  Typography,
  WorkflowStepStrip,
} from "@zibby/design-system";
import { PageBreadcrumb } from "../../../components/layout/PageBreadcrumb";
import type { StateTone, SubNavLinkComponent } from "@zibby/design-system";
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

  const kpis = [
    { label: t("kpiOpenSubtasks"), value: openSubtasks },
    { label: t("kpiAgents"), value: agents.length },
    { label: t("kpiRunsToday"), value: "—" },
    { label: t("kpiSpendToday"), value: "—" },
  ];

  return (
    <Container padding={["300", "350"]}>
      <PageContainer>
        <Stack gap="250">
          <PageBreadcrumb
            items={[{ label: t("breadcrumbOrg"), href: "/dashboard" }, { label: department.name }]}
            linkComponent={Link as SubNavLinkComponent}
          />

          <Stack gap="100">
            <Stack align="center" direction="row" gap="150" justify="between">
              <Stack align="center" direction="row" gap="150">
                <Typography mono size="sm" type="note" variant="tertiary">
                  {department.code}
                </Typography>
                <Typography type="title">{department.name}</Typography>
              </Stack>
              {/* O-20: no separate department transcript — the chat dock opens
                  pre-scoped with an explicit department target, which overrides
                  the classifier ("explicit target overrides the classifier"). */}
              <Button
                data-testid={DepartmentScreenTestId.ChatButton}
                icon="bot"
                intent="secondary"
                onClick={() =>
                  openChat({ kind: "department", id: department.id, name: department.name })
                }
                size="sm"
              >
                {t("chatWith", { name: department.code })}
              </Button>
            </Stack>
            <Typography type="note" variant="secondary">
              {department.mandate}
            </Typography>
          </Stack>

          <MetricStrip items={kpis} size="hero" />

          <Tabs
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
function Tabs({ tab, onChange }: { tab: DepartmentTab; onChange: (t: DepartmentTab) => void }) {
  const t = useTranslations("departmentDetail");
  return (
    <DsTabs onValueChange={(v) => onChange(v as DepartmentTab)} value={tab}>
      <TabList>
        {DEPARTMENT_TABS.map((key) => (
          <Tab key={key} value={key}>
            {t(`tabs.${key}`)}
          </Tab>
        ))}
      </TabList>
    </DsTabs>
  );
}

function TeamTab({ agents, loading }: { agents: Agent[]; loading: boolean }) {
  const t = useTranslations("departmentDetail");
  return (
    <Stack gap="200">
      <Typography type="labelSm">{t("team.title")}</Typography>
      {loading ? (
        <QueryLoading />
      ) : agents.length === 0 ? (
        <EmptyState
          description={t("team.emptyDescription")}
          glyph="bot"
          title={t("team.emptyTitle")}
        />
      ) : (
        <DataTable
          columns={[
            {
              key: "name",
              label: t("team.colName"),
              width: "lg",
              render: (a) => a.displayName ?? a.name ?? a.id,
            },
            {
              key: "role",
              label: t("team.colRole"),
              width: "flex",
              render: (a) => a.title ?? a.description ?? "",
            },
          ]}
          getRowKey={(a) => a.id}
          rowHref={(a) => `/workforce/agents/${a.id}`}
          rows={agents}
        />
      )}
    </Stack>
  );
}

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
    <DataTable
      columns={[
        { key: "taskId", label: t("subtasks.colTask"), width: "xl" },
        { key: "step", label: t("subtasks.colStep"), width: "xs" },
        {
          key: "state",
          label: t("subtasks.colState"),
          width: "sm",
          render: (s) => t(`state.${s.state}`),
        },
      ]}
      getRowKey={(s) => `${s.taskId}-${s.step ?? 0}`}
      rows={list}
    />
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
    <Stack gap="150">
      <Stack direction="row" justify="between">
        <Typography type="labelSm">{t("tabs.workflows")}</Typography>
        <Button icon="plus" intent="primary" onClick={() => setAdding(true)} size="sm">
          {tWorkflows("addWorkflow")}
        </Button>
      </Stack>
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
      {list.length === 0 && (
        <EmptyState
          description={t("workflows.emptyDescription")}
          glyph="flow"
          title={t("workflows.emptyTitle")}
        />
      )}
      {list.map((p) => (
        <Link href={`/workforce/departments/${departmentId}/workflows/${p.id}`} key={p.id}>
          <Card interactive radius="sm">
            <Container padding="200">
              <Stack gap="100">
                <Typography type="labelSm">{p.name}</Typography>
                <WorkflowStepStrip
                  phases={p.phases.map((ph) => ({
                    label: ph.agent ?? ph.id ?? "?",
                    state: "idle" as StateTone,
                  }))}
                />
              </Stack>
            </Container>
          </Card>
        </Link>
      ))}
    </Stack>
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
