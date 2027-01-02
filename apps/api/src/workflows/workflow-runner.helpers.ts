import {
  type Project,
  type Workflow,
  type WorkflowPhase,
  type WorkflowRun,
} from "@zibby/contracts";

/** The aggregate run sidecar in a run's root. */
export const AGGREGATE_FILE = "run.json";

/** Total spend of a run: model + external cost over every stage. */
/** An agent's tools plus `Write` when the phase `produces` a file (no list = unrestricted). */
export function withProducesWrite(
  tools: readonly string[] | undefined,
  produces: string | undefined,
): readonly string[] | undefined {
  if (!tools?.length || !produces || tools.includes("Write")) return tools;
  return [...tools, "Write"];
}

export function runSpend(run: WorkflowRun): number {
  return run.stageRuns.reduce((sum, s) => sum + (s.costUsd ?? 0) + (s.externalCostUsd ?? 0), 0);
}

/**
 * P1-03 snapshot of the spend cap at start. A sub-run shares its parent's cap: it gets
 * at most the parent's remaining spend, even when its own workflow is uncapped.
 */
export function budgetSnapshot(
  own: Workflow["budget"],
  parentRemaining: number | undefined,
): { budget?: NonNullable<WorkflowRun["budget"]> } {
  if (parentRemaining === undefined) return own ? { budget: { ...own, spentUsd: 0 } } : {};
  const maxCostUsd = Math.min(own?.maxCostUsd ?? parentRemaining, parentRemaining);
  return { budget: { maxCostUsd, warnAtPct: own?.warnAtPct ?? 70, spentUsd: 0 } };
}

/**
 * The workflow's own `project:` binding is not registered here (e.g. a new machine):
 * refuse rather than run in the bare sandbox. A caller-named other ref keeps the
 * sandbox behaviour.
 */
export function unboundProject(
  workflow: Pick<Workflow, "project">,
  project: Pick<Project, "id"> | null,
  projectRef: string | undefined,
): string | null {
  const bound = workflow.project;
  if (project || !bound || (projectRef !== undefined && projectRef !== bound)) return null;
  return `the workflow runs in project "${bound}", which is not registered on this machine — add the project and start again`;
}

/**
 * TODO 13 — the workflow-level precondition on the run's project. Returns the
 * human-readable reason the run must not start, or null when it may.
 */
export function unmetRequirement(
  workflow: Pick<Workflow, "requires">,
  project: Pick<Project, "id" | "web"> | null,
): string | null {
  if (!workflow.requires?.includes("web")) return null;
  if (!project) return "requires a web project, but the run has no project";
  if (!project.web) return `requires a web project, but project "${project.id}" has no web.url`;
  return null;
}

/**
 * The web project's base URL for a stage — only a workflow that declares
 * `requires: ["web"]` is browser-driven, so no other workflow sees it.
 */
export function stageWebUrl(
  workflow: Pick<Workflow, "requires"> | null,
  project: Pick<Project, "id" | "web"> | null,
): string | undefined {
  return workflow?.requires?.includes("web") ? project?.web?.url : undefined;
}

/** Only an agent phase reads the resume-context channel messages ride on. */
export function readsStageContext(phase: WorkflowPhase): boolean {
  return phase.type === "agent";
}

/**
 * the opencode log line's thinking suffix: nothing when the variant matches the
 * thinking level (or there is none), else why it did not apply.
 */
export function opencodeThinkingNote(
  model: string | undefined,
  thinking: string | undefined,
): string {
  if (!thinking) return "";
  const variant = model?.split("#")[1];
  if (!variant)
    return ` (thinking "${thinking}" not supported by this model — no matching variant)`;
  return variant === thinking
    ? ""
    : ` (explicit variant "${variant}" wins over thinking "${thinking}")`;
}
