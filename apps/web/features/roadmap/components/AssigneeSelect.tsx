"use client";

import type { TaskTarget } from "@zibby/contracts";
import { SelectField } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useAgentsQuery } from "../../agents/queries";
import { targetKey } from "../../tasks/task";
import { useWorkflowsQuery } from "../../workflows/queries";

/** `targetKey` never yields this, so it can stand for "no assignee". */
const AUTOMATIC = "auto";

export interface AssigneeSelectProps {
  value?: TaskTarget;
  /** `undefined` = automatic routing. */
  onChange: (value: TaskTarget | undefined) => void;
}

/** Who should do a ticket: automatic, a workflow or an agent. */
export function AssigneeSelect({ value, onChange }: AssigneeSelectProps) {
  const t = useTranslations("roadmap.assignee");
  const { data: workflows = [] } = useWorkflowsQuery();
  const { data: agents = [] } = useAgentsQuery();

  const targets: TaskTarget[] = [
    ...workflows.map((w) => ({ kind: "workflow" as const, id: w.id, name: w.name })),
    ...agents.map((a) => ({ kind: "agent" as const, id: a.id, name: a.name ?? a.id })),
  ];
  // A stored target that left the catalog (or a kind not listed here) still shows its name.
  if (value && !targets.some((target) => targetKey(target) === targetKey(value))) {
    targets.push(value);
  }

  const label = (target: TaskTarget) =>
    target.kind === "workflow" || target.kind === "agent"
      ? t(target.kind, { name: target.name })
      : target.name;

  return (
    <SelectField
      label={t("label")}
      onValueChange={(key) => onChange(targets.find((target) => targetKey(target) === key))}
      options={[
        { value: AUTOMATIC, label: t("automatic") },
        ...targets.map((target) => ({ value: targetKey(target), label: label(target) })),
      ]}
      value={value ? targetKey(value) : AUTOMATIC}
    />
  );
}
