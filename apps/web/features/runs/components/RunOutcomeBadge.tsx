import type { RunOutcome } from "@zibby/contracts";
import { Tag, type TagTone } from "@zibby/design-system";
import { useTranslations } from "next-intl";

export enum RunOutcomeBadgeTestId {
  Root = "run-outcome-badge",
}

const OUTCOME_TONE: Record<RunOutcome, TagTone> = {
  "pr-opened": "done",
  "no-change-needed": "neutral",
  "needs-decision": "blocked",
  failed: "error",
};

export interface RunOutcomeBadgeProps {
  outcome: RunOutcome;
  size?: "sm" | "md";
}

/** What a finished run came to — distinct from its status (`done` only says the workflow ended). */
export function RunOutcomeBadge({ outcome, size = "sm" }: RunOutcomeBadgeProps) {
  const t = useTranslations("runs.outcome");
  return (
    <Tag
      uppercase
      data-testid={RunOutcomeBadgeTestId.Root}
      size={size}
      tone={OUTCOME_TONE[outcome]}
    >
      {t(outcome)}
    </Tag>
  );
}
