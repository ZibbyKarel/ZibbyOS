import { z } from "zod";
import { AgentModelSchema, AgentThinkingSchema } from "../agents/agent.schema";
import { IsoDateTimeSchema } from "../common.schema";

/** Max characters of a director ledger (`ledger.md`). */
export const GOAL_LEDGER_MAX_CHARS = 20000;
/** Max journal entries returned in a `GoalDirectorView`. */
export const GOAL_JOURNAL_VIEW_MAX = 100;
/** Max criteria per goal instance. */
export const GOAL_CRITERIA_MAX = 50;
/** Max characters of an operator note sent to the director. */
export const GOAL_DIRECTOR_NOTE_MAX_CHARS = 4000;

/** Which brain decides each tick: the classic one-shot planner (default) or the tool-using director. */
export const GoalEngineSchema = z.enum(["planner", "director"]);
export type GoalEngine = z.infer<typeof GoalEngineSchema>;

/** Director tuning. `model` / `effort` reuse the agent model tier and thinking level. */
export const GoalDirectorConfigSchema = z.object({
  model: AgentModelSchema.optional(),
  effort: AgentThinkingSchema.optional(),
  /** No-progress turns before a re-plan. */
  stallTurns: z.number().int().min(1).default(3),
  /** Re-plans before the instance parks `needs-operator`. */
  maxReplans: z.number().int().min(0).default(3),
  /** Director turns per cycle before parking on budget. */
  maxTurnsPerCycle: z.number().int().min(1).default(40),
});
export type GoalDirectorConfig = z.infer<typeof GoalDirectorConfigSchema>;

/** How a criterion is verified. */
export const GoalCriterionVerifyKindSchema = z.enum(["judge", "command", "operator"]);
export type GoalCriterionVerifyKind = z.infer<typeof GoalCriterionVerifyKindSchema>;

export const GoalCriterionVerifySchema = z.object({
  kind: GoalCriterionVerifyKindSchema,
  spec: z.string().min(1),
});
export type GoalCriterionVerify = z.infer<typeof GoalCriterionVerifySchema>;

/** One explicit success criterion; `passes` is set by the verifier only, never the director. */
export const GoalCriterionSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  verify: GoalCriterionVerifySchema,
  passes: z.boolean().default(false),
  evidence: z.string().optional(),
  checkedAt: IsoDateTimeSchema.optional(),
});
export type GoalCriterion = z.infer<typeof GoalCriterionSchema>;

export const GoalJournalKindSchema = z.enum([
  "turn",
  "action",
  "run",
  "verify",
  "replan",
  "escalate",
  "operator",
  "park",
]);
export type GoalJournalKind = z.infer<typeof GoalJournalKindSchema>;

/** One line of the append-only `journal.jsonl`. */
export const GoalJournalEntrySchema = z.object({
  ts: IsoDateTimeSchema,
  turn: z.number().int().min(0),
  kind: GoalJournalKindSchema,
  text: z.string(),
  runId: z.string().min(1).optional(),
  actionId: z.string().min(1).optional(),
  ok: z.boolean().optional(),
});
export type GoalJournalEntry = z.infer<typeof GoalJournalEntrySchema>;

/**
 * Model escalation level: 0 = configured/default (sonnet-class floor), 1 = opus,
 * 2 = opus + max effort. Escalated on repeated re-plans.
 */
export const GoalDirectorModelLevelSchema = z.number().int().min(0).max(2);
export type GoalDirectorModelLevel = z.infer<typeof GoalDirectorModelLevelSchema>;

/**
 * What the director's `finish_turn` tool reported (the tool writes it, `GoalDirectorService`
 * reads and clears it after the run). `turn` ties it to the turn that wrote it.
 */
export const GoalDirectorTurnResultSchema = z.object({
  turn: z.number().int().min(0),
  summary: z.string(),
  /** Did this turn move the goal forward? Drives the stall counter. */
  progress: z.boolean(),
  nextWakeAt: IsoDateTimeSchema.optional(),
  /** A question only the operator can answer (used when the director parks needs-operator). */
  question: z.string().optional(),
  at: IsoDateTimeSchema,
});
export type GoalDirectorTurnResult = z.infer<typeof GoalDirectorTurnResultSchema>;

/** `session.json` — the resumable strategist session and its stall bookkeeping. */
export const GoalDirectorSessionSchema = z.object({
  sessionId: z.string().min(1).optional(),
  turn: z.number().int().min(0).default(0),
  turnsThisCycle: z.number().int().min(0).default(0),
  stall: z.number().int().min(0).default(0),
  replans: z.number().int().min(0).default(0),
  modelLevel: GoalDirectorModelLevelSchema.default(0),
  lastTurnAt: IsoDateTimeSchema.optional(),
  lastSummary: z.string().optional(),
  nextWakeAt: IsoDateTimeSchema.optional(),
  pendingOperatorNotes: z.array(z.string()).default([]),
  /** A re-plan was forced by the stall counter: the next brief carries the RE-PLAN block (fresh session). */
  replanPending: z.boolean().optional(),
  /** Written by `finish_turn`, consumed (cleared) by the director service after the run. */
  pendingTurnResult: GoalDirectorTurnResultSchema.optional(),
});
export type GoalDirectorSession = z.infer<typeof GoalDirectorSessionSchema>;

/** `GET .../director` response. */
export const GoalDirectorViewSchema = z.object({
  criteria: z.array(GoalCriterionSchema).max(GOAL_CRITERIA_MAX),
  /** Markdown, ≤ GOAL_LEDGER_MAX_CHARS. */
  ledger: z.string(),
  /** Latest entries, ≤ GOAL_JOURNAL_VIEW_MAX. */
  journal: z.array(GoalJournalEntrySchema).max(GOAL_JOURNAL_VIEW_MAX),
  session: GoalDirectorSessionSchema,
});
export type GoalDirectorView = z.infer<typeof GoalDirectorViewSchema>;

/** `POST .../director/notes` body. */
export const GoalDirectorNoteInputSchema = z.object({
  text: z.string().min(1).max(GOAL_DIRECTOR_NOTE_MAX_CHARS),
});
export type GoalDirectorNoteInput = z.infer<typeof GoalDirectorNoteInputSchema>;

/** `POST .../director/criteria/:criterionId/verdict` body (operator criteria only). */
export const GoalCriterionVerdictInputSchema = z.object({
  passes: z.boolean(),
  evidence: z.string().max(4000).optional(),
});
export type GoalCriterionVerdictInput = z.infer<typeof GoalCriterionVerdictInputSchema>;
