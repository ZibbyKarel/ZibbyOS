"use client";

import {
  Button,
  CodeTile,
  Container,
  DataTable,
  Tabs as DsTabs,
  EngineBadge,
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
import type { Agent, DepartmentId, DepartmentUsage, RosterIntegrationRef } from "@zibby/contracts";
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
import { accountHref } from "../../integrations/accountHref";
import { ActivityFeed } from "../../activity/components/ActivityFeed/ActivityFeed";
import { useActivitySummary } from "../../activity/useActivitySummary";
import { departmentSpendToday } from "../../ledger/departmentSpend";
import { useRunsQuery } from "../../runs/queries/useRunsQuery";
import { useCreateWorkflowMutation, useWorkflowsQuery } from "../../workflows";
import { NewWorkflowDialog } from "../../workflows/components/NewWorkflowDialog/NewWorkflowDialog";
import { DEPARTMENT_TABS, type DepartmentTab } from "../departmentTabs";
import {
  useDepartmentActivityQuery,
  useDepartmentQuery,
  useDepartmentRosterQuery,
  useDepartmentSubtasksQuery,
  useDepartmentUsageQuery,
} from "../queries";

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
  const usageQuery = useDepartmentUsageQuery(departmentId);
  const rosterQuery = useDepartmentRosterQuery(departmentId);
  const runsQuery = useRunsQuery();

  if (departmentQuery.isError) return <QueryError onRetry={() => void departmentQuery.refetch()} />;
  if (departmentQuery.isPending || !departmentQuery.data) return <QueryLoading />;

  const department = departmentQuery.data;
  const agents = (agentsQuery.data ?? []).filter((a) => a.departments?.includes(departmentId));
  const subtasks = subtasksQuery.data ?? [];
  const openSubtasks = subtasks.filter((s) => s.state !== "done").length;
  const workflows = (workflowsQuery.data ?? []).filter((p) => p.department === departmentId);

  const today = departmentSpendToday(runsQuery.runs).get(departmentId as DepartmentId);
  // No number until the run feed is in: a loading or failed feed must not read as zero.
  const runsKnown = !runsQuery.isPending && !runsQuery.isError;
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
    // Only task-dispatched runs carry a department stamp, so these count what was routed here.
    ...(runsKnown
      ? [
          { id: "runsToday", label: t("kpiRunsToday"), value: today?.runs ?? 0 },
          {
            id: "spendToday",
            label: t("kpiSpendToday"),
            value: `$${(today?.spendUsd ?? 0).toFixed(2)}`,
          },
        ]
      : []),
  ];

  const usage = usageQuery.data;
  const rosterIntegrations = rosterQuery.data?.integrations ?? [];
  // Names for the "used by" column, resolved from the catalogs the screen already loads.
  const nameOf = new Map<string, string>();
  for (const a of agentsQuery.data ?? []) nameOf.set(a.id, a.displayName ?? a.name ?? a.id);
  for (const w of workflowsQuery.data ?? []) nameOf.set(w.id, w.name);

  const counts: Partial<Record<DepartmentTab, number>> = {
    team: agents.length,
    subtasks: subtasks.length,
    workflows: workflows.length,
    ...(usage && {
      skills: usage.skills.length,
      integrations: rosterIntegrations.length + usage.mcp.length,
      automations: usage.automations.length,
    }),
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

          {tab === "team" && (
            <>
              <TeamTab agents={agents} loading={agentsQuery.isPending} />
              <ActivityPanel departmentId={departmentId} />
            </>
          )}
          {tab === "subtasks" && (
            <SubtasksTab loading={subtasksQuery.isPending} subtasks={subtasks} />
          )}
          {tab === "workflows" && (
            <WorkflowsTab departmentId={departmentId} workflows={workflows} />
          )}
          {tab === "skills" &&
            (usage?.skills.length ? (
              <UsageRefsPanel kind="skills" nameOf={nameOf} refs={usage.skills} />
            ) : (
              <RegistryLinkTab kind="skills" />
            ))}
          {tab === "integrations" &&
            (rosterIntegrations.length || usage?.mcp.length ? (
              <Stack gap="250">
                {rosterIntegrations.length > 0 && (
                  <IntegrationsPanel integrations={rosterIntegrations} />
                )}
                {usage?.mcp.length ? (
                  <UsageRefsPanel kind="mcp" nameOf={nameOf} refs={usage.mcp} />
                ) : null}
              </Stack>
            ) : (
              <RegistryLinkTab kind="mcp" />
            ))}
          {tab === "automations" &&
            (usage?.automations.length ? (
              <AutomationsPanel automations={usage.automations} nameOf={nameOf} />
            ) : (
              <RegistryLinkTab kind="automations" />
            ))}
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
                <EngineBadge engine={a.engine}>
                  <Monogram name={a.displayName ?? a.name ?? a.id} size="sm" />
                </EngineBadge>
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

const REGISTRY_ROUTE: Record<"skills" | "mcp" | "automations" | "hooks", Route> = {
  skills: "/system/registries/skills" as Route,
  mcp: "/system/registries/mcp" as Route,
  hooks: "/system/registries/hooks" as Route,
  automations: "/work/automations",
};

/** "Manage in registry →" — the same route the empty stub links to. */
function RegistryLinkButton({ kind }: { kind: keyof typeof REGISTRY_ROUTE }) {
  const t = useTranslations("departmentDetail");
  const router = useRouter();
  return (
    <Button intent="ghost" onClick={() => router.push(REGISTRY_ROUTE[kind])} size="sm">
      {t("registryLink")}
    </Button>
  );
}

function UsedBy({ ids, nameOf }: { ids: string[]; nameOf: Map<string, string> }) {
  return (
    <Typography truncate type="note" variant="secondary">
      {ids.map((id) => nameOf.get(id) ?? id).join(", ")}
    </Typography>
  );
}

/** Skills or MCP servers the department's agents/workflows reference, each linking to its
 * registry detail. Read-only: assignment still happens on the agent / workflow. */
function UsageRefsPanel({
  kind,
  refs,
  nameOf,
}: {
  kind: "skills" | "mcp";
  refs: DepartmentUsage["skills"];
  nameOf: Map<string, string>;
}) {
  const t = useTranslations("departmentDetail");
  return (
    <Panel header={t(`usage.${kind}Title`)} headerEnd={<RegistryLinkButton kind={kind} />}>
      <DataTable
        columns={[
          {
            key: "id",
            label: t("usage.colName"),
            width: "lg",
            render: (r) => (
              <Typography mono truncate type="note">
                {r.id}
              </Typography>
            ),
          },
          {
            key: "usedBy",
            label: t("usage.colUsedBy"),
            width: "flex",
            render: (r) => <UsedBy ids={[...r.agentIds, ...r.workflowIds]} nameOf={nameOf} />,
          },
        ]}
        getRowKey={(r) => r.id}
        rowHref={(r) => `/system/registries/${kind}/${encodeURIComponent(r.id)}`}
        rows={refs}
      />
      <Container padding={["100", "200"]}>
        <Typography type="label" variant="tertiary">
          {t(`usage.${kind}Footer`)}
        </Typography>
      </Container>
    </Panel>
  );
}

/** The department's integrations from its roster (ops and comms only), linking to the account. */
function IntegrationsPanel({ integrations }: { integrations: RosterIntegrationRef[] }) {
  const t = useTranslations("departmentDetail");
  return (
    <Panel header={t("usage.integrationsTitle")}>
      <DataTable
        columns={[
          {
            key: "name",
            label: t("usage.colName"),
            width: "flex",
            render: (i) => (
              <Typography truncate type="note" weight="medium">
                {i.name ?? i.id}
              </Typography>
            ),
          },
          {
            key: "kind",
            label: t("usage.colKind"),
            width: "md",
            render: (i) => (
              <Typography mono type="note" variant="tertiary">
                {i.kind}
              </Typography>
            ),
          },
        ]}
        getRowKey={(i) => i.id}
        // The roster ref carries no company id, so this is the generic account detail route.
        rowHref={(i) => accountHref(i)}
        rows={integrations}
      />
    </Panel>
  );
}

/** Automations that target a department agent, workflow or the department itself. State is
 * read-only (dot + word); switching one on or off stays on the automation's own page. */
function AutomationsPanel({
  automations,
  nameOf,
}: {
  automations: DepartmentUsage["automations"];
  nameOf: Map<string, string>;
}) {
  const t = useTranslations("departmentDetail");
  return (
    <Panel header={t("tabs.automations")} headerEnd={<RegistryLinkButton kind="automations" />}>
      <DataTable
        columns={[
          {
            key: "name",
            label: t("usage.colName"),
            width: "flex",
            render: (a) => (
              <Typography truncate type="note" weight="medium">
                {a.name ?? a.id}
              </Typography>
            ),
          },
          {
            key: "target",
            label: t("usage.colRunsAs"),
            width: "lg",
            render: (a) => (
              <Typography truncate type="note" variant="secondary">
                {a.via === "department"
                  ? t("usage.viaDepartment")
                  : (nameOf.get(a.targetId) ?? a.targetId)}
              </Typography>
            ),
          },
          {
            key: "state",
            label: t("subtasks.colState"),
            width: "sm",
            render: (a) => (
              <Stack align="center" direction="row" gap="75">
                <StatusDot tone={a.enabled ? "done" : "idle"} />
                <Typography type="note" variant={a.enabled ? "primary" : "secondary"}>
                  {a.enabled ? t("usage.on") : t("usage.off")}
                </Typography>
              </Stack>
            ),
          },
        ]}
        getRowKey={(a) => a.id}
        rowHref={(a) => `/work/automations/${encodeURIComponent(a.id)}`}
        rows={automations}
      />
    </Panel>
  );
}

/** What was dispatched to this department recently (only dispatch entries carry one). */
function ActivityPanel({ departmentId }: { departmentId: string }) {
  const summaryOf = useActivitySummary();
  const t = useTranslations("departmentDetail");
  const { data = [] } = useDepartmentActivityQuery(departmentId);
  return (
    <Panel header={t("activity.title")} padding="200">
      {data.length === 0 ? (
        <Typography type="note" variant="tertiary">
          {t("activity.empty")}
        </Typography>
      ) : (
        <ActivityFeed items={data} limit={12} summaryOf={summaryOf} />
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
