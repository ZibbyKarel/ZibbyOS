import type { AutomationLevel, Goal, GoalCeiling, GoalInstance, GoalState } from "@zibby/contracts";
import type { GoalFacts } from "./goal-facts";

/** Everything one planner run receives for one instance (spec "Engine" step 4). */
export interface GoalPlannerContext {
  goal: Goal;
  /** projectId, or "_" for a goal without a project. */
  instanceKey: string;
  /** Set for a project instance. */
  projectId?: string;
  instance: GoalInstance;
  cycle: GoalState["cycle"];
  facts: GoalFacts;
  ceiling: GoalCeiling;
  /** What is left of the cycle's budget; a field is absent when that budget is unset. */
  remainingBudget: { runs?: number; costUsd?: number };
  nudges: GoalState["nudges"];
  /**
   * The effective `autoCommunicate` at the instance's place: `auto` sends messages at once,
   * `semi`/`manual` drafts them for approval, `paused` = Autopilot paused (approval).
   */
  autoCommunicate?: "manual" | "semi" | "auto" | "paused";
  /**
   * How far this pass may act on its own ("starting and deciding goals", `autoDecideGoals`):
   * `auto` executes all work-starting actions, `semi` executes `start-task` / `run-loop` and turns
   * `pr-action` / `merge` into a report, and every message waits for approval below `auto`. A
   * `manual` instance is held and never planned, except for one report-only pass.
   */
  autonomy?: AutomationLevel;
  /** A report-only pass (a `manual` goal woken by the operator): nothing starts, all become reports. */
  reportOnly?: boolean;
  /**
   * The effective `autoDecideGoals` (directional goals): `auto` starts a small top candidate
   * itself, `semi` raises an approval, `manual` only reports; `reason` says why it is not the
   * stored level (Autopilot paused, a tier1 ceiling). Enforced by the engine, not the prompt.
   */
  autoDecide?: { level: "manual" | "semi" | "auto"; reason: "level" | "paused" | "ceiling" };
  decisionsThisMonth: GoalState["decisionsThisMonth"];
  now: string;
  /** No feasibility recorded this cycle yet: the plan must carry `feasibility`. */
  firstPlan: boolean;
  /** Aborted when the engine's planner timeout expires; the planner stops its run. */
  signal: AbortSignal;
  /**
   * Record the planner's own model run on the instance (it counts against
   * `maxRunsPerCycle` and the cost budget, like a started task). Lowers `remainingBudget.runs`.
   */
  recordRun(runId: string): Promise<void>;
}

/**
 * One model run per call. Returns the raw `<goal-plan>` value; the engine validates it
 * with `GoalPlanSchema` and counts a throw or an invalid value as a failure.
 */
export interface GoalPlanner {
  plan(ctx: GoalPlannerContext): Promise<unknown>;
}

/** The planner's run hit the model's usage limit: wait until `resumeAt`, not a failure. */
export class PlannerLimitError extends Error {
  constructor(
    runId: string,
    readonly resumeAt: number,
  ) {
    super(`planner run ${runId} hit the usage limit`);
    this.name = "PlannerLimitError";
  }
}

/** DI token for the {@link GoalPlanner}. */
export const GOAL_PLANNER = "GOAL_PLANNER";

/** The flat vault note holding an instance's current plan (written by the planner). */
export function goalPlanNoteId(goalId: string, instanceKey: string): string {
  return `goal-${goalId}-${instanceKey}-plan`;
}

/** Whether a vault note id is a {@link goalPlanNoteId} (never grounded: see GroundingService). */
export function isGoalPlanNoteId(id: string): boolean {
  return /^goal-.+-plan$/.test(id);
}
