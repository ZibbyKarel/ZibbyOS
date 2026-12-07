import { z } from "zod";

/**
 * Autonomy (redesign v2, replaces the Phase 4 `level off|full` switch). Every capability has one
 * level per company/team/project: `manual` (ZIBBY doesn't do it), `semi` (ZIBBY picks the work up and
 * prepares it, the outcome waits for the operator's approval) or `auto` (ZIBBY also approves its
 * own outcome and reports it: Tier 2). `paused` is the emergency brake over the whole table:
 * nothing new starts and nothing is sent. Never-rules and merge are not affected by any level.
 */
export const AutomationLevelSchema = z.enum(["manual", "semi", "auto"]);
export type AutomationLevel = z.infer<typeof AutomationLevelSchema>;

/** manual < semi < auto: raising a cell needs the operator token, lowering never does. */
export const AUTOMATION_LEVEL_RANK: Readonly<Record<AutomationLevel, number>> = {
  manual: 0,
  semi: 1,
  auto: 2,
};
