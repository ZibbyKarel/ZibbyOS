import type { Decision, GlobalGateRule } from "@zibby/contracts";
import { Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { MatcherText } from "./RuleParts";

export interface RuleTooltipContentProps {
  decision: Decision;
  /** The catalog rule; absent when only a verb is known. */
  rule?: GlobalGateRule;
  /** The matched action when there is no rule (no rule). */
  verb?: string;
}

/** Tooltip body of a gate badge: description, what it matches, what the decision means. */
export function RuleTooltipContent({ decision, rule, verb }: RuleTooltipContentProps) {
  const t = useTranslations("gates");
  const first = rule?.match[0];
  return (
    <Stack gap="50">
      {rule?.desc && (
        <Typography size="xs" type="note">
          {rule.desc}
        </Typography>
      )}
      {first ? (
        <MatcherText andLabel={t("and")} match={[first]} />
      ) : (
        <Typography mono size="sm" type="note">
          {verb}
        </Typography>
      )}
      <Typography size="xs" type="note" variant="tertiary">
        {t(`decisionHelp.${decision}`)}
      </Typography>
    </Stack>
  );
}
