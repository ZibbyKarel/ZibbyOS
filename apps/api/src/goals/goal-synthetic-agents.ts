import { GOAL_DIRECTOR_AGENT } from "../agents/goal-director.agent";
import { GOAL_PLANNER_AGENT } from "./goal-planner.service";
import { GOAL_VERIFIER_AGENT } from "./goal-verifier.service";

/** Agent ids of the synthetic goal agents; their runs are engine plumbing, not operator history. */
export const syntheticAgentIds = (): ReadonlySet<string> =>
  // Built per call, not at import: the agent modules sit in an import cycle with task-runs.service.
  new Set([GOAL_PLANNER_AGENT.id, GOAL_VERIFIER_AGENT.id, GOAL_DIRECTOR_AGENT.id]);

/** A run of a synthetic goal agent (by owner, falling back to the `<agentId>_<ms>` run-id prefix). */
export function isGoalSyntheticRun(run: { runId: string; owner?: string | null }): boolean {
  const ids = syntheticAgentIds();
  if (run.owner && ids.has(run.owner)) return true;
  for (const id of ids) if (run.runId.startsWith(`${id}_`)) return true;
  return false;
}

/** A planner run recorded on a goal instance (`goal-planner_…`), not a task the goal started. */
export function isPlannerRun(runId: string): boolean {
  return runId.startsWith(`${GOAL_PLANNER_AGENT.id}_`);
}
