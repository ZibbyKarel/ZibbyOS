import { dataEnvelope } from "../shared/text/compose-prompt";
import { buildRetryBrief } from "./retry-brief";
import { randomUUID } from "node:crypto";
import { intentApprovalDetail } from "../gates/intent-approval-detail";
import { EventEmitter } from "node:events";
import { existsSync, promises as fs, readFileSync } from "node:fs";
import * as path from "node:path";
import matter from "gray-matter";
import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from "@nestjs/common";
import {
  type Approval,
  type ArtifactKind,
  type DepartmentId,
  type IntendedAction,
  OPENAI_TEXT_MODELS,
  type OperatorTodos,
  type PhaseEscalation,
  type PhaseWhen,
  type PrReviewEvent,
  type Project,
  type RunFiles,
  type RunLogChunk,
  type StageRun,
  type StageVerdict,
  type TaskOutput,
  WORKFLOW_RUN_ARTIFACTS,
  type Workflow,
  type WorkflowOutput,
  type WorkflowPhase,
  type WorkflowRun,
  type WorkflowRunArtifact,
  WorkflowRunSchema,
  type Workspace,
} from "@zibby/contracts";
import { type RunAttachments } from "../agents/agent-runner.service";
import { ActivityLogService } from "../activity/activity-log.service";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { resolveSkills, skillsPromptSection } from "../skills/resolve-skills";
import { SkillNotFoundError } from "../skills/skills.errors";
import { SkillsStorageService } from "../skills/skills.storage.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { AutonomyService } from "../autonomy/autonomy.service";
import { SignalBusService } from "../automations/signal-bus.service";
import { ArtifactsStorageService, artifactRecordId } from "../artifacts/artifacts.storage.service";
import { GateEvaluatorService } from "../gates/gate-evaluator.service";
import { runDomainOf } from "../memory/department-shelf";
import { GroundingService } from "../memory/grounding.service";
import { DuplicateNoteError, VaultService } from "../memory/vault.service";
import { ClaudePreflightService } from "../runner/claude-preflight.service";
import {
  type ResolvedAiEngine,
  applyThinkingVariant,
  assertOpencodeReady,
  stageEngineTarget,
  stageSpendsClaude,
} from "../runner/ai-engine";
import {
  ClaudeRunCommandService,
  type ClaudeRunOptions,
} from "../runner/claude-run-command.service";
import { formatClaudeStreamLine } from "../runner/claude-stream-format";
import { CommandMaterializerService } from "../runner/command-materializer.service";
import { RunnerCore } from "../runner/runner-core";
import { LimitsService } from "../limits/limits.service";
import { ProjectLocalService } from "../projects/project-local.service";
import { ProjectLocalUnresolvedError } from "../projects/projects.errors";
import { AiProvidersStore } from "../ai-providers/ai-providers.store";
import { ProjectSecretsStore } from "../projects/project-secrets.store";
import { resolveGitlabLink } from "../git-host/gitlab-link";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { ResolvedProjectService } from "../projects/resolved-project.service";
import { recordGeneratedArtifactNote } from "../memory/generated-artifacts-note";
import { MachineConfigStore } from "../machine/machine-config.store";
import { McpExclusiveLocksService } from "../mcp/mcp-exclusive-locks.service";
import type { SlotGate } from "../run-slots/run-slots.service";
import { resolveGeneratedDir, resolveUnderGeneratedRoot } from "../shared/data-dir";
import { writeFileAtomic } from "../shared/file-storage/file-utils";
import { ScheduledTasksStorageService } from "../tasks/scheduled-tasks.storage.service";
import { PR_REVIEW_ARTIFACT, suggestReviewEvent } from "../tasks/task-output.service";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { TraceContextService } from "../shared/logging/trace-context.service";
import { prepareWorktreeDir, resolveWorktreeRoot } from "../shared/worktree-root";
import {
  ACTIVE_WORK_FILE,
  type ActiveWork,
  OVERLAP_HEADING,
  buildActiveWork,
  fileList,
  oneLine,
  overlaps,
} from "./active-work";
import { WorkspaceService, WorkspaceSetupError } from "../workspace/workspace.service";
import { QUALIFY_VERDICT_RIDER, buildStageTask } from "./build-stage-task";
import { stageReviewPacks } from "./review-packs";
import { WorkflowsStorageService } from "./workflows.storage.service";
import { branchLabel, branchWorkflowId, isInlineBranch } from "./inline-branch";
import { type WorkflowStageRecord, workflowStageStrategy } from "./workflow-stage.record";
import { renderProgress } from "./progress";
import {
  SUMMARY_PROSE_FILE,
  buildRunSummary,
  deriveRunOutcome,
  runSummaryInstruction,
} from "./run-summary";
import { extractOperatorTodos } from "./operator-todos";
import { buildOperatorMessagesBlock, buildResumeContext } from "./resume-context";
import { parseStageVerdict } from "./stage-verdict";
import { isPrimaryInstance } from "../shared/instance-role";

/** DI token carrying the absolute path of the directory that holds workflow run artifacts. */
export const WORKFLOW_RUNS_DIR = "WORKFLOW_RUNS_DIR";

/**
 * Lets a domain present an `approval: "ask"` gate itself (own approval kind and card).
 * "handled": it raised its own approval and will call `decideGate`; "fail": end the run
 * like a rejected gate; "default": the generic `workflow-gate` approval. May call
 * `decideGate` synchronously (the run is already parked when it is invoked).
 */
export type GatePresenter = (ctx: {
  run: WorkflowRun;
  workflow: Workflow;
  phaseId: string;
  cursor: string | null;
}) => Promise<"handled" | "fail" | "default">;

const RETENTION_MS = 30 * 60 * 1000;
const OPENAI_STAGE_SCRIPT = path.resolve(__dirname, "openai-stage.mjs");
/** Per-file cap for `consumes`/`include` text inlined into an OpenAI request. */
const OPENAI_FILE_CAP = 200 * 1024;
/**
 * TODO 9: `MCP_TOOL_TIMEOUT` for every stage. Measured on claude 2.1.322: the default
 * already held a 150 s tool call, but an Opus advisor on high thinking can take longer,
 * so it is pinned explicitly; the advisor's own spawn timeout sits below it.
 */
export const STAGE_MCP_TOOL_TIMEOUT_MS = 30 * 60 * 1000;
/**
 * Repo-root `node_modules/.bin`, on every stage's PATH. The packaged app's code
 * lives inside the .app bundle, so it points at the source checkout it was built
 * from (`ZIBBY_SOURCE_ROOT`); a plain run anchors on this file like `data-dir.ts`.
 */
const REPO_BIN_DIR = path.join(
  process.env.ZIBBY_SOURCE_ROOT ?? path.resolve(__dirname, "..", "..", "..", ".."),
  "node_modules",
  ".bin",
);
const MAX_LISTED = 50;
/** Dropped into a delivered output folder so a re-delivery recognises its own folder. */
const RUN_MARKER = ".zibby-run-id";
const AGGREGATE_FILE = "run.json";

/** How deep `workflow` phases may nest sub-runs (parent → child → grandchild …). */
const MAX_SUB_RUN_DEPTH = 3;

/** Total spend of a run: model + external cost over every stage. */
/** An agent's tools plus `Write` when the phase `produces` a file (no list = unrestricted). */
export function withProducesWrite(
  tools: readonly string[] | undefined,
  produces: string | undefined,
): readonly string[] | undefined {
  if (!tools?.length || !produces || tools.includes("Write")) return tools;
  return [...tools, "Write"];
}

function runSpend(run: WorkflowRun): number {
  return run.stageRuns.reduce((sum, s) => sum + (s.costUsd ?? 0) + (s.externalCostUsd ?? 0), 0);
}

/**
 * P1-03 snapshot of the spend cap at start. A sub-run shares its parent's cap: it gets
 * at most the parent's remaining spend, even when its own workflow is uncapped.
 */
