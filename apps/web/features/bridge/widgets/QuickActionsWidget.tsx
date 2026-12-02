"use client";

import type { QuickAction, QuickActionTarget } from "@zibby/contracts";
import { ActionPalette, ActionPill, ActionPillAdd } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAgentsQuery } from "../../agents/queries";
import { useResolvedQuickActions } from "../../quick-actions/useResolvedQuickActions";
import {
  type UpdateQuickActions,
  useUpdateQuickActions,
} from "../../quick-actions/useUpdateQuickActions";
import { useNewTask } from "../../tasks/TaskContext";
import { toClientTarget } from "../../tasks/task";
import { useCreateTaskMutation } from "../../tasks/mutations";
import { useWorkflowsQuery } from "../../workflows/queries";
import { type NamedEntity, QuickActionForm } from "./QuickActionForm";
import type { BridgeWidgetProps } from "./registry";
import { useWidgetReport } from "./useWidgetReport";

export enum QuickActionsWidgetTestId {
  Run = "quick-actions-run",
  Remove = "quick-actions-remove",
  /** The dashed "Add" pill at the end of the palette. */
  Add = "quick-actions-add-pill",
}

const newId = () => `qa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * Quick actions: operator-saved one-click tasks. The play glyph enqueues the stored task straight into
 * the run queue (createTask); clicking the label opens the new-task sheet pre-filled with the action; while the header `+` toggle is on, a row offers Remove and an add form appears below.
 */
export function QuickActionsWidget({
  widget,
  adding,
  onEmptyChange,
  onCountChange,
  selection,
}: BridgeWidgetProps) {
  const query = useResolvedQuickActions();
  const agentsQuery = useAgentsQuery();
  const workflowsQuery = useWorkflowsQuery();
  const t = useTranslations("bridge.widgets.quickActions");
  const actions = useMemo(() => query.data ?? [], [query.data]);
  const agents = agentsQuery.data;
  const workflows = workflowsQuery.data;
  const { update, pending } = useUpdateQuickActions(actions);
  // The dashed "Add" pill and the header `+` toggle both open the add form.
  const [formOpen, setFormOpen] = useState(false);
  const showForm = adding || formOpen;

  // `failed`: the dashed Add pill is always there, so the widget must never collapse as empty.
  useWidgetReport(
    { loading: query.isPending, count: actions.length, you: 0, failed: true },
    { onEmptyChange, onCountChange },
  );

  return (
    <>
      <ActionPalette>
        {actions.map((a) => (
          <QuickActionRow
            action={a}
            adding={adding}
            agents={agents}
            key={a.id}
            pending={pending}
            rowKey={`${widget.id}:${a.id}`}
            selected={selection?.key === `${widget.id}:${a.id}`}
            update={update}
            workflows={workflows}
          />
        ))}
        {adding ? null : (
          <ActionPillAdd
            data-testid={QuickActionsWidgetTestId.Add}
            onClick={() => setFormOpen((o) => !o)}
          >
            {t("add")}
          </ActionPillAdd>
        )}
      </ActionPalette>
      {showForm ? (
        <QuickActionForm
          agents={agents ?? []}
          disabled={actions.length >= MAX_ACTIONS}
          onCancel={adding ? undefined : () => setFormOpen(false)}
          onSubmit={(values, done) =>
            update(
              (latest) => [...latest, { id: newId(), ...values }],
              () => {
                done();
                setFormOpen(false);
              },
            )
          }
          pending={pending}
          submitLabel={t("add")}
          workflows={workflows ?? []}
        />
      ) : null}
    </>
  );
}

/** Visible hide of the "Queued" hint after a run. */
const QUEUED_MS = 5000;
const MAX_ACTIONS = 50;

interface QuickActionRowProps {
  action: QuickAction;
  agents: NamedEntity[] | undefined;
  workflows: NamedEntity[] | undefined;
  adding: boolean;
  pending: boolean;
  rowKey: string;
  selected: boolean;
  update: UpdateQuickActions;
}

function QuickActionRow({
  action: a,
  agents,
  workflows,
  adding,
  pending,
  rowKey,
  selected,
  update,
}: QuickActionRowProps) {
  const t = useTranslations("bridge.widgets.quickActions");
  const create = useCreateTaskMutation();
  const { open: openNewTask } = useNewTask();
  const [queued, setQueued] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  // The stored target name may be stale: prefer the live catalog entry; once both catalogs
  // have loaded, a target that is gone disables Run.
  const catalog = a.target?.kind === "workflow" ? workflows : agents;
  const live = a.target ? catalog?.find((x) => x.id === a.target?.id) : undefined;
  const loaded = agents !== undefined && workflows !== undefined;
  const missing = a.target !== undefined && loaded && !live;
  const target: QuickActionTarget | undefined =
    a.target && live ? { ...a.target, name: live.name ?? a.target.name } : a.target;

  const run = () => {
    clearTimeout(timer.current);
    setQueued(false);
    create.mutate(
      {
        body: {
          title: a.label,
          text: a.text,
          ...(target ? { target } : {}),
          ...(a.immediate ? { immediate: true } : {}),
        },
      },
      {
        onSuccess: () => {
          setQueued(true);
          timer.current = setTimeout(() => setQueued(false), QUEUED_MS);
        },
      },
    );
  };

  return (
    <ActionPill
      label={a.label}
      leadDisabled={adding ? pending : create.isPending || missing}
      leadIcon={adding ? "trash" : "play"}
      leadLabel={adding ? t("removeLabel", { label: a.label }) : t("runLabel", { label: a.label })}
      leadTestId={adding ? QuickActionsWidgetTestId.Remove : QuickActionsWidgetTestId.Run}
      onLead={adding ? () => update((latest) => latest.filter((x) => x.id !== a.id)) : run}
      onOpen={
        adding
          ? undefined
          : () =>
              openNewTask({
                title: a.label,
                text: a.text,
                ...(target ? { target: toClientTarget(target) } : {}),
              })
      }
      rowKey={rowKey}
      selected={selected}
      sub={queued ? t("queued") : missing ? t("targetMissing") : (target?.name ?? t("auto"))}
    />
  );
}
