"use client";

import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  CommandPalette,
  type CommandPaletteGroup,
  type CommandPaletteItem,
  type IconName,
  useResolvedTheme,
} from "@zibby/design-system";
import { useApprovalsQuery, useApproveMutation } from "../../approvals";
import { HIGH_RISK_TYPES } from "../../approvals/approval";
import { useAppearance } from "../../../state/appearance";
import { useDepartmentsQuery } from "../../departments/queries";
import { useAgentsQuery } from "../../agents/queries";
import { useTaskParentsInfiniteQuery } from "../../tasks/queries";
import { useNewTask } from "../../tasks";
import { useGoalsQuery } from "../../goals/queries";
import { useCompaniesQuery } from "../../companies/queries";
import { useTeamsQuery } from "../../teams/queries";
import { useProjectsQuery } from "../../projects/queries";
import { useWorkflowsQuery } from "../../workflows/queries";
import { useSkillsQuery } from "../../skills/queries";
import { useMcpServersQuery } from "../../mcp/queries";
import { useHooksQuery } from "../../hooks/queries";
import { useCommandsQuery } from "../../commands/queries";
import { useAutomationsQuery } from "../../automations/queries";
import { useMemorySearchQuery } from "../../knowledge/queries";
import { useOptionalChat } from "../../chat";
import { buildCommandPaletteIndex } from "../buildIndex";
import { groupAndFilterEntries } from "../filterEntries";
import { useCommandPaletteLabels } from "../hooks/useCommandPaletteLabels";
import type {
  CommandPaletteEntry,
  CommandPaletteEntryKind,
  CommandPaletteGroupKey,
} from "../types";

/** Entity buckets that render as one merged "Go to" group (the row's kind label says which). */
const GO_TO_GROUPS: ReadonlySet<CommandPaletteGroupKey> = new Set([
  "departments",
  "agents",
  "tasks",
  "goals",
  "companies",
  "teams",
  "projects",
  "workflows",
  "registries",
  "automations",
]);

/** Leading glyph per row kind. */
const KIND_ICON: Record<CommandPaletteEntryKind, IconName> = {
  department: "building",
  agent: "bot",
  task: "tasks",
  goal: "compass",
  company: "portfolio",
  team: "users",
  project: "folder",
  workflow: "flow",
  skill: "spark",
  mcp: "server",
  hook: "bolt",
  command: "terminal",
  automation: "clock",
  note: "doc",
  setting: "gear",
  gate: "shield",
  action: "play",
};

export interface CommandPaletteLoadedProps {
  query: string;
  onQueryChange: (query: string) => void;
  onOpenChange: (open: boolean) => void;
  /** Opens the shared `?approval=` sheet (the same one the "NEEDS YOU" rail
   * uses) — "Approve next" routes a high-risk pick there instead of quick
   * -approving it, never bypassing the approval floor. */
  onOpenApproval: (id: string) => void;
  ariaLabel: string;
  placeholder: string;
  emptyLabel: string;
}

/**
 * Only mounted while the palette is open (see `CommandPaletteHost`) — every
 * hook below is therefore only ever subscribed while `⌘K` is on screen, which
 * is how "queries only fire while the palette is open" is achieved without
 * threading an `enabled` option through hooks that don't already take one.
 */
