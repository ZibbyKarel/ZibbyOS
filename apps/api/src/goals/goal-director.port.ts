import type { AutomationLevel, Goal, GoalInstance, GoalState } from "@zibby/contracts";
import type { GoalBudgetLeft } from "./goal-action-executor";
import type { GoalFacts } from "./goal-facts";

/** DI token for the {@link GoalDirectorPort} (the engine depends on the port, not the service). */
export const GOAL_DIRECTOR = "GOAL_DIRECTOR";

/** Everything the engine has already resolved for one director turn (its gates passed). */
export interface DirectorTurnContext {
  cycle: GoalState["cycle"];
  /** The instance as the tick saw it (before the turn). */
  instance: GoalInstance;
  facts: GoalFacts;
  budgetLeft: GoalBudgetLeft;
  autonomy: AutomationLevel;
  reportOnly: boolean;
  now: Date;
  /** Aborts the turn's run (the service adds its own turn timeout on top). */
  signal: AbortSignal;
  /** Count the director's own run against the cycle's budget. */
  recordRun: (runId: string) => Promise<void>;
}

/** What the engine does with the instance after a turn (it owns the instance write). */
export interface DirectorTurnOutcome {
  /** One line for the timeline (Czech-neutral: the director's own summary or a no-progress note). */
  summary: string;
  progress: boolean;
  /** The wake time the director asked for (ISO, already floored). */
  nextWakeAt?: string;
  /** Used only when nothing is in flight and the director named no wake: keeps stall turns ticking. */
  fallbackWakeAt: string;
  /** A question only the operator can answer. */
  question?: string;
  /** The instance must park. */
  park?: { reason: "needs-operator" | "budget"; text: string };
}

export interface GoalDirectorPort {
  runTurn(
    goal: Goal,
    instanceKey: string,
    project: string,
    ctx: DirectorTurnContext,
  ): Promise<DirectorTurnOutcome>;
  /** A new cycle started: the per-cycle counters restart (journal and criteria stay). */
  resetCycle(goalId: string, instanceKey: string): Promise<void>;
}
