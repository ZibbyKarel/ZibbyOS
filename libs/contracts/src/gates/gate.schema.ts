import { z } from "zod";

/**
 * Risk is a property of (action, arguments/target, context), not of an entity —
 * `git push` to `feature/*` is harmless, `git push --force main` is not. A gate
 * rule is the unit of decision: a set of AND-ed match conditions → a decision
 * (→ a resolve tree, only for `ask`). Every rule is computed from the autonomy actions
 * (the "Úrovně autonomie" table); nothing else gates.
 */

/** One match condition. A rule's `match` array is AND-ed (all must hold). */
export const MatchConditionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("tool"), tool: z.string().min(1) }),
  z.object({
    type: z.literal("action"),
    action: z.string().min(1),
    /** Optional target qualifier, e.g. a branch for `git.push`. `*` / omitted = any. */
    branch: z.string().optional(),
  }),
  z.object({
    type: z.literal("threshold"),
    metric: z.string().min(1),
    op: z.enum(["gt", "gte", "lt", "lte", "eq"]),
    value: z.number(),
  }),
  z.object({ type: z.literal("scope"), scope: z.string().min(1) }),
  z.object({ type: z.literal("context"), context: z.string().min(1) }),
]);
export type MatchCondition = z.infer<typeof MatchConditionSchema>;

/** What a matched rule does. `ask` pauses for resolution; the rest are immediate. */
export const DecisionSchema = z.enum(["allow", "notify", "ask", "deny"]);
export type Decision = z.infer<typeof DecisionSchema>;

/**
 * How an `ask` is resolved. Leaves are a human, an automated check (e.g. CI), or a
 * reviewing agent; `all`/`any` combine them. Recursive — defined with `z.lazy`.
 */
export type Resolve =
  | { type: "human" }
  | { type: "check"; check: string }
  | { type: "agent"; agent: string }
  | { type: "all"; all: Resolve[] }
  | { type: "any"; any: Resolve[] };

export const ResolveSchema: z.ZodType<Resolve> = z.lazy(() =>
  z.union([
    z.object({ type: z.literal("human") }),
    z.object({ type: z.literal("check"), check: z.string().min(1) }),
    z.object({ type: z.literal("agent"), agent: z.string().min(1) }),
    z.object({ type: z.literal("all"), all: z.array(ResolveSchema).min(1) }),
    z.object({ type: z.literal("any"), any: z.array(ResolveSchema).min(1) }),
  ]),
);

/** Refinement shared by rule shapes: `resolve` exists iff the decision is `ask`. */
function refineResolve(
  rule: { decision: Decision; resolve?: Resolve },
  ctx: z.RefinementCtx,
): void {
  if (rule.decision === "ask" && !rule.resolve) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "an 'ask' rule needs a resolve",
      path: ["resolve"],
    });
  }
  if (rule.decision !== "ask" && rule.resolve) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "resolve is only valid on 'ask'",
      path: ["resolve"],
    });
  }
}

/** An evaluated rule: always a computed system rule (`locked`, the floor). */
export const GateRuleSchema = z
  .object({
    id: z.string().min(1),
    source: z.literal("system"),
    locked: z.boolean(),
    match: z.array(MatchConditionSchema).min(1),
    decision: DecisionSchema,
    resolve: ResolveSchema.optional(),
  })
  .superRefine(refineResolve);
export type GateRule = z.infer<typeof GateRuleSchema>;

/** The concrete action a runner is about to take, evaluated against the rules. */
export const IntendedActionSchema = z.object({
  action: z.string().min(1),
  tool: z.string().optional(),
  scope: z.string().optional(),
  branch: z.string().optional(),
  /**
   * Every destination branch of a push that names no single `branch` (several refspecs,
   * `--delete`, `--tags`, …). A branch rule matches if any of them is its branch.
   */
  branches: z.array(z.string()).optional(),
  context: z.string().optional(),
  /** Numeric facts a `threshold` matcher reads, e.g. `{ "purchase.amount": 540 }`. */
  metrics: z.record(z.string(), z.number()).optional(),
});
export type IntendedAction = z.infer<typeof IntendedActionSchema>;

/** The result of evaluating an action: the decision and (for `ask`) the resolve. */
export const GateEvaluationSchema = z.object({
  decision: DecisionSchema,
  /** Id of the rule that matched, or undefined for the default `allow`. */
  ruleId: z.string().optional(),
  resolve: ResolveSchema.optional(),
  /** Phase 4 — set when the autopilot overlay turned a covered `ask` into act-then-report. */
  via: z.literal("autopilot").optional(),
});
export type GateEvaluation = z.infer<typeof GateEvaluationSchema>;

/**
 * The global gate rules (the gates overview): the system rules computed from the autonomy
 * actions at a place (`system: true`) plus one compiled rule per `pushBranches` entry.
 * Read-only: they are set in the autonomy levels. A rule is the same decision core as a gate
 * rule plus display metadata (`name`/`desc`).
 */

/** Allowed shape of a rule `id` — filename-safe, no path separators/traversal. */
export const GATE_RULE_ID_REGEX = /^[a-zA-Z0-9._-]+$/;
export const GateRuleIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(GATE_RULE_ID_REGEX, "id may only contain letters, numbers, '.', '_' and '-'");

/** A computed rule with its stable `id`. */
export const GlobalGateRuleSchema = z
  .object({
    id: GateRuleIdSchema,
    /** Optional human label (e.g. "Push do main"). */
    name: z.string().min(1).optional(),
    /** Optional one-line description under the matcher. */
    desc: z.string().optional(),
    match: z.array(MatchConditionSchema).min(1),
    decision: DecisionSchema,
    resolve: ResolveSchema.optional(),
    /** Computed from the autonomy actions (always true now); kept for the web's read-only badge. */
    system: z.boolean().optional(),
  })
  .superRefine(refineResolve);
export type GlobalGateRule = z.infer<typeof GlobalGateRuleSchema>;
