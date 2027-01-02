import type {
  Attachment,
  ClassificationTrace,
  DepartmentId,
  TaskOutput,
  TaskTarget,
} from "@zibby/contracts";
import { ORCHESTRATOR_TARGET } from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { resolveLegacyAgent } from "../agents/legacy-agent";
import {
  type AgentRunOptions,
  AgentRunnerService,
  type RunAttachments,
} from "../agents/agent-runner.service";
import { McpExclusiveLocksService } from "../mcp/mcp-exclusive-locks.service";
import { LoopRunnerService } from "../loops/loop-runner.service";
import { WorkflowRunnerService } from "../workflows/workflow-runner.service";
import { normalizeSummary } from "../shared/text/normalize-summary";
import { type EngineOverride } from "../runner/ai-engine";
import { AttachmentStorageService } from "./attachment-storage.service";
import { TaskClassifierService } from "./task-classifier.service";
import {
  type Dispatched,
  FROM_RUN_MAX_CHARS,
  type QueuedDispatch,
  SUMMARY_MAX_CHARS,
  TERMINAL_AGENT,
  TERMINAL_LOOP,
  TERMINAL_WORKFLOW,
} from "./task-scheduler.helpers";
import { TaskRunSlotKeeper } from "./task-run-slot-keeper";
import { TaskDepartmentResolver } from "./task-department-resolver";

/** Classifies a task and starts the routed run under a run slot. */
export class TaskDispatcher {
  constructor(
    private readonly classifier: TaskClassifierService,
    private readonly departments: TaskDepartmentResolver,
    private readonly attachmentStorage: AttachmentStorageService,
    private readonly agentsStore: AgentsStorageService,
    private readonly agentRunner: AgentRunnerService,
    private readonly workflowRunner: WorkflowRunnerService,
    private readonly loopRunner: LoopRunnerService,
    private readonly activity: ActivityLogService,
    private readonly slotKeeper: TaskRunSlotKeeper,
    private readonly agentMcpLocks: Map<string, () => void>,
    private readonly mcpLocks: McpExclusiveLocksService | undefined,
  ) {}

