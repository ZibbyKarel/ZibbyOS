"use client";

import type {
  BlackboardRecordType,
  BlackboardRecordView,
  BlackboardStatus,
} from "@zibby/contracts";
import { Chip, Icon, type IconName, type StateTone } from "@zibby/design-system";
import { useTranslations } from "next-intl";

/** Type to state tone; the icon and label carry the type too, colour is never alone. */
export const TYPE_LOOK: Record<BlackboardRecordType, { tone: StateTone; icon: IconName }> = {
  working: { tone: "working", icon: "run" },
  need: { tone: "blocked", icon: "warn" },
  question: { tone: "thinking", icon: "help" },
  answer: { tone: "done", icon: "chat" },
  finding: { tone: "idle", icon: "search" },
  insight: { tone: "done", icon: "brain" },
};

const STATUS_TONE: Record<Exclude<BlackboardStatus, "open">, StateTone> = {
  answered: "done",
  resolved: "done",
  expired: "idle",
  promoted: "done",
};

export function TypeChip({ type }: { type: BlackboardRecordType }) {
  const t = useTranslations("blackboard.type");
  const look = TYPE_LOOK[type];
  return (
    <Chip tone={look.tone}>
      <Icon aria-hidden name={look.icon} size="xs" />
      {t(type)}
    </Chip>
  );
}

/** Says why a record is no longer open, or that it waits for the nightly save. */
export function StatusChips({ record }: { record: BlackboardRecordView }) {
  const t = useTranslations("blackboard");
  return (
    <>
      {record.status !== "open" && (
        <Chip tone={STATUS_TONE[record.status]}>{t(`status.${record.status}`)}</Chip>
      )}
      {record.pinned && record.status !== "promoted" && <Chip tone="wait">{t("pinned")}</Chip>}
    </>
  );
}
