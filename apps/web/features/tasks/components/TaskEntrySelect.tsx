"use client";
import { SelectField } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useDepartmentLookup } from "../../departments/useDepartmentLookup";
import { type TaskTarget, targetKey } from "../task";

export const ENTRY_AUTO = "auto";

export interface TaskEntrySelectProps {
  /** `ENTRY_AUTO` (classify) or a department id. */
  entry: string;
  /** An `@`-mentioned target: it IS the entry while present, so the select mirrors it. */
  mention?: TaskTarget;
  /** Fired with the picked value (an `ENTRY_AUTO` / department id / the mirrored mention key). */
  onPick: (value: string) => void;
}

/**
 * The "entry" select of the new-task form: auto-classify, or an explicit department (the hard
 * override of the classifier). A department mention lands on its existing option; an agent or
 * workflow mention gets one injected option.
 */
export function TaskEntrySelect({ entry, mention, onPick }: TaskEntrySelectProps) {
  const t = useTranslations("tasksWork");
  const departments = useDepartmentLookup();
  const mentionOption =
    mention && mention.kind !== "department"
      ? { value: targetKey(mention), label: mention.name }
      : undefined;
  const value = !mention ? entry : mention.kind === "department" ? mention.id : targetKey(mention);
  return (
    <SelectField
      label={t("new.field.entry")}
      onValueChange={(next) => {
        if (mentionOption && next === mentionOption.value) return;
        onPick(next);
      }}
      options={[
        { value: ENTRY_AUTO, label: t("new.entry.auto") },
        ...departments.list.map((d) => ({ value: d.id, label: d.name })),
        ...(mentionOption ? [mentionOption] : []),
      ]}
      value={value}
    />
  );
}
