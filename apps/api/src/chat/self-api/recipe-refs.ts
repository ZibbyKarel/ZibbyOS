import type { WorkflowPhase } from "@zibby/contracts";
import { workflowPinsChanged } from "../../workflows/engine-pins";

/**
 * Whether the chat would pin, change or drop a step's engine or model: `engine` /
 * `engineModel` as the controller guards them, plus `openaiModel` (a paid model).
 */
export function workflowModelPinsChanged(
  stored: readonly WorkflowPhase[],
  next: readonly WorkflowPhase[],
): boolean {
  if (workflowPinsChanged(stored, next)) return true;
  return next.some((p) => {
    const cur = stored.find((s) => s.id === p.id);
    if (p.openaiModel !== cur?.openaiModel) return true;
    return (p.branches ?? []).some(
      (b) => b.openaiModel !== cur?.branches?.find((s) => s.id === b.id)?.openaiModel,
    );
  });
}

/** One Czech line per agent or sub-workflow a phase names that does not exist. */
export function workflowRefProblems(
  phases: readonly WorkflowPhase[],
  agents: ReadonlySet<string>,
  workflows: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];
  const check = (where: string, ref: { agent?: string; workflow?: string }) => {
    if (ref.agent && !agents.has(ref.agent))
      problems.push(`${where}: agent „${ref.agent}" neexistuje`);
    if (ref.workflow && !workflows.has(ref.workflow)) {
      problems.push(`${where}: workflow „${ref.workflow}" neexistuje`);
    }
  };
  for (const phase of phases) {
    check(`fáze ${phase.id}`, phase);
    for (const branch of phase.branches ?? []) {
      check(`fáze ${phase.id}, větev ${branch.id}`, branch);
    }
  }
  return problems;
}
