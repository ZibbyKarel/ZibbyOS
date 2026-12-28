import { z } from "zod";
import { AgentIdSchema, AgentModelSchema, AgentThinkingSchema } from "../agents/agent.schema";
import { IsoDateTimeSchema } from "../common.schema";
import { GoalDirectorConfigSchema, GoalEngineSchema } from "./goal-director.schema";
import type { GoalActionType } from "./goal-plan.schema";
import { isCompanyArmed } from "../machine/machine.schema";

/** Which projects a goal covers. `none` = not tied to a project (my PRs, mozek, personal). */
export const GoalScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("projects"), projectIds: z.array(z.string().min(1)).min(1) }),
  z.object({ kind: z.literal("company"), companyId: z.string().min(1) }),
  z.object({ kind: z.literal("all") }),
]);
export type GoalScope = z.infer<typeof GoalScopeSchema>;

/**
 * May this machine tick a goal with this scope? A company scope follows its company; a
 * project scope needs every listed project's company armed (an unknown project counts as
 * company-less); `none`/`all` are not company-owned.
 */
export function isGoalScopeArmed(
  scope: GoalScope,
  projects: readonly { id: string; companyId?: string | null | undefined }[],
  machine: { companies?: readonly string[] | undefined } | null | undefined,
): boolean {
  if (scope.kind === "company") return isCompanyArmed(scope.companyId, machine);
  if (scope.kind !== "projects") return true;
  return scope.projectIds.every((id) =>
    isCompanyArmed(projects.find((p) => p.id === id)?.companyId, machine),
  );
}

export const GoalCadenceSchema = z.object({
  every: z.enum(["day", "weekday", "week", "month"]),
  /** Hour of the day, Europe/Prague. */
  hour: z.number().int().min(0).max(23),
  /** Day of the week, Prague calendar: 0 = Sunday … 6 = Saturday. Only with `every: "week"`; absent = Monday. */
  weekday: z.number().int().min(0).max(6).optional(),
});
export type GoalCadence = z.infer<typeof GoalCadenceSchema>;

export const GoalBudgetSchema = z.object({
  maxRunsPerCycle: z.number().int().positive().optional(),
  maxCostUsdPerCycle: z.number().positive().optional(),
});
export type GoalBudget = z.infer<typeof GoalBudgetSchema>;

/** The autonomy ceiling: only filters what the engine itself starts. */
export const GoalCeilingSchema = z.enum(["tier1", "tier2", "tier3"]);
export type GoalCeiling = z.infer<typeof GoalCeilingSchema>;

/**
 * The plan action kinds a goal's `verbs` may restrict: the ones that start work or reach
 * outside (see `GOAL_ACTION_RESTRICTABLE`). The bookkeeping kinds (`note`, `report`, `wait`,
 * `done`, `park`, `update-checklist`) are always allowed and cannot be listed.
 */
export const GoalVerbSchema = z.enum([
  "start-task",
  "run-loop",
  "pr-action",
  "message",
  "propose",
  "merge",
  "triage-ticket",
] as const satisfies readonly GoalActionType[]);
export type GoalVerb = z.infer<typeof GoalVerbSchema>;

/**
 * Is the goal's mandate over at `now`? Absent `expiresAt` = never. Fails closed: an
 * unparseable value counts as expired.
 */
export function goalExpired(
  goal: { expiresAt?: string | undefined },
  now: Date | number = Date.now(),
): boolean {
  return goal.expiresAt !== undefined && !(Date.parse(goal.expiresAt) > Number(now));
}

export const GoalDirectionalSchema = z.object({
  /** Cap on things ZIBBY may start on its own per month. */
  maxDecisionsPerMonth: z.number().int().min(0),
  checklist: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string().min(1),
      acceptance: z.string().optional(),
      done: z.boolean(),
    }),
  ),
  /** Mozek note holding a feature matrix, if any. */
  matrixNoteId: z.string().min(1).optional(),
});
export type GoalDirectional = z.infer<typeof GoalDirectionalSchema>;

/** A time-boxed permission to merge PRs. Set only through its own token-protected route. */
export const MergeGrantSchema = z.object({
  projectIds: z.array(z.string().min(1)),
  until: IsoDateTimeSchema,
  grantedAt: IsoDateTimeSchema,
});
export type MergeGrant = z.infer<typeof MergeGrantSchema>;

/** A merge grant may run at most this long (spec "Merge grant"). */
export const MERGE_GRANT_MAX_HOURS = 24;

/** `PUT /goals/:id/merge-grant` body; `grantedAt` is set by the server. Strict (422 otherwise). */
export const SetMergeGrantSchema = z
  .object({ projectIds: z.array(z.string().min(1)).min(1), until: IsoDateTimeSchema })
  .strict();
export type SetMergeGrantInput = z.infer<typeof SetMergeGrantSchema>;

/**
 * Transport body of the merge-grant PUT: loose, so a tokenless call is a 401 (not ts-rest's
 * 400) and a bad body reaches the handler's strict parse (422).
 */
export const SetMergeGrantBodySchema = z.object({}).passthrough();

