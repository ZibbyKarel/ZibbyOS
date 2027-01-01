import { type ParallelBranch, type Workflow, WorkflowSchema } from "@zibby/contracts";

/** An inline branch runs an agent / tool step itself instead of a child workflow. */
export function isInlineBranch(b: ParallelBranch): boolean {
  return b.type === "agent" || b.type === "tool";
}

export function branchWorkflowId(
  parentId: string,
  phaseIndex: number,
  branchIndex: number,
): string {
  return `${parentId}.branch-${phaseIndex}-${branchIndex}`;
}

export function parseBranchWorkflowId(
  id: string,
): { parentId: string; phaseIndex: number; branchIndex: number } | null {
  const m = /^(.+)\.branch-(\d+)-(\d+)$/.exec(id);
  if (!m) return null;
  return { parentId: m[1] as string, phaseIndex: Number(m[2]), branchIndex: Number(m[3]) };
}

export function branchLabel(b: ParallelBranch): string {
  if (b.type === "agent") return `agent ${b.agent}`;
  if (b.type === "tool") return "tool";
  return b.workflow ?? b.id;
}

const COPIED = [
  "agent",
  "model",
  "thinking",
  "prompt",
  "skills",
  "reviewPacks",
  "engine",
  "engineModel",
  "openaiModel",
  "include",
  "commands",
] as const;

/**
 * The synthetic one-phase workflow an inline branch runs as. Null unless the phase is a
 * `parallel` one and the branch inline, or when the result is not a valid workflow.
 */
export function branchWorkflow(
  parent: Workflow,
  phaseIndex: number,
  branchIndex: number,
): Workflow | null {
  const phase = parent.phases[phaseIndex];
  if (phase?.type !== "parallel") return null;
  const b = phase.branches?.[branchIndex];
  if (!b || !isInlineBranch(b)) return null;

  const step: Record<string, unknown> = {
    id: b.id,
    type: b.type,
    consumes: phase.consumes,
    produces: b.produces ?? `${b.id}.md`,
  };
  for (const key of COPIED) if (b[key] !== undefined) step[key] = b[key];

  const candidate: Record<string, unknown> = {
    id: branchWorkflowId(parent.id, phaseIndex, branchIndex),
    name: `${parent.name ?? parent.id} · ${b.id}`,
    instructions: parent.instructions,
    complexity: parent.complexity,
    phases: [step],
  };
  if (parent.department !== undefined) candidate.department = parent.department;
  if (parent.advisor !== undefined) candidate.advisor = parent.advisor;
  const parsed = WorkflowSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
