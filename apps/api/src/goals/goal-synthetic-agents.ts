import { GOAL_DIRECTOR_AGENT } from "../agents/goal-director.agent";
import { GOAL_PLANNER_AGENT } from "./goal-planner.service";
import { GOAL_VERIFIER_AGENT } from "./goal-verifier.service";

/** Agent ids of the synthetic goal agents; their runs are engine plumbing, not operator history. */
export const GOAL_SYNTHETIC_AGENT_IDS: ReadonlySet<string> = new Set([
  GOAL_PLANNER_AGENT.id,
  GOAL_VERIFIER_AGENT.id,
  GOAL_DIRECTOR_AGENT.id,
]);

/** A run of a synthetic goal agent (by owner, falling back to the `<agentId>_<ms>` run-id prefix). */
export function isGoalSyntheticRun(run: { runId: string; owner?: string | null }): boolean {
  if (run.owner && GOAL_SYNTHETIC_AGENT_IDS.has(run.owner)) return true;
  for (const id of GOAL_SYNTHETIC_AGENT_IDS) if (run.runId.startsWith(`${id}_`)) return true;
  return false;
}

/** A planner run recorded on a goal instance (`goal-planner_…`), not a task the goal started. */
export function isPlannerRun(runId: string): boolean {
  return runId.startsWith(`${GOAL_PLANNER_AGENT.id}_`);
}