function budgetSnapshot(
  own: Workflow["budget"],
  parentRemaining: number | undefined,
): { budget?: NonNullable<WorkflowRun["budget"]> } {
  if (parentRemaining === undefined) return own ? { budget: { ...own, spentUsd: 0 } } : {};
  const maxCostUsd = Math.min(own?.maxCostUsd ?? parentRemaining, parentRemaining);
  return { budget: { maxCostUsd, warnAtPct: own?.warnAtPct ?? 70, spentUsd: 0 } };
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

/**
 * Departments whose delivered artifacts are handed on as a signal (TODO 13).
 * Every other owner emits nothing. `title`/`ask` shape the dispatched task text.
 */
const ARTIFACT_SIGNALS: Partial<
  Record<DepartmentId, { kind: string; title: string; ask: string; copyLabel: string }>
> = {
  rnd: {
    kind: "research-artifact",
    title: "Research: research artifact",
    ask: "Build on this research.",
    copyLabel: "Research (this run)",
  },
  qa: {
    kind: "qa-findings",
    title: "QA: findings",
    ask: "Reproduce and fix the confirmed defects.",
    copyLabel: "Findings (this run)",
  },
};

// Re-exported so the controller can map it to a 404 without importing the core.
export { RunNotFoundError } from "../runner/runner-core";

/** Raised when a workflow run id is unknown — controllers map it to a 404. */
export class WorkflowRunNotFoundError extends Error {
  constructor(id: string) {
    super(`Workflow run "${id}" not found`);
    this.name = "WorkflowRunNotFoundError";
  }
}

/**
 * Raised when resume-with-note targets a run that is not retries-parked —
 * controllers map it to a 409. Approval-parked runs resume only through the
 * approvals path, so there is exactly one gate per parking machine.
 */
export class RunNotRetriesParkedError extends Error {
  constructor(id: string) {
    super(`Workflow run "${id}" is not retries-parked`);
    this.name = "RunNotRetriesParkedError";
  }
}

/**
 * Phase 43 — raised when {@link WorkflowRunnerService.stop} targets a run with no
 * live stage child to kill (already terminal, parked, or paused-limit) — controllers
 * map it to a 409. Only a truly `running` run owns a process to interrupt.
 */
export class WorkflowRunNotStoppableError extends Error {
  constructor(id: string) {
    super(`Workflow run "${id}" is not running`);
    this.name = "WorkflowRunNotStoppableError";
  }
}

/**
 * Raised when a pause targets a run that is neither running nor parked on a
 * mid-stage approval (there is no next stage boundary to stop at) → 409.
 */
export class WorkflowRunNotPausableError extends Error {
  constructor(id: string) {
    super(`Workflow run "${id}" cannot be paused (not running)`);
    this.name = "WorkflowRunNotPausableError";
  }
}

/**
 * Raised when an operator message targets a finished run (nothing will start again
 * to receive it) or names a phase that is not an agent phase of the workflow → 409.
 */
export class WorkflowRunNotMessageableError extends Error {
  constructor(id: string, why = "the run is finished") {
    super(`Workflow run "${id}" cannot take a message (${why})`);
    this.name = "WorkflowRunNotMessageableError";
  }
}

/**
 * A stage that could not even be built (unknown `/skill`, missing agent). It is
 * deterministic, so the driver fails the run outright — never the loop/retry path,
 * which would re-run real (paid) earlier phases for nothing. Carries the `error`
 * stage record to append.
 */
export class StageBuildError extends Error {
  constructor(
    message: string,
    readonly stage: StageRun,
  ) {
    super(message);
    this.name = "StageBuildError";
  }
}

/**
 * An in-process step of a `system` phase (no child process, no tokens). `output` is written
 * to the phase's `produces`; `{ ok: false }` (or a throw) fails the stage like any other.
 */
export type SystemAction = (ctx: {
  run: WorkflowRun;
  workflow: Workflow;
  phase: WorkflowPhase;
  stageDir: string;
}) => Promise<{ ok: true; output?: string } | { ok: false; error: string }>;

/** Only an agent phase reads the resume-context channel messages ride on. */
function readsStageContext(phase: WorkflowPhase): boolean {
  return phase.type === "agent";
}

/** Caps for {@link WorkflowRunnerService.listRunFiles}. */
const RUN_FILES_MAX_ENTRIES = 500;
const RUN_FILES_MAX_DEPTH = 4;

/** The status of an agent or loop run; null when that run is not known. */
export type RunStatusProbe = (kind: "agent" | "loop", runRef: string) => string | null;

/** Run statuses that keep a task with no outcome out of the active-work overview. */
const DEAD_RUN_STATUSES = new Set(["done", "error", "failed", "interrupted"]);

/**
 * Runs a workflow by chaining its phases through the shared {@link RunnerCore}: one
 * child process per phase (so each stage's log polls independently), handoff over
 * disk (phase N's `produces` is copied into phase N+1's `consumes`), and the
 * tester loop / back-edge with `maxRetries` as a hard fuse against an infinite
 * loop.
 *
 * The aggregate {@link WorkflowRun} is held in memory and mirrored to a
 * `<runRoot>/run.json` sidecar after every transition, so a restart can report an
 * accurate `currentStage`. A workflow can't auto-resume a mid-flight child, so a
 * run left `running` at restart is reconciled to `failed` (same honesty as agent
 * runs being relabelled `interrupted`).
 */
@Injectable()
export class WorkflowRunnerService implements OnModuleInit, OnModuleDestroy {
  private readonly dir: string;
  private readonly core: RunnerCore<WorkflowStageRecord>;
  private readonly runs = new Map<string, WorkflowRun>();
  /**
   * Phase 43 — workflow run ids with an operator-requested stop in flight. Set by
   * {@link stop} right before killing the live stage child; consumed (and cleared)
   * by {@link drive} the moment that stage's `waitForStage` returns, so the loop
   * lands the aggregate `interrupted` instead of taking its normal retry/park path.
   */
  private readonly stopRequested = new Set<string>();
  /** Per parent run: the tail of its serialized branch-settle chain (see settleBranches). */
  private readonly branchChains = new Map<string, Promise<void>>();
  /**
   * Set once the API is shutting down: `core.shutdown()` kills every live stage
   * child, and without this the driver would read that kill as a stage failure and
   * spend a retry spawning the loop target — which dies with the process moments later.
   */
  private shuttingDown = false;
  private readonly log: ScopedLogger;
  /**
   * Push channel for aggregate transitions. Unlike agent runs (whose lifecycle the
   * core owns), the workflow aggregate lives here, so the event fires from
   * {@link writeAggregate} — every persisted transition (stage advance, finish)
   * notifies the `/api/events` SSE channel, replacing the FE's 1s aggregate poll.
   */
  private readonly events = new EventEmitter();

  /** Single registrant that may present an `approval: "ask"` gate itself (see {@link setGatePresenter}). */
  private gatePresenter: GatePresenter | null = null;
  /** The scheduler's run-slot gate for decided approvals (see {@link setSlotGate}). */
  private slotGate: SlotGate | null = null;
  /** The scheduler's view of agent and loop runs (see {@link setRunStatusProbe}). */
  private runStatusProbe: RunStatusProbe | null = null;
  private readonly systemActions = new Map<string, SystemAction>();
  /** Failure text of system stages (they have no core log), by stage runId. */
  private readonly systemErrors = new Map<string, string>();

  constructor(
    @Inject(WORKFLOW_RUNS_DIR) dir: string,
    private readonly workflows: WorkflowsStorageService,
    private readonly agents: AgentsStorageService,
    private readonly claude: ClaudeRunCommandService,
    private readonly commandMaterializer: CommandMaterializerService,
    private readonly preflight: ClaudePreflightService,
    private readonly approvals: ApprovalsService,
    private readonly gates: GateEvaluatorService,
    private readonly projects: ProjectsStorageService,
    private readonly workspace: WorkspaceService,
    private readonly grounding: GroundingService,
    private readonly vault: VaultService,
    private readonly limits: LimitsService,
    private readonly logger: LoggerService,
    private readonly trace: TraceContextService,
    private readonly projectSecrets: ProjectSecretsStore,
    private readonly activity: ActivityLogService,
    private readonly artifacts: ArtifactsStorageService,
    private readonly projectLocal: ProjectLocalService,
    // R&D/QA deliveries are emitted as signals (a leaf module).
    private readonly signalBus: SignalBusService,
    // A phase's `/skill` (own or external) is resolved per stage.
    private readonly skills: SkillsStorageService,
    // Phase 4 — autonomy signs off a pr-review comment gate at creation.
    @Optional() private readonly autonomy?: AutonomyService,
    // Phase 4 — the run's task, so only a real pr-review task's gate is signed off.
    @Optional() private readonly tasks?: ScheduledTasksStorageService,
    // Global AI provider keys (OPENAI_API_KEY), lowest-precedence stage env.
    @Optional() private readonly aiProviders?: AiProvidersStore,
    // Resolves the project's GitLab link so the PR is opened as a merge request.
    @Optional() private readonly resolvedProjects?: ResolvedProjectService,
    // THIS machine's config — `generatedRoot` is where run artifacts are delivered.
    @Optional() private readonly machineConfig?: MachineConfigStore,
    // A stage whose agent uses an exclusive MCP server (a persistent browser profile)
    // takes that server's lock for its lifetime.
    @Optional() private readonly mcpLocks?: McpExclusiveLocksService,
  ) {
    this.dir = path.resolve(dir);
    this.log = logger.child(WorkflowRunnerService.name);
    // One listener per open SSE connection; lift the default cap of 10.
    this.events.setMaxListeners(0);
    // Variant B for stages: a live claude stage announcing a destructive action
    // (via the hook's intent-request.json) routes through the gate evaluator.
    this.core = new RunnerCore(
      this.dir,
      workflowStageStrategy,
      // Phase 9: a stage's usage-limit line busts the limits cache (previously the
      // workflow runner dropped the signal entirely — undefined here).
      () => this.limits.noteLimitHit(),
      (stageRunId, action) => this.onStageIntent(stageRunId, action),
      logger.child("RunnerCore:workflow"),
      // Flatten each claude stream-json event back into readable log text, so a
      // stage's log shows the agent's whole run (thinking + tool calls), not just
      // its final message. Pass-through on any non-stream-json line, so tool
      // shell stages and demo stages are unaffected (mirrors the agent runner).
      formatClaudeStreamLine,
      // Phase 9: resolve a limit-paused stage's resume epoch so the core stamps it on
      // the stage record (the aggregate copies it up).
      (detected) => this.limits.resolveResumeAt(detected),
    );
  }

  async onModuleInit(): Promise<void> {
    // Approval decisions on a parked stage route back here: approve releases the
    // blocked child (the same live process continues), reject aborts it — the
    // stage lands `interrupted` and the driver takes its normal failure path.
    this.approvals.register("workflow-stage", {
      resume: async (stageRunId) => {
        try {
          // The parked run gave its run slot back; the stage continues once it has one.
          await this.gated(this.workflowRunIdOfStage(stageRunId), async () => {
            await this.core.resume(stageRunId);
            await this.setAggregateStatus(stageRunId, "running");
          });
        } catch (error) {
          // The run may have been deleted while its approval sat in the queue.
          this.log.warn("workflow-stage resume skipped (run not found)", {
            stageRunId,
            err: error instanceof Error ? error.message : String(error),
          });
        }
      },
      // A rejected stage approval stops the whole run: marked as an operator stop so
      // `drive()` lands it `interrupted` instead of spending a retry on the killed stage.
      cancel: (stageRunId) => {
        // Only a live stage (held or running) has a drive() waiting to consume the stop
        // mark — a stale approval (stage already terminal, e.g. after a restart) or an
        // unknown stage must not leave one behind for a later continue to trip over.
        let workflowRunId: string | undefined;
        try {
          const rec = this.core.get(stageRunId);
          if (rec.status === "awaiting-approval" || rec.status === "running") {
            workflowRunId = rec.workflowRunId;
          }
        } catch {
          // unknown stage → core.cancel below throws and logs
        }
        if (workflowRunId) this.stopRequested.add(workflowRunId);
        try {
          this.core.cancel(stageRunId);
        } catch (error) {
          if (workflowRunId) this.stopRequested.delete(workflowRunId);
          this.log.warn("workflow-stage cancel skipped (run not found)", {
            stageRunId,
            err: error instanceof Error ? error.message : String(error),
          });
        }
      },
    });
    // A workflow-level `pr` output sink parks the whole aggregate (no live child).
    // The approval's runId IS the workflowRunId: approve → run the gated push and
    // finish the run; reject → leave the branch work without a PR (still `done`).
    this.approvals.register("workflow-output", {
      resume: (workflowRunId) => this.resumeOutput(workflowRunId, "approved"),
      cancel: (workflowRunId) => void this.resumeOutput(workflowRunId, "rejected"),
    });
    // P1-02/P1-03: a run parked at a phase boundary (stage checkpoint or spend cap).
    this.approvals.register("workflow-gate", {
      resume: (workflowRunId, approval, checkpointArtifact) =>
        this.gated(workflowRunId, async () => {
          if (checkpointArtifact !== undefined)
            await this.replaceGatedArtifact(workflowRunId, checkpointArtifact);
          await this.resumeGate(
            workflowRunId,
            "approved",
            undefined,
            approval?.reviewEvent,
            approval?.reviewDocument,
            approval?.ownReview,
          );
        }),
      cancel: (workflowRunId) => void this.resumeGate(workflowRunId, "rejected"),
      revise: (workflowRunId, note) =>
        this.gated(workflowRunId, () => this.resumeGate(workflowRunId, "revised", note)),
    });
    await this.core.init();
    await this.reconstruct();
    // Registered after the sweep so reconstruct's own writes never settle a parent twice.
    this.events.on("status", (run: WorkflowRun) => void this.onChildStatus(run));
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    await this.core.shutdown();
  }

  /**
   * Start a run of `workflowId`. Returns immediately; phases run in the background.
   * `project` (id or name from the request) resolves against the registry: its
   * `path` becomes the spawn cwd of claude stages. Unresolvable → sandbox-only
   * (deterministic for demo/e2e).
   */
  async start(
    workflowId: string,
    taskId?: string,
    projectRef?: string,
    matchedTerms?: string[],
    /**
     * Phase 10: a loop supplies its per-run worktree so every stage of this maker
     * iteration spawns on the loop's branch. When present the runner skips
     * self-creating a worktree. Absent for every existing caller (no behaviour change).
     */
    externalWorkspace?: Workspace,
    /**
     * The originating task's chosen output (the dialog selector). When set it OVERRIDES
     * the workflow definition's `outputs:` for this run only — `void` suppresses even a
     * declared `pr`. Absent = inherit the definition (every existing caller).
     */
    taskOutput?: TaskOutput,
    /**
     * N2b: the run's original request — an upstream chain artifact or the task's
     * instructions. Written to `<run>/context/input.md` (P1-T3: durable,
     * files-as-truth, alongside any other workflow-level input), named to every
     * agent phase, and threaded as the initial handoff source when the FIRST phase
     * `consumes`, exactly like an inner-workflow `produces` → `consumes` copy.
     */
    input?: string,
    /**
     * Sub-run: the parent run whose `workflow` phase starts this one, and the parent's
     * remaining spend (the child shares the parent's cap — it never gets more).
     */
    child?: { parentRunId: string; maxCostUsd?: number },
    /**
     * Spending audit: the originating task's uploaded files. Copied into
     * `<run>/context/attachments/` (symlinked into every stage) and listed in the
     * first phase's input. Absent for every other caller.
     */
    attachments?: RunAttachments,
    /** todo-8 handover: cut the run's worktree from this existing local branch. */
    baseBranch?: string,
    /** "Use the output of run X": its latest artifact is copied into `context/from-run/`. */
    fromRun?: string,
  ): Promise<WorkflowRun> {
    // Throws WorkflowNotFoundError / InvalidWorkflowIdError when unknown → 404.
    const workflow = await this.workflows.get(workflowId);

    // Claude-mode stages spawn real agent sessions — refuse the whole run up front
    // when an engine its agent phases use can't start one (→ 503). Demo workflows
    // keep working. Each opencode stage is checked again at build time.
    if (process.env.AGENT_RUNNER_MODE === "claude") await this.preflightEngines(workflow);

    // A caller-named project wins; else the workflow's own default binding.
    const project = await this.resolveProject(projectRef ?? workflow.project);

    // Two starts of the same workflow in one millisecond would share an id (and a
    // run folder) — claim the folder exclusively and bump the stamp on a clash.
    await fs.mkdir(this.dir, { recursive: true });
    let startedMs = Date.now();
    for (;;) {
      const claimed = await fs
        .mkdir(path.join(this.dir, `${workflowId}_${startedMs}`))
        .then(() => !this.runs.has(`${workflowId}_${startedMs}`))
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === "EEXIST") return false;
          throw error;
        });
      if (claimed) break;
      startedMs += 1;
    }
    const workflowRunId = `${workflowId}_${startedMs}`;
    const root = path.join(this.dir, workflowRunId);
    // P1-T3 (Fáze 3): workflow-level inputs live in a shared, read-only `context/`
    // folder off the run root — every stage symlinks it in (below) so the whole
    // run's inputs are available everywhere without duplicating them into each
    // stage's sandbox. Created unconditionally (even when this run carries no
    // chain input) so every stage's `context` symlink resolves to a real folder.
    const contextDir = path.join(root, "context");
    await fs.mkdir(contextDir, { recursive: true });

    // Spending audit: copy the task's attachments into context/attachments/ and
    // list them for the first phase. Names come from storage, but a separator or
    // `..` is still refused (skip + warn) so a name can never escape the folder.
    if (attachments?.names.length) {
      const copied: string[] = [];
      const attDir = path.join(contextDir, "attachments");
      await fs.mkdir(attDir, { recursive: true });
      for (const name of attachments.names) {
        if (name !== path.basename(name) || name.includes("\\") || name === ".." || name === ".") {
          this.log.warn("attachment skipped — unsafe name", { workflowRunId, name });
          continue;
        }
        await fs.copyFile(path.join(attachments.dir, name), path.join(attDir, name));
        copied.push(name);
      }
      if (copied.length) {
        const section = `## Přílohy\n${copied.map((n) => `- context/attachments/${n}`).join("\n")}`;
        input = input === undefined ? section : `${input}\n\n${section}`;
      }
    }

    if (fromRun) {
      const section = await this.priorRunSection(fromRun, contextDir);
      if (section) input = [input?.trim(), section].filter(Boolean).join("\n\n");
    }

    const firstPhase = workflow.phases[0];
    const run: WorkflowRun = {
      workflowRunId,
      workflowId,
      status: "running",
      currentStage: firstPhase ? firstPhase.id : null,
      stageRuns: [],
      startedAt: new Date(startedMs).toISOString(),
      cwd: root,
      ...(taskId ? { taskId } : {}),
      ...(project ? { projectPath: project.path, projectId: project.id } : {}),
      // todo-32: a named ref that did not resolve is kept, so the stage gate resolves its
      // actions at the strictest place rather than the root.
      ...(!project && (projectRef ?? workflow.project)
        ? { unresolvedProject: projectRef ?? workflow.project }
        : {}),
      // Persisted so a parked/resumed run re-grounds each stage identically after
      // a restart (Phase 4) — the classifier's matched terms drive MOC selection.
      ...(matchedTerms?.length ? { matchedTerms } : {}),
      // A directed task's output choice overrides the definition's `outputs:` for this
      // run (void → [] suppresses even a declared PR). Absent = inherit.
      ...(taskOutput ? { outputsOverride: this.toOutputsOverride(taskOutput, workflow) } : {}),
      // P1-03: snapshot the spend cap so a later edit of the workflow never moves
      // the loopposts under a run already in flight.
      ...budgetSnapshot(workflow.budget, child?.maxCostUsd),
      ...(child ? { parentRunId: child.parentRunId } : {}),
    };
    this.runs.set(workflowRunId, run);
    await this.writeAggregate(run);

    // TODO 13: an unmet `requires` ends the run here — before any worktree, stage
    // or agent — with the reason recorded on the aggregate (never a silent no-op).
    const unmet = unmetRequirement(workflow, project);
    if (unmet) {
      run.status = "failed";
      run.currentStage = null;
      run.failedReason = unmet;
      await this.writeAggregate(run);
      this.log.warn("workflow run refused: unmet requirement", { workflowRunId, reason: unmet });
      return run;
    }

    // Phase 3.1: a git project gets a dedicated worktree under the run dir so every
    // stage works on the run's own `zibby/*` branch (the operator's checkout is
    // never touched). A non-git project keeps the Phase 2 direct-checkout cwd. A
    // *git* project whose worktree creation fails must NOT silently fall back onto
    // the main checkout — that is exactly what 3.1 prevents — so the run is born
    // failed (no driver) with the reason logged.
    if (externalWorkspace) {
      // Phase 10: spawn every stage on the loop's branch; the loop owns the worktree.
      run.workspace = externalWorkspace;
      await this.writeAggregate(run);
    } else if (project) {
      // Phase 77: resolve THIS machine's local clone first (clone into cloneRoot
      // when absent+gitRemote); a project that's absent with no remote fails the
      // run just as clearly as a worktree-setup failure — same catch, same
      // failed-run path.
      try {
        const local = await this.projectLocal.resolveForRun(project);
        if (local.isGitRepo && local.path) {
          run.workspace = await this.workspace.createWorktree({
            projectPath: local.path,
            runId: workflowRunId,
            slug: workflowId,
            ...(input ? { taskText: input } : {}),
            ...(baseBranch ? { baseBranch } : {}),
            ...(project.baseBranch ? { projectBaseBranch: project.baseBranch } : {}),
            // Phase 12.7: worktree OUTSIDE the repo/data tree (only artifacts stay under root).
            dir: await prepareWorktreeDir(workflowRunId),
          });
          await this.writeAggregate(run);
        }
      } catch (error) {
        if (
          !(error instanceof WorkspaceSetupError) &&
          !(error instanceof ProjectLocalUnresolvedError)
        ) {
          throw error;
        }
        run.status = "failed";
        run.currentStage = null;
        run.failedReason = error.message;
        await this.writeAggregate(run);
        this.log.error("workflow run failed: worktree setup", {
          workflowRunId,
          projectPath: project.path,
          err: error.message,
        });
        return run;
      }
    }

    this.log.info("starting workflow run", {
      workflowId,
      workflowRunId,
      phases: workflow.phases.length,
      projectPath: project?.path,
      branch: run.workspace?.branch,
    });

    // N2b: materialize the operator/task input as `context/input.md`. This IS the
    // workflow-level input (P1-T3 investigation: no other file plays that role —
    // `readArtifact`'s allowlist never includes it). Written for any non-blank input:
    // every agent phase is pointed at it (`buildStageCommand`), and `recomputeHandoff`
    // falls back to it. It lives in `context/` (durable, files-as-truth) alongside any
    // other workflow-level input. Only when the first phase `consumes` something is it
    // also that phase's handoff, placed by drive() via the same placeHandoff path as
    // any inner handoff.
    let initialHandoff: string | null = null;
    const firstConsumes = Boolean(workflow.phases[0]?.consumes);
    if (input !== undefined && (firstConsumes || input.trim())) {
      const inputFile = path.join(contextDir, "input.md");
      try {
        await fs.writeFile(inputFile, input, "utf8");
        // Fáze 3: workflow inputs are read-only for every phase — they are inputs of
        // the whole run, not a stage's own handoff artifact.
        await fs.chmod(inputFile, 0o444).catch(() => {});
        if (firstConsumes) initialHandoff = inputFile;
      } catch (error) {
        // A consuming first phase cannot work without it; for any other run the file
        // is only extra context.
        if (firstConsumes) throw error;
        this.log.warn("context/input.md not written; the run continues without it", {
          workflowRunId,
          err: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // P1-T3 (Fáze 4): `output/` is the run's canonical delivery source — created
    // here for consistency with `context/`, populated lazily by `resolveOutputSource`
    // the first time a terminal output actually needs it (see there).
    await fs.mkdir(path.join(root, "output"), { recursive: true });

    // Fire-and-forget driver; the FE polls getRun for progress. The driver runs
    // after this request returns, so re-open a logging scope keyed by the run id
    // (carrying the originating trace id) for every line the background work emits.
    const traceId = this.trace.getTraceId() ?? randomUUID();
    const firstCursor = workflow.phases[0]?.id;
    void this.trace.run({ traceId, runId: workflowRunId }, () =>
      initialHandoff && firstCursor
        ? this.drive(run, workflow, project, {
            cursor: firstCursor,
            handoffSource: initialHandoff,
            retries: new Map(),
          })
        : this.drive(run, workflow, project),
    );
    return run;
  }

  /**
   * Copy `fromRun`'s latest artifact into `context/from-run/` and list it with the run's
   * registered deliveries. Null when there is nothing to take; never fails the new run.
   */
  private async priorRunSection(fromRun: string, contextDir: string): Promise<string | null> {
    try {
      const artifact = await this.readLatestArtifact(fromRun);
      if (!artifact) return null;
      const name = path.basename(artifact.name);
      const dir = path.join(contextDir, "from-run");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, name), artifact.content, "utf8");
      await fs.chmod(path.join(dir, name), 0o444).catch(() => {});
      const delivered = (await this.artifacts.list().catch(() => []))
        .filter((r) => r.producedBy.runRef === fromRun)
        .map((r) => `- ${r.kind}: ${r.locator}`);
      return [`## Výstup běhu ${fromRun}`, `- context/from-run/${name}`, ...delivered].join("\n");
    } catch (error) {
      this.log.warn("prior run output not attached", {
        fromRun,
        err: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Resolve the request's free-form project reference against the registry —
   * by id first, then by exact name. Unknown/absent → null (sandbox-only run);
   * never throws (the project is an enhancement, not a precondition).
   */
  private async resolveProject(projectRef: string | undefined): Promise<Project | null> {
    if (!projectRef) return null;
    try {
      return await this.projects.get(projectRef);
    } catch {
      const all = await this.projects.list().catch((): Project[] => []);
      return all.find((p) => p.name === projectRef) ?? null;
    }
  }

  /**
   * Re-resolve a run's project (for resume after restart): its stored `projectId`, else
   * its persisted `projectPath`. A registry record deleted in the meantime degrades to a
   * synthetic project carrying just the path — cwd still applies.
   */
  private async projectForRun(run: WorkflowRun): Promise<Project | null> {
    if (run.projectId) {
      const project = await this.projects.get(run.projectId).catch(() => null);
      if (project) return project;
    }
    if (!run.projectPath) return null;
    const all = await this.projects.list().catch((): Project[] => []);
    return (
      all.find((p) => p.path === run.projectPath) ?? {
        id: "unregistered",
        name: "unregistered",
        path: run.projectPath,
      }
    );
  }

  /**
   * Resume a retries-parked run with an operator note: the note lands in
   * `<phaseId>.note.md` AND is appended to the failure context file (so the
   * retried phase sees failure + guidance in one handoff), the parked phase's
   * retry counter resets, and the driver re-enters the machine at `loop.to`.
   * Throws {@link RunNotRetriesParkedError} (→ 409) for any other state.
   */
  async resumeParked(workflowRunId: string, note?: string): Promise<WorkflowRun> {
    let run = this.runs.get(workflowRunId);
    if (!run) {
      const fromDisk = await this.readAggregate(workflowRunId);
      if (!fromDisk) throw new WorkflowRunNotFoundError(workflowRunId);
      this.runs.set(workflowRunId, fromDisk);
      run = fromDisk;
    }
    // Parked on a sub-run: resume the sub-run (hidden from the feed); `onChildStatus`
    // mirrors it back onto this parent.
    if (run.status === "parked" && run.parkedReason === "child" && run.pendingChild) {
      return this.resumeParked(run.pendingChild.childRunId, note);
    }
    // Parked on branches: resume every parked branch child; settleBranches un-parks us.
    if (run.status === "parked" && run.parkedReason === "child" && run.pendingBranches) {
      let resumed = 0;
      let firstError: unknown;
      for (const b of run.pendingBranches.branches) {
        if (!b.childRunId || (b.status !== "parked" && b.status !== "paused-limit")) continue;
        try {
          await this.resumeParked(b.childRunId, note);
          resumed++;
        } catch (error) {
          firstError ??= error;
        }
      }
      if (resumed === 0 && firstError) throw firstError;
      return run;
    }
    // Phase 9 widens the resumable parkings from `retries`-only to `retries | limit`;
    // a `paused` run re-enters the parked phase in place (no parked surface).
    if (run.status === "parked" && run.parkedReason === "paused") {
      return this.resumeInPlace(run, note);
    }
    const isLimit = run.parkedReason === "limit";
    if (run.status !== "parked" || (run.parkedReason !== "retries" && !isLimit) || !run.parked) {
      throw new RunNotRetriesParkedError(workflowRunId);
    }
    const workflow = await this.workflows.get(run.workflowId);
    const parked = run.parked;
    const phase = workflow.phases.find((p) => p.id === parked.phaseId);
    // A retries-parking re-enters the loop back-edge (needs a loop); a limit-parking
    // re-runs the parked phase itself, so it only needs the phase to still exist.
    if (!phase) throw new RunNotRetriesParkedError(workflowRunId);
    if (!isLimit && !phase.loop) throw new RunNotRetriesParkedError(workflowRunId);

    const trimmed = note?.trim();
    if (trimmed) {
      this.recordDeliveredNote(
        run,
        trimmed,
        isLimit ? parked.phaseId : (phase.loop?.to ?? parked.phaseId),
      );
      await fs
        .writeFile(path.join(run.cwd, `${parked.phaseId}.note.md`), `${trimmed}\n`, "utf8")
        .catch(() => {});
      await fs
        .appendFile(parked.failureFile, `\n\n## Operator note\n\n${trimmed}\n`, "utf8")
        .catch(() => {});
    }

    const retries = new Map(Object.entries(run.retries ?? {}));
    // A limit-parking does NOT reset the loop retry map (the pause never consumed it);
    // a retries-parking resets the parked phase's counter so the loop gets a fresh run.
    if (!isLimit) retries.set(parked.phaseId, 0);

    // Limit: re-run the parked phase in place; retries: take the loop back-edge.
    const cursor = isLimit ? parked.phaseId : (phase.loop as NonNullable<typeof phase.loop>).to;
    // Limit: the failure file is just a flap note — feed the real upstream handoff;
    // retries: the failure context IS the handoff the retried phase consumes.
    const handoffSource = isLimit
      ? (this.pendingRetryBrief(run, workflow, cursor) ??
        this.recomputeHandoff(run, workflow, cursor))
      : parked.failureFile;

    run.status = "running";
    this.stopRequested.delete(workflowRunId); // a stale stop mark must not end the new drive
    delete run.parkedReason;
    delete run.parked;
    run.retries = Object.fromEntries(retries);
    run.currentStage = cursor;
    await this.writeAggregate(run);
    this.log.info("parked workflow run resumed", {
      workflowRunId,
      phase: parked.phaseId,
      reason: isLimit ? "limit" : "retries",
      resumeTo: cursor,
      withNote: Boolean(trimmed),
    });

    const project = await this.projectForRun(run);
    // Phase 9.3: the retried/resumed phase carries the resume-context (progress +
    // committed checkpoints + the operator note, when given). A retries-parking also
    // carries its failure context; a limit-parking's "flap note" file isn't a failure.
    const pendingBrief = isLimit ? this.pendingRetryBrief(run, workflow, cursor) : null;
    const failureTail = isLimit
      ? pendingBrief
        ? await this.pendingFailureText(pendingBrief)
        : undefined
      : await fs.readFile(parked.failureFile, "utf8").catch(() => undefined);
    const resumeContext = await this.composeResumeContext(
      run,
      workflow.phases.map((p) => p.id),
      { note: trimmed, failureTail },
    );
    const traceId = this.trace.getTraceId() ?? randomUUID();
    void this.trace.run({ traceId, runId: workflowRunId }, () =>
      this.drive(run, workflow, project, { cursor, handoffSource, retries, resumeContext }),
    );
    return run;
  }

  /**
   * Step past `phase` as if it had passed: the next phase in `order` (null = chain done)
   * plus the handoff a successful pass would have given it — the phase's own `produces`
   * file when it wrote one in `dir`, else the handoff it received. Shared by a loop's
   * `then: "continue"` and {@link skipParked}.
   */
  private continuePast(
    run: WorkflowRun,
    order: Workflow["phases"],
    phase: Workflow["phases"][number],
    handoff: string | null,
    dir: string,
  ): { cursor: string | null; handoffSource: string | null } {
    let handoffSource = handoff;
    if (phase.produces && existsSync(path.join(dir, phase.produces)))
      handoffSource = path.join(dir, phase.produces);
    const next = order[order.findIndex((p) => p.id === phase.id) + 1];
    if (next)
      handoffSource = this.consumedHandoff(run, order, next, handoffSource, {
        phaseId: phase.id,
        dir,
      });
    return { cursor: next?.id ?? null, handoffSource };
  }

  /**
   * Skip the phase a run is parked on (retries exhausted, or a usage-limit flap): the run
   * continues at the next phase exactly like a loop's `then: "continue"`; with no next
   * phase it delivers its outputs. Throws {@link RunNotRetriesParkedError} (→ 409) for
   * any other state.
   */
  async skipParked(workflowRunId: string): Promise<WorkflowRun> {
    let run = this.runs.get(workflowRunId);
    if (!run) {
      const fromDisk = await this.readAggregate(workflowRunId);
      if (!fromDisk) throw new WorkflowRunNotFoundError(workflowRunId);
      this.runs.set(workflowRunId, fromDisk);
      run = fromDisk;
    }
    if (
      run.status !== "parked" ||
      (run.parkedReason !== "retries" && run.parkedReason !== "limit") ||
      !run.parked
    ) {
      throw new RunNotRetriesParkedError(workflowRunId);
    }
    const workflow = await this.workflows.get(run.workflowId);
    const parked = run.parked;
    const order = workflow.phases;
    const phase = order.find((p) => p.id === parked.phaseId);
    if (!phase) throw new RunNotRetriesParkedError(workflowRunId);
    const phaseIds = order.map((p) => p.id);
    const { cursor, handoffSource } = this.continuePast(
      run,
      order,
      phase,
      this.recomputeHandoff(run, workflow, phase.id),
      path.join(run.cwd, this.latestStageDir(run, phase.id)),
    );

    run.status = "running";
    this.stopRequested.delete(workflowRunId); // a stale stop mark must not end the new drive
    delete run.parkedReason;
    delete run.parked;
    run.currentStage = cursor;
    await this.writeAggregate(run);
    this.log.warn("parked workflow run: phase skipped (good enough)", {
      workflowRunId,
      phase: parked.phaseId,
      continueAt: cursor,
    });
    const traceId = this.trace.getTraceId() ?? randomUUID();
    if (!cursor) {
      void this.trace.run({ traceId, runId: workflowRunId }, () =>
        this.runOutputs(run, workflow, 0, phaseIds),
      );
      return run;
    }
    const project = await this.projectForRun(run);
    void this.trace.run({ traceId, runId: workflowRunId }, () =>
      this.drive(run, workflow, project, {
        cursor,
        handoffSource,
        retries: new Map(Object.entries(run.retries ?? {})),
      }),
    );
    return run;
  }

  /**
   * Re-drive a `paused` run at the phase it stopped before.
   * A pause recorded the exact handoff in `pendingGate` (a loop back-edge's failure
   * file included); otherwise it is recomputed from the nearest upstream phase.
   */
  private async resumeInPlace(run: WorkflowRun, note?: string): Promise<WorkflowRun> {
    const workflow = await this.workflows.get(run.workflowId);
    const gate = run.pendingGate;
    const cursor = gate?.cursor ?? run.currentStage ?? workflow.phases[0]?.id;
    if (!cursor) throw new RunNotRetriesParkedError(run.workflowRunId);
    const brief = this.pendingRetryBrief(run, workflow, cursor);
    const handoffSource = gate
      ? gate.handoffSource
      : (brief ?? this.recomputeHandoff(run, workflow, cursor));
    const reason = run.parkedReason;
    // A paused run's note is a message like any other: queued, delivered into the next agent stage.
    const trimmed = note?.trim();
    if (trimmed) this.queueOperatorMessage(run, trimmed, "all");
    run.status = "running";
    this.stopRequested.delete(run.workflowRunId); // a stale stop mark must not end the new drive
    delete run.parkedReason;
    delete run.pendingGate;
    run.currentStage = cursor;
    await this.writeAggregate(run);
    this.log.info("parked workflow run resumed in place", {
      workflowRunId: run.workflowRunId,
      reason,
      cursor,
    });
    const project = await this.projectForRun(run);
    const resumeContext = await this.composeResumeContext(
      run,
      workflow.phases.map((p) => p.id),
      brief ? { failureTail: await this.pendingFailureText(brief) } : {},
    );
    const retries = new Map(Object.entries(run.retries ?? {}));
    const traceId = this.trace.getTraceId() ?? randomUUID();
    void this.trace.run({ traceId, runId: run.workflowRunId }, () =>
      this.drive(run, workflow, project, { cursor, handoffSource, retries, resumeContext }),
    );
    return run;
  }

  /**
   * Phase 9: the workflow runs currently paused on the usage limit (each carries its
   * `resumeAt` + `limitResumeCycles`). The {@link LimitResumeService} scans this on a
   * tick and resumes the due ones.
   */
  listLimitPaused(): WorkflowRun[] {
    return this.list().filter((r) => r.status === "paused-limit");
  }

  /**
   * Phase 9: auto-resume a limit-paused workflow run. Bumps the resume-cycle counter,
   * discards any mid-stage paused stage record (so the resume scan / a restart can't
   * re-detect it), and re-drives from the current phase — re-running it fresh (with
   * resume-context once 9.3 lands). If the window is still exhausted the driver's
   * boundary check re-pauses it immediately (cheap, no token), burning one cycle.
   */
  async resumeLimitPaused(workflowRunId: string): Promise<WorkflowRun> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    this.runs.set(workflowRunId, run);
    if (run.status !== "paused-limit") return run;
    const workflow = await this.workflows.get(run.workflowId);
    // A stop may have landed during the await above — never revive a stopped run.
    if (run.status !== "paused-limit") return run;
    run.limitResumeCycles = (run.limitResumeCycles ?? 0) + 1;
    run.status = "running";
    run.resumeAt = null;
    for (const s of run.stageRuns) {
      if (s.status === "paused-limit") await this.core.discardPausedLimit(s.runId).catch(() => {});
    }
    await this.writeAggregate(run);
    const project = await this.projectForRun(run);
    const cursor = run.currentStage ?? workflow.phases[0]?.id ?? null;
    const retries = new Map(Object.entries(run.retries ?? {}));
    this.log.info("auto-resumed limit-paused workflow run", {
      workflowRunId,
      phase: cursor,
      cycle: run.limitResumeCycles,
    });
    if (cursor) {
      const brief = this.pendingRetryBrief(run, workflow, cursor);
      const handoffSource = brief ?? this.recomputeHandoff(run, workflow, cursor);
      // Phase 9.3: the resumed phase is a continuation — prefix it with what's already
      // done + committed so it doesn't re-implement completed work.
      const resumeContext = await this.composeResumeContext(
        run,
        workflow.phases.map((p) => p.id),
        brief ? { failureTail: await this.pendingFailureText(brief) } : {},
      );
      const traceId = this.trace.getTraceId() ?? randomUUID();
      void this.trace.run({ traceId, runId: workflowRunId }, () =>
        this.drive(run, workflow, project, { cursor, handoffSource, retries, resumeContext }),
      );
    }
    return run;
  }

  /**
   * Continue a failed/interrupted run from where it stopped: phases that finished stay
   * done, the driver re-enters at the phase that failed (or the one after the last
   * finished phase) with a fresh retry budget and the resume-context (progress +
   * committed checkpoints + the failed attempt's log tail). Returns null when there is
   * no phase to continue at — failed before any stage ran, or every phase finished
   * (the caller falls back to a fresh re-run). An operator `note` joins the resume
   * context and is recorded as a message delivered to the re-entered phase.
   */
  async continueFailed(workflowRunId: string, note?: string): Promise<WorkflowRun | null> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    if (run.status !== "failed" && run.status !== "interrupted") return null;
    const workflow = await this.workflows.get(run.workflowId);
    const order = workflow.phases;
    const last = [...run.stageRuns].reverse().find((s) => !s.runId.endsWith(".escalated"));
    if (!last) return null;
    const lastIdx = order.findIndex((p) => p.id === last.phaseId);
    // A qualify phase that ran clean but graded gap/drift counts as failed.
    const passed = last.status === "done" && (!last.verdict || last.verdict === "pass");
    const cursor = order[passed ? lastIdx + 1 : lastIdx]?.id;
    if (!cursor) return null;

    this.runs.set(workflowRunId, run);
    run.status = "running";
    this.stopRequested.delete(workflowRunId); // a stale stop mark must not end the new drive
    run.currentStage = cursor;
    run.retries = {};
    delete run.failedReason;
    delete run.pendingGate; // the continue owns the cursor now
    const trimmed = note?.trim();
    if (trimmed) this.recordDeliveredNote(run, trimmed, cursor);
    await this.writeAggregate(run);
    this.log.info("failed workflow run continued", { workflowRunId, phase: cursor });

    const project = await this.projectForRun(run);
    const resumeContext = await this.composeResumeContext(
      run,
      order.map((p) => p.id),
      {
        ...(trimmed ? { note: trimmed } : {}),
        ...(passed ? {} : { failureTail: await this.tailLog(last.runId) }),
      },
    );
    const handoffSource =
      this.pendingRetryBrief(run, workflow, cursor) ?? this.recomputeHandoff(run, workflow, cursor);
    const traceId = this.trace.getTraceId() ?? randomUUID();
    void this.trace.run({ traceId, runId: workflowRunId }, () =>
      this.drive(run, workflow, project, {
        cursor,
        handoffSource,
        retries: new Map(),
        resumeContext,
      }),
    );
    return run;
  }

  /**
   * Phase 9: park a limit-paused workflow run that flapped past `LIMIT_RESUME_MAX`.
   * Durable, operator-resumable (`parkedReason: "limit"`, re-enters at the parked
   * phase). Writes a short flap note as the parked surface and discards any stale
   * paused stage record.
   */
  async parkLimitFlapped(workflowRunId: string): Promise<WorkflowRun> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    this.runs.set(workflowRunId, run);
    const phaseId = run.currentStage ?? run.stageRuns[run.stageRuns.length - 1]?.phaseId ?? "?";
    const cycles = run.limitResumeCycles ?? 0;
    const failureFile = path.join(run.cwd, `${phaseId}.limit.txt`);
    await fs
      .writeFile(
        failureFile,
        `Workflow "${run.workflowId}" paused on the usage limit; auto-resume flapped ${cycles} time(s) and was parked for review.\n`,
        "utf8",
      )
      .catch(() => {});
    for (const s of run.stageRuns) {
      if (s.status === "paused-limit") await this.core.discardPausedLimit(s.runId).catch(() => {});
    }
    run.status = "parked";
    run.parkedReason = "limit";
    run.parked = { phaseId, attempts: Math.max(1, cycles), failureFile };
    run.resumeAt = null;
    run.currentStage = phaseId;
    await this.writeAggregate(run);
    this.log.warn("workflow run parked after usage-limit flap", { workflowRunId, phaseId, cycles });
    return run;
  }

  /**
   * Register the (single) presenter that may take over an `approval: "ask"` gate:
   * "handled" = it raised its own approval and will call {@link decideGate};
   * "fail" = end the run like a rejected gate; "default" = the generic `workflow-gate`.
   */
  setGatePresenter(fn: GatePresenter): void {
    this.gatePresenter = fn;
  }

  /**
   * The task scheduler registers the run-slot gate: a run that parked or awaits an
   * approval gave its slot back, so a decided approval resumes through the gate, which
   * re-takes a slot (queueing for one) before `resume` runs. Unset (no scheduler) →
   * approvals resume directly.
   */
  setSlotGate(fn: SlotGate): void {
    this.slotGate = fn;
  }

  /**
   * Tells the active-work overview whether an agent or loop run is still alive. The
   * scheduler registers it: this runner cannot inject those two (the loop runner
   * depends on it).
   */
  setRunStatusProbe(fn: RunStatusProbe): void {
    this.runStatusProbe = fn;
  }

  /** Run `resume` now, or once the scheduler hands this run a slot back. */
  private async gated(
    workflowRunId: string | undefined,
    resume: () => Promise<unknown>,
  ): Promise<void> {
    if (!workflowRunId || !this.slotGate) {
      await resume();
      return;
    }
    await this.slotGate("workflow", workflowRunId, async () => {
      await resume();
    });
  }

  /** The aggregate run a stage record belongs to; undefined when the stage is unknown. */
  private workflowRunIdOfStage(stageRunId: string): string | undefined {
    try {
      return this.core.get(stageRunId).workflowRunId;
    } catch {
      return undefined;
    }
  }

  /** Register an in-process action a `system` phase can name (`phase.action`). */
  registerSystemAction(id: string, fn: SystemAction): void {
    this.systemActions.set(id, fn);
  }

  /** Approve (continue) or reject (fail) a run parked at a gate; a no-op when it isn't gate-parked. */
  async decideGate(workflowRunId: string, decision: "approved" | "rejected"): Promise<void> {
    await this.resumeGate(workflowRunId, decision);
  }

  /** Write the operator's edited output of the gated phase (what `pendingGate.phaseId` produced). */
  private async replaceGatedArtifact(workflowRunId: string, content: string): Promise<void> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    const gate = run?.pendingGate;
    if (!run || !gate) return;
    const workflow = await this.workflows.get(run.workflowId);
    const name = workflow.phases.find((p) => p.id === gate.phaseId)?.produces;
    if (name) await this.replaceArtifact(workflowRunId, name, content);
  }

  /**
   * Rewrite the latest stage copy of the produced file `name` (an operator edit at a gate).
   * The phase left it read-only (444): lift, write, restore.
   */
  async replaceArtifact(workflowRunId: string, name: string, content: string): Promise<void> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new Error(`workflow run ${workflowRunId} not found`);
    const workflow = await this.workflows.get(run.workflowId);
    const producers = new Set(workflow.phases.filter((p) => p.produces === name).map((p) => p.id));
    const stage = [...run.stageRuns]
      .reverse()
      .find((s) => producers.has(s.phaseId) && s.status === "done");
    if (!stage) throw new Error(`no finished stage produced "${name}"`);
    const file = path.join(run.cwd, this.latestStageDir(run, stage.phaseId), name);
    await fs.chmod(file, 0o644).catch(() => {});
    await fs.writeFile(file, content, "utf8");
    await fs.chmod(file, 0o444).catch(() => {});
  }

  /**
   * `consumes` resolves by name: the latest output of the nearest EARLIER phase that
   * `produces` what `next` consumes and has a done stage; otherwise `fallback` (the last
   * produced output — the old behaviour).
   */
  private consumedHandoff(
    run: WorkflowRun,
    order: Workflow["phases"],
    next: Workflow["phases"][number],
    fallback: string | null,
    ran?: { phaseId: string; dir: string },
  ): string | null {
    const want = next.consumes;
    if (!want) return fallback;
    for (let i = order.findIndex((p) => p.id === next.id) - 1; i >= 0; i--) {
      const ph = order[i];
      if (
        ph?.produces === want &&
        run.stageRuns.some((s) => s.phaseId === ph.id && s.status === "done")
      )
        return path.join(
          ran?.phaseId === ph.id ? ran.dir : path.join(run.cwd, this.latestStageDir(run, ph.id)),
          want,
        );
    }
    return fallback;
  }

  /** Evaluate a phase's `when` against the latest output of the phase it names. */
  private async evaluateWhen(
    run: WorkflowRun,
    order: Workflow["phases"],
    when: PhaseWhen,
  ): Promise<boolean> {
    const ref = order.find((p) => p.id === when.phase);
    const latest = [...run.stageRuns].reverse().find((s) => s.phaseId === when.phase);
    const text =
      ref?.produces && latest && latest.status !== "skipped"
        ? await fs
            .readFile(path.join(run.cwd, this.latestStageDir(run, ref.id), ref.produces), "utf8")
            .catch(() => "")
        : "";
    let ok = when.exists === false ? text.trim() === "" : text.trim() !== "";
    if (ok && when.match !== undefined) ok = new RegExp(when.match, "m").test(text);
    if (ok && when.verdict !== undefined) ok = parseStageVerdict(text) === when.verdict;
    return when.negate ? !ok : ok;
  }

  /**
   * Phase 9: the absolute handoff a re-driven phase should consume — the `produces`
   * file of the nearest *upstream* phase that emits one. Used by limit-resume and the
   * limit-parking resume, which re-enter mid-workflow without the original drive's
   * in-memory `handoffSource`. Null when no upstream phase produces anything.
   */
  private recomputeHandoff(run: WorkflowRun, workflow: Workflow, cursor: string): string | null {
    const order = workflow.phases;
    const idx = order.findIndex((p) => p.id === cursor);
    let last: string | null = null;
    for (let i = idx - 1; i >= 0 && last === null; i--) {
      const ph = order[i];
      if (ph?.produces) last = path.join(run.cwd, this.latestStageDir(run, ph.id), ph.produces);
    }
    // Nothing upstream (re-driving the first phase): the run's own input is the handoff.
    const input = path.join(run.cwd, "context", "input.md");
    if (last === null && existsSync(input)) last = input;
    const next = order[idx];
    return next ? this.consumedHandoff(run, order, next, last) : last;
  }

  /** The retry brief `cursor` was (about to be) re-dispatched with, when a pause or crash cut the retry short. */
  private pendingRetryBrief(run: WorkflowRun, workflow: Workflow, cursor: string): string | null {
    for (const s of [...run.stageRuns].reverse()) {
      if (s.status === "paused-limit") continue;
      const loop = workflow.phases.find((p) => p.id === s.phaseId)?.loop;
      const brief = path.join(run.cwd, `${s.dir ?? s.phaseId}.failure.txt`);
      if (loop && (loop.to === cursor || loop.driftTo === cursor) && existsSync(brief))
        return brief;
      if (s.phaseId === cursor && s.status !== "done") continue; // the retry itself crashed
      return null;
    }
    return null;
  }

  /** Uncapped count of runs with status `running`. */
  countRunning(): number {
    let n = 0;
    for (const run of this.runs.values()) if (run.status === "running") n++;
    return n;
  }

  list(): WorkflowRun[] {
    const cutoff = Date.now() - RETENTION_MS;
    const out: WorkflowRun[] = [];
    for (const [id, run] of this.runs) {
      // Parked runs stay in memory regardless of age: a retries-parked run may
      // sit for days and must remain resumable without a restart round-trip. A
      // `paused-limit` run (Phase 9) is the same — it must stay resumable by the tick.
      const finished =
        run.status !== "running" && run.status !== "parked" && run.status !== "paused-limit";
      if (finished && Date.parse(run.startedAt) < cutoff) {
        this.runs.delete(id);
        continue;
      }
      out.push(run);
    }
    return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, MAX_LISTED);
  }

  /** The full run history (on disk + in memory), newest first; no age cutoff. */
  async listAll(): Promise<WorkflowRun[]> {
    const byId = new Map<string, WorkflowRun>();
    const entries = await fs.readdir(this.dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const raw = await fs
        .readFile(path.join(this.dir, entry.name, AGGREGATE_FILE), "utf8")
        .catch(() => null);
      if (raw === null) continue;
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        continue;
      }
      const parsed = WorkflowRunSchema.safeParse(data);
      if (!parsed.success) continue;
      byId.set(parsed.data.workflowRunId, parsed.data);
    }
    // In-memory wins: it carries the live `currentStage`/`status` of an active run.
    for (const [id, run] of this.runs) byId.set(id, run);
    return [...byId.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  get(workflowRunId: string): WorkflowRun {
    const run = this.runs.get(workflowRunId);
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    return run;
  }

  /**
   * TODO 9 seam for the phase advisor: a stage run's sandbox cwd and captured claude
   * session id. Null for an unknown stage run.
   */
  stageInfo(stageRunId: string): { cwd: string; sessionId?: string; engine?: "opencode" } | null {
    try {
      const rec = this.core.get(stageRunId);
      // The advisor forks this session on the same engine (`engine` absent = claude).
      return {
        cwd: rec.cwd,
        ...(rec.sessionId ? { sessionId: rec.sessionId } : {}),
        ...(rec.engine === "opencode" ? { engine: "opencode" as const } : {}),
      };
    } catch {
      return null;
    }
  }

  /**
   * Phase 43 — stop a running workflow run: kill its live stage child (reusing the
   * same {@link RunnerCore.cancel} the agent stop already uses) and flag the run so
   * `drive()` lands it `interrupted` on the kill's next turn, instead of retrying or
   * parking. Only a run that is `running` with a live stage owns a process to kill —
   * anything else (already terminal) throws
   * {@link WorkflowRunNotStoppableError}. Fires the kill and returns immediately; the
   * kill's exit reconciles asynchronously (mirrors the agent stop's own timing).
   */
  async stop(workflowRunId: string): Promise<void> {
    const run = this.runs.get(workflowRunId);
    // A parent waiting on a running sub-run stops the child; the child's
    // `interrupted` re-enters the parent, which then lands `interrupted` too.
    if (run?.status === "running" && run.pendingChild) {
      this.stopRequested.add(workflowRunId);
      try {
        await this.stop(run.pendingChild.childRunId);
      } catch (error) {
        this.stopRequested.delete(workflowRunId);
        throw error;
      }
      return;
    }
    // A parent waiting on branches (running, or parked on them) stops every
    // non-terminal child; once the last lands, the join re-enters drive(), which sees
    // the stop mark and lands the parent `interrupted`.
    if (
      run?.pendingBranches &&
      (run.status === "running" || (run.status === "parked" && run.parkedReason === "child"))
    ) {
      this.stopRequested.add(workflowRunId);
      let stopped = 0;
      for (const b of run.pendingBranches.branches) {
        if (
          !b.childRunId ||
          (b.status && !["running", "parked", "paused-limit"].includes(b.status))
        )
          continue;
        try {
          await this.stop(b.childRunId);
          stopped++;
        } catch {
          // already terminal / not stoppable — its own status event settles it
        }
      }
      if (stopped === 0) {
        this.stopRequested.delete(workflowRunId);
        throw new WorkflowRunNotStoppableError(workflowRunId);
      }
      return;
    }
    // A parked run has no live child — cancelling it just lands it `interrupted`
    // (still resumable/deletable, and no longer reads as waiting on an approval).
    if (run?.status === "parked") {
      // An approval park still has a live stage child (drive() waits on it, holding the
      // stage open): kill it like a reject would, and drop its pending approval
      // so a later approve can't release the old child.
      const stageRunId = run.parkedReason === "approval" ? run.currentStageRunId : undefined;
      if (stageRunId) {
        this.stopRequested.add(workflowRunId);
        try {
          this.core.cancel(stageRunId);
        } catch {
          this.stopRequested.delete(workflowRunId);
        }
        await this.approvals.cancelPendingForRun(stageRunId).catch(() => {});
      }
      run.status = "interrupted";
      delete run.parkedReason;
      delete run.parked;
      delete run.pendingGate; // a stale cursor would rewind a later in-place resume
      await this.writeAggregate(run);
      return;
    }
    // A limit-paused run waits on the usage window with no live child: stopping it
    // lands it `interrupted` so the limit tick never auto-resumes it.
    if (run?.status === "paused-limit") {
      // Claim the status BEFORE any await so a concurrent limit auto-resume sees it.
      run.status = "interrupted";
      run.resumeAt = null;
      for (const s of run.stageRuns) {
        if (s.status === "paused-limit")
          await this.core.discardPausedLimit(s.runId).catch(() => {});
      }
      await this.writeAggregate(run);
      return;
    }
    if (!run || run.status !== "running" || !run.currentStageRunId) {
      throw new WorkflowRunNotStoppableError(workflowRunId);
    }
    this.stopRequested.add(workflowRunId);
    try {
      this.core.cancel(run.currentStageRunId);
    } catch (error) {
      this.stopRequested.delete(workflowRunId);
      throw error;
    }
  }

  /**
   * Queue an operator message (D-MSG). There is no live channel into a running
   * claude child, so it lands at the next agent stage start addressed to `all` or
   * to its phase, through the resume-context channel. Same in-memory object `drive()`
   * holds, persisted atomically. A finished run, or a `to` that is not one of the
   * workflow's agent phases (it would never be delivered), is refused.
   */
  async addOperatorMessage(
    workflowRunId: string,
    input: { text: string; to: string },
  ): Promise<WorkflowRun> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    if (run.status === "done" || run.status === "failed" || run.status === "interrupted") {
      throw new WorkflowRunNotMessageableError(workflowRunId);
    }
    if (input.to !== "all") {
      const workflow = await this.workflows.get(run.workflowId);
      const target = workflow.phases.find((p) => p.id === input.to);
      if (!target || !readsStageContext(target)) {
        throw new WorkflowRunNotMessageableError(workflowRunId, `no agent phase "${input.to}"`);
      }
    }
    this.runs.set(workflowRunId, run);
    this.queueOperatorMessage(run, input.text, input.to);
    await this.writeAggregate(run);
    return run;
  }

  private queueOperatorMessage(run: WorkflowRun, text: string, to: string): void {
    (run.operatorMessages ??= []).push({
      id: randomUUID(),
      text,
      to,
      at: new Date().toISOString(),
    });
  }

  /** A resume note that went straight into the resumed phase's context: the feed's YOU bubble. */
  private recordDeliveredNote(run: WorkflowRun, text: string, phaseId: string): void {
    const at = new Date().toISOString();
    (run.operatorMessages ??= []).push({
      id: randomUUID(),
      text,
      to: phaseId,
      at,
      deliveredAt: at,
      deliveredPhaseId: phaseId,
    });
  }

  /**
   * Fold the messages due for `phase` (undelivered, to `all` or to it) into the
   * stage's resume context and stamp them delivered. A non-agent phase reads no
   * context, so its messages keep waiting for the next agent phase.
   */
  private async deliverOperatorMessages(
    run: WorkflowRun,
    phase: WorkflowPhase,
    base: string | undefined,
  ): Promise<string | undefined> {
    if (!readsStageContext(phase)) return base;
    const due = (run.operatorMessages ?? []).filter(
      (m) => !m.deliveredAt && (m.to === "all" || m.to === phase.id),
    );
    if (due.length === 0) return base;
    const block = buildOperatorMessagesBlock(due.map((m) => m.text));
    const at = new Date().toISOString();
    for (const m of due) {
      m.deliveredAt = at;
      m.deliveredPhaseId = phase.id;
    }
    await this.writeAggregate(run);
    return [base, block].filter(Boolean).join("\n\n");
  }

  /**
   * Ask a run to pause at its next stage boundary. Nothing is killed: the current
   * stage finishes normally (a SIGSTOP would freeze the model stream mid-turn), then {@link drive} parks the run `paused` before the next stage.
   * The flag is durable in `run.json`. Only a running run, or one parked on a
   * mid-stage approval (whose stage resumes after the decision), has a boundary
   * ahead → else {@link WorkflowRunNotPausableError}.
   */
  async requestPause(workflowRunId: string): Promise<WorkflowRun> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    const pausable =
      run.status === "running" || (run.status === "parked" && run.parkedReason === "approval");
    if (!pausable) throw new WorkflowRunNotPausableError(workflowRunId);
    run.pauseRequested = true;
    await this.writeAggregate(run);
    this.log.info("pause requested (lands at the next stage boundary)", { workflowRunId });
    return run;
  }

  /** Withdraw a pause that has not landed yet (RESUME while PAUSING). */
  async cancelPause(workflowRunId: string): Promise<WorkflowRun> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    if (!run.pauseRequested) throw new WorkflowRunNotPausableError(workflowRunId);
    run.pauseRequested = false;
    await this.writeAggregate(run);
    return run;
  }

  /**
   * Permanently delete a workflow run. Each stage spawned through the core writes
   * its sidecar/log to the *runs dir root* (not the stage cwd), so removing the run
   * folder alone would orphan them — delete every stage's artifacts first, then the
   * folder (aggregate + per-phase sandboxes). Throws if the run is unknown.
   */
  async delete(workflowRunId: string): Promise<void> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    for (const stage of run.stageRuns) {
      // Escalation markers have no real run behind them; a missing sidecar is fine.
      await this.core.delete(stage.runId).catch(() => {});
    }
    this.runs.delete(workflowRunId);
    // An `output`-parked run owns a pending `workflow-output` approval keyed on this
    // workflowRunId — resolve it (rejected, not routed back) so the queue doesn't keep
    // a card for a run that no longer exists.
    await this.approvals.cancelPendingForRun(workflowRunId).catch(() => {});
    // Phase 3.1: drop the git worktree (and prune its metadata) BEFORE the folder
    // rm — rm-first would strand stale `.git/worktrees/*` in the project repo. The
    // branch is left intact (it may carry the PR). Best-effort; tolerant of a
    // worktree that's already gone.
    if (run.workspace && run.projectPath) {
      await this.workspace
        .removeWorktree({ projectPath: run.projectPath, worktreePath: run.workspace.path })
        .catch(() => {});
    }
    const root = this.resolveRunDir(workflowRunId);
    if (root) await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }

  /**
   * The folder to show the operator for a run: its `book/` deliverable when the
   * workflow produced one, else the run root. `null` for an unknown run.
   */
  async runFolder(workflowRunId: string): Promise<string | null> {
    const root = this.resolveRunDir(workflowRunId);
    if (!root || !(await fs.stat(root).catch(() => null))?.isDirectory()) return null;
    const book = path.join(root, "book");
    return (await fs.stat(book).catch(() => null))?.isDirectory() ? book : root;
  }

  /**
   * A read-only tree of the run root for the detail's output panel: no dotfiles,
   * depth <= 4, <= 500 entries, dirs before files (alphabetical). Symlinks (the
   * `output/` entries) list when their realpath stays inside the root, and are
   * skipped otherwise. No file contents. `null` for an unknown run.
   */
  async listRunFiles(workflowRunId: string): Promise<RunFiles | null> {
    const dir = this.resolveRunDir(workflowRunId);
    const root = dir ? await fs.realpath(dir).catch(() => null) : null;
    if (!root) return null;
    const entries: RunFiles["entries"] = [];
    let truncated = false;
    const walk = async (rel: string, depth: number): Promise<void> => {
      const names = (await fs.readdir(path.join(root, rel)).catch(() => [] as string[]))
        .filter((n) => !n.startsWith("."))
        .sort();
      const found = await Promise.all(
        names.map(async (n) => {
          const relPath = rel ? `${rel}/${n}` : n;
          const real = await fs.realpath(path.join(root, relPath)).catch(() => null);
          if (!real || !real.startsWith(root + path.sep)) return null; // symlink escape
          const st = await fs.stat(real).catch(() => null);
          return st ? { relPath, st } : null;
        }),
      );
      const ok = found
        .filter((f): f is NonNullable<typeof f> => f !== null)
        .sort((a, b) => Number(b.st.isDirectory()) - Number(a.st.isDirectory()));
      for (const { relPath, st } of ok) {
        if (entries.length >= RUN_FILES_MAX_ENTRIES) {
          truncated = true;
          return;
        }
        const isDir = st.isDirectory();
        entries.push({
          path: relPath,
          kind: isDir ? "dir" : "file",
          size: isDir ? 0 : st.size,
          modifiedAt: st.mtime.toISOString(),
        });
        if (isDir && depth < RUN_FILES_MAX_DEPTH) await walk(relPath, depth + 1);
        if (truncated) return;
      }
    };
    await walk("", 1);
    return { entries, truncated };
  }

  /**
   * Real path of one regular file inside a run's own folder (`rel` is POSIX, relative to the run
   * root) — the {@link listRunFiles} counterpart for serving bytes. Null for an unknown run, a
   * dotfile segment, a missing / non-file target, or anything whose realpath leaves the root
   * (`..` segments and symlink escapes alike).
   */
  async runFilePath(workflowRunId: string, rel: string): Promise<string | null> {
    const dir = this.resolveRunDir(workflowRunId);
    const root = dir ? await fs.realpath(dir).catch(() => null) : null;
    if (!root || !rel || rel.includes("\0") || rel.split("/").some((s) => s.startsWith("."))) {
      return null;
    }
    const real = await fs.realpath(path.resolve(root, rel)).catch(() => null);
    if (!real || !real.startsWith(root + path.sep)) return null;
    const st = await fs.stat(real).catch(() => null);
    return st?.isFile() ? real : null;
  }

  /** The log file of one stage attempt (the stuck-run watcher reads its mtime). */
  stageLogPath(stageRunId: string): string {
    return this.core.logPath(stageRunId);
  }

  /**
   * Read a stage's log by phase id (the most recent attempt of that phase), or —
   * with `stageRunId` — one specific recorded execution of it. The id is only ever
   * matched against the run's own `stageRuns`, never used as a path.
   */
  async readStageLog(
    workflowRunId: string,
    phaseId: string,
    offset: number,
    stageRunId?: string,
  ): Promise<RunLogChunk> {
    // Fall back to the on-disk aggregate (like delete/readArtifact/resume): a finished
    // run is evicted from the in-memory registry once it ages past RETENTION_MS, but
    // its aggregate + per-stage logs persist — so the detail view can still tail them.
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    if (!run) throw new WorkflowRunNotFoundError(workflowRunId);
    // The in-flight stage isn't in `stageRuns` yet (that append is terminal-only),
    // so while this phase is the one executing, tail it by the live
    // `currentStageRunId` — that is the running attempt, not a stale earlier one.
    if (!stageRunId && run.currentStage === phaseId && run.currentStageRunId) {
      return this.core.readLog(run.currentStageRunId, offset);
    }
    const stage = stageRunId
      ? run.stageRuns.find((s) => s.phaseId === phaseId && s.runId === stageRunId)
      : [...run.stageRuns].reverse().find((s) => s.phaseId === phaseId);
    if (!stage) throw new WorkflowRunNotFoundError(`${workflowRunId}/${phaseId}`);
    return this.core.readLog(stage.runId, offset);
  }

  /**
   * Subscribe to append signals for one stage's log — the push counterpart of
   * {@link readStageLog}. Each core append is filtered against the attempt read
   * would resolve *now* (the live `currentStageRunId` while the phase executes,
   * else a `stageRuns` entry of the phase), so a retry that swaps the attempt
   * keeps signalling without resubscription. Only in-flight runs append, so the
   * in-memory registry is the whole universe here (no aggregate fallback); an
   * unknown run simply never fires. Returns an unsubscribe for stream teardown.
   */
  onStageLogAppend(workflowRunId: string, phaseId: string, listener: () => void): () => void {
    return this.core.onLogAny((runId) => {
      const run = this.runs.get(workflowRunId);
      if (!run) return;
      const live = run.currentStage === phaseId && run.currentStageRunId === runId;
      const past = run.stageRuns.some((s) => s.phaseId === phaseId && s.runId === runId);
      if (live || past) listener();
    });
  }

  /**
   * Read one whitelisted run artifact (Phase 3.3) by name. `name` must be on the
   * global allowlist ({@link WORKFLOW_RUN_ARTIFACTS}, the delivery-loop's fixed
   * names), match the run's own delivered `file` output (a directed task's
   * `outputsOverride`'s `from`, falling back to the workflow definition's own
   * `outputs:`), or name anything any phase of THIS workflow declares via
   * `produces` — every agent phase requires one, so this is what lets a
   * non-delivery workflow shape (research, audit, …) hand its own artifacts back
   * out under their own names instead of only the delivery loop's. Anything else
   * (incl. any traversal attempt) returns null → 404; there is no generic file
   * browser. The diffstat lives in the run root; every other artifact is a
   * phase's `produces`, found in its stage sandbox. Returns null when the run is
   * unknown or the file is absent.
   */
  async readArtifact(
    workflowRunId: string,
    name: string,
  ): Promise<{ name: WorkflowRunArtifact["name"]; content: string } | null> {
    const file = await this.artifactPath(workflowRunId, name);
    const content = file ? await fs.readFile(file, "utf8").catch(() => null) : null;
    return content === null ? null : { name: name as WorkflowRunArtifact["name"], content };
  }

  /** Absolute path of a whitelisted run artifact — the {@link readArtifact} lookup, without reading. */
  async artifactPath(workflowRunId: string, name: string): Promise<string | null> {
    const root = this.resolveRunDir(workflowRunId);
    if (!root) return null;
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    const workflow = run ? await this.workflows.get(run.workflowId).catch(() => null) : null;
    const fileOutputName =
      run?.outputsOverride?.find((o) => o.type === "file")?.from ??
      workflow?.outputs?.find((o) => o.type === "file")?.from;
    const producedNames = new Set(
      workflow?.phases.map((p) => p.produces).filter((p): p is string => Boolean(p)) ?? [],
    );
    const isAllowed =
      (WORKFLOW_RUN_ARTIFACTS as readonly string[]).includes(name) ||
      name === fileOutputName ||
      producedNames.has(name);
    if (!isAllowed) return null;
    // Candidate dirs: the run root (diffstat.txt) + the phase sandboxes. The
    // currently-executing phase is included too — a run parked on the PR gate has
    // already written its `produces` (pr-draft.md) but is not yet in `stageRuns`
    // (that append happens only when the stage reaches a terminal state).
    // Traversal-guarded again via resolveInside, though the allowlist already rules
    // out separators.
    const phaseDirs = new Set<string>();
    if (run) {
      if (run.currentStage) {
        // The in-flight phase isn't in `stageRuns` yet (that append is
        // terminal-only), but its folder name is deterministic: the next sequence
        // number. Keep the bare phase id too as the pre-numbering fallback shape.
        phaseDirs.add(this.stageDirName(run.stageRuns.length + 1, run.currentStage));
        phaseDirs.add(run.currentStage);
      }
      // One candidate per phase: the folder of its LATEST run (numbered when
      // recorded, the old flat phase id for pre-numbering records).
      for (const s of run.stageRuns) phaseDirs.add(this.latestStageDir(run, s.phaseId));
    }
    const dirs = [
      root,
      ...[...phaseDirs].map((id) => path.join(root, id)),
      // The engine-written run summary lives in `output/`.
      ...(name === "summary.md" ? [path.join(root, "output")] : []),
    ];
    for (const dir of dirs) {
      const file = this.resolveInside(dir, name);
      if (file && (await fs.stat(file).catch(() => null))?.isFile()) return file;
    }
    return null;
  }

  /**
   * Read the most meaningful artifact a finished run left behind, without a fixed
   * name list — the nightly memory distiller's read-side counterpart to every
   * workflow shape, not only the delivery loop. Tries each phase's `produces` in
   * REVERSE order (latest phase first, since that's usually the workflow's real
   * deliverable) via {@link readArtifact}, falling through to earlier phases when a
   * later one is missing or empty. Returns null when the workflow can't be
   * resolved or no phase left readable content.
   */
  async readLatestArtifact(
    workflowRunId: string,
  ): Promise<{ name: string; content: string } | null> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    const workflow = run ? await this.workflows.get(run.workflowId).catch(() => null) : null;
    if (!workflow) return null;
    const names = [...workflow.phases]
      .reverse()
      .map((p) => p.produces)
      .filter((p): p is string => Boolean(p));
    for (const name of names) {
      const artifact = await this.readArtifact(workflowRunId, name);
      if (artifact?.content.trim()) return artifact;
    }
    return null;
  }

  /**
   * The manual items left for the operator: the operator section of the NEWEST finished
   * phase whose `produces` has one (a later list — e.g. act's report — supersedes the plan's).
   * Null when the run is unknown or no phase left any.
   */
  async operatorTodos(workflowRunId: string): Promise<OperatorTodos | null> {
    const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
    return run ? this.collectOperatorTodos(run) : null;
  }

  private async collectOperatorTodos(run: WorkflowRun): Promise<OperatorTodos | null> {
    const workflow = await this.workflows.get(run.workflowId).catch(() => null);
    if (!workflow) return null;
    const seen = new Set<string>();
    for (const stage of [...run.stageRuns].reverse()) {
      if (seen.has(stage.phaseId) || stage.status !== "done") continue;
      seen.add(stage.phaseId);
      const artifact = workflow.phases.find((p) => p.id === stage.phaseId)?.produces;
      if (!artifact) continue;
      const file = this.resolveInside(
        path.join(run.cwd, this.latestStageDir(run, stage.phaseId)),
        artifact,
      );
      const content = file ? await fs.readFile(file, "utf8").catch(() => null) : null;
      const items = content ? extractOperatorTodos(content) : [];
      if (items.length) return { phase: stage.phaseId, artifact, items };
    }
    return null;
  }

  /**
   * Drive the phases in order. The cursor moves forward on success; on failure it
   * either takes the phase's back-edge (bounded by `maxRetries`) or fails the run.
   */
  private async drive(
    run: WorkflowRun,
    workflow: Workflow,
    project: Project | null = null,
    resume?: {
      cursor: string;
      handoffSource: string | null;
      retries: Map<string, number>;
      /** Phase 9.3: resume-context for the FIRST re-driven phase (limit/parked resume). */
      resumeContext?: string;
      /** The settled stage of the `workflow` phase at `cursor` (its sub-run finished). */
      child?: StageRun;
      /**
       * A stage whose child survived an API restart: the FIRST iteration adopts it
       * (waits for it, records it) instead of preparing a folder and spawning.
       */
      live?: { stageRunId: string };
    },
  ): Promise<void> {
    const byId = new Map(workflow.phases.map((p) => [p.id, p]));
    const order = workflow.phases;
    const phaseIds = order.map((p) => p.id);
    // The curated delegation catalog for every stage of this run: the agents THIS
    // workflow actually uses. Passing the whole agent library into `--agents` would
    // overflow the OS argv limit (spawn E2BIG); a stage may still delegate within its
    // own workflow's roster (plus ZIBBY's operational core, folded in downstream).
    const delegates = order.map((p) => p.agent).filter((a): a is string => Boolean(a));
    const retries = resume?.retries ?? new Map<string, number>();
    // Absolute path of the file to feed into the next phase's `consumes` input.
    let handoffSource: string | null = resume?.handoffSource ?? null;
    let cursor: string | null = resume?.cursor ?? order[0]?.id ?? null;
    // Phase 9.3: a continuation prefix for the next phase to run — set on a re-driven
    // resume (limit/parked) and on a loop back-edge; consumed once, then cleared.
    let pendingResumeContext: string | null = resume?.resumeContext ?? null;
    // A sub-run that just settled is recorded first, before any boundary check could
    // park the run and lose it; consumed by the first iteration only.
    let settledChild: StageRun | undefined = resume?.child;
    let liveStage: { stageRunId: string } | undefined = resume?.live;

    while (cursor) {
      const phase = byId.get(cursor);
      if (!phase) break; // defensive; superRefine guarantees targets exist
      run.currentStage = phase.id;
      const adopting = liveStage;
      liveStage = undefined;
      const settled = settledChild?.phaseId === phase.id ? settledChild : undefined;
      settledChild = undefined;
      // A sub-run settled, or a surviving stage adopted: this iteration re-enters a
      // phase whose boundary checks and dispatch prep already happened.
      const reentered = Boolean(settled ?? adopting);

      // Operator pause (D-PAUSE): the boundary is reached — park before spending the
      // next stage. The exact cursor + handoff
      // are kept so the resume re-enters identically (a loop back-edge included).
      // A just-settled sub-run is recorded first; the next boundary parks it.
      if (!reentered && run.pauseRequested) {
        run.pauseRequested = false;
        run.status = "parked";
        run.parkedReason = "paused";
        run.pendingGate = { phaseId: phase.id, cursor: phase.id, handoffSource };
        run.retries = Object.fromEntries(retries);
        await this.writeAggregate(run);
        await this.writeProgress(run, phaseIds);
        this.log.info("workflow run paused at a stage boundary (operator)", { phase: phase.id });
        return;
      }

      // `when`: a false condition skips the phase — no stage, a `skipped` record, the
      // handoff untouched (bar consumes-by-name), the cursor on to the next phase.
      if (!reentered && phase.when && !(await this.evaluateWhen(run, order, phase.when))) {
        const now = new Date().toISOString();
        run.stageRuns.push({
          phaseId: phase.id,
          runId: `${run.workflowRunId}.${phase.id}.skipped`,
          attempt: (retries.get(phase.id) ?? 0) + 1,
          status: "skipped",
          startedAt: now,
          finishedAt: now,
        });
        await this.activity.record({
          kind: "stage-skipped",
          summary: `phase "${phase.id}" skipped (when ${phase.when.phase} not met)`,
          refs: { workflowId: run.workflowId, status: "skipped" },
        });
        const next = order[order.findIndex((p) => p.id === phase.id) + 1];
        cursor = next?.id ?? null;
        if (next) handoffSource = this.consumedHandoff(run, order, next, handoffSource);
        await this.writeAggregate(run);
        await this.writeProgress(run, phaseIds);
        continue;
      }

      // Phase 9 (boundary pause, decision 3b): before spending a stage, halt if the
      // usage window is exhausted — persist the aggregate `paused-limit` with the
      // earliest reset as `resumeAt` and return without spawning. Auto-resume re-drives
      // from this same cursor. Fail-open: a stale/headroom reading just proceeds, and a
      // wrongly-dispatched stage that dies on a limit is caught by the mid-stage path.
      // A stage that doesn't spend the Claude subscription never waits on its window.
      const boundary =
        !reentered && !(await this.phaseSpendsClaude(phase))
          ? { exhausted: false, resumeAt: null }
          : await this.limits.windowExhausted();
      if (!reentered && boundary.exhausted) {
        run.status = "paused-limit";
        run.resumeAt = boundary.resumeAt ?? (await this.limits.resolveResumeAt(null));
        run.limitResumeCycles = run.limitResumeCycles ?? 0;
        run.retries = Object.fromEntries(retries);
        await this.writeAggregate(run);
        await this.writeProgress(run, phaseIds);
        this.log.warn("workflow run paused on usage limit (phase boundary)", {
          phase: phase.id,
          resumeAt: run.resumeAt,
        });
        return;
      }

      // P1-03: the spend cap is checked at the boundary too — after the stage that
      // crossed it, before the next one spends more. Parks durably on a gate approval.
      if (
        !reentered &&
        phase.type !== "system" &&
        run.budget &&
        run.budget.spentUsd > run.budget.maxCostUsd
      ) {
        const lastPhaseId = run.stageRuns[run.stageRuns.length - 1]?.phaseId ?? phase.id;
        await this.parkAtGate(run, "budget", {
          workflow,
          phaseId: lastPhaseId,
          cursor: phase.id,
          handoffSource,
          retries,
          phaseIds,
          approval: {
            skill: workflow.name ?? workflow.id,
            action: "spend-past-cap",
            detail: `Workflow "${run.workflowId}" spent $${run.budget.spentUsd.toFixed(2)} of its $${run.budget.maxCostUsd.toFixed(2)} cap before phase "${phase.id}". Approve to continue with the cap raised by another $${run.budget.maxCostUsd.toFixed(2)}; reject to fail the run.`,
            risk: "medium",
            department: workflow.department,
          },
        });
        return;
      }

      const attempt = (retries.get(phase.id) ?? 0) + 1;

      // Sequential sandbox numbering: every dispatch appends exactly one `stageRuns`
      // entry when it settles (there is no same-entry retry path in this machine),
      // so `length + 1` numbers the folders in call order — a loop back-edge's
      // second run of the same phase gets its own folder instead of overwriting the
      // first. A synthetic escalation marker also occupies a slot, which leaves a
      // gap in the numbering, never a clash.
      const adoptedCwd = adopting ? this.core.get(adopting.stageRunId).cwd : undefined;
      const stageDir =
        settled?.dir ??
        (adoptedCwd ? path.basename(adoptedCwd) : undefined) ??
        this.stageDirName(run.stageRuns.length + 1, phase.id);
      const stageCwd = path.join(run.cwd, stageDir);
      if (!reentered) {
        await this.prepareStageDir(run, stageCwd, handoffSource, phase);
      }

      this.log.info("workflow phase starting", {
        phase: phase.id,
        type: phase.type,
        agent: phase.agent,
        attempt,
      });
      const consumedResumeContext = pendingResumeContext ?? undefined;
      pendingResumeContext = null; // consumed by this phase only
      // D-MSG: queued operator messages ride the same channel into this stage.
      const stageResumeContext = reentered
        ? consumedResumeContext
        : await this.deliverOperatorMessages(run, phase, consumedResumeContext);
      // Persist the real attempt counters before every dispatch, so a restart sees
      // them (not only the ones captured when the run last parked).
      run.retries = Object.fromEntries(retries);
      let stageRun: StageRun;
      if (phase.type === "workflow") {
        // A sub-run: the parent waits durably (`pendingChild`); the driver returns and
        // re-enters this phase via onChildStatus once the child settles.
        const refused =
          settled ??
          (await this.startChild(
            run,
            phase,
            stageDir,
            attempt,
            handoffSource,
            retries,
            phaseIds,
            project,
          ));
        if (!refused) return;
        stageRun = refused;
      } else if (phase.type === "parallel") {
        // A fan-out: every branch child starts at once; the driver returns and
        // re-enters this phase once, via settleBranches, when the last one is terminal.
        const joined =
          settled ??
          (await this.startBranches(
            run,
            workflow,
            phase,
            stageDir,
            attempt,
            handoffSource,
            retries,
            phaseIds,
            project,
          ));
        if (!joined) return;
        stageRun = joined;
      } else if (phase.type === "system") {
        stageRun = await this.runSystemStage(run, workflow, phase, stageCwd, attempt);
      } else {
        // No per-stage slot: the whole run holds one run slot, taken at dispatch.
        try {
          stageRun = adopting
            ? await this.adoptLiveStage(run, phase, adopting.stageRunId, stageCwd)
            : await this.runStage(
                run,
                phase,
                stageCwd,
                attempt,
                project,
                stageResumeContext,
                delegates,
              );
        } catch (error) {
          if (!(error instanceof StageBuildError)) throw error;
          // Deterministic — skip the loop/then branch; fail the run with the reason.
          this.log.error("workflow stage could not be built; failing run", {
            phase: phase.id,
            err: error.message,
          });
          run.stageRuns.push(error.stage);
          run.status = "failed";
          run.failedReason = error.message;
          break;
        }
      }
      // The stage has reached a terminal/paused state and (when terminal) is about
      // to be appended to `stageRuns` — its log is readable from there now, so drop
      // the live pointer the running attempt used.
      run.currentStageRunId = undefined;
      run.currentStageStartedAt = undefined;

      // Phase 43: an operator-requested stop killed this stage's child — land the
      // aggregate `interrupted` right here, before any retry/park/limit logic runs,
      // so a stopped run never respawns a retry attempt or drops into a pause.
      // Shutdown killed the stage: record it and stop driving — the boot
      // reconciliation settles the aggregate, no retry is spent on a dying process.
      if (this.shuttingDown) {
        run.stageRuns.push(stageRun);
        await this.writeAggregate(run);
        return;
      }

      if (this.stopRequested.delete(run.workflowRunId)) {
        run.stageRuns.push(stageRun);
        run.status = "interrupted";
        run.currentStage = null;
        // A stop on an approval-parked run already landed (and summarised) it without
        // this live stage; drop the outcome so the table is rebuilt with the stage.
        delete run.runOutcome;
        await this.writeAggregate(run);
        await this.writeProgress(run, phaseIds);
        this.log.info("workflow run stopped (operator)", {
          phase: phase.id,
          workflowRunId: run.workflowRunId,
        });
        return;
      }

      // Phase 9 (mid-stage pause, decision 3a): the stage child died on a usage limit.
      // The aggregate pauses WITHOUT touching the retry map — loop budget and the
      // escalation ladder are left exactly where they were, so the pause costs nothing.
      // `resumeAt` is copied up from the paused stage record. The driver returns; the
      // auto-resume path re-enters at this same phase (with resume-context, Phase 9.3).
      if (stageRun.status === "paused-limit") {
        run.stageRuns.push(stageRun);
        run.status = "paused-limit";
        run.currentStage = phase.id;
        const stageRec = this.core.get(stageRun.runId);
        run.resumeAt = stageRec.resumeAt ?? (await this.limits.resolveResumeAt(null));
        run.limitResumeCycles = run.limitResumeCycles ?? 0;
        run.retries = Object.fromEntries(retries);
        await this.writeAggregate(run);
        await this.writeProgress(run, phaseIds);
        this.log.warn("workflow run paused on usage limit (mid-stage)", {
          phase: phase.id,
          resumeAt: run.resumeAt,
        });
        return;
      }
      // A rejected approval lands here with the aggregate still "parked" (the
      // cancel path flips only the stage) — un-park before recording the outcome.
      if (run.status === "parked") {
        run.status = "running";
        delete run.parkedReason;
        delete run.pendingDiffstat;
      }
      // P1-03: external (non-model) cost the stage reported + the run's running spend.
      await this.accrueStageCost(run, stageRun, stageCwd);
      run.stageRuns.push(stageRun);
      this.updateSpend(run);
      await this.writeAggregate(run);

      // Phase 45: a `qualify` agent phase that ran clean is graded on the verdict it
      // wrote into its artifact. pass advances; gap/drift/absent take the back-edge
      // (fail-closed). The verdict is recorded on the stage for surfacing + activity.
      let qualifyFail: { verdict: StageVerdict } | null = null;
      if (stageRun.status === "done" && phase.qualify && phase.produces) {
        const artifact = await fs
          .readFile(path.join(stageCwd, phase.produces), "utf8")
          .catch(() => "");
        const verdict = parseStageVerdict(artifact) ?? "gap"; // fail-closed
        stageRun.verdict = verdict;
        await this.writeAggregate(run); // surface the verdict on the live timeline at once
        await this.activity.record({
          kind: "stage-verdict",
          summary: `qualify "${phase.id}" → ${verdict}`,
          refs: { workflowId: run.workflowId, status: verdict },
        });
        if (verdict !== "pass") qualifyFail = { verdict };
      }

      if (stageRun.status === "done" && !qualifyFail) {
        this.log.info("workflow phase done", { phase: phase.id, attempt });
        // Phase 9.3: checkpoint the green phase on the run branch (worktree only;
        // a clean tree / non-git run → no-op). Records the sha on the aggregate.
        // checkpointPhase only READS `phase.produces` (for the commit summary's first
        // line) and commits the WORKTREE, a separate tree from this stage's sandbox —
        // it never writes the produces file, so ordering the chmod after it is safe
        // either way; kept after regardless, per the plan's conservative default.
        await this.checkpointPhase(run, phase, stageCwd, attempt);
        // P1-T2: the produces file is now final for this dispatch — make it read-only
        // so a later phase can't corrupt it retroactively through the symlink handoff
        // (each retry/loop dispatch gets its own fresh numbered folder, so this never
        // blocks re-generating the artifact on a subsequent attempt).
        if (phase.produces) {
          await fs.chmod(path.join(stageCwd, phase.produces), 0o444).catch(() => {
            // A missing produces file (a phase that declared one but didn't write it)
            // is not fatal here — nothing to protect.
          });
        }
        // A phase without `produces` leaves the handoff untouched, so the next
        // phase consumes the last *producing* phase's output.
        if (phase.produces) handoffSource = path.join(stageCwd, phase.produces);
        const idx = order.findIndex((p) => p.id === phase.id);
        const nextPhase = order[idx + 1];
        cursor = nextPhase?.id ?? null;
        if (nextPhase)
          handoffSource = this.consumedHandoff(run, order, nextPhase, handoffSource, {
            phaseId: phase.id,
            dir: stageCwd,
          });
        await this.writeProgress(run, phaseIds);
        // P1-02: an operator checkpoint after this phase — park on the finished
        // artifact; approve re-enters at `cursor` (or delivers the outputs).
        if (phase.approval === "ask") {
          const producesPath = phase.produces ? path.join(stageCwd, phase.produces) : stageCwd;
          // todo-10: the final phase writing the PR review is where the operator signs
          // the review off — preselect the GitHub event from its findings.
          const prReviewGate = cursor === null && phase.produces === PR_REVIEW_ARTIFACT;
          await this.parkAtGate(run, "gate", {
            workflow,
            phaseId: phase.id,
            cursor,
            handoffSource,
            retries,
            phaseIds,
            approval: {
              skill: workflow.name ?? workflow.id,
              action: "stage-approval",
              detail: prReviewGate
                ? `Workflow "${run.workflowId}", phase "${phase.id}" finished — review ${producesPath}. Approve posts it to the PR on GitHub as the review type you pick (approve / request changes / comment; COMMENT when none); notes send it back to this phase; reject discards it.`
                : `Workflow "${run.workflowId}", phase "${phase.id}" finished — review ${producesPath} and approve to continue (reject fails the run).`,
              risk: "low",
              department: workflow.department,
              ...(prReviewGate
                ? {
                    suggestedReviewEvent: suggestReviewEvent(
                      await fs.readFile(producesPath, "utf8").catch(() => ""),
                    ),
                  }
                : {}),
            },
          });
          return;
        }
        continue;
      }

      // Stage failed, was interrupted, OR a qualify phase returned gap/drift.
      const loop = phase.loop;
      // drift re-plans (Architekt) via driftTo; gap / a real error fix in place (Kodér).
      const retryTarget = qualifyFail?.verdict === "drift" ? (loop?.driftTo ?? loop?.to) : loop?.to;
      if (loop && (retries.get(phase.id) ?? 0) < loop.maxRetries) {
        retries.set(phase.id, (retries.get(phase.id) ?? 0) + 1);
        this.log.warn("workflow phase failed; retrying", {
          phase: phase.id,
          status: stageRun.status,
          verdict: qualifyFail?.verdict,
          attempt,
          retryTo: retryTarget,
        });
        handoffSource = await this.writeFailureContext(
          run,
          workflow,
          phase,
          stageRun,
          byId.get(retryTarget!),
        );
        // A brief that names the stage's own output replaces the log tail.
        const brief = await this.briefText(run, phase, stageRun, handoffSource);
        const failure = brief ?? (await this.tailLog(stageRun.runId));
        // Phase 9.3: the retried phase is a continuation — prefix it with the
        // resume-context (what's committed so far + this attempt's failure tail).
        // Phase 45: a qualify verdict carries WHY into that handoff so Kodér/Architekt
        // learn what the gate found, not just that they were re-dispatched.
        pendingResumeContext = await this.composeResumeContext(run, phaseIds, {
          failureTail: qualifyFail ? `verdict=${qualifyFail.verdict}\n${failure}` : failure,
        });
        cursor = retryTarget!;
        await this.writeProgress(run, phaseIds);
        continue;
      }

      // Retries exhausted with `then: "park"`: durable parking — no synthetic
      // error marker (the parked detail is the surface), no failed status. The
      // driver exits; {@link resumeParked} re-enters this machine with a note.
      if (loop?.then === "park") {
        const failureFile = await this.writeFailureContext(
          run,
          workflow,
          phase,
          stageRun,
          byId.get(loop.to),
        );
        run.status = "parked";
        run.parkedReason = "retries";
        run.parked = { phaseId: phase.id, attempts: attempt, failureFile };
        run.retries = Object.fromEntries(retries);
        run.currentStage = phase.id;
        await this.writeAggregate(run);
        await this.writeProgress(run, phaseIds);
        this.log.warn("workflow run parked (retries exhausted)", {
          phase: phase.id,
          attempts: attempt,
        });
        return;
      }

      // No loop, or retries exhausted: escalate (surface), then fall through.
      if (loop?.escalate) {
        this.log.warn("workflow phase escalated (retries exhausted)", { phase: phase.id, attempt });
        run.stageRuns.push({
          phaseId: phase.id,
          runId: `${run.workflowRunId}.${phase.id}.escalated`,
          attempt,
          status: "error",
        });
      }
      if (!loop || loop.then === "fail") {
        this.log.error("workflow phase failed; failing run", {
          phase: phase.id,
          status: stageRun.status,
        });
        run.status = "failed";
        cursor = null;
      } else if (loop.then === "continue") {
        // "Close to perfect is good enough": go on as if the phase had passed. The failed
        // stage stays on the record; the run's status is untouched (it stays `running`).
        this.log.warn("workflow phase retries exhausted; continuing (good enough)", {
          phase: phase.id,
        });
        ({ cursor, handoffSource } = this.continuePast(run, order, phase, handoffSource, stageCwd));
        await this.writeProgress(run, phaseIds);
      } else {
        handoffSource = await this.writeFailureContext(run, workflow, phase, stageRun);
        cursor = loop.then;
      }
    }

    if (run.status === "running") {
      // Chain finished green — hand off to the workflow's delivery sinks. A `pr`
      // output parks the run on the PR gate; the run only reaches `done` once every
      // output is delivered (handled inside runOutputs).
      await this.runOutputs(run, workflow, 0, phaseIds);
      return;
    }
    run.currentStage = null;
    await this.writeAggregate(run);
    await this.writeProgress(run, phaseIds);
    this.log.info("workflow run finished", { status: run.status, stages: run.stageRuns.length });
  }

  /**
   * Deliver the workflow's outputs (terminal sinks) starting at `from`. `file` sinks
   * run immediately (deterministic, Tier-1); a `pr` sink opens the PR immediately too
   * (Tier-2 — act-then-report, no gate) and records its url + line totals on the run.
   * Once every output is delivered the run finishes `done`. Outputs are post-chain
   * delivery: a failed sink is logged, never fails the (already-green) run — the branch
   * work is committed and safe.
   */
  private async runOutputs(
    run: WorkflowRun,
    workflow: Workflow,
    from: number,
    phaseIds: string[],
  ): Promise<void> {
    const outputs = run.outputsOverride ?? workflow.outputs ?? [];
    for (let i = from; i < outputs.length; i++) {
      const output = outputs[i];
      if (!output) continue;
      if (output.type === "pr") {
        const opened = await this.openPrOutput(run, workflow, output);
        if (!opened && (await this.parkUndeliveredPr(run, workflow, phaseIds))) return;
        continue;
      }
      if (output.type === "folder") {
        await this.deliverFolderOutput(run, output);
        continue;
      }
      await this.deliverFileOutput(run, workflow, output);
    }
    run.status = "done";
    run.currentStage = null;
    await this.writeAggregate(run);
    await this.writeProgress(run, phaseIds);
    this.log.info("workflow run finished", { status: run.status, stages: run.stageRuns.length });
  }

  /**
   * Project a directed task's output choice onto this workflow's sink array. A task
   * carries no `from` (the workflow owns its handoff names), so the source is the
   * workflow's terminal artifact — the last phase that `produces` anything (falling
   * back to a conventional name when the workflow produces nothing, in which case a
   * `pr` sink simply has no body to read and titles off the workflow id). `void` →
   * `[]` (deliver nothing, suppressing even a declared PR).
   */
  private toOutputsOverride(taskOutput: TaskOutput, workflow: Workflow): WorkflowOutput[] {
    if (taskOutput.type === "void") return [];
    const from = [...workflow.phases].reverse().find((p) => p.produces)?.produces ?? "result.md";
    if (taskOutput.type === "pr") return [{ type: "pr", from }];
    return [{ type: "file", from, dest: taskOutput.dest, to: taskOutput.to }];
  }

  /**
   * `NN_<phaseId>` sandbox folder name for the run's `seq`-th stage dispatch —
   * zero-padded to 2 digits; a >99th dispatch simply widens the number.
   */
  private stageDirName(seq: number, phaseId: string): string {
    return `${String(seq).padStart(2, "0")}_${phaseId}`;
  }

  /**
   * Folder name (under the run root) holding the LATEST run of `phaseId` — the
   * newest `stageRuns` record that carries a `dir`. Records without one are
   * skipped: a synthetic escalation marker owns no folder, and a pre-numbering
   * record's folder is the bare phase id — which is also the right answer when no
   * numbered record exists, so one fallback covers both (backcompat with runs on
   * disk that predate sequential numbering).
   */
  private latestStageDir(run: WorkflowRun, phaseId: string): string {
    for (let i = run.stageRuns.length - 1; i >= 0; i--) {
      const s = run.stageRuns[i];
      if (s?.phaseId === phaseId && s.dir) return s.dir;
    }
    return phaseId;
  }

  /**
   * Absolute path of the artifact a `from` references. P1-T3 (Fáze 4): `output/`
   * is the run's canonical, already-materialized delivery source — every caller
   * (file sink, PR park, PR open) just reads `output/<fromName>`. The first read
   * of a given `from` in a run lazily links it in (relative symlink, same style as
   * `placeHandoff`/P1-T2) from the producing phase's latest folder; every read
   * after that is a plain path join, no phase search. Backcompat: a run on disk
   * from before this change has no `output/` dir at all — falls back whole to the
   * original phase-search lookup.
   */
  private async resolveOutputSource(
    run: WorkflowRun,
    workflow: Workflow,
    fromName: string,
  ): Promise<string | null> {
    const outputDir = path.join(run.cwd, "output");
    const hasOutputDir = await fs
      .stat(outputDir)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (!hasOutputDir) {
      // Pre-P1-T3 run on disk: no output/ dir was ever created for it — the
      // original lookup (search phases by `produces`, then the latest folder).
      const phase = workflow.phases.find((p) => p.produces === fromName);
      if (!phase) return null;
      return path.join(run.cwd, this.latestStageDir(run, phase.id), fromName);
    }
    const dest = path.join(outputDir, fromName);
    const alreadyLinked = await fs
      .lstat(dest)
      .then(() => true)
      .catch(() => false);
    if (!alreadyLinked) {
      const phase = workflow.phases.find((p) => p.produces === fromName);
      if (phase) {
        const source = path.join(run.cwd, this.latestStageDir(run, phase.id), fromName);
        await fs.symlink(path.relative(outputDir, source), dest).catch(() => {
          // Missing source (the phase never actually wrote `produces`) isn't fatal —
          // the caller's `readFile` below fails the same soft way it always has.
        });
      }
    }
    return dest;
  }

  /** Split a Markdown artifact into a PR title (first `# ` heading) and the body. */
  private parsePrMarkdown(content: string): { title: string; body: string } {
    const lines = content.split(/\r?\n/);
    const headingIdx = lines.findIndex((l) => /^#\s+/.test(l.trim()));
    if (headingIdx >= 0) {
      const heading = lines[headingIdx] ?? "";
      return {
        title: heading.replace(/^#\s+/, "").trim(),
        body: lines
          .slice(headingIdx + 1)
          .join("\n")
          .trim(),
      };
    }
    const firstLine = lines.find((l) => l.trim().length > 0)?.trim() ?? "";
    return { title: firstLine, body: content.trim() };
  }

  /** Deliver a `file` output: write the source artifact into the project or the vault. */
  private async deliverFileOutput(
    run: WorkflowRun,
    workflow: Workflow,
    output: Extract<WorkflowOutput, { type: "file" }>,
  ): Promise<void> {
    const source = await this.resolveOutputSource(run, workflow, output.from);
    const content = source ? await fs.readFile(source, "utf8").catch(() => null) : null;
    if (content === null) {
      this.log.warn("file output skipped — source artifact missing", {
        workflowRunId: run.workflowRunId,
        from: output.from,
      });
      return;
    }
    if (output.dest === "vault") {
      // A durable second-brain artifact. Replace on re-delivery (idempotent re-run).
      // Spending audit: keep the source's own frontmatter (domain, tags, ...) instead
      // of dumping the whole file — `---` block included — into the body.
      const parsed = matter(content);
      const frontmatter = Object.keys(parsed.data).length ? parsed.data : undefined;
      const delivered = await this.vault
        .createNote({
          id: output.to,
          tier: "knowledge",
          body: parsed.content,
          ...(frontmatter ? { frontmatter } : {}),
        })
        .then(() => true)
        .catch(async (error) => {
          if (error instanceof DuplicateNoteError) {
            return this.vault
              .updateNote(output.to, {
                body: parsed.content,
                ...(frontmatter ? { frontmatter } : {}),
              })
              .then(() => true)
              .catch(() => false);
          }
          this.log.warn("vault file output failed (soft)", {
            workflowRunId: run.workflowRunId,
            to: output.to,
            err: error instanceof Error ? error.message : String(error),
          });
          return false;
        });
      if (delivered) {
        this.log.info("file output delivered to vault", {
          workflowRunId: run.workflowRunId,
          to: output.to,
        });
        await this.recordArtifact(run, "vault-note", output.from, output.to);
      }
      return;
    }
    if (output.dest === "generated") {
      const dest = resolveUnderGeneratedRoot(await this.generatedRoot(), output.to);
      if (!dest) {
        this.log.warn("generated file output skipped — path escapes the generated root", {
          workflowRunId: run.workflowRunId,
          to: output.to,
        });
        return;
      }
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, content, "utf8");
      this.log.info("file output delivered to generated root", {
        workflowRunId: run.workflowRunId,
        to: dest,
      });
      await this.recordArtifact(run, "project-file", output.from, dest);
      await this.noteGeneratedArtifact(run, "file", output.from, dest);
      return;
    }
    // dest: project — write into the run's worktree (rides the zibby/* branch) or,
    // failing that, the project checkout. No project resolved → nowhere to write.
    const base = run.workspace?.path ?? run.projectPath;
    if (!base) {
      this.log.warn("project file output skipped — run has no project/worktree", {
        workflowRunId: run.workflowRunId,
        to: output.to,
      });
      return;
    }
    const dest = this.resolveInside(base, output.to);
    if (!dest) {
      this.log.warn("project file output skipped — destination escapes the project", {
        workflowRunId: run.workflowRunId,
        to: output.to,
      });
      return;
    }
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, content, "utf8");
    this.log.info("file output delivered to project", {
      workflowRunId: run.workflowRunId,
      to: output.to,
    });
    await this.recordArtifact(run, "project-file", output.from, output.to);
  }

  /**
   * Tell the brain where a generated artifact landed (a note + the `generated-artifacts`
   * MOC), so a file search in the vault finds it. Best-effort: never fails a delivery.
   */
  private async noteGeneratedArtifact(
    run: WorkflowRun,
    kind: "folder" | "file",
    from: string,
    deliveredPath: string,
  ): Promise<void> {
    try {
      await recordGeneratedArtifactNote(this.vault, {
        root: await this.generatedRoot(),
        path: deliveredPath,
        kind,
        workflowId: run.workflowId,
        runId: run.workflowRunId,
        from,
      });
    } catch (error) {
      this.log.warn("generated artifact note failed (soft) — delivery stands", {
        workflowRunId: run.workflowRunId,
        from,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** The generated-artifacts root: the machine config's `generatedRoot`, else the default. */
  private async generatedRoot(): Promise<string> {
    return this.machineConfig
      ? (await this.machineConfig.read()).generatedRoot
      : resolveGeneratedDir();
  }

  /**
   * Folder name for a delivered output: `YYYY-MM-DD-<title-slug>` from the item's own
   * `publish.json` title (else the README `# ` heading), so the folder says what it is.
   * No title → the run id. A name already taken by another run gets `-<runId ms>`.
   */
  private async deliveredFolderName(base: string, src: string, run: WorkflowRun): Promise<string> {
    const read = (f: string) => fs.readFile(path.join(src, f), "utf8").catch(() => "");
    let title: unknown;
    for (const f of ["publish.json", "model/publish.json"]) {
      try {
        title = (JSON.parse(await read(f)) as { title?: unknown }).title;
      } catch {
        // missing / invalid — try the next candidate, then the README heading
      }
      if (typeof title === "string") break;
    }
    if (typeof title !== "string") title = /^# (.+)$/m.exec(await read("README.md"))?.[1];
    const slug = String(title ?? "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "");
    if (!slug) return run.workflowRunId;
    const name = `${run.startedAt.slice(0, 10)}-${slug}`;
    const owner = await fs.readFile(path.join(base, name, RUN_MARKER), "utf8").catch(() => null);
    const taken =
      owner !== run.workflowRunId &&
      (await fs.stat(path.join(base, name)).then(
        () => true,
        () => false,
      ));
    return taken ? `${name}-${run.workflowRunId.split("_").pop()}` : name;
  }

  /**
   * Deliver a `folder` output: copy `<run.cwd>/<from>` recursively into
   * `<to>/<date>-<title-slug>/` (`~` expands to the home dir). Soft like every sink.
   */
  private async deliverFolderOutput(
    run: WorkflowRun,
    output: Extract<WorkflowOutput, { type: "folder" }>,
  ): Promise<void> {
    const src = this.resolveInside(run.cwd, output.from);
    if (!src) {
      this.log.warn("folder output skipped — source escapes the run dir", {
        workflowRunId: run.workflowRunId,
        from: output.from,
      });
      return;
    }
    const isDir = await fs
      .stat(src)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (!isDir) {
      this.log.warn("folder output skipped — source folder missing", {
        workflowRunId: run.workflowRunId,
        from: output.from,
      });
      return;
    }
    const base = resolveUnderGeneratedRoot(await this.generatedRoot(), output.to);
    if (!base) {
      this.log.warn("folder output skipped — target escapes the generated root", {
        workflowRunId: run.workflowRunId,
        to: output.to,
      });
      return;
    }
    const dest = path.join(base, await this.deliveredFolderName(base, src, run));
    try {
      await fs.mkdir(dest, { recursive: true });
      await fs.cp(src, dest, { recursive: true });
      await fs.writeFile(path.join(dest, RUN_MARKER), run.workflowRunId, "utf8");
    } catch (error) {
      this.log.warn("folder output failed (soft)", {
        workflowRunId: run.workflowRunId,
        to: dest,
        err: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    this.log.info("folder output delivered", { workflowRunId: run.workflowRunId, to: dest });
    await this.recordArtifact(run, "project-file", output.from, dest);
    await this.noteGeneratedArtifact(run, "folder", output.from, dest);
  }

  /**
   * Write the durable provenance record for a delivered output (N2a). Best-effort
   * by contract — the registry must never fail an (already-green) delivery; a
   * write error is logged and the delivery stands. Stable id ⇒ an idempotent
   * re-delivery replaces its record instead of duplicating it.
   *
   * TODO 13: when the owning department is in {@link ARTIFACT_SIGNALS}
   * (`rnd` → `research-artifact`, `qa` → `qa-findings`), ALSO hands a signal to the
   * signal bus — same best-effort contract, an emission must never fail an
   * already-green delivery. Every other owner is completely unaffected.
   */
  private async recordArtifact(
    run: WorkflowRun,
    kind: ArtifactKind,
    from: string,
    locator: string,
  ): Promise<void> {
    const project = await this.projectForRun(run).catch((): Project | null => null);
    const projectId = project && project.id !== "unregistered" ? project.id : undefined;
    const artifactId = artifactRecordId(run.workflowRunId, kind, from);
    await this.artifacts
      .record({
        id: artifactId,
        kind,
        locator,
        from,
        producedBy: {
          runRef: run.workflowRunId,
          workflowId: run.workflowId,
          ...(run.taskId ? { taskId: run.taskId } : {}),
          ...(projectId ? { projectId } : {}),
        },
        createdAt: new Date().toISOString(),
      })
      .catch((error) => {
        this.log.warn("artifact record failed (soft) — delivery stands", {
          workflowRunId: run.workflowRunId,
          from,
          err: error instanceof Error ? error.message : String(error),
        });
      });

    const owner = (await this.workflows.get(run.workflowId).catch(() => null))?.department;
    const signal = owner ? ARTIFACT_SIGNALS[owner] : undefined;
    if (owner && signal) {
      try {
        await this.signalBus.emit({
          from: owner,
          kind: signal.kind,
          ...(projectId ? { projectId } : {}),
          title: `${signal.title} ${from}`,
          // The locator (e.g. a vault note) may be shared and overwritten by a later run;
          // the run-local copy is immutable, so a parked approval always resolves to THIS run.
          body: `Delivered ${kind} ${locator}. ${signal.copyLabel}: ${path.join(run.cwd, "output", from)}. ${signal.ask}`,
          fingerprint: artifactId,
        });
      } catch (error) {
        // `emit` is itself fail-open, but a signal emission must NEVER fail an
        // already-green delivery — same contract as the artifact record above.
        this.log.warn("artifact signal failed (soft) — delivery stands", {
          workflowRunId: run.workflowRunId,
          from,
          err: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /**
   * P1-02/P1-03: park the run durably at a phase boundary and raise a
   * `workflow-gate` approval keyed by the workflowRunId. No live child — the
   * aggregate carries everything {@link resumeGate} needs, so it survives a restart.
   */
  private async parkAtGate(
    run: WorkflowRun,
    reason: "gate" | "budget",
    at: {
      workflow: Workflow;
      phaseId: string;
      cursor: string | null;
      handoffSource: string | null;
      retries: Map<string, number>;
      phaseIds: string[];
      approval: {
        skill: string;
        action: string;
        detail: string;
        risk: "low" | "medium" | "high";
        department?: DepartmentId;
        suggestedReviewEvent?: PrReviewEvent;
      };
    },
  ): Promise<void> {
    run.status = "parked";
    run.parkedReason = reason;
    run.pendingGate = { phaseId: at.phaseId, cursor: at.cursor, handoffSource: at.handoffSource };
    run.currentStage = at.cursor;
    run.retries = Object.fromEntries(at.retries);
    await this.writeAggregate(run);
    await this.writeProgress(run, at.phaseIds);
    if (reason === "gate" && this.gatePresenter) {
      let outcome: Awaited<ReturnType<GatePresenter>> = "default";
      try {
        outcome = await this.gatePresenter({
          run,
          workflow: at.workflow,
          phaseId: at.phaseId,
          cursor: at.cursor,
        });
      } catch (error) {
        this.log.warn("gate presenter failed — using the default gate", {
          workflowRunId: run.workflowRunId,
          err: error instanceof Error ? error.message : String(error),
        });
      }
      if (outcome === "handled") {
        this.log.info("workflow run parked at a gate (presented)", {
          workflowRunId: run.workflowRunId,
          phase: at.phaseId,
        });
        return;
      }
      if (outcome === "fail") {
        await this.resumeGate(run.workflowRunId, "rejected");
        return;
      }
    }
    const { department, ...approval } = at.approval;
    const parked = await this.approvals.requestApproval({
      runId: run.workflowRunId,
      kind: "workflow-gate",
      ...approval,
      ...(department ? { department } : {}),
    });
    // Phase 4 — a covered gate (the pr-review sign-off) is approved by autonomy at
    // creation, posted as COMMENT (autonomy never picks APPROVE / REQUEST_CHANGES).
    if (await this.autonomySignsOffGate(run, parked)) {
      void this.approvals.approve(parked.id, { decidedBy: "autopilot" }).catch((err: unknown) =>
        this.log.warn("autonomy gate approve failed — left pending", {
          approvalId: parked.id,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    this.log.info("workflow run parked at a gate", {
      workflowRunId: run.workflowRunId,
      reason,
      phase: at.phaseId,
      next: at.cursor,
    });
  }

  /**
   * Phase 4 — ZIBBY signs off a pr-review gate (one carrying `suggestedReviewEvent`) only for a
   * real pr-review task (the run's task carries `prReview`; the artifact name alone proves
   * nothing), when `reviews` is `auto` at the PR's place and the table allows the comment.
   * Anything it can't establish → false (the gate waits).
   */
  private async autonomySignsOffGate(run: WorkflowRun, parked: Approval): Promise<boolean> {
    if (parked.suggestedReviewEvent === undefined || !run.taskId || !this.tasks) return false;
    try {
      const prReview = (await this.tasks.get(run.taskId)).prReview;
      if (!prReview) return false;
      // Where the PR sits in the tree (its teams / company); none stamped = global.
      return await this.gates.autoApproves("reviews", prReview.autonomyAt ?? {}, {
        action: "gh.pr_comment",
      });
    } catch (error) {
      this.log.warn("autonomy gate check failed — left pending", {
        approvalId: parked.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Continue (approve) or fail (reject) a run parked by {@link parkAtGate}. A budget
   * approval raises the cap by another `maxCostUsd` before re-entering. `revised`
   * ("request changes" on a stage checkpoint) re-runs the gated phase itself with
   * the operator's note as its resume-context — the phase lands green again and
   * parks at the same gate, so the operator reviews the reworked output. Never throws.
   */
  private async resumeGate(
    workflowRunId: string,
    decision: "approved" | "rejected" | "revised",
    note?: string,
    reviewEvent?: PrReviewEvent,
    reviewDocument?: string,
    ownReview?: boolean,
  ): Promise<void> {
    try {
      const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
      const gate = run?.pendingGate;
      const gateParked = run?.parkedReason === "gate" || run?.parkedReason === "budget";
      if (!run || run.status !== "parked" || !gateParked || !gate) {
        this.log.warn("gate resume skipped (run not gate-parked)", { workflowRunId, decision });
        return;
      }
      this.runs.set(run.workflowRunId, run);
      const workflow = await this.workflows.get(run.workflowId);
      const phaseIds = workflow.phases.map((p) => p.id);
      const reason = run.parkedReason;
      delete run.parkedReason;
      delete run.pendingGate;
      if (decision === "rejected") {
        run.status = "failed";
        run.currentStage = null;
        await this.writeAggregate(run);
        await this.writeProgress(run, phaseIds);
        this.log.info("gate rejected — run failed", { workflowRunId, reason });
        return;
      }
      if (decision === "revised" && reason === "gate") {
        // Durable trace of the change request next to the run (files are truth).
        await fs
          .appendFile(
            path.join(run.cwd, `${gate.phaseId}.note.md`),
            `${(note ?? "").trim()}\n\n`,
            "utf8",
          )
          .catch(() => {});
        const retries = new Map(Object.entries(run.retries ?? {}));
        // An operator-requested rework is not a failed attempt — give the phase's
        // own loop a fresh budget so its qualify back-edge can still fire.
        retries.set(gate.phaseId, 0);
        run.status = "running";
        run.currentStage = gate.phaseId;
        await this.writeAggregate(run);
        const project = await this.projectForRun(run);
        const resumeContext = await this.composeResumeContext(run, phaseIds, {
          note: `${(note ?? "").trim()}\n\nThe operator reviewed your previous output and sent it back with the change request above. It is authoritative: apply exactly what it asks.`,
        });
        const traceId = this.trace.getTraceId() ?? randomUUID();
        void this.trace.run({ traceId, runId: workflowRunId }, () =>
          this.drive(run, workflow, project, {
            cursor: gate.phaseId,
            handoffSource: this.recomputeHandoff(run, workflow, gate.phaseId),
            retries,
            resumeContext,
          }),
        );
        return;
      }
      if (reason === "budget" && run.budget) {
        run.budget = {
          ...run.budget,
          maxCostUsd: run.budget.spentUsd + run.budget.maxCostUsd,
          warned: false,
        };
      }
      run.status = "running";
      if (reason === "gate" && gate.cursor === null) {
        run.approvedFinalGate = gate.phaseId;
        // todo-10: the operator's PR-review pick travels with the run to parkPrReview.
        if (reviewEvent) run.approvedReviewEvent = reviewEvent;
        // The operator edited the review text at the gate: it replaces the phase's artifact on
        // disk, so the park step reads (and GitHub gets) the edited document. Files stay truth.
        // todo-36: the operator's own review replaces it even when blank (approve, no comment).
        if (ownReview) run.approvedOwnReview = true;
        if (ownReview || reviewDocument?.trim()) {
          const file = await this.artifactPath(workflowRunId, PR_REVIEW_ARTIFACT);
          if (file) {
            // The phase left its `produces` read-only (P1-T2): lift it for the operator's text only.
            await fs.chmod(file, 0o644).catch(() => {});
            await fs.writeFile(file, reviewDocument ?? "", "utf8");
            await fs.chmod(file, 0o444).catch(() => {});
          }
        }
      }
      await this.writeAggregate(run);
      if (gate.cursor === null) {
        await this.runOutputs(run, workflow, 0, phaseIds);
        return;
      }
      const project = await this.projectForRun(run);
      const retries = new Map(Object.entries(run.retries ?? {}));
      // A budget park can sit between a rejection and its retry: rebuild what that retry
      // was to be told, as `resumeLimitPaused` does.
      let resumeContext: string | undefined;
      if (reason === "budget") {
        const brief = this.pendingRetryBrief(run, workflow, gate.cursor);
        resumeContext = await this.composeResumeContext(
          run,
          phaseIds,
          brief ? { failureTail: await this.pendingFailureText(brief) } : {},
        ).catch(() => undefined);
      }
      const traceId = this.trace.getTraceId() ?? randomUUID();
      void this.trace.run({ traceId, runId: workflowRunId }, () =>
        this.drive(run, workflow, project, {
          cursor: gate.cursor as string,
          handoffSource: gate.handoffSource,
          retries,
          resumeContext,
        }),
      );
    } catch (error) {
      this.log.error("gate resume failed", {
        workflowRunId,
        decision,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * P1-03: sum the `costUsd` of every line in `<stageDir>/costs.jsonl` (written by
   * tools that pay for something outside the model, e.g. a cloud image API) onto the
   * stage record. A missing file is zero; a malformed line is skipped, not fatal.
   */
  private async accrueStageCost(
    run: WorkflowRun,
    stageRun: StageRun,
    stageCwd: string,
  ): Promise<void> {
    const raw = await fs.readFile(path.join(stageCwd, "costs.jsonl"), "utf8").catch(() => "");
    let sum = 0;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const cost = (JSON.parse(line) as { costUsd?: unknown }).costUsd;
        if (typeof cost === "number" && Number.isFinite(cost) && cost > 0) sum += cost;
      } catch {
        this.log.warn("skipping malformed costs.jsonl line", {
          workflowRunId: run.workflowRunId,
          stage: stageRun.dir,
        });
      }
    }
    if (sum > 0) stageRun.externalCostUsd = sum;
  }

  /** P1-03: recompute the run's spend; warn once when it crosses `warnAtPct`. */
  private updateSpend(run: WorkflowRun): void {
    if (!run.budget) return;
    const spent = run.stageRuns.reduce(
      (acc, s) => acc + (s.costUsd ?? 0) + (s.externalCostUsd ?? 0),
      0,
    );
    run.budget.spentUsd = spent;
    if (!run.budget.warned && spent >= (run.budget.maxCostUsd * run.budget.warnAtPct) / 100) {
      run.budget.warned = true;
      this.log.warn("workflow run nearing its spend cap", {
        workflowRunId: run.workflowRunId,
        spentUsd: spent,
        maxCostUsd: run.budget.maxCostUsd,
      });
    }
  }

  /**
   * Resume an `output`-parked run after the operator's decision on its PR gate.
   * Approved → run the gated push and continue any later outputs; rejected → leave the
   * branch work without a PR and continue. Either way the run finishes once the
   * remaining outputs are delivered. Never throws (the approval flow must not crash).
   */
  private async resumeOutput(
    workflowRunId: string,
    decision: "approved" | "rejected",
  ): Promise<void> {
    try {
      const run = this.runs.get(workflowRunId) ?? (await this.readAggregate(workflowRunId));
      if (!run || run.parkedReason !== "output" || !run.pendingOutput) {
        this.log.warn("output resume skipped (run not output-parked)", { workflowRunId, decision });
        return;
      }
      this.runs.set(run.workflowRunId, run);
      const workflow = await this.workflows.get(run.workflowId);
      const phaseIds = workflow.phases.map((p) => p.id);
      const index = run.pendingOutput.index;
      const output = (run.outputsOverride ?? workflow.outputs ?? [])[index];
      run.status = "running";
      delete run.parkedReason;
      delete run.pendingOutput;
      await this.writeAggregate(run);
      if (decision === "approved" && output?.type === "pr") {
        const opened = await this.openPrOutput(run, workflow, output);
        if (!opened && (await this.parkUndeliveredPr(run, workflow, phaseIds))) return;
      } else {
        this.log.info("PR output declined — branch work left without a PR", { workflowRunId });
      }
      await this.runOutputs(run, workflow, index + 1, phaseIds);
    } catch (error) {
      this.log.error("output resume failed", {
        workflowRunId,
        decision,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** `{ gitlab }` when the project's host is GitLab (so `openPr` runs `glab mr create`), else `{}`. */
  private async gitlabOpt(
    project: Project | null,
  ): Promise<{ gitlab?: { host: string; repo: string } }> {
    if (!project || !this.resolvedProjects) return {};
    const link = await resolveGitlabLink(this.resolvedProjects, project).catch(() => null);
    return link ? { gitlab: { host: link.host, repo: link.repo } } : {};
  }

  /** Dirty flag of the run's worktree; null = unknown / no worktree / helper unavailable. */
  private async worktreeDirty(run: WorkflowRun): Promise<boolean | null> {
    if (!run.workspace?.path) return null;
    try {
      return (await this.workspace.hasUncommittedChanges(run.workspace.path)) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * A PR sink ended without a PR. If the worktree still holds work (uncommitted changes
   * or commits ahead) the run must NOT close as "no-change-needed": park it on the
   * operator's decision (`parked` + `retries`, which `deriveRunOutcome` reads as
   * needs-decision). Returns true when parked; false = genuinely nothing to deliver.
   */
  private async parkUndeliveredPr(
    run: WorkflowRun,
    workflow: Workflow,
    phaseIds: string[],
  ): Promise<boolean> {
    const dirty = await this.worktreeDirty(run);
    let ahead: number | null = null;
    if (run.workspace?.path) {
      try {
        ahead =
          (await this.workspace.commitsAhead({
            worktreePath: run.workspace.path,
            baseRef: run.workspace.baseRef,
          })) ?? null;
      } catch {
        ahead = null;
      }
    }
    if (dirty !== true && !(ahead !== null && ahead > 0)) return false;
    const phaseId = workflow.phases.at(-1)?.id ?? phaseIds.at(-1) ?? "pr";
    const failureFile = path.join(run.cwd, "pr-undelivered.md");
    await fs
      .writeFile(
        failureFile,
        `# PR was not opened\n\nThe worktree holds work (uncommitted changes: ${dirty === true ? "yes" : "no"}, commits ahead: ${ahead ?? "unknown"}), but no pull request was created. Decide: resume the run to retry, or open the PR manually from the worktree.\n`,
        "utf8",
      )
      .catch(() => {});
    run.status = "parked";
    run.parkedReason = "retries";
    run.parked = { phaseId, attempts: 1, failureFile };
    run.currentStage = null;
    await this.writeAggregate(run);
    await this.writeProgress(run, phaseIds);
    this.log.warn("PR output produced no PR but worktree has changes — parked for decision", {
      workflowRunId: run.workflowRunId,
      dirty,
      ahead,
    });
    return true;
  }

  /**
   * Execute an approved `pr` output: write the PR draft and run the gated push.
   */
  private async openPrOutput(
    run: WorkflowRun,
    workflow: Workflow,
    output: Extract<WorkflowOutput, { type: "pr" }>,
  ): Promise<boolean> {
    const source = await this.resolveOutputSource(run, workflow, output.from);
    const content = source ? await fs.readFile(source, "utf8").catch(() => "") : "";
    const { title } = this.parsePrMarkdown(content);
    // Keep `pr-draft.md` as the durable run artifact the web detail serves.
    const bodyFile = path.join(run.cwd, "pr-draft.md");
    await fs
      .writeFile(bodyFile, content.trim() ? content : `# ${title || run.workflowId}\n`, "utf8")
      .catch(() => {});
    if (!run.workspace) {
      this.log.warn("PR output approved but run has no worktree; nothing pushed", {
        workflowRunId: run.workflowRunId,
      });
      return false;
    }
    // Staged/uncommitted work with no commits on the branch would make `gh pr create`
    // fail or be skipped: commit it here (title from docs.md) so the gated push + PR
    // chain below has something to deliver.
    try {
      const ahead = await this.workspace.commitsAhead({
        worktreePath: run.workspace.path,
        baseRef: run.workspace.baseRef,
      });
      if (ahead === 0 && (await this.worktreeDirty(run)) === true) {
        const committed = await this.workspace.commitPending({
          worktreePath: run.workspace.path,
          message: title || run.workflowId,
        });
        this.log.info("pending worktree changes committed before PR output", {
          workflowRunId: run.workflowRunId,
          sha: committed?.sha ?? null,
        });
      }
    } catch (error) {
      this.log.warn("auto-commit before PR output failed (soft)", {
        workflowRunId: run.workflowRunId,
        err: error instanceof Error ? error.message : String(error),
      });
    }
    // NS2 F0b — per-project draft PR mode; a project-less run (no match on
    // `projectForRun`) stays `"ready"`, same as an absent `prOpenMode`.
    const project = await this.projectForRun(run).catch((): Project | null => null);
    const result = await this.workspace.openPr({
      cwd: run.workspace.path,
      title: title || run.workflowId,
      bodyFile,
      draft: project?.prOpenMode === "draft",
      origin: { runId: run.workflowRunId },
      ...(project?.baseBranch ? { baseBranch: project.baseBranch } : {}),
      ...(await this.gitlabOpt(project)),
    });
    if (result) {
      const stats = await this.workspace
        .diffStats({ worktreePath: run.workspace.path, baseRef: run.workspace.baseRef })
        .catch(() => ({ additions: 0, deletions: 0, files: [] }));
      run.prOutput = {
        url: result.url,
        additions: stats.additions,
        deletions: stats.deletions,
        files: stats.files,
      };
      await this.writeAggregate(run);
      this.log.info("PR output opened", { workflowRunId: run.workflowRunId, url: result.url });
      await this.recordArtifact(run, "pr", output.from, result.url);
      return true;
    }
    this.log.warn("PR output push failed (soft) — branch work is committed and safe", {
      workflowRunId: run.workflowRunId,
    });
    return false;
  }

  /**
   * Phase 9.3 — checkpoint a green phase on the run branch (worktree only). Skips
   * cleanly when there is no worktree or the tree is clean; on success records the sha
   * on `run.checkpoints`. The commit message summary is the first line of the phase's
   * `produces` file when present, else "attempt N". NEVER pushes.
   */
  private async checkpointPhase(
    run: WorkflowRun,
    phase: WorkflowPhase,
    stageCwd: string,
    attempt: number,
  ): Promise<void> {
    if (!run.workspace) return;
    let summary = `attempt ${attempt}`;
    if (phase.produces) {
      const body = await fs.readFile(path.join(stageCwd, phase.produces), "utf8").catch(() => "");
      const firstLine = body
        .split(/\r?\n/)
        .find((l) => l.trim().length > 0)
        ?.trim();
      if (firstLine) summary = firstLine.slice(0, 100);
    }
    const result = await this.workspace
      .checkpoint({ worktreePath: run.workspace.path, phaseId: phase.id, summary })
      .catch(() => null);
    if (!result) return;
    run.checkpoints = [
      ...(run.checkpoints ?? []),
      { phaseId: phase.id, sha: result.sha, at: new Date().toISOString() },
    ];
    await this.writeAggregate(run);
  }

  /** Rewrite `<run cwd>/PROGRESS.md` from the aggregate (pure {@link renderProgress}). */
  private async writeProgress(run: WorkflowRun, phaseIds: readonly string[]): Promise<void> {
    await fs
      .writeFile(path.join(run.cwd, "PROGRESS.md"), renderProgress(run, phaseIds), "utf8")
      .catch(() => {
        // Best-effort: a failed PROGRESS write degrades the surface, not the run.
      });
  }

  /**
   * Run a `system` phase in-process: no child, no tokens. The stage is recorded like any
   * other (running → done / error); a failure's text is kept where the loop machinery's
   * failure-context readers look (`systemErrors`, plus `system.error.txt` in the stage dir).
   */
  private async runSystemStage(
    run: WorkflowRun,
    workflow: Workflow,
    phase: WorkflowPhase,
    stageCwd: string,
    attempt: number,
  ): Promise<StageRun> {
    const runId = `${run.workflowRunId}.${phase.id}.system.${attempt}`;
    const startedAt = new Date().toISOString();
    run.currentStageStartedAt = startedAt;
    await this.writeAggregate(run);
    let error: string | null = null;
    const action = phase.action ? this.systemActions.get(phase.action) : undefined;
    if (!action) {
      error = `unknown system action "${phase.action ?? ""}"`;
    } else {
      try {
        const res = await action({ run, workflow, phase, stageDir: stageCwd });
        if (res.ok) {
          if (phase.produces && res.output !== undefined) {
            const dest = this.resolveInside(stageCwd, phase.produces);
            if (!dest) error = `produces "${phase.produces}" escapes the stage dir`;
            else {
              await fs.mkdir(path.dirname(dest), { recursive: true });
              await fs.writeFile(dest, res.output, "utf8");
            }
          }
        } else error = res.error;
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
    }
    if (error !== null) {
      this.systemErrors.set(runId, error);
      await fs.writeFile(path.join(stageCwd, "system.error.txt"), error, "utf8").catch(() => {});
      this.log.warn("system phase failed", { phase: phase.id, action: phase.action, err: error });
    }
    return {
      phaseId: phase.id,
      runId,
      attempt,
      status: error === null ? "done" : "error",
      dir: path.basename(stageCwd),
      startedAt,
      finishedAt: new Date().toISOString(),
    };
  }

  /** The tail of a stage's log (the failure context the resume-context summarizes). */
  private async tailLog(stageRunId: string, maxChars = 2000): Promise<string> {
    const log = this.systemErrors.has(stageRunId)
      ? { content: this.systemErrors.get(stageRunId) }
      : await this.core.readLog(stageRunId, 0).catch(() => null);
    const content = log?.content ?? "";
    return content.length > maxChars ? content.slice(content.length - maxChars) : content;
  }

  /**
   * Phase 9.3 — assemble the resume-context block for a continuation phase from the
   * current `PROGRESS.md`, the branch's checkpoint log, and an optional note / failure
   * tail. Pure-input gathering around the pure {@link buildResumeContext} builder.
   */
  private async composeResumeContext(
    run: WorkflowRun,
    phaseIds: readonly string[],
    extra: { note?: string; failureTail?: string },
  ): Promise<string> {
    const progressMd =
      (await fs.readFile(path.join(run.cwd, "PROGRESS.md"), "utf8").catch(() => "")) ||
      renderProgress(run, phaseIds);
    const checkpointLog = run.workspace
      ? await this.workspace.commitLog({
          worktreePath: run.workspace.path,
          baseRef: run.workspace.baseRef,
        })
      : "";
    return buildResumeContext({
      progressMd,
      checkpointLog,
      note: extra.note,
      failureTail: extra.failureTail,
    });
  }

  /**
   * The escalation rung for `attempt` (1 = the original run, no override; retry
   * n applies rung n, later retries clamp to the last rung).
   */
  private escalationFor(phase: WorkflowPhase, attempt: number): PhaseEscalation | null {
    const ladder = phase.loop?.escalation;
    if (!ladder || ladder.length === 0 || attempt <= 1) return null;
    return ladder[Math.min(attempt - 2, ladder.length - 1)] ?? null;
  }

  /**
   * The env vars to inject into a stage: global AI provider keys (OPENAI_API_KEY),
   * overlaid with the project's non-secret `env`, overlaid with its write-only
   * secrets (precedence: global < project env < project secrets). The global keys
   * apply even with no project, but only to tool phases: an agent stage reads
   * untrusted content and has a shell, so it never sees them. Returns undefined
   * when there is nothing to inject. Secrets are read here and never logged; the
   * core applies the ZIBBY-owned intent-dir pin after.
   */
  private async resolveProjectEnv(
    project: Project | null,
    withGlobalKeys: boolean,
  ): Promise<Record<string, string> | undefined> {
    const global = withGlobalKeys ? ((await this.aiProviders?.env().catch(() => null)) ?? {}) : {};
    const secrets = project ? await this.projectSecrets.read(project.id).catch(() => null) : null;
    const merged = { ...global, ...(project?.env ?? {}), ...(secrets ?? {}) };
    return Object.keys(merged).length > 0 ? merged : undefined;
  }

  /**
   * Spawn one stage child and wait for it to finish; return its StageRun. A stage whose
   * agent uses an exclusive MCP server (a persistent browser profile allows ONE
   * browser) first takes that server's lock — waiting FIFO behind another stage,
   * queued not failed — and frees it in `finally` whatever the outcome. The waiting
   * stage keeps its run slot (simplest; the holder is a working stage that ends).
   */
  private async runStage(
    run: WorkflowRun,
    phase: WorkflowPhase,
    stageCwd: string,
    attempt: number,
    project: Project | null,
    resumeContext?: string,
    delegates?: readonly string[],
  ): Promise<StageRun> {
    const locks = this.mcpLocks;
    const ids = locks && phase.agent ? await this.exclusiveMcpFor(phase.agent) : [];
    if (!locks || ids.length === 0) {
      return this.runStageUnlocked(
        run,
        phase,
        stageCwd,
        attempt,
        project,
        resumeContext,
        delegates,
      );
    }
    if (!locks.isFree(ids)) {
      this.log.info("stage waits for an exclusive MCP server", {
        workflowRunId: run.workflowRunId,
        phase: phase.id,
        servers: ids,
      });
    }
    const release = await locks.acquire(ids);
    try {
      return await this.runStageUnlocked(
        run,
        phase,
        stageCwd,
        attempt,
        project,
        resumeContext,
        delegates,
      );
    } finally {
      release();
    }
  }

  /** The exclusive MCP servers a phase's agent has tools for; none when unknown. */
  private async exclusiveMcpFor(agentId: string): Promise<string[]> {
    const agent = await this.agents.get(agentId).catch(() => null);
    return agent && this.mcpLocks ? this.mcpLocks.exclusiveServersFor(agent.tools ?? []) : [];
  }

  /**
   * Whether the run, its task or a run that started it names a project, even one that did not
   * resolve. A task or parent that cannot be read counts as yes: such a run is not personal.
   */
  private async namesProject(run: WorkflowRun): Promise<boolean> {
    const seen = new Set<string>();
    for (let at: WorkflowRun | null = run; at && !seen.has(at.workflowRunId); ) {
      seen.add(at.workflowRunId);
      if (at.projectPath || at.unresolvedProject) return true;
      if (at.taskId && this.tasks) {
        const task = await this.tasks.get(at.taskId).catch(() => null);
        if (!task || task.projectId) return true;
      }
      if (!at.parentRunId) return false;
      at = this.runs.get(at.parentRunId) ?? (await this.readAggregate(at.parentRunId));
    }
    return true;
  }

  private async runStageUnlocked(
    run: WorkflowRun,
    phase: WorkflowPhase,
    stageCwd: string,
    attempt: number,
    project: Project | null,
    resumeContext?: string,
    delegates?: readonly string[],
  ): Promise<StageRun> {
    const escalation = this.escalationFor(phase, attempt);
    if (escalation) {
      this.log.info("applying escalation rung", { phase: phase.id, attempt, ...escalation });
    }
    // F4a: resolve the workflow's owning department once per stage so grounding
    // can attach its knowledge shelf. Fail-open — a missing/renamed workflow
    // must never block the stage.
    const stageWorkflow = await this.workflows.get(run.workflowId).catch(() => null);
    const department = stageWorkflow?.department;
    // Materialize enabled custom commands as a ZIBBY-owned plugin in the stage's
    // sandbox (never the client worktree), loaded via `--plugin-dir`; best-effort
    // (a falsy result → no plugin). Only claude agent stages load it — tool
    // phases never spawn claude, and a tool's artifacts must not sweep it up.
    const commandsPlugin =
      phase.type !== "tool" && process.env.AGENT_RUNNER_MODE === "claude"
        ? await this.commandMaterializer.materialize(stageCwd)
        : null;
    const overlapping =
      phase.type !== "tool" && !phase.openaiModel
        ? await this.writeActiveWork(run, project, stageCwd)
        : [];
    let built: Awaited<ReturnType<WorkflowRunnerService["buildStageCommand"]>>;
    try {
      built = await this.buildStageCommand(
        phase,
        stageCwd,
        project,
        escalation,
        run.workspace?.path,
        run.matchedTerms,
        resumeContext,
        delegates,
        department,
        run.workflowRunId,
        commandsPlugin,
        stageWebUrl(stageWorkflow, project),
        // The chain's last phase also writes the run summary prose (the engine reads it back).
        stageWorkflow?.phases.at(-1)?.id === phase.id
          ? path.join(stageCwd, SUMMARY_PROSE_FILE)
          : undefined,
        !!project || !!stageWorkflow?.project || (await this.namesProject(run)),
      );
    } catch (error) {
      // A stage that can't even be built (unknown /skill, missing agent): nothing
      // spawns; drive() fails the run — never a hung run, never a skill-less run.
      throw new StageBuildError(error instanceof Error ? error.message : String(error), {
        phaseId: phase.id,
        runId: `${run.workflowRunId}.${phase.id}.unbuilt`,
        attempt,
        status: "error",
        dir: path.basename(stageCwd),
      });
    }
    const { command, args, spawnCwd, engine } = built;
    // Per-project env + secrets injected into this stage's process (Phase D), plus
    // the run/stage folders (P1-01) so a tool can write run-wide artifacts (e.g. the
    // `book/` folder) and any stage can find them after a loop re-dispatch. A tool
    // phase also gets the repo's `node_modules/.bin` first on PATH, so workspace
    // CLIs (`product-factory`) resolve however the API was started.
    const env = {
      ...(await this.resolveProjectEnv(
        project,
        phase.type === "tool" || Boolean(phase.openaiModel),
      )),
      ZIBBY_RUN_DIR: run.cwd,
      ZIBBY_STAGE_DIR: stageCwd,
      // The generated-artifacts root (Settings → Machine), so a tool phase writes its
      // deliverables to the configured place instead of a hardcoded path.
      ZIBBY_GENERATED_DIR: await this.generatedRoot(),
      // TODO 9: `ask_advisor` holds its MCP call while a strong model thinks — keep the
      // CLI's tool-call timeout above the advisor's own spawn timeout.
      MCP_TOOL_TIMEOUT: String(STAGE_MCP_TOOL_TIMEOUT_MS),
      // Repo bins (e.g. `product-factory`): first for a tool phase; LAST for an agent
      // stage, so a project checkout's own toolchain is never shadowed.
      PATH: (phase.type === "tool"
        ? [REPO_BIN_DIR, process.env.PATH]
        : [process.env.PATH, REPO_BIN_DIR]
      )
        .filter(Boolean)
        .join(path.delimiter),
      ...built.env,
    };
    const rec = await this.core.start({
      kind: "workflow-stage",
      ownerId: `${run.workflowRunId}.${phase.id}`,
      command,
      args,
      cwd: stageCwd,
      ...(spawnCwd ? { spawnCwd } : {}),
      env,
      ...(engine
        ? { engine: engine.engine, engineModel: engine.model, opencodeConfig: built.opencodeConfig }
        : {}),
      extra: { workflowRunId: run.workflowRunId, phaseId: phase.id, attempt },
    });
    // say which model (and variant) the tier resolved to on opencode, and when
    // the thinking level could not be applied.
    if (engine) {
      await fs
        .appendFile(
          rec.logFile,
          `ℹ opencode stage: tier ${built.tier ?? "(none)"} → ${engine.model}${opencodeThinkingNote(engine.model, built.thinking)}\n`,
        )
        .catch(() => {});
    }
    if (overlapping.length) {
      const text = overlapping
        .map((o) => `⚠ overlap with "${o.title}": ${fileList(o.files)}\n`)
        .join("");
      await fs.appendFile(rec.logFile, text).catch(() => {});
      this.log.warn("workflow stage overlaps other live work", {
        workflowRunId: run.workflowRunId,
        phase: phase.id,
        with: overlapping.map((o) => o.title),
      });
    }
    // Expose the in-flight child so the detail timeline can tail its log live,
    // before this attempt lands in `stageRuns` (terminal-only). In-memory mutation
    // is enough for the live UI (it polls the aggregate); the driver clears it once
    // the stage goes terminal.
    run.currentStageRunId = rec.runId;
    run.currentStageStartedAt = rec.startedAt;
    await this.writeAggregate(run); // also emits the status event, so the live row shows at once
    const status = await this.waitForStage(rec.runId);
    // The phase's cost is read from the finished stage record (accumulated over any
    // limit-pause respawns); identity comes from the start record and this dispatch.
    return this.stageRunFromRecord(
      {
        ...this.core.get(rec.runId),
        runId: rec.runId,
        phaseId: phase.id,
        attempt,
        startedAt: rec.startedAt,
      },
      stageCwd,
      status,
      engine,
    );
  }

  /** Build the `StageRun` for a settled stage record (shared by dispatch and adoption). */
  private stageRunFromRecord(
    rec: Pick<
      WorkflowStageRecord,
      "runId" | "phaseId" | "attempt" | "startedAt" | "costUsd" | "engine" | "engineModel"
    >,
    stageCwd: string,
    status: StageRun["status"],
    engine?: Pick<ResolvedAiEngine, "engine" | "model">,
  ): StageRun {
    const eng = engine ?? (rec.engine ? { engine: rec.engine, model: rec.engineModel } : undefined);
    return {
      phaseId: rec.phaseId,
      runId: rec.runId,
      attempt: rec.attempt,
      status,
      dir: path.basename(stageCwd),
      startedAt: rec.startedAt,
      finishedAt: new Date().toISOString(),
      ...(rec.costUsd != null ? { costUsd: rec.costUsd } : {}),
      ...(eng ? { engine: eng.engine, engineModel: eng.model } : {}),
    };
  }

  /**
   * Adopt a stage whose child outlived the API: publish it as the run's live stage
   * (re-emitting the aggregate status so the task scheduler re-takes the run slot the
   * old process held), wait for it like a freshly spawned one, and describe it from
   * its record. Nothing is spawned or prepared.
   */
  private async adoptLiveStage(
    run: WorkflowRun,
    phase: WorkflowPhase,
    stageRunId: string,
    stageCwd: string,
  ): Promise<StageRun> {
    const rec = this.core.get(stageRunId);
    run.currentStageRunId = rec.runId;
    run.currentStageStartedAt = rec.startedAt;
    this.log.info("workflow stage adopted after restart", {
      phase: phase.id,
      stageRunId,
      status: rec.status,
    });
    await this.writeAggregate(run);
    const status = await this.waitForStage(stageRunId);
    return this.stageRunFromRecord(this.core.get(stageRunId), stageCwd, status);
  }

  /**
   * Poll the core until the stage's child reaches a TERMINAL state. A stage held
   * at `awaiting-approval` (a gated mid-run intent) still has its live child
   * blocking on the decision file — returning there would misread the pause as
   * stage completion, so the wait rides through it and the same phase continues
   * after the approval releases the child.
   */
  private async waitForStage(
    runId: string,
  ): Promise<"done" | "error" | "interrupted" | "paused-limit"> {
    for (;;) {
      // The API is dying: the stage child lives on and the next boot adopts it, so
      // this abandoned driver must never push a half-finished StageRun.
      if (this.shuttingDown) return new Promise(() => {});
      const status = this.core.get(runId).status;
      // `awaiting-approval` rides through (the live child still blocks on its
      // decision); every other non-running state is terminal for this wait —
      // `paused-limit` (Phase 9) included, so the driver can pause the aggregate.
      if (status !== "running" && status !== "awaiting-approval") return status;
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  /**
   * Variant B gate for workflow stages. A live stage announced an external-effect
   * action and is blocking on its decision file: evaluate it against the floor
   * at the run's place and steer the child. `ask` parks the
   * whole workflow run (the driver's await rides through the pause) and raises a
   * `workflow-stage` approval keyed by the STAGE run id. Failures fail safe to deny.
   */
  private onStageIntent(stageRunId: string, action: IntendedAction): Promise<void> {
    const traceId = this.trace.getTraceId() ?? randomUUID();
    return this.trace.run({ traceId, runId: stageRunId }, () =>
      this.evaluateStageIntent(stageRunId, action),
    );
  }

  private async evaluateStageIntent(stageRunId: string, action: IntendedAction): Promise<void> {
    try {
      const rec = this.core.get(stageRunId);
      const run = this.runs.get(rec.workflowRunId);
      if (!run) throw new WorkflowRunNotFoundError(rec.workflowRunId);
      const workflow = await this.workflows.get(run.workflowId);
      const phase = workflow.phases.find((p) => p.id === rec.phaseId);
      if (!phase) throw new Error(`Phase "${rec.phaseId}" not found in "${run.workflowId}"`);
      // Tool phases never spawn claude, so they can't raise intents — an
      // agent-less phase here is a malformed signal; the catch denies it.
      if (!phase.agent) throw new Error(`Phase "${rec.phaseId}" carries no agent`);
      const agent = await this.agents.get(phase.agent);
      // A ref that failed to resolve at start (`unresolvedProject`, or the workflow's own
      // binding) is the strictest place, never the root.
      const at = await this.autonomy?.actionAt(
        run.projectPath ?? run.unresolvedProject ?? workflow.project,
        run.projectPath ? await this.projectForRun(run) : null,
      );
      const evaluation = await this.gates.evaluateAt(action, at);
      this.log.info("evaluating mid-run stage intent", {
        workflowRunId: run.workflowRunId,
        phaseId: rec.phaseId,
        action: action.action,
        decision: evaluation.decision,
        ruleId: evaluation.ruleId,
      });

      if (evaluation.decision === "deny") {
        await this.core.denyIntent(stageRunId);
        return;
      }
      if (evaluation.decision === "ask") {
        // Hold the stage (its child keeps blocking) and park the aggregate — the
        // web maps parked+approval → awaiting-approval and refetches approvals.
        await this.core.holdForApproval(stageRunId);
        run.status = "parked";
        run.parkedReason = "approval";
        // Phase 3.3: the PR gate's Tier-3 decision surface is assembled HERE, at
        // park time (not on demand) — for a push/PR gate on a worktree run, write
        // the branch-vs-base diffstat next to the run so the card can show it.
        if ((action.action === "pr.open" || action.action === "git.push") && run.workspace) {
          const diff = await this.workspace
            .diffstat({ worktreePath: run.workspace.path, baseRef: run.workspace.baseRef })
            .catch(() => "");
          if (diff) {
            await fs.writeFile(path.join(run.cwd, "diffstat.txt"), diff, "utf8").catch(() => {});
          }
          // The structured twin of diffstat.txt, for the run detail's per-file list.
          run.pendingDiffstat = await this.workspace
            .diffStats({ worktreePath: run.workspace.path, baseRef: run.workspace.baseRef })
            .catch(() => undefined);
        }
        await this.writeAggregate(run);
        await this.approvals.requestApproval({
          runId: stageRunId,
          kind: "workflow-stage",
          skill: agent.name ?? agent.id,
          action: action.action,
          detail: intentApprovalDetail(
            action,
            `Workflow "${run.workflowId}", fáze "${rec.phaseId}"`,
          ),
          risk: agent.risk ?? "medium",
          // NS2 F3c — attribute the approval to the EXECUTING unit's owner (the
          // workflow, not the phase agent, which may be shared across departments).
          ...(workflow.department ? { department: workflow.department } : {}),
        });
        return;
      }
      // allow / notify: let the action proceed immediately.
      await this.core.allowIntent(stageRunId);
    } catch (error) {
      // Unknown phase/agent or evaluation failure → fail safe: refuse the action.
      this.log.error("stage intent evaluation failed; failing safe to deny", {
        stageRunId,
        err: error instanceof Error ? error.message : String(error),
      });
      await this.core.denyIntent(stageRunId).catch(() => {});
    }
  }

  /** Flip the aggregate that owns `stageRunId` to `status` and persist it. */
  private async setAggregateStatus(
    stageRunId: string,
    status: WorkflowRun["status"],
  ): Promise<void> {
    const rec = this.core.get(stageRunId);
    const run = this.runs.get(rec.workflowRunId);
    if (!run) return;
    run.status = status;
    if (status !== "parked") {
      delete run.parkedReason;
      delete run.pendingDiffstat; // the gate resolved
    }
    await this.writeAggregate(run);
  }

  /**
   * Link the handoff source (if any) into this stage's `consumes` path — a RELATIVE
   * symlink (not a copy), so the agent reads the previous phase's actual artifact
   * instead of an independent byte-for-byte duplicate it (or a careless rewrite) can
   * silently drift from. Relative so the link survives moving the whole run folder
   * (`path.relative` is computed from the link's own directory, per POSIX symlink
   * resolution — not from the process cwd).
   */
  private async placeHandoff(
    source: string | null,
    stageCwd: string,
    phase: WorkflowPhase,
  ): Promise<void> {
    // A phase without `consumes` starts with no input file.
    if (!source || !phase.consumes) return;
    const dest = this.resolveInside(stageCwd, phase.consumes);
    if (!dest) return;
    await fs.mkdir(path.dirname(dest), { recursive: true });
    const relativeTarget = path.relative(path.dirname(dest), source);
    await fs.symlink(relativeTarget, dest).catch(() => {
      // A missing source (or a stale link already at `dest`) is not fatal — the
      // stage simply starts without input.
    });
  }

  /**
   * Preflight every engine the workflow's agent phases resolve to: claude once (also
   * when no phase names an agent, as before engines), each distinct opencode model
   * once. An agent that can't be loaded is skipped — its stage fails at build time.
   */
  /**
   * The phase spends the Claude subscription, so Claude's window applies: everything
   * except an agent that resolves to a non-`claude-agent/*` opencode model.
   */
  private async phaseSpendsClaude(phase: WorkflowPhase): Promise<boolean> {
    if (phase.type === "system") return false;
    if (!phase.agent) return true;
    const agent = await this.agents.get(phase.agent).catch(() => null);
    if (!agent) return true;
    return stageSpendsClaude(phase, agent, (t) => this.claude.resolveEngine(t));
  }

  private async preflightEngines(workflow: Workflow): Promise<void> {
    const engines = await Promise.all(
      workflow.phases.flatMap((p) =>
        p.agent
          ? [
              this.agents
                .get(p.agent)
                // Every attempt: an escalation rung may map to another opencode model.
                .then((agent) =>
                  Promise.all(
                    [null, ...(p.loop?.escalation ?? [])].map((rung) =>
                      this.claude.resolveRunEngine(stageEngineTarget(p, agent, rung)),
                    ),
                  ),
                )
                .catch(() => null),
            ]
          : [],
      ),
    );
    const resolved = engines.flatMap((e) => e ?? []);
    if (!resolved.length || resolved.some((e) => e.engine === "claude")) {
      await this.preflight.assertAvailable();
    }
    const models = new Set(resolved.flatMap((e) => (e.engine === "opencode" ? [e.model] : [])));
    for (const model of models) await assertOpencodeReady(model);
  }

  /**
   * Build a fresh stage sandbox: the folder, the run's shared `context/` linked in
   * (P1-T3, relative like the handoff symlink) and the phase's `consumes` handoff.
   */
  private async prepareStageDir(
    run: WorkflowRun,
    stageCwd: string,
    handoffSource: string | null,
    phase: WorkflowPhase,
  ): Promise<void> {
    await fs.mkdir(stageCwd, { recursive: true });
    await fs
      .symlink(
        path.relative(stageCwd, path.join(run.cwd, "context")),
        path.join(stageCwd, "context"),
      )
      .catch(() => {});
    await this.placeHandoff(handoffSource, stageCwd, phase);
  }

  /**
   * Start a `workflow` phase's sub-run. The child gets the handoff file's content as
   * its input, the parent's workspace and the parent's remaining spend as its cap.
   * Returns null once the child is running (the parent now waits on `pendingChild`),
   * or an `error` stage when the child cannot start (unknown workflow, cycle, depth).
   */
  private async startChild(
    run: WorkflowRun,
    phase: WorkflowPhase,
    stageDir: string,
    attempt: number,
    handoffSource: string | null,
    retries: Map<string, number>,
    phaseIds: readonly string[],
    project: Project | null,
  ): Promise<StageRun | null> {
    const fail = async (reason: string): Promise<StageRun> => {
      this.log.warn("sub-run refused", { phase: phase.id, child: phase.workflow, reason });
      await fs
        .writeFile(path.join(run.cwd, stageDir, "sub-run.error.txt"), reason, "utf8")
        .catch(() => {});
      return {
        phaseId: phase.id,
        runId: `${run.workflowRunId}.${phase.id}.sub-run`,
        attempt,
        status: "error",
        dir: stageDir,
      };
    };
    const childId = phase.workflow;
    if (!childId) return fail("no child workflow named");
    const ancestry = await this.ancestry(run);
    if (ancestry.includes(childId)) return fail(`cycle: ${[...ancestry, childId].join(" → ")}`);
    if (ancestry.length > MAX_SUB_RUN_DEPTH)
      return fail(`sub-runs nest at most ${MAX_SUB_RUN_DEPTH} deep`);
    const input = handoffSource ? await fs.readFile(handoffSource, "utf8").catch(() => "") : "";
    let child: WorkflowRun;
    try {
      child = await this.start(
        childId,
        undefined,
        project?.id,
        run.matchedTerms,
        run.workspace,
        undefined,
        input,
        {
          parentRunId: run.workflowRunId,
          ...(run.budget
            ? { maxCostUsd: Math.max(0, run.budget.maxCostUsd - run.budget.spentUsd) }
            : {}),
        },
      );
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
    run.pendingChild = {
      phaseId: phase.id,
      childRunId: child.workflowRunId,
      attempt,
      stageDir,
      handoffSource,
    };
    run.retries = Object.fromEntries(retries);
    await this.writeAggregate(run);
    await this.writeProgress(run, phaseIds);
    this.log.info("sub-run started", { phase: phase.id, child: child.workflowRunId });
    // A child born terminal (e.g. its worktree setup failed) emitted before we waited.
    if (child.status !== "running") void this.onChildStatus(child);
    return null;
  }

  /**
   * Start a `parallel` phase: persist `pendingBranches` with ALL branches first (so a
   * child that settles instantly, even inside `start()`, finds its entry), then start
   * each child with an even share of the parent's remaining spend. A branch that cannot
   * start is recorded `failed` at once. Always returns null — the parent now waits and
   * {@link settleBranches} re-enters the phase when the last branch is terminal.
   */
  private async startBranches(
    run: WorkflowRun,
    workflow: Workflow,
    phase: WorkflowPhase,
    stageDir: string,
    attempt: number,
    handoffSource: string | null,
    retries: Map<string, number>,
    phaseIds: readonly string[],
    project: Project | null,
  ): Promise<null> {
    const branches = phase.branches ?? [];
    const phaseIndex = workflow.phases.findIndex((p) => p.id === phase.id);
    // An inline (agent/tool) branch runs as a child of its synthetic one-phase workflow.
    const inline = new Set(branches.filter(isInlineBranch).map((b) => b.id));
    const pending: NonNullable<WorkflowRun["pendingBranches"]> = {
      phaseId: phase.id,
      attempt,
      stageDir,
      handoffSource,
      startedAt: new Date().toISOString(),
      branches: branches.map((b, j) => ({
        id: b.id,
        workflow: isInlineBranch(b)
          ? branchWorkflowId(workflow.id, phaseIndex, j)
          : (b.workflow ?? ""),
        produces: b.produces ?? `${b.id}.md`,
      })),
    };
    run.pendingBranches = pending;
    run.retries = Object.fromEntries(retries);
    await this.writeAggregate(run);
    await this.writeProgress(run, phaseIds);

    const ancestry = await this.ancestry(run);
    const input = handoffSource ? await fs.readFile(handoffSource, "utf8").catch(() => "") : "";
    const share = run.budget
      ? Math.max(0, run.budget.maxCostUsd - run.budget.spentUsd) / Math.max(1, branches.length)
      : undefined;
    for (const b of pending.branches) {
      const refuse = async (reason: string): Promise<void> => {
        this.log.warn("branch refused", { phase: phase.id, branch: b.id, reason });
        await fs
          .writeFile(path.join(run.cwd, stageDir, `${b.id}.error.txt`), reason, "utf8")
          .catch(() => {});
        b.status = "failed";
      };
      if (!inline.has(b.id) && ancestry.includes(b.workflow)) {
        await refuse(`cycle: ${[...ancestry, b.workflow].join(" → ")}`);
        continue;
      }
      if (ancestry.length > MAX_SUB_RUN_DEPTH) {
        await refuse(`sub-runs nest at most ${MAX_SUB_RUN_DEPTH} deep`);
        continue;
      }
      let child: WorkflowRun;
      try {
        child = await this.start(
          b.workflow,
          undefined,
          project?.id,
          run.matchedTerms,
          run.workspace,
          undefined,
          input,
          {
            parentRunId: run.workflowRunId,
            ...(share !== undefined ? { maxCostUsd: share } : {}),
          },
        );
      } catch (error) {
        await refuse(error instanceof Error ? error.message : String(error));
        continue;
      }
      b.childRunId = child.workflowRunId;
      this.log.info("branch started", { phase: phase.id, branch: b.id, child: b.childRunId });
      // Re-check after recording the id: a child that settled (or parked) before it was
      // recorded emitted an event nobody could match.
      await this.settleBranches(run.workflowRunId, child);
    }
    // Every branch may have been refused at start — nothing else would trigger the join.
    await this.settleBranches(run.workflowRunId);
    return null;
  }

  /**
   * Apply a branch child's state (or just re-evaluate, without a child) on the parent
   * waiting on its `pendingBranches`. All work for one parent runs on a promise chain,
   * so two children finishing in the same tick are handled one after the other and
   * only the last terminal one joins and re-enters `drive()`.
   */
  private settleBranches(parentId: string, child?: WorkflowRun): Promise<void> {
    const prev = this.branchChains.get(parentId) ?? Promise.resolve();
    const next = prev.then(() => this.applyBranches(parentId, child));
    this.branchChains.set(parentId, next);
    void next.finally(() => {
      if (this.branchChains.get(parentId) === next) this.branchChains.delete(parentId);
    });
    return next;
  }

  private async applyBranches(parentId: string, child?: WorkflowRun): Promise<void> {
    try {
      const parent = this.runs.get(parentId);
      const pending = parent?.pendingBranches;
      if (!parent || !pending) return;
      const live = (s: string | undefined) => !s || s === "running";
      const open = (s: string | undefined) => live(s) || s === "parked" || s === "paused-limit";
      if (child) {
        const b = pending.branches.find((x) => x.childRunId === child.workflowRunId);
        if (!b || !open(b.status)) return; // unknown child, or already settled
        if (open(child.status)) {
          b.status = child.status;
        } else {
          let artifactPath: string | undefined;
          if (child.status === "done") {
            const artifact = await this.readLatestArtifact(child.workflowRunId);
            const dest = this.resolveInside(path.join(parent.cwd, pending.stageDir), b.produces);
            if (artifact && dest) {
              await fs.writeFile(dest, artifact.content, "utf8");
              artifactPath = dest;
            }
          }
          b.costUsd = runSpend(child);
          if (artifactPath) b.artifact = artifactPath;
          b.status = child.status;
        }
      }
      if (pending.branches.some((b) => open(b.status))) {
        const anyRunning = pending.branches.some((b) => live(b.status));
        const anyParked = pending.branches.some(
          (b) => b.status === "parked" || b.status === "paused-limit",
        );
        if (!anyRunning && anyParked) {
          parent.status = "parked";
          parent.parkedReason = "child";
        } else if (parent.status === "parked" && parent.parkedReason === "child") {
          parent.status = "running";
          delete parent.parkedReason;
        }
        await this.writeAggregate(parent);
        return;
      }

      // The last branch is terminal: join.
      const workflow = await this.workflows.get(parent.workflowId);
      const phase = workflow.phases.find((p) => p.id === pending.phaseId);
      const stageCwd = path.join(parent.cwd, pending.stageDir);
      const sections: string[] = [`# ${pending.phaseId}`];
      for (const b of pending.branches) {
        const def = phase?.branches?.find((x) => x.id === b.id);
        const dest = this.resolveInside(stageCwd, b.produces);
        const content = b.artifact && dest ? await fs.readFile(dest, "utf8").catch(() => "") : "";
        const startError = b.childRunId
          ? ""
          : await fs.readFile(path.join(stageCwd, `${b.id}.error.txt`), "utf8").catch(() => "");
        sections.push(
          `## ${b.id} — ${def ? branchLabel(def) : b.workflow} (${b.status})`,
          ...(b.childRunId ? [`Run: ${b.childRunId}`] : []),
          content.trim() ||
            (startError ? `Could not start: ${startError.trim()}` : "_no artifact_"),
        );
      }
      if (phase?.produces) {
        const dest = this.resolveInside(stageCwd, phase.produces);
        if (dest) await fs.writeFile(dest, `${sections.join("\n\n")}\n`, "utf8");
      }
      const allDone = pending.branches.every((b) => b.status === "done");
      const stageRun: StageRun = {
        phaseId: pending.phaseId,
        runId: `${parent.workflowRunId}.${pending.phaseId}.parallel`,
        attempt: pending.attempt,
        status: allDone ? "done" : "error",
        dir: pending.stageDir,
        costUsd: pending.branches.reduce((sum, b) => sum + (b.costUsd ?? 0), 0),
        branches: pending.branches.map((b) => ({
          id: b.id,
          workflow: b.workflow,
          ...(b.childRunId ? { childRunId: b.childRunId } : {}),
          status: b.status ?? "failed",
          ...(b.costUsd !== undefined ? { costUsd: b.costUsd } : {}),
        })),
        startedAt: pending.startedAt,
        finishedAt: new Date().toISOString(),
      };
      delete parent.pendingBranches; // settle exactly once
      parent.status = "running";
      delete parent.parkedReason;
      await this.writeAggregate(parent);
      const project = await this.projectForRun(parent);
      const traceId = this.trace.getTraceId() ?? randomUUID();
      void this.trace.run({ traceId, runId: parent.workflowRunId }, () =>
        this.drive(parent, workflow, project, {
          cursor: pending.phaseId,
          handoffSource: pending.handoffSource,
          retries: new Map(Object.entries(parent.retries ?? {})),
          child: stageRun,
        }),
      );
    } catch (error) {
      this.log.error("branch settle failed", {
        parent: parentId,
        child: child?.workflowRunId,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Workflow ids from this run up through its parents (this run first). */
  private async ancestry(run: WorkflowRun): Promise<string[]> {
    const ids = [run.workflowId];
    let parentId = run.parentRunId;
    while (parentId && ids.length <= MAX_SUB_RUN_DEPTH + 1) {
      const parent = this.runs.get(parentId) ?? (await this.readAggregate(parentId));
      if (!parent) break;
      ids.push(parent.workflowId);
      parentId = parent.parentRunId;
    }
    return ids;
  }

  /**
   * Mirror a sub-run's state onto the parent waiting on it: parked/paused → the parent
   * parks (`child`), running → it runs again, terminal → the parent's `workflow` stage
   * settles (the child's latest artifact becomes its `produces`, the child's spend its
   * cost) and the driver re-enters that phase.
   */
  private async onChildStatus(child: WorkflowRun): Promise<void> {
    if (!child.parentRunId) return;
    try {
      const parent =
        this.runs.get(child.parentRunId) ?? (await this.readAggregate(child.parentRunId));
      if (parent?.pendingBranches) {
        this.runs.set(parent.workflowRunId, parent);
        await this.settleBranches(parent.workflowRunId, child);
        return;
      }
      const pending = parent?.pendingChild;
      if (!parent || !pending || pending.childRunId !== child.workflowRunId) return;
      this.runs.set(parent.workflowRunId, parent);
      if (child.status === "running") {
        if (parent.status === "parked" && parent.parkedReason === "child") {
          parent.status = "running";
          delete parent.parkedReason;
          await this.writeAggregate(parent);
        }
        return;
      }
      if (child.status === "parked" || child.status === "paused-limit") {
        if (parent.status !== "parked") {
          parent.status = "parked";
          parent.parkedReason = "child";
          await this.writeAggregate(parent);
        }
        return;
      }
      delete parent.pendingChild; // settle exactly once
      const workflow = await this.workflows.get(parent.workflowId);
      const phase = workflow.phases.find((p) => p.id === pending.phaseId);
      let status: StageRun["status"] =
        child.status === "done" ? "done" : child.status === "interrupted" ? "interrupted" : "error";
      if (status === "done" && phase?.produces) {
        const artifact = await this.readLatestArtifact(child.workflowRunId);
        const dest = this.resolveInside(path.join(parent.cwd, pending.stageDir), phase.produces);
        if (artifact && dest) await fs.writeFile(dest, artifact.content, "utf8");
        else status = "error";
      }
      const stageRun: StageRun = {
        phaseId: pending.phaseId,
        runId: child.workflowRunId,
        childRunId: child.workflowRunId,
        attempt: pending.attempt,
        status,
        dir: pending.stageDir,
        costUsd: runSpend(child),
        startedAt: child.startedAt,
        finishedAt: new Date().toISOString(),
      };
      parent.status = "running";
      delete parent.parkedReason;
      await this.writeAggregate(parent);
      const project = await this.projectForRun(parent);
      const traceId = this.trace.getTraceId() ?? randomUUID();
      void this.trace.run({ traceId, runId: parent.workflowRunId }, () =>
        this.drive(parent, workflow, project, {
          cursor: pending.phaseId,
          handoffSource: pending.handoffSource,
          retries: new Map(Object.entries(parent.retries ?? {})),
          child: stageRun,
        }),
      );
    } catch (error) {
      this.log.error("sub-run settle failed", {
        child: child.workflowRunId,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Write the failed stage's handoff and return its path. An agent `target` (the phase
   * being retried) can follow paths, so it gets a brief (`.failure.txt`) with the log
   * beside it (`.failure.log`); any other target, and a `then: <phase>` jump (no
   * target), gets the log text itself. So does a phase with no `consumes` in a run with
   * no request: it may not be granted the brief's paths.
   */
  private async writeFailureContext(
    run: WorkflowRun,
    workflow: Workflow,
    phase: WorkflowPhase,
    stageRun: StageRun,
    target?: WorkflowPhase,
  ): Promise<string> {
    // Named by stage folder: the attempt counter restarts on a resume.
    const base = path.join(run.cwd, `${stageRun.dir ?? phase.id}.failure`);
    const file = `${base}.txt`;
    const sysErr = this.systemErrors.get(stageRun.runId);
    const log =
      sysErr !== undefined
        ? { content: sysErr }
        : await this.core.readLog(stageRun.runId, 0).catch(() => null);
    const logText = log?.content ?? "";
    // Law 4: the stage log is data (it can echo remote content), so it is enveloped.
    const body = `Phase "${phase.id}" failed (attempt ${stageRun.attempt}).\n\n${dataEnvelope({
      label: "Failure log",
      text: logText,
      maxChars: Math.max(1, logText.length),
    })}`;
    const write = (to: string, text: string) =>
      fs.writeFile(to, text, "utf8").catch((error: unknown) => {
        this.log.warn("failure context not written", {
          file: to,
          err: error instanceof Error ? error.message : String(error),
        });
      });
    if (
      target &&
      (!target.type || readsStageContext(target)) &&
      !target.openaiModel &&
      (target.consumes || this.requestFile(run))
    ) {
      try {
        const brief = this.retryBrief(run, workflow, phase, stageRun, target, `${base}.log`);
        await write(`${base}.log`, body);
        await write(file, brief);
        return file;
      } catch (error) {
        this.log.warn("retry brief not built; handing over the log", {
          phase: phase.id,
          err: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await write(file, body);
    return file;
  }

  private retryBrief(
    run: WorkflowRun,
    workflow: Workflow,
    phase: WorkflowPhase,
    stageRun: StageRun,
    target: WorkflowPhase,
    log: string,
  ): string {
    const usual = this.recomputeHandoff(run, workflow, target.id);
    // The failed stage is the last record. Not looked up by run id: a system stage's repeats
    // after a parked resume.
    const earlier = run.stageRuns
      .slice(0, -1)
      .filter((s) => s.verdict === "gap" || s.verdict === "drift" || s.status === "error")
      .flatMap((s) => {
        const produces = workflow.phases.find((p) => p.id === s.phaseId)?.produces;
        const output = produces && this.insideRun(run, s.dir ?? s.phaseId, produces);
        return output && existsSync(output) ? [output] : [];
      });
    return buildRetryBrief({
      phaseId: phase.id,
      attempt: stageRun.attempt,
      verdict: stageRun.verdict,
      artifact: this.stageArtifact(run, phase, stageRun),
      log,
      usualInput: usual && this.resolveInside(run.cwd, usual) && existsSync(usual) ? usual : null,
      originalRequest: this.requestFile(run),
      earlier,
    });
  }

  /** The stage's own `produces` file, when it wrote one. */
  private stageArtifact(run: WorkflowRun, phase: WorkflowPhase, stageRun: StageRun): string | null {
    if (!phase.produces) return null;
    const file = this.insideRun(run, stageRun.dir ?? phase.id, phase.produces);
    return file && existsSync(file) ? file : null;
  }

  /** A stage's file, or null when its `produces` points outside the run folder. */
  private insideRun(run: WorkflowRun, stageDir: string, rel: string): string | null {
    return this.resolveInside(run.cwd, path.join(stageDir, rel));
  }

  /** The run's `context/input.md`, unless missing or blank. */
  private requestFile(run: WorkflowRun): string | null {
    const file = path.join(run.cwd, "context", "input.md");
    return existsSync(file) && readFileSync(file, "utf8").trim() ? file : null;
  }

  /**
   * The text of `handoff` when it is a brief naming the failed stage's own output;
   * null when the retry's resume context should carry the log tail instead.
   */
  private async briefText(
    run: WorkflowRun,
    phase: WorkflowPhase,
    stageRun: StageRun,
    handoff: string,
  ): Promise<string | null> {
    const artifact = this.stageArtifact(run, phase, stageRun);
    if (!artifact || !existsSync(handoff.replace(/txt$/, "log"))) return null;
    return fs.readFile(handoff, "utf8").catch(() => null);
  }

  /** A pending handoff for the resume context: a brief whole, a plain log only its tail. */
  private async pendingFailureText(handoff: string): Promise<string | undefined> {
    const text = await fs.readFile(handoff, "utf8").catch(() => undefined);
    return existsSync(handoff.replace(/txt$/, "log")) ? text : text?.slice(-2000);
  }

  /** Resolve a relative path strictly inside `base`, rejecting `..` escapes. */
  private resolveInside(base: string, rel: string): string | null {
    const resolved = path.resolve(base, rel);
    const baseResolved = path.resolve(base);
    if (resolved !== baseResolved && !resolved.startsWith(baseResolved + path.sep)) {
      return null;
    }
    return resolved;
  }

  /**
   * #19: write `active-work.md` into the stage folder — the project's other dispatched,
   * unfinished tasks with their worktree's branch and files — and return those sharing a
   * file with this run. A snapshot, best effort: any failure means no file.
   */
  private async writeActiveWork(
    run: WorkflowRun,
    project: Project | null,
    stageCwd: string,
  ): Promise<{ title: string; files: string[] }[]> {
    try {
      const file = path.join(stageCwd, ACTIVE_WORK_FILE);
      // A re-entered stage folder must not keep the previous attempt's snapshot.
      await fs.rm(file, { force: true });
      if (!this.tasks || !project) return [];
      const own = run.workspace?.path;
      // A sub-run has no task of its own: the task that started it is this run too.
      const selfRuns = new Set([run.workflowRunId]);
      for (let id = run.parentRunId; id && !selfRuns.has(id); ) {
        selfRuns.add(id);
        id = (this.runs.get(id) ?? (await this.readAggregate(id)))?.parentRunId;
      }
      const live = (await this.tasks.listActive(project.id)).filter(
        (t) =>
          t.projectId === project.id &&
          t.status === "dispatched" &&
          !t.outcome &&
          t.id !== run.taskId &&
          !(t.runRef && selfRuns.has(t.runRef)),
      );
      const others: ActiveWork[] = [];
      await Promise.all(
        live.map(async (t) => {
          // No outcome is not proof of life: an interrupted run writes none. A workflow run
          // is read from its aggregate, an agent or loop run through the scheduler's probe.
          const record = t.runRef
            ? (this.runs.get(t.runRef) ?? (await this.readAggregate(t.runRef)))
            : null;
          // A task with no target is an agent task, as the scheduler reads it.
          const status =
            record?.status ??
            (t.runRef && t.target?.kind !== "workflow"
              ? this.runStatusProbe?.(t.target?.kind === "loop" ? "loop" : "agent", t.runRef)
              : null);
          if (status && DEAD_RUN_STATUSES.has(status)) return;
          const worktree = t.runRef ? path.join(resolveWorktreeRoot(), t.runRef) : null;
          // Never list whoever works in this very worktree.
          if (worktree && worktree === own) return;
          const changes =
            worktree && existsSync(worktree)
              ? await this.workspace.liveChanges({
                  worktreePath: worktree,
                  baseRef: run.workspace?.baseRef,
                })
              : null;
          others.push({
            title: oneLine(t.roadmapItemLabel || t.title || t.id),
            ...(t.runRef ? { runRef: t.runRef } : {}),
            ...(changes ? { branch: changes.branch } : {}),
            files: changes?.files ?? [],
          });
        }),
      );
      if (!others.length) return [];
      const mine = own
        ? ((
            await this.workspace.liveChanges({
              worktreePath: own,
              baseRef: run.workspace?.baseRef,
            })
          )?.files ?? [])
        : [];
      others.sort((a, b) => a.title.localeCompare(b.title));
      await fs.writeFile(file, buildActiveWork(mine, others) ?? "", "utf8");
      return overlaps(mine, others);
    } catch (error) {
      this.log.warn("active work overview not written", {
        workflowRunId: run.workflowRunId,
        err: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async buildStageCommand(
    phase: WorkflowPhase,
    cwd: string,
    project: Project | null,
    escalation: PhaseEscalation | null = null,
    /**
     * The run's worktree path (Phase 3.1) when the git project got one — every
     * stage spawns there so review sees koder's *committed* changes. Falls back to the project checkout (non-git / projectless: Phase 2).
     */
    worktreePath?: string,
    /** Persisted classifier terms (Phase 4) — drive memory-grounding MOC selection. */
    matchedTerms?: string[],
    /** Phase 9.3: resume-context prefix for a continuation phase (limit/parked/loop). */
    resumeContext?: string,
    /** Curated `--agents` delegation roster (this workflow's stage agents) — keeps the
     *  whole agent library off argv (spawn E2BIG). */
    delegates?: readonly string[],
    /** F4a: the workflow's owning department — forwarded into grounding so the
     *  stage sees the owner's knowledge shelf. */
    department?: DepartmentId,
    /**
     * Task 5: the workflow run's own stable identity (`WorkflowRun.workflowRunId`,
     * known up-front — unlike the stage's own core-internal run id, which isn't
     * assigned until spawn). Threaded to
     * {@link ClaudeRunCommandService.buildClaudeCommand} as `runId` so it can ride
     * the `X-Zibby-Run-Id` header to ZIBBY's own in-process MCP servers.
     */
    workflowRunId?: string,
    /** ZIBBY's per-run commands plugin dir (from the materializer), if any. */
    commandsPluginDir?: string | null,
    /** The web base URL — set only for a workflow that `requires` web ({@link stageWebUrl}). */
    webUrl?: string,
    /** Final phase only: absolute path the agent writes `run-summary.md` to. */
    summaryAbs?: string,
    /** The run names a project, resolved or not: its grounding is never personal. */
    namesProject = !!project,
  ): Promise<{
    command: string;
    args: string[];
    spawnCwd?: string;
    env?: Record<string, string>;
    /** Set only for an opencode stage (absent = claude / tool / demo). */
    engine?: ResolvedAiEngine;
    /** opencode stage only: the model tier its model was resolved from. */
    tier?: string;
    /** opencode stage only: the effective thinking level (escalation > phase > agent). */
    thinking?: string;
    opencodeConfig?: string;
  }> {
    const spawnCwd = worktreePath ?? project?.path;
    // P1-01: a tool phase is a deterministic transform of the handoff — it runs IN
    // THE STAGE SANDBOX (its `consumes` symlink and `produces` file live there), never
    // in the project checkout. Its `commands` run joined with `&&` under one shell.
    if (phase.type === "tool") {
      return {
        command: "/bin/sh",
        args: ["-c", (phase.commands ?? []).join(" && ")],
        spawnCwd: cwd,
      };
    }
    if (process.env.AGENT_RUNNER_MODE === "claude") {
      // The phase's agent drives the stage: its instructions become the session
      // system prompt; the task tells it to consume the handoff and produce the
      // next one. The demo path covers the workflow machinery without tokens.
      if (!phase.agent) throw new Error(`Agent phase "${phase.id}" carries no agent`);
      const agent = await this.agents.get(phase.agent);
      // Handoff paths are passed ABSOLUTE: with a project resolved the session
      // spawns inside the checkout (only its CLAUDE.md loads, via `contextDir`),
      // so anything sandbox-relative would silently resolve against the repo.
      const consumesAbs = phase.consumes ? path.join(cwd, phase.consumes) : null;
      const producesAbs = phase.produces ? path.join(cwd, phase.produces) : null;
      // The phase's `skills`, injected in order: an unknown id fails the stage rather
      // than running without it. An external skill's body points at its installed
      // folder, which the session is then granted to read.
      const skills = await resolveSkills(this.skills, phase.skills).catch((error: unknown) => {
        if (error instanceof SkillNotFoundError) throw new Error(`Skill "${error.id}" not found`);
        throw error;
      });
      const skillDirs = skills.flatMap((s) => (s.dir ? [s.dir] : []));
      if (phase.openaiModel) {
        // No memory grounding on this path: it POSTs to a third party, and vault
        // content must never leave the machine.
        return this.buildOpenAiStage(
          phase,
          cwd,
          agent,
          skills,
          escalation,
          consumesAbs,
          producesAbs,
        );
      }
      // Review packs: the vault's rule packs matching this run's project/company,
      // copied into the stage sandbox (always readable — it is the spawn cwd or granted
      // below). After the openaiModel return: vault content never goes to a third party.
      const vaultDir = this.vault.root;
      const packs =
        phase.reviewPacks && project && vaultDir
          ? await stageReviewPacks({
              vaultDir,
              stageDir: cwd,
              projectId: project.id,
              ...(project.companyId ? { companyId: project.companyId } : {}),
            })
          : null;
      // This run's input (written by `start()`; a sub-run's is its parent's handoff),
      // named to every phase unless blank.
      const inputFile = path.join(path.dirname(cwd), "context", "input.md");
      const inputText = await fs.readFile(inputFile, "utf8").catch(() => "");
      const inputAbs = inputText.trim() ? inputFile : undefined;
      const taskOpts = {
        phaseId: phase.id,
        consumesAbs,
        producesAbs,
        ...(inputAbs ? { inputAbs } : {}),
        qualify: phase.qualify,
        runDirAbs: path.dirname(cwd),
        ...(webUrl ? { webUrl } : {}),
        ...(summaryAbs
          ? { summaryAbs, summaryInstruction: await runSummaryInstruction(this.skills, summaryAbs) }
          : {}),
        ...(phase.prompt ? { prompt: phase.prompt } : {}),
        ...(skills.length ? { skills } : {}),
      };
      // #19: written by `runStageUnlocked` when other work runs on the project.
      const activeFile = path.join(cwd, ACTIVE_WORK_FILE);
      const activeText = existsSync(activeFile)
        ? await fs.readFile(activeFile, "utf8").catch(() => null)
        : null;
      const activeWork =
        activeText === null
          ? null
          : { abs: activeFile, overlap: activeText.split("\n").includes(OVERLAP_HEADING) };
      const task = buildStageTask({
        ...taskOpts,
        ...(packs ? { reviewPacksDirAbs: packs.dirAbs } : {}),
        ...(activeWork ? { activeWork } : {}),
      });
      // Memory grounding (Phase 4): per-stage so each phase's agent gets the North
      // Star + relevant MOCs + the project note. Fail-open ("" on any error). Fed the
      // task WITHOUT the packs rider and the active-work line, whose words ("INDEX", "rules",
      // "projekt", "větve") would term-match MOCs.
      const grounding = await this.grounding.compose({
        task: packs || activeWork ? buildStageTask(taskOpts) : task,
        projectId: project?.id,
        matchedTerms,
        department,
        domain: runDomainOf(department, namesProject),
      });
      // P1-T2: `cwd` is THIS stage's own sandbox folder, a subdirectory of the run
      // root (`path.dirname(cwd)`). The handoff into `consumes` is now a relative
      // SYMLINK whose target can live in a PREVIOUS phase's sibling sandbox — reading
      // through it needs the whole run root granted, not just this stage's own
      // folder. The same holds for the run's `context/input.md` the task names. With
      // neither there's nothing cross-folder to read; the
      // narrower existing grant (just this stage's own sandbox, so the session can
      // still write `produces` back into it) applies when the session spawns
      // elsewhere (worktree/project).
      const baseGrant = phase.consumes || inputAbs ? [path.dirname(cwd)] : spawnCwd ? [cwd] : [];
      const allGrants = [...baseGrant, ...skillDirs];
      const grantDirs = allGrants.length > 0 ? allGrants : undefined;
      const opts: ClaudeRunOptions = {
        instructions: agent.instructions,
        task,
        // A phase that `produces` a file must be able to write it: a read-only agent
        // (architect: Read/Grep/Glob) gets Write. On claude the list only pre-approves;
        // on opencode it is a hard deny. The gate still judges every write's path.
        tools: withProducesWrite(agent.tools, phase.produces),
        // Escalation rung (a retry's harder model/thinking) > phase > agent.
        model: escalation?.model ?? phase.model ?? agent.model,
        thinking: escalation?.thinking ?? phase.thinking ?? agent.thinking,
        grounding,
        // Phase 9.3: a continuation phase gets the resume-context in its system prompt.
        ...(resumeContext ? { resumeContext } : {}),
        // The sandbox holds the handoff files; with cwd in the worktree/project the
        // session still needs access to it (reverse grant) — widened to the run root
        // when a symlinked `consumes` may point at a sibling stage folder, or the
        // task names the run's `context/input.md`.
        ...(grantDirs ? { grantDirs } : {}),
        // Curated delegation roster + system prompt spilled to the sandbox: both keep
        // the run's argv under the OS limit (spawn E2BIG) as the agent library grows.
        ...(delegates ? { delegates } : {}),
        ...(workflowRunId ? { runId: workflowRunId } : {}),
        systemPromptDir: cwd,
        pluginDirs: [
          ...(agent.plugins ?? []),
          ...(project?.plugins ?? []),
          ...(commandsPluginDir ? [commandsPluginDir] : []),
        ],
        ...(spawnCwd ? { contextDir: spawnCwd } : {}),
        // Spawn in stream-json mode so the stage log captures the agent's whole
        // run (thinking + tool calls), flattened by the core's formatLine — not
        // just claude's final message. Mirrors the agent runner.
        streamTranscript: true,
      };
      // the phase's engine / exact model over the agent's; the tier picks the
      // opencode model or rides `--model` on claude.
      const target = stageEngineTarget(phase, agent, escalation);
      // on opencode the thinking level picks the model's matching variant.
      const engine = await applyThinkingVariant(
        await this.claude.resolveRunEngine(target),
        opts.thinking,
      );
      if (engine.engine === "opencode") {
        // refused when opencode or the model is unavailable — never run on claude.
        await assertOpencodeReady(engine.model);
        const oc = await this.claude.buildOpencodeCommand(opts, engine.model ?? "");
        return {
          ...oc,
          engine,
          ...(target.model ? { tier: target.model } : {}),
          ...(opts.thinking ? { thinking: opts.thinking } : {}),
          ...(spawnCwd ? { spawnCwd } : {}),
        };
      }
      const built = await this.claude.buildClaudeCommand(opts);
      return spawnCwd ? { ...built, spawnCwd } : built;
    }
    const script =
      process.env.WORKFLOW_DEMO_STAGE_SCRIPT ??
      process.env.PIPELINE_DEMO_STAGE_SCRIPT ??
      path.resolve(__dirname, "demo-stage.mjs");
    return {
      command: process.execPath,
      args: [script, cwd, phase.id, phase.produces ?? "", phase.consumes ?? ""],
    };
  }

  /**
   * An agent phase on an OpenAI text model: no tools, so every input (`consumes` +
   * `include`) is inlined into one request file that `openai-stage.mjs` posts; the
   * reply becomes `produces`. `include` paths must stay inside the run root.
   */
  private async buildOpenAiStage(
    phase: WorkflowPhase,
    cwd: string,
    agent: { instructions: string; thinking?: string },
    skills: readonly { name: string; body: string }[],
    escalation: PhaseEscalation | null,
    consumesAbs: string | null,
    producesAbs: string | null,
  ): Promise<{ command: string; args: string[] }> {
    const price = OPENAI_TEXT_MODELS.find((m) => m.id === phase.openaiModel);
    if (!price) throw new Error(`Unknown OpenAI model "${phase.openaiModel}"`);
    if (!producesAbs) throw new Error(`OpenAI phase "${phase.id}" has no produces file`);
    const runRoot = await fs.realpath(path.dirname(cwd));
    const readCapped = async (file: string, rel: string): Promise<string> => {
      const buf = await fs.readFile(file);
      if (buf.length > OPENAI_FILE_CAP) throw new Error(`File "${rel}" is over 200 KB`);
      return buf.toString("utf8");
    };
    const files: string[] = [];
    if (consumesAbs && phase.consumes) {
      const body = await readCapped(consumesAbs, phase.consumes).catch(
        (e: NodeJS.ErrnoException) => {
          if (e.code === "ENOENT") return null;
          throw e;
        },
      );
      files.push(
        `## Soubor: ${phase.consumes}\n${body === null ? "(soubor chybí)" : dataEnvelope({ label: phase.consumes, text: body, maxChars: OPENAI_FILE_CAP })}`,
      );
    }
    for (const rel of phase.include ?? []) {
      const abs = await fs.realpath(path.join(runRoot, rel)).catch(() => {
        throw new Error(`Include file "${rel}" not found`);
      });
      if (!abs.startsWith(runRoot + path.sep)) {
        throw new Error(`Include "${rel}" escapes the run folder`);
      }
      files.push(`## Soubor: ${rel}\n\`\`\`\n${await readCapped(abs, rel)}\n\`\`\``);
    }
    const input = [
      `Proveď fázi workflow "${phase.id}". Nemáš přístup k souborům ani nástrojům — všechny vstupy jsou níže a celá tvoje odpověď se uloží jako soubor "${phase.produces}". Odpověz jen obsahem toho souboru, bez úvodu a bez obalu do bloku kódu.`,
      phase.qualify ? QUALIFY_VERDICT_RIDER : "",
      phase.prompt ? `## Zadání kroku\n${phase.prompt}` : "",
      skillsPromptSection(skills),
      ...files,
    ]
      .filter(Boolean)
      .join("\n\n");
    const requestPath = path.join(cwd, "openai-request.json");
    await fs.writeFile(
      requestPath,
      JSON.stringify({
        model: phase.openaiModel,
        effort: escalation?.thinking ?? phase.thinking ?? agent.thinking ?? "medium",
        instructions: agent.instructions,
        input,
        price: { inputUsd: price.inputUsd, cachedUsd: price.cachedUsd, outputUsd: price.outputUsd },
      }),
    );
    return { command: process.execPath, args: [OPENAI_STAGE_SCRIPT, requestPath, producesAbs] };
  }

  /** The run's folder inside the runs dir, or null if the id would escape it. */
  private resolveRunDir(workflowRunId: string): string | null {
    const dir = path.resolve(this.dir, workflowRunId);
    if (path.dirname(dir) !== this.dir) return null;
    return dir;
  }

  /** Read a run's aggregate `run.json` from disk (for a run dropped from memory). */
  private async readAggregate(workflowRunId: string): Promise<WorkflowRun | null> {
    const root = this.resolveRunDir(workflowRunId);
    if (!root) return null;
    const raw = await fs.readFile(path.join(root, AGGREGATE_FILE), "utf8").catch(() => null);
    if (raw === null) return null;
    try {
      const parsed = WorkflowRunSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /**
   * Subscribe to aggregate transitions of every workflow run. Backs the unified
   * `/api/events` SSE channel; returns an unsubscribe for the controller to call
   * when the stream closes.
   */
  onRunStatus(listener: (run: WorkflowRun) => void): () => void {
    this.events.on("status", listener);
    return () => this.events.off("status", listener);
  }

  /**
   * Engine-written `output/summary.md` + `run.runOutcome` for a run that reached a
   * terminal state or parked on exhausted retries. Called from {@link writeAggregate} (the one choke point every
   * terminal transition passes through) BEFORE the aggregate is persisted, so the
   * outcome lands in `run.json`. Never throws and never touches `status`.
   * ponytail: the prose comes only from the chain's last phase, if it ran — a tool/OpenAI last phase yields the fallback body.
   */
  private async writeRunSummary(run: WorkflowRun): Promise<void> {
    try {
      const workflow = await this.workflows.get(run.workflowId).catch(() => null);
      const outputs = run.outputsOverride ?? workflow?.outputs ?? [];
      const lastPhase = workflow?.phases.at(-1);
      // Prose only from the last phase's folder, and only if that phase actually ran.
      const proseDir =
        lastPhase && run.stageRuns.some((s) => s.phaseId === lastPhase.id)
          ? this.latestStageDir(run, lastPhase.id)
          : null;
      // Fallback handoff: the `produces` of the last EXECUTED stage (early failures too).
      const lastExec = [...run.stageRuns].reverse().find((s) => !s.runId.endsWith(".escalated"));
      const readIn = async (dir: string | null, name: string | undefined) => {
        if (!dir || !name) return null;
        const file = this.resolveInside(path.join(run.cwd, dir), name);
        if (!file) return null;
        const st = await fs.lstat(file).catch(() => null);
        if (!st?.isFile() || st.size > 1024 * 1024) return null; // symlinks are refused
        const real = await fs.realpath(file).catch(() => null);
        const root = await fs.realpath(run.cwd).catch(() => null);
        if (!real || !root || !real.startsWith(root + path.sep)) return null;
        return fs.readFile(real, "utf8").catch(() => null);
      };
      const commitsAhead =
        run.workspace?.path && existsSync(run.workspace.path)
          ? await (async () =>
              this.workspace.commitsAhead({
                worktreePath: run.workspace!.path,
                baseRef: run.workspace!.baseRef,
              }))().catch(() => null)
          : null;
      const project = await this.projectForRun(run).catch(() => null);
      const facts = {
        workflow: run.workflowId,
        status: run.status,
        project: project?.name ?? (run.projectPath ? path.basename(run.projectPath) : null),
        durationMs: Date.now() - new Date(run.startedAt).getTime(),
        costUsd:
          run.budget?.spentUsd ??
          run.stageRuns.reduce((n, s) => n + (s.costUsd ?? 0) + (s.externalCostUsd ?? 0), 0),
        commitsAhead,
        worktreeDirty:
          run.workspace?.path && existsSync(run.workspace.path)
            ? await this.worktreeDirty(run)
            : null,
        expectsPr: outputs.some((o) => o.type === "pr"),
        prUrl: run.prOutput?.url ?? null,
        needsDecision: run.status === "parked" && run.parkedReason === "retries",
        failedReason: run.failedReason ?? null,
        stages: run.stageRuns.map((s) => ({
          phase: s.phaseId,
          status: s.status,
          verdict: s.verdict,
        })),
        lastHandoff: await readIn(
          lastExec ? this.latestStageDir(run, lastExec.phaseId) : null,
          workflow?.phases.find((p) => p.id === lastExec?.phaseId)?.produces,
        ),
      };
      run.runOutcome = deriveRunOutcome(facts);
      const todos = await this.collectOperatorTodos(run).catch(() => null);
      if (todos) run.operatorTodos = todos;
      else delete run.operatorTodos;
      const md = buildRunSummary(
        { ...facts, operatorTodos: todos?.items ?? [] },
        await readIn(proseDir, SUMMARY_PROSE_FILE),
      );
      const outDir = path.join(run.cwd, "output");
      await fs.mkdir(outDir, { recursive: true });
      const target = path.join(outDir, "summary.md");
      // A phase's `produces: summary.md` may have symlinked it here — replace the link, never follow it.
      await fs.rm(target, { force: true });
      await writeFileAtomic(target, md);
    } catch (error) {
      this.log.warn("run summary failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async writeAggregate(run: WorkflowRun): Promise<void> {
    // Written once per terminal landing (stable duration/commit facts even after the
    // worktree is cleaned up); a resume clears the outcome so the next landing rewrites it.
    if (
      run.status === "done" ||
      run.status === "failed" ||
      run.status === "interrupted" ||
      (run.status === "parked" && run.parkedReason === "retries")
    ) {
      if (!run.runOutcome) await this.writeRunSummary(run);
    } else {
      delete run.runOutcome;
    }
    // A pause request only means something while a stage boundary lies ahead: once
    // the run parks for another reason or ends, drop it so a later resume (e.g. from
    // retries) never pauses instantly. One choke point covers every park/terminal site.
    const boundaryAhead =
      run.status === "running" ||
      (run.status === "parked" &&
        (run.parkedReason === "approval" || run.parkedReason === "child"));
    if (run.pauseRequested && !boundaryAhead) run.pauseRequested = false;
    await writeFileAtomic(path.join(run.cwd, AGGREGATE_FILE), JSON.stringify(run)).catch(() => {
      // Best-effort: a failed write degrades restart fidelity, not the run.
    });
    // Persisting is the transition point — notify the status channel after it so a
    // subscriber that refetches sees the same state we just wrote to disk.
    this.events.emit("status", run);
  }

  /**
   * True when `stageRunId`'s stage record survived {@link RunnerCore.init} as a
   * LIVE orphan (Phase 6: a detached child that outlived a hard crash — its pgid
   * is still alive, so `init()` reattaches an exit monitor instead of reconciling
   * it to `interrupted`). `core.get` throws `RunNotFoundError` for anything not in
   * the rebuilt registry (dead orphan, no stage record at all), which reads here
   * as "not surviving".
   */
  private stageStillRunning(stageRunId: string): boolean {
    try {
      const status = this.core.get(stageRunId).status;
      return status === "running" || status === "awaiting-approval";
    } catch {
      return false;
    }
  }

  /**
   * Rebuild aggregates from `<runRoot>/run.json` sidecars. A mid-flight run
   * normally fails (its child died with the previous backend) — UNLESS its
   * current stage survived as a live orphan (see {@link stageStillRunning}), in
   * which case the aggregate is left `running` and the reattached exit monitor
   * drives it to its normal terminal transition.
   */
  private async reconstruct(): Promise<void> {
    const adopt: WorkflowRun[] = [];
    const entries = await fs.readdir(this.dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = path.join(this.dir, entry.name, AGGREGATE_FILE);
      const raw = await fs.readFile(file, "utf8").catch(() => null);
      if (raw === null) continue;
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        continue;
      }
      const parsed = WorkflowRunSchema.safeParse(data);
      if (!parsed.success) continue;
      let run = parsed.data;
      if (!isPrimaryInstance()) {
        // Secondary instance: the primary may be executing this run right now —
        // mirror it read-only, never fail or re-sync it (shared/instance-role).
        this.runs.set(run.workflowRunId, run);
        continue;
      }
      // A run left "running" lost its mid-flight child with the previous backend —
      // UNLESS that child survived as a live orphan (Phase 6): its stage record is
      // still `running` after `core.init()` reattached a pgid monitor, so honor
      // that instead of failing a run that is actually still executing.
      const survivingOrphan =
        run.status === "running" &&
        run.currentStageRunId !== undefined &&
        this.stageStillRunning(run.currentStageRunId);
      // An APPROVAL-parked run is the same situation (its blocking child died
      // with the API) → honest reconciliation is `failed`. A RETRIES-parked run
      // has no child at all — it is durable and stays parked, resumable. A
      // `paused-limit` aggregate (Phase 9) is likewise durable: a mid-stage pause's
      // stage record (with its stashed spec) is rebuilt by core.init above, and a
      // boundary pause has no child at all — both survive by status alone, so they
      // fall through and stay resumable by the auto-resume tick.
      // `output` parking (a PR-gate wait after the chain already finished) has no live
      // child either — it is durable like `retries` and survives the restart parked.
      // `gate`/`budget` (P1-02/03) park at a phase boundary with no child — durable too.
      // `paused` (operator pause) parks at a boundary with no child — durable too.
      const durableParks: (string | undefined)[] = [
        "retries",
        "output",
        "gate",
        "budget",
        "child",
        "paused",
      ];
      const approvalParked = run.status === "parked" && !durableParks.includes(run.parkedReason);
      // Durable runs: a stage child that survived the restart (running, held on an
      // approval, or already settled `done` from its file) is ADOPTED — the aggregate
      // gets a driver again instead of failing. A dead stage (interrupted / unknown)
      // still reconciles to `failed` below.
      const adoptable =
        run.currentStageRunId !== undefined &&
        (run.status === "running" ||
          (run.status === "parked" && run.parkedReason === "approval")) &&
        this.stageAdoptable(run.currentStageRunId);
      if (adoptable) adopt.push(run);
      // A parent waiting on a sub-run has no child process of its own — it is settled
      // from the child's state right after this sweep.
      const waitsOnChild = run.pendingChild !== undefined || run.pendingBranches !== undefined;
      if (
        !adoptable &&
        ((run.status === "running" && !survivingOrphan && !waitsOnChild) || approvalParked)
      ) {
        const dead = this.deadStageRecord(run);
        run = {
          ...run,
          stageRuns: dead ? [...run.stageRuns, dead] : run.stageRuns,
          status: "failed",
          currentStage: null,
          currentStageRunId: undefined,
          currentStageStartedAt: undefined,
          parkedReason: undefined,
          parked: undefined,
        };
        await this.writeAggregate(run);
      }
      this.runs.set(run.workflowRunId, run);
    }
    // Second pass, once every aggregate is loaded: re-sync each waiting parent with
    // its sub-run (which the sweep above may just have failed). A vanished child
    // fails the parent's stage like a failed one.
    if (!isPrimaryInstance()) return;
    for (const run of [...this.runs.values()]) {
      const branches = run.pendingBranches?.branches;
      if (branches) {
        // Replay every branch child; one that never got an id (crash mid-start) or has
        // vanished failed. A final evaluation joins when all were already terminal.
        for (const b of branches) {
          if (!b.childRunId) b.status ??= "failed";
        }
        for (const b of branches) {
          if (!b.childRunId) continue;
          await this.onChildStatus(
            this.runs.get(b.childRunId) ?? {
              ...run,
              workflowRunId: b.childRunId,
              parentRunId: run.workflowRunId,
              status: "failed",
              stageRuns: [],
            },
          );
        }
        await this.settleBranches(run.workflowRunId);
        continue;
      }
      const pending = run.pendingChild;
      if (!pending) continue;
      const child = this.runs.get(pending.childRunId);
      await this.onChildStatus(
        child ?? {
          ...run,
          workflowRunId: pending.childRunId,
          parentRunId: run.workflowRunId,
          status: "failed",
          stageRuns: [],
        },
      );
    }
    for (const run of adopt) await this.startAdoptedDriver(run);
  }

  /**
   * The stage that was in flight when the API died, as an `interrupted` entry for
   * `stageRuns`: a stage only lands there when it settles, so `continueFailed` would
   * otherwise re-enter the phase before it (a loop's qualify phase, not its target).
   * Null with no spawned stage, or when a graceful shutdown already recorded it.
   */
  private deadStageRecord(run: WorkflowRun): StageRun | null {
    const runId = run.currentStageRunId;
    if (!run.currentStage || !runId || run.stageRuns.some((s) => s.runId === runId)) return null;
    let phaseId = run.currentStage;
    let attempt = 1;
    try {
      ({ phaseId, attempt } = this.core.get(runId));
    } catch {
      // The stage record is gone: the aggregate's own phase is the best there is.
    }
    const dir = this.stageDirName(run.stageRuns.length + 1, phaseId);
    return { phaseId, runId, attempt, dir, status: "interrupted" };
  }

  /** True when a stage record survived boot in a state the aggregate can adopt. */
  private stageAdoptable(stageRunId: string): boolean {
    if (this.stageStillRunning(stageRunId)) return true;
    try {
      return this.core.get(stageRunId).status === "done";
    } catch {
      return false;
    }
  }

  /**
   * Re-create the driver of an aggregate whose current stage child survived the
   * restart (see {@link adoptLiveStage}); mirrors {@link resumeInPlace}'s re-entry.
   */
  private async startAdoptedDriver(run: WorkflowRun): Promise<void> {
    const stageRunId = run.currentStageRunId;
    if (!stageRunId) return;
    try {
      const rec = this.core.get(stageRunId);
      const workflow = await this.workflows.get(run.workflowId);
      const cursor = rec.phaseId;
      const phase = workflow.phases.find((p) => p.id === cursor);
      if (
        !phase ||
        phase.type === "workflow" ||
        phase.type === "parallel" ||
        phase.type === "system"
      ) {
        throw new Error(`phase "${cursor}" cannot adopt a stage child`);
      }
      const retries = new Map(Object.entries(run.retries ?? {}));
      retries.set(cursor, rec.attempt - 1);
      const handoffSource = this.recomputeHandoff(run, workflow, cursor);
      const project = await this.projectForRun(run);
      const traceId = this.trace.getTraceId() ?? randomUUID();
      void this.trace
        .run({ traceId, runId: run.workflowRunId }, () =>
          this.drive(run, workflow, project, {
            cursor,
            handoffSource,
            retries,
            live: { stageRunId },
          }),
        )
        .catch((err) => this.failAdoption(run, err));
    } catch (err) {
      await this.failAdoption(run, err);
    }
  }

  private async failAdoption(run: WorkflowRun, err: unknown): Promise<void> {
    this.log.error("could not adopt the surviving stage; failing run", {
      workflowRunId: run.workflowRunId,
      err: err instanceof Error ? err.message : String(err),
    });
    run.status = "failed";
    run.currentStage = null;
    delete run.parkedReason;
    delete run.parked;
    await this.writeAggregate(run);
  }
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