  /**
   * Classify the text and start the routed run, threading the resolved `projectId`
   * into the runner so the run carries its engagement. Returns the started run's ref
   * and the chosen target, or null when the catalog is empty (nothing to route to).
   */
  async dispatch(
    text: string,
    paths: string[],
    title: string,
    taskId: string,
    projectId: string | undefined,
    /**
     * Phase 10: a pre-chosen target that BYPASSES classification — a loop is never
     * auto-classified, so a loop-targeted task (the loops contract / a legacy
     * proposed-task, read-compat only) carries its target explicitly. Absent → classify as before.
     */
    explicitTarget?: TaskTarget,
    /**
     * The task's chosen terminal output. Threaded into a workflow route here (it
     * overrides the workflow's declared `outputs:` for this run). For an
     * agent/orchestrator route the gate fires post-run from the task record, so it is
     * not needed at dispatch.
     */
    output?: TaskOutput,
    /**
     * Task 8: the task's persisted attachment set id + resolved metadata (Task 6).
     * When present, an absolute reference dir + the filenames are threaded into the
     * agent/orchestrator/loop runner (Task 7's `--add-dir` grant). Absent → no
     * attachments (every pre-attachments caller is unaffected).
     */
    attachmentSetId?: string,
    attachments?: Attachment[],
    /**
     * Phase 108: the operator's CONFIRMED tool-grant set (`CreateTaskInput.toolGrants`
     * / the persisted `ScheduledTask.toolGrants`, threaded the same way `paths`/`output`
     * already travel). Scoped to the agent runner only — the target's `optionalTools`
     * ceiling is the agent-definition field, so only an agent target has anything to
     * intersect against. Re-intersected against `target.optionalTools` INSIDE the
     * runner (never trusted blindly — see `AgentRunnerService.launch`).
     */
    toolGrants?: string[],
    /**
     * The trace a previous attempt classified this task with (a task queued for
     * a run slot persists its target + trace). Used with `explicitTarget` so the
     * re-dispatch keeps its department and memory terms without re-classifying.
     */
    priorClassification?: ClassificationTrace,
    /** Quick-action "run immediately": skip the run-slot cap (see {@link takeRunSlot}). */
    immediate?: boolean,
    /** todo-8 handover: cut the run's worktree from this existing local branch. */
    baseBranch?: string,
    /** The firing automation's engine override — applied to an agent target's run only. */
    engineOverride?: EngineOverride,
    /** "Use the output of run X": handed to the new run as data. */
    fromRunRef?: string,
  ): Promise<Dispatched | QueuedDispatch | null> {
    // Build the run-attachments reference ONCE: an absolute dir (from storage) plus
    // the filenames, or undefined when the task carries no attachment set.
    const runAttachments: RunAttachments | undefined = attachmentSetId
      ? {
          dir: this.attachmentStorage.dir(attachmentSetId),
          names: (attachments ?? []).map((a) => a.name),
        }
      : undefined;
    let target: TaskTarget;
    let matchedTerms: string[];
    // F2c: the persisted classification trace — only set on the undirected classify
    // path (an explicit target was never classified, so there is nothing to trace).
    let classification: ClassificationTrace | undefined;
    if (explicitTarget) {
      target = explicitTarget;
      classification = priorClassification;
      matchedTerms = priorClassification?.matchedTerms ?? [];
    } else {
      // `output` rides into the classify so the required sink constrains stage 2 the
      // same way it does on the explicit/roadmap path (`createTask`) — one rule, both
      // entry points.
      const routing = await this.classifier.classify({
        text,
        paths,
        ...(output ? { output } : {}),
      });
      if (!routing) return null;
      target = routing.target;
      // The classifier's matched terms ride into the run so memory grounding selects
      // the same MOCs the routing keyed on (Phase 4).
      matchedTerms = routing.matchedTerms;
      // F2a — the switchboard may now emit a whole-department verdict (never the
      // explicit `@mention` path above, which is already resolved by `createTask`
      // before `dispatch` is ever called). Soft stage-2: resolve to a concrete
      // workflow, or — an empty roster — fall through to the orchestrator exactly
      // like any other "nothing matched confidently" verdict (the terminal block
      // below, unchanged, already records `orchestrator-fallback` for a
      // non-explicit target and starts the orchestrator).
      let department: DepartmentId | undefined;
      let stage2: ClassificationTrace["stage2"];
      if (target.kind === "department") {
        department = target.id;
        const resolved = await this.departments.resolveDepartmentTargetOrNull(
          target,
          text,
          paths,
          output,
        );
        target = resolved?.target ?? ORCHESTRATOR_TARGET;
        stage2 = resolved?.stage2;
      }
      classification = {
        stage1: routing.target,
        confidence: routing.confidence,
        reason: routing.reason,
        matchedTerms: routing.matchedTerms,
        ...(department ? { department } : {}),
        ...(routing.leg ? { leg: routing.leg } : {}),
        ...(stage2 ? { stage2 } : {}),
      };
    }
    // One run slot per dispatched run, taken BEFORE any spawn and held until the
    // run's terminal status (including while it awaits an approval).
    // A single-agent run whose tools name an exclusive MCP server (a persistent browser
    // profile) waits in the queue, slot-less, while another run holds that server.
    const mcpIds = target.kind === "agent" ? await this.exclusiveMcpFor(target.id, toolGrants) : [];
    if (mcpIds.length && !this.mcpLocks?.isFree(mcpIds)) {
      return { queued: true, target, classification };
    }
    const slot = await this.slotKeeper.takeRunSlot(projectId, immediate);
    if (!slot) return { queued: true, target, classification };
    let releaseMcp: (() => void) | null = null;
    if (mcpIds.length) {
      releaseMcp = this.mcpLocks?.tryAcquire(mcpIds) ?? null;
      if (!releaseMcp) {
        slot(); // lost the lock to a concurrent dispatch while taking the slot
        return { queued: true, target, classification };
      }
    }
    // A workflow copies the prior output into its context/; every other runner gets it inline.
    const prompt =
      fromRunRef && target.kind !== "workflow"
        ? await this.withPriorOutput(text, fromRunRef)
        : text;
    if (target.kind === "agent") {
      // An old agent id from persisted data runs as its generic agent + the old id's skill.
      const legacy = await resolveLegacyAgent(this.agentsStore, target.id, target.skills);
      const agentId = legacy.id;
      const { model, thinking, report } = target;
      const options: AgentRunOptions | undefined =
        model || thinking || report ? { model, thinking, report } : undefined;
      const agentTail: [string?, EngineOverride?, string[]?, AgentRunOptions?] = options
        ? [baseBranch, engineOverride, legacy.skills, options]
        : legacy.skills?.length
          ? [baseBranch, engineOverride, legacy.skills]
          : engineOverride
            ? [baseBranch, engineOverride]
            : baseBranch
              ? [baseBranch]
              : [];
      const run = await this.slotKeeper.startHolding(
        slot,
        async () => {
          try {
            return await this.agentRunner.start(
              agentId,
              prompt,
              projectId ?? "",
              paths,
              title,
              taskId,
              matchedTerms,
              undefined,
              runAttachments,
              toolGrants,
              // Only when set, so every plain call keeps its exact arity.
              ...agentTail,
            );
          } catch (error) {
            releaseMcp?.(); // a spawn that throws never leaks the browser lock
            throw error;
          }
        },
        (r) => r.runId,
        (r) => {
          const ended = TERMINAL_AGENT.has(
            this.slotKeeper.liveStatus(() => this.agentRunner.get(r.runId), r),
          );
          if (releaseMcp) {
            if (ended) releaseMcp();
            else this.agentMcpLocks.set(r.runId, releaseMcp);
          }
          return ended;
        },
      );
      return { runRef: run.runId, target, classification };
    }
    if (target.kind === "workflow") {
      const workflowId = target.id;
      // Spending audit: the task's attachments ride along — the runner copies them into
      // the run's context/attachments/ and lists them in the first phase's input.
      // The task's text is the workflow's first-phase input (its `consumes`, e.g. a
      // brief) — without it every stage runs blind to what the operator asked for.
      const run = await this.slotKeeper.startHolding(
        slot,
        () =>
          this.workflowRunner.start(
            workflowId,
            taskId,
            projectId,
            matchedTerms,
            undefined,
            output,
            text,
            undefined,
            runAttachments,
            // Only when set, so every non-handover call keeps its exact arity.
            ...(fromRunRef
              ? ([baseBranch, fromRunRef] as const)
              : baseBranch
                ? ([baseBranch] as const)
                : ([] as const)),
          ),
        (r) => r.workflowRunId,
        (r) =>
          TERMINAL_WORKFLOW.has(
            this.slotKeeper.liveStatus(() => this.workflowRunner.get(r.workflowRunId), r),
          ),
      );
      return { runRef: run.workflowRunId, target, classification };
    }
    if (target.kind === "loop") {
      const loopId = target.id;
      // Phase 10: route a loop-targeted task through the outer-loop runner. It flows
      // the projectId/taskId through so the loop writes its outcome back exactly like
      // any other dispatched run. Its maker/verifier iterations ride on this slot.
      const run = await this.slotKeeper.startHolding(
        slot,
        () =>
          this.loopRunner.start(
            loopId,
            prompt,
            projectId ?? "",
            paths,
            title,
            taskId,
            matchedTerms,
            runAttachments,
          ),
        (r) => r.loopRunId,
        (r) =>
          TERMINAL_LOOP.has(this.slotKeeper.liveStatus(() => this.loopRunner.get(r.loopRunId), r)),
      );
      return { runRef: run.loopRunId, target, classification };
    }
    // Phase 4a (Agent Factory telemetry): record a fallback ONLY when the
    // classifier itself picked the orchestrator (its terminal "nothing matched
    // confidently" rule) — an explicit `orchestrator` target (a directed override,
    // e.g. a legacy approved proposed-task) is a deliberate choice, not an escape, and
    // must not count toward the Agent Factory's recurrence tally.
    if (!explicitTarget) {
      const normalizedSummary = normalizeSummary(text);
      void this.activity.record({
        kind: "orchestrator-fallback",
        summary: `orchestrator fallback: ${text.length > SUMMARY_MAX_CHARS ? `${text.slice(0, SUMMARY_MAX_CHARS)}…` : text}`,
        refs: { normalizedSummary, terms: matchedTerms.join(",") },
      });
    }
    // Terminal fallback: the orchestrator session self-delegates to the right
    // subagent(s) or does the task directly — a task never no-ops.
    const run = await this.slotKeeper.startHolding(
      slot,
      () =>
        this.agentRunner.startOrchestrator(
          prompt,
          paths,
          title,
          taskId,
          matchedTerms,
          projectId ?? "",
          runAttachments,
          ...(baseBranch ? ([baseBranch] as const) : ([] as const)),
        ),
      (r) => r.runId,
      (r) => TERMINAL_AGENT.has(this.slotKeeper.liveStatus(() => this.agentRunner.get(r.runId), r)),
    );
    return { runRef: run.runId, target, classification };
  }

  /** The task text plus the prior run's latest artifact, capped; unchanged when there is none. */
  private async withPriorOutput(text: string, fromRunRef: string): Promise<string> {
    const artifact = await this.workflowRunner.readLatestArtifact(fromRunRef).catch(() => null);
    if (!artifact) return text;
    return `${text}\n\n---\n## Výstup běhu ${fromRunRef}\n${artifact.content.slice(0, FROM_RUN_MAX_CHARS)}`;
  }

  /** Exclusive MCP servers an agent's tools (plus confirmed grants) reference; none when unknown. */
  private async exclusiveMcpFor(
    agentId: string,
    toolGrants: readonly string[] | undefined,
  ): Promise<string[]> {
    if (!this.mcpLocks) return [];
    const agent = await this.agentsStore.get(agentId).catch(() => null);
    if (!agent) return [];
    return this.mcpLocks.exclusiveServersFor([...(agent.tools ?? []), ...(toolGrants ?? [])]);
  }
}