/** Everything the operator may set (no id, no timestamps, no merge grant). */
const GoalInputObject = z.object({
  name: z.string().min(1),
  /** Markdown body: what must be true. */
  outcome: z.string().min(1),
  /** One verifiable sentence. */
  predicate: z.string().min(1).optional(),
  scope: GoalScopeSchema,
  /** One-off goal. Mutually exclusive with `cadence`. */
  deadline: IsoDateTimeSchema.optional(),
  /** Standing goal. Mutually exclusive with `deadline`. */
  cadence: GoalCadenceSchema.optional(),
  /** Standing goal: each cycle's deadline = cycle start + cycleHours. Needs `cadence`. */
  cycleHours: z.number().positive().optional(),
  budget: GoalBudgetSchema.optional(),
  ceiling: GoalCeilingSchema.default("tier2"),
  /**
   * The mandate's allowed verbs: absent = every action the ceiling allows; present = only the
   * listed work kinds (still filtered by the ceiling — both must allow). `triage-ticket` is the
   * exception: it must always be listed.
   */
  verbs: z.array(GoalVerbSchema).min(1).optional(),
  /** The end of the mandate: after it the engine starts nothing for this goal. Absent = no end. */
  expiresAt: IsoDateTimeSchema.optional(),
  /** The operator's switch; presets are created with false. */
  enabled: z.boolean(),
  directional: GoalDirectionalSchema.optional(),
  /** Optional: execute work through a stored loop (maker + verifier). */
  loop: z.object({ loopId: AgentIdSchema }).optional(),
  /** Which brain decides each tick; absent = `planner`. */
  engine: GoalEngineSchema.optional(),
  /** Director tuning (only used with `engine: "director"`). */
  director: GoalDirectorConfigSchema.optional(),
  /** Model tier / effort of the classic planner. */
  plannerModel: AgentModelSchema.optional(),
  plannerEffort: AgentThinkingSchema.optional(),
});

type TimingFields = {
  deadline?: unknown;
  cadence?: { every?: unknown; weekday?: unknown } | undefined;
  cycleHours?: unknown;
};

/** `deadline` xor `cadence`; `cycleHours` only with `cadence`; `cadence.weekday` only with `every: "week"`. */
export function goalTimingIssue(g: TimingFields): string | null {
  if (g.deadline !== undefined && g.cadence !== undefined) {
    return "deadline and cadence are mutually exclusive";
  }
  if (g.cycleHours !== undefined && g.cadence === undefined) {
    return "cycleHours requires cadence";
  }
  if (g.cadence?.weekday !== undefined && g.cadence.every !== "week") {
    return "cadence.weekday requires every: week";
  }
  return null;
}

const timing = (g: TimingFields, ctx: z.RefinementCtx) => {
  const issue = goalTimingIssue(g);
  if (issue) ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue });
};

/** The stored goal. */
export const GoalSchema = GoalInputObject.extend({
  id: AgentIdSchema,
  mergeGrant: MergeGrantSchema.optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
}).superRefine(timing);
export type Goal = z.infer<typeof GoalSchema>;

/** Create body: `id` + the operator fields. Strict, so `mergeGrant` is rejected (422). */
export const CreateGoalSchema = GoalInputObject.extend({ id: AgentIdSchema })
  .strict()
  .superRefine(timing);
export type CreateGoalInput = z.input<typeof CreateGoalSchema>;

/** Optional goal fields a patch may clear by sending `null`. */
export const CLEARABLE_GOAL_FIELDS = [
  "deadline",
  "cadence",
  "cycleHours",
  "predicate",
  "budget",
  "directional",
  "loop",
  "verbs",
  "expiresAt",
] as const;

// `.partial()` keeps zod defaults, so a patch without `ceiling` would reset it to tier2:
// every defaulted input field (only `ceiling` today) gets a default-less optional here.
const GoalPatchObject = GoalInputObject.partial().extend({
  ceiling: GoalCeilingSchema.optional(),
  ...(Object.fromEntries(
    CLEARABLE_GOAL_FIELDS.map((k) => [k, GoalInputObject.shape[k].unwrap().nullable().optional()]),
  ) as {
    [K in (typeof CLEARABLE_GOAL_FIELDS)[number]]: z.ZodOptional<
      z.ZodNullable<ReturnType<(typeof GoalInputObject.shape)[K]["unwrap"]>>
    >;
  }),
});

/** Update body: every operator field optional, clearable ones also nullable. Strict, so `mergeGrant` is rejected (422). */
export const UpdateGoalSchema = GoalPatchObject.strict();
export type UpdateGoalInput = z.infer<typeof UpdateGoalSchema>;

/**
 * Transport bodies for the routes: same fields but passthrough and without the timing
 * refinement, so an unknown key (`mergeGrant`) or a bad combination reaches the handler,
 * which parses with the strict schemas above and answers 422 (not ts-rest's 400).
 */
// `verbs` / `expiresAt` stay loose here too: a bad entry is the handler's 422, not a 400.
const looseMandate = { verbs: z.unknown().optional(), expiresAt: z.unknown().optional() };
export const CreateGoalBodySchema = GoalInputObject.extend({ id: AgentIdSchema })
  .extend(looseMandate)
  .passthrough();
export const UpdateGoalBodySchema = GoalPatchObject.extend(looseMandate).passthrough();
