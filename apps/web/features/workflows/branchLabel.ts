import type { ParallelBranch } from "@zibby/contracts";

/** The child workflow a branch runs, or `undefined` for an inline agent / tool branch. */
export function branchChildWorkflow(b: ParallelBranch): string | undefined {
  return b.type === "agent" || b.type === "tool" ? undefined : b.workflow;
}

/**
 * What a `parallel` branch runs, for display: the child workflow's name (else its id), an
 * inline branch's agent id, or `toolLabel` for an inline tool branch.
 */
export function branchTarget(
  b: ParallelBranch,
  toolLabel: string,
  workflowNames?: ReadonlyMap<string, string>,
): string {
  if (b.type === "tool") return toolLabel;
  if (b.type === "agent") return b.agent ?? b.id;
  return b.workflow ? (workflowNames?.get(b.workflow) ?? b.workflow) : b.id;
}