export function CommandPaletteLoaded({
  query,
  onQueryChange,
  onOpenChange,
  onOpenApproval,
  ariaLabel,
  placeholder,
  emptyLabel,
}: CommandPaletteLoadedProps) {
  const router = useRouter();
  const t = useTranslations("commandPalette");
  const { open: openNewTask } = useNewTask();
  const labels = useCommandPaletteLabels();
  const { setTheme } = useAppearance();
  // Flip what is on screen, not the raw choice — `system` resolves via the OS.
  const resolvedTheme = useResolvedTheme();
  const chat = useOptionalChat();

  const { data: departments } = useDepartmentsQuery();
  const { data: agents } = useAgentsQuery();
  const { data: tasks } = useTaskParentsInfiniteQuery({});
  const { data: goals } = useGoalsQuery();
  const { data: companies } = useCompaniesQuery();
  const { data: teams } = useTeamsQuery();
  const { data: projects } = useProjectsQuery();
  const { data: workflows } = useWorkflowsQuery();
  const { data: skills } = useSkillsQuery();
  const { data: mcpServers } = useMcpServersQuery();
  const { data: hooks } = useHooksQuery();
  const { data: commands } = useCommandsQuery();
  const { data: automations } = useAutomationsQuery();
  const { data: memoryHits, isFetching: memoryLoading } = useMemorySearchQuery(query);
  const { data: approvals } = useApprovalsQuery();
  const approve = useApproveMutation();

  const pendingApprovals = useMemo(() => approvals ?? [], [approvals]);
  const oldestApproval = useMemo(
    () =>
      pendingApprovals.reduce<(typeof pendingApprovals)[number] | undefined>((oldest, a) => {
        if (!oldest) return a;
        return Date.parse(a.requestedAt) < Date.parse(oldest.requestedAt) ? a : oldest;
      }, undefined),
    [pendingApprovals],
  );

  const entries = useMemo<CommandPaletteEntry[]>(
    () =>
      buildCommandPaletteIndex(
        {
          departments: (departments ?? []).map((d) => ({ id: d.id, name: d.name })),
          agents: (agents ?? []).map((a) => ({
            id: a.id,
            name: a.displayName ?? a.name ?? a.id,
            department: a.departments?.[0],
          })),
          tasks: (tasks ?? []).map((t) => ({ id: t.id, title: t.title, department: t.department })),
          goals: (goals ?? []).map((g) => ({ id: g.id, name: g.name })),
          companies: (companies ?? []).map((c) => ({ id: c.id, name: c.name })),
          teams: (teams ?? []).map((t) => ({ id: t.id, name: t.name })),
          projects: (projects ?? []).map((p) => ({ id: p.id, name: p.name })),
          workflows: (workflows ?? []).map((p) => ({
            id: p.id,
            name: p.name,
            department: p.department,
          })),
          skills: (skills ?? []).map((s) => ({ id: s.id, name: s.name })),
          mcpServers: (mcpServers ?? []).map((m) => ({ id: m.id, name: m.name })),
          hooks: (hooks ?? []).map((h) => ({ id: h.id, name: h.name, event: h.event })),
          commands: (commands ?? []).map((c) => ({ id: c.id, description: c.description })),
          automations: (automations ?? []).map((a) => ({ id: a.id, name: a.name })),
          notes: (memoryHits?.results ?? []).map((hit) => ({
            id: hit.id,
            title: hit.title,
            snippet: hit.snippet,
          })),
          hasPendingApproval: pendingApprovals.length > 0,
        },
        labels,
      ),
    [
      departments,
      agents,
      tasks,
      goals,
      companies,
      teams,
      projects,
      workflows,
      skills,
      mcpServers,
      hooks,
      commands,
      automations,
      memoryHits,
      pendingApprovals.length,
      labels,
    ],
  );

  const groups = useMemo<CommandPaletteGroup[]>(() => {
    const toItem = (entry: CommandPaletteEntry): CommandPaletteItem => ({
      id: entry.id,
      kind: labels.kind[entry.kind],
      icon: KIND_ICON[entry.kind],
      label: entry.label,
      meta: entry.meta,
      href: entry.href,
      onSelect: () => {
        if (entry.actionId === "new-task") {
          openNewTask();
          return;
        }
        if (entry.actionId === "approve-next") {
          if (!oldestApproval) return;
          const highRisk =
            oldestApproval.riskType != null && HIGH_RISK_TYPES.has(oldestApproval.riskType);
          // A download batch is decided with its files and folder, in the sheet.
          if (highRisk || oldestApproval.kind === "download-batch") {
            onOpenApproval(oldestApproval.id);
          } else {
            approve.mutate({ params: { id: oldestApproval.id }, body: {} });
          }
          return;
        }
        if (entry.actionId === "toggle-theme") {
          // A resolved light/dark toggle — `system` collapses to `dark` on
          // the first press, mirroring the common command-palette
          // convention (the full 3-way picker lives in
          // `/system/settings/appearance`).
          setTheme(resolvedTheme === "light" ? "dark" : "light");
          return;
        }
        if (entry.href) router.push(entry.href);
      },
    });
    const goTo: CommandPaletteItem[] = [];
    const out: CommandPaletteGroup[] = [];
    let goToIndex = -1;
    for (const { group, entries: groupEntries } of groupAndFilterEntries(entries, query)) {
      const items = groupEntries.map(toItem);
      if (GO_TO_GROUPS.has(group)) {
        if (goToIndex < 0) goToIndex = out.push({ label: t("group.goTo"), items: goTo }) - 1;
        goTo.push(...items);
      } else {
        out.push({ label: labels.group[group], items });
      }
    }
    // Last row (the only one when nothing matches): open Zibby with the query as a draft.
    // Prefill only — sending stays the operator's own action in the composer.
    const ask = query.trim();
    if (ask && chat) {
      out.push({
        label: t("group.zibby"),
        items: [
          {
            id: "ask-zibby",
            kind: t("kind.zibby"),
            icon: "spark",
            label: t("askZibby", { query: ask }),
            onSelect: () => {
              chat.setInitialText(ask);
              chat.open();
            },
          },
        ],
      });
    }
    return out;
  }, [
    chat,
    t,
    entries,
    query,
    labels,
    router,
    openNewTask,
    oldestApproval,
    approve,
    onOpenApproval,
    resolvedTheme,
    setTheme,
  ]);

  return (
    <CommandPalette
      open
      ariaLabel={ariaLabel}
      emptyHint={t("emptyHint")}
      emptyLabel={emptyLabel}
      groups={groups}
      hintLabels={{ select: t("hintSelect"), open: t("hintOpen"), close: t("hintClose") }}
      loading={memoryLoading}
      onOpenChange={onOpenChange}
      onQueryChange={onQueryChange}
      placeholder={placeholder}
      query={query}
    />
  );
}
