import type { Agent, TaskOutput, TaskTarget, Workflow } from "@zibby/contracts";
import { WORKFLOW_COMPLEXITY_ORDER } from "@zibby/contracts";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import { type ScopedLogger } from "../shared/logging/logger.service";
import { TaskClassifierService } from "./task-classifier.service";
import { taskTargetId } from "./task-target";
import {
  DepartmentEmptyRosterError,
  type DepartmentResolution,
  agentTaskTarget,
  workflowTaskTarget,
} from "./task-scheduler.helpers";

/** Resolves a department target to the workflow or agent that will run. */
export class TaskDepartmentResolver {
  constructor(
    private readonly workflowsStore: WorkflowsStorageService,
    private readonly agentsStore: AgentsStorageService,
    private readonly classifier: TaskClassifierService,
    private readonly log: ScopedLogger,
  ) {}

  /**
   * Phase 91 / F2a / F2b — resolve a department target to a concrete workflow or
   * agent target (the design doc's 0/1/N-owned-unit rule, widened in F2b from
   * workflows-only to workflows + owned active agents):
   *  - **0 owned** → `null` — no capability to delegate to.
   *  - **1 owned** → dispatches straight to it; the classifier is never called.
   *  - **2+ owned** → `TaskClassifierService.classifyWithinDepartment`, restricted
   *    to just the department's own roster (never the full catalog, never a
   *    fallback to the orchestrator here — the operator, or the switchboard's
   *    stage-1 verdict, already named the department; `classifyWithinDepartment`'s
   *    own `department.fallback` policy decides what "not confident" resolves to).
   *
   * The resolved target IS the run's "via <department>" attribution: any
   * consumer can already read `Workflow.department`/`Agent.department`
   * (Phase 81 / F1a) off the dispatched id, so this adds no new run-level field.
   *
   * Two callers choose differently on `null` — see {@link resolveDepartmentTarget}
   * (the explicit `@mention` path, throws) and {@link dispatch} (the undirected
   * switchboard path, falls back to {@link ORCHESTRATOR_TARGET}).
   */
  /**
   * The outcome of resolving a department verdict to the unit that actually runs:
   * the `target`, plus the stage-2 rationale for the persisted trace.
   *
   * `stage2` is absent only when the classifier returned nothing usable and the
   * fallback unit was taken — there is no verdict to describe in that case. The
   * pairing exists because the previous shape returned the target alone, so the
   * decision that picks the running unit left no record at all.
   */
  async resolveDepartmentTargetOrNull(
    target: Extract<TaskTarget, { kind: "department" }>,
    text: string,
    paths: string[],
    /**
     * The task's required sink, when it has one. A `pr` sink makes this resolution a
     * SIZING choice over the department's PR-capable workflows instead of a free pick
     * over its whole roster — mirroring `TaskClassifierService.constrainByOutput`, so
     * a direct dispatch and the scoped classifier agree on what is even eligible.
     * Without it a roadmap item that must open a PR could resolve to an agent that
     * cannot open one.
     */
    output?: TaskOutput,
  ): Promise<DepartmentResolution | null> {
    const [allWorkflows, allAgents] = await Promise.all([
      this.workflowsStore.list().catch((): Workflow[] => []),
      this.agentsStore.listActive().catch((): Agent[] => []),
    ]);
    const ownedWorkflows = allWorkflows.filter((p) => p.department === target.id);
    const ownedAgents = allAgents.filter((a) => a.departments?.includes(target.id));
    const totalOwned = ownedWorkflows.length + ownedAgents.length;
    if (totalOwned === 0) return null;
    // Same rule, same reason as the classifier's own filter: a task that must end in a
    // PR is eligible only for workflows that DECLARE a `pr` sink — never a lone agent.
    // Falls back to the full roster (and warns) when the department owns no such
    // workflow, because "route it somewhere and let the run fail" is strictly worse
    // than routing it the old way and saying so.
    const prCapable = ownedWorkflows.filter((p) => p.outputs.some((o) => o.type === "pr"));
    const prConstrained = output?.type === "pr" && prCapable.length > 0;
    if (output?.type === "pr" && prCapable.length === 0) {
      this.log.warn("task requires a PR but the department owns no PR-capable workflow", {
        department: target.id,
        ownedUnits: totalOwned,
      });
    }
    const eligibleWorkflows = prConstrained ? prCapable : ownedWorkflows;
    const eligibleCount = prConstrained ? prCapable.length : totalOwned;
    // Cheapest WORKFLOW first, else the sole agent — deliberately the same rule as
    // `TaskClassifierService.cheapestWorkflow`, so a direct dispatch agrees with
    // what the scoped classifier would have chosen as its `"primary"` fallback.
    //
    // NS2 F9 note: this used to be plain `ownedWorkflows[0]` and a comment claiming
    // it mirrored `departmentCandidates`' workflows-first ordering. F9 reversed that
    // ordering (agents first, then workflows by rung) AND moved the fallback off
    // list order onto the ladder, which left this reading FILE order — so a
    // department whose directory happens to list a `deep` workflow before its
    // `light` one would dispatch the expensive rung here while the classifier
    // picked the cheap one. Sorting by the ladder restores the agreement the
    // comment only claimed.
    const cheapestWorkflow = [...eligibleWorkflows].sort(
      (a, b) =>
        WORKFLOW_COMPLEXITY_ORDER.indexOf(a.complexity) -
        WORKFLOW_COMPLEXITY_ORDER.indexOf(b.complexity),
    )[0];
    const primary = cheapestWorkflow
      ? workflowTaskTarget(cheapestWorkflow)
      : agentTaskTarget(ownedAgents[0]!);
    // One eligible unit → it IS the answer; classifying a single-entry catalog would
    // spend a round-trip to be told what the constraint already decided.
    if (eligibleCount === 1) {
      this.log.info("stage-2 resolved without classifying — one eligible unit", {
        department: target.id,
        target: `${primary.kind}:${taskTargetId(primary)}`,
        ...(prConstrained ? { constrainedBy: "pr-output" } : {}),
      });
      return {
        target: primary,
        stage2: {
          target: primary,
          // Not a judgment: the constraint (or the roster) left one option, so calling
          // this a high-confidence "decision" would overstate what happened.
          confidence: 1,
          reason: prConstrained
            ? "Only one owned unit can deliver a PR — no ranking was needed."
            : "The department owns a single dispatchable unit — no ranking was needed.",
          rankedCandidates: 1,
          ...(prConstrained ? { constrainedBy: "pr-output" as const } : {}),
        },
      };
    }
    const routing = await this.classifier.classifyWithinDepartment(
      { text, paths, ...(output ? { output } : {}) },
      target.id,
    );
    // Stage 2 is the decision that picks the thing that actually RUNS, and its
    // rationale used to be dropped here (`routing?.target ?? primary`) — which is why
    // diagnosing a misroute meant reverse-engineering the confidence curve by hand
    // instead of reading a record. Logged with the leg that produced it, so a silent
    // degradation to the keyword scorer is visible rather than indistinguishable from
    // a real decision.
    if (routing) {
      this.log.info("stage-2 verdict", {
        department: target.id,
        target: `${routing.target.kind}:${"id" in routing.target ? routing.target.id : "-"}`,
        confidence: routing.confidence,
        reason: routing.reason,
        leg: routing.leg ?? "unknown",
        rankedCandidates: routing.candidates.length,
        ...(prConstrained ? { constrainedBy: "pr-output" } : {}),
      });
    }
    // Defensive only: `classifyWithinDepartment` returns null solely for an empty
    // candidate set, which `eligibleCount > 1` already rules out.
    if (!routing) return { target: primary };
    return {
      target: routing.target,
      stage2: {
        target: routing.target,
        confidence: routing.confidence,
        reason: routing.reason,
        rankedCandidates: routing.candidates.length,
        ...(routing.leg ? { leg: routing.leg } : {}),
        ...(prConstrained ? { constrainedBy: "pr-output" as const } : {}),
      },
    };
  }

  /**
   * The EXPLICIT-target wrapper around {@link resolveDepartmentTargetOrNull}:
   * called once, up front, by {@link createTask} before any persistence, for an
   * `@`-mentioned department target. A mandate without capability shouldn't
   * pretend to execute (deliberate v1 floor) — 0 owned workflows rejects
   * immediately with {@link DepartmentEmptyRosterError}, a clear Czech validation
   * message, rather than silently falling back to the orchestrator.
   */
  async resolveDepartmentTarget(
    target: Extract<TaskTarget, { kind: "department" }>,
    text: string,
    paths: string[],
    output?: TaskOutput,
  ): Promise<TaskTarget> {
    const resolved = await this.resolveDepartmentTargetOrNull(target, text, paths, output);
    if (!resolved) throw new DepartmentEmptyRosterError(target.name || target.id);
    return resolved.target;
  }
}
