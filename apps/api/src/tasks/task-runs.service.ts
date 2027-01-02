import { execFile } from "node:child_process";
import * as path from "node:path";
import { promisify } from "node:util";
import { Injectable, Optional } from "@nestjs/common";
import {
  type AgentRun,
  type Approval,
  type ArchiveCounts,
  type ArchivePage,
  type ArchiveSort,
  type BlockedSubRun,
  type HandoverTaskRunInput,
  type LoopRun,
  type Processor,
  type ResumeTaskRunInput,
  type RunFiles,
  type RunKind,
  type RunLogChunk,
  type ScheduledTask,
  type SendRunMessageInput,
  type TaskRun,
  type TaskRunChanges,
  type TaskRunReviewPass,
  type TaskRunSourcePr,
  type TaskTarget,
  type Workflow,
  type WorkflowRun,
} from "@zibby/contracts";
import { AgentRunnerService } from "../agents/agent-runner.service";
import { isGoalSyntheticRun } from "../goals/goal-synthetic-agents";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { LoopRunnerService } from "../loops/loop-runner.service";
import { LoopRunNotStoppableError } from "../loops/loops.errors";
import { LoopsStorageService } from "../loops/loops.storage.service";
import {
  WorkflowRunNotMessageableError,
  WorkflowRunNotPausableError,
  WorkflowRunNotStoppableError,
  WorkflowRunnerService,
} from "../workflows/workflow-runner.service";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import { WorkspaceService } from "../workspace/workspace.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { archiveDepartmentId, isArchived, matchesArchiveSearch, runTitle } from "./archive";
import {
  ScheduledTaskNotFoundError,
  ScheduledTasksStorageService,
} from "./scheduled-tasks.storage.service";
import { TaskSchedulerService, operatorTaskSource } from "./task-scheduler.service";
import { taskTargetId } from "./task-target";
import { sumStageCosts } from "./task-scheduler.helpers";

export { sumStageCosts };

/** The unified run could not be resolved across any runner store (memory or disk). */
export class TaskRunNotFoundError extends Error {
  constructor(runId: string) {
    super(`Task run "${runId}" not found`);
    this.name = "TaskRunNotFoundError";
  }
}

/**
 * The run isn't currently running (already terminal, parked, or paused-limit), or
 * its kind has no stop at all (a scheduled task owns no single live process).
 */
export class TaskRunNotStoppableError extends Error {
  constructor(runId: string) {
    super(`Task run "${runId}" cannot be stopped (not currently running)`);
    this.name = "TaskRunNotStoppableError";
  }
}

/**
 * The run's kind/state has no resume: a parked workflow/loop run can be resumed, and
 * (Phase 49) an errored/interrupted agent run can be re-run — anything else (a running
 * run, a non-parked workflow/loop, an agent run that didn't end in error/interrupted)
 * throws this, which the controller maps to a 409.
 */
export class TaskRunNotResumableError extends Error {
  constructor(runId: string) {
    super(
      `Task run "${runId}" cannot be resumed (parked workflow/loop runs, or errored/interrupted agent runs)`,
    );
    this.name = "TaskRunNotResumableError";
  }
}

/**
 * Only a running workflow run has a stage boundary to pause at (agent/loop runs have
 * none; STOP + continue session is their equivalent) → 409.
 */
export class TaskRunNotPausableError extends Error {
  constructor(runId: string) {
    super(`Task run "${runId}" cannot be paused (only running workflow runs pause)`);
    this.name = "TaskRunNotPausableError";
  }
}

/**
 * Messages are delivered between workflow stages; agent/loop/scheduled runs have no
 * such boundary, and a finished run starts nothing that could receive one → 409.
 */
export class TaskRunNotMessageableError extends Error {
  constructor(runId: string, why = "only open workflow runs take messages") {
    super(`Task run "${runId}" cannot take a message (${why})`);
    this.name = "TaskRunNotMessageableError";
  }
}

/** A live run (or a task still waiting to dispatch) cannot be handed over — stop/cancel it first. */
export class TaskRunNotHandoverableError extends Error {
  constructor(runId: string) {
    super(`Task run "${runId}" cannot be handed over (live, not yet dispatched, or not stoppable)`);
    this.name = "TaskRunNotHandoverableError";
  }
}

/** A task's text cap (`CreateTaskInputSchema.text`). */
const TASK_TEXT_MAX = 8000;
/** Statuses with a live process or a dispatch still ahead — handing those over would double the work. */
const NOT_HANDOVERABLE = new Set(["running", "pending", "queued", "scheduled"]);
/** States a run leaves on its own (limit tick, approval, resume) — stopped before a handover. */
const STOP_BEFORE_HANDOVER = new Set(["paused-limit", "awaiting-approval", "parked", "paused"]);

/** Definition id → human name, per processor kind. */
interface NameMaps {
  agent: ReadonlyMap<string, string>;
  workflow: ReadonlyMap<string, string>;
  loop: ReadonlyMap<string, string>;
}

/** Registered project id / absolute path → human name, for resolving a run's display project. */
interface ProjectNameMaps {
  byId: ReadonlyMap<string, string>;
  byPath: ReadonlyMap<string, string>;
}

/** Artifact types `open` hands to a viewer/editor — never an executable (`.command`, `.app`, …). */
const OPENABLE_ARTIFACT = /\.(md|markdown|txt|json|ya?ml|csv|log|pdf|png|jpe?g|svg)$/i;

export type FolderOpener = (folder: string) => Promise<void>;
const openInFinder: FolderOpener = async (folder) => {
  await promisify(execFile)("open", [folder]);
};

/**
 * The unified task-run surface. Owns the merge that used to live in the web
 * (`mergeRunFeed` + the per-kind `*ToView` converters): it reads all three runner
 * histories plus the still-waiting scheduled tasks, folds a loop's maker/verifier
 * child runs out of the feed (shipped Phase-26 behaviour — one card per task), and
 * resolves the human processor name from the definition stores.
 *
 * Every lifecycle sub-resource takes a bare `runId`; {@link kindOf} resolves the
 * owning runner (in-memory fast path, on-disk fallback) and the helper delegates.
 */
@Injectable()
export class TaskRunsService {
  constructor(
    private readonly agentRunner: AgentRunnerService,
    private readonly workflowRunner: WorkflowRunnerService,
    private readonly loopRunner: LoopRunnerService,
    private readonly agentsStore: AgentsStorageService,
    private readonly workflowsStore: WorkflowsStorageService,
    private readonly loopsStore: LoopsStorageService,
    private readonly projectsStore: ProjectsStorageService,
    private readonly scheduled: ScheduledTasksStorageService,
    private readonly scheduler: TaskSchedulerService,
    private readonly approvals: ApprovalsService,
    private readonly workspace: WorkspaceService,
    // Optional so Nest doesn't DI-resolve it — tests inject a stub so nothing launches.
    @Optional() private readonly opener: FolderOpener = openInFinder,
  ) {}

  /**
   * Open a workflow run's output folder on the operator's machine (macOS `open`) — or,
   * with `artifact`, that whitelisted run artifact in its default app. Read-only and
   * operator-initiated, so no approval gate. Non-workflow / unknown runs / a missing
   * artifact → {@link TaskRunNotFoundError}.
   */
  async openFolder(runId: string, artifact?: string): Promise<{ path: string }> {
    const kind = await this.kindOf(runId);
    const folder =
      kind !== "workflow"
        ? null
        : artifact
          ? OPENABLE_ARTIFACT.test(artifact)
            ? await this.workflowRunner.artifactPath(runId, artifact)
            : null
          : await this.workflowRunner.runFolder(runId);
    if (!folder) throw new TaskRunNotFoundError(runId);
    await this.opener(folder);
    return { path: folder };
  }

  /** Real path of one file inside a workflow run's folder. Anything else → not found. */
  async filePath(runId: string, rel: string): Promise<string> {
    const kind = await this.kindOf(runId);
    const file = kind === "workflow" ? await this.workflowRunner.runFilePath(runId, rel) : null;
    if (!file) throw new TaskRunNotFoundError(runId);
    return file;
  }

  /** A workflow run's folder tree (read-only). Non-workflow / unknown runs → not found. */
  async listFiles(runId: string): Promise<RunFiles> {
    const kind = await this.kindOf(runId);
    const files = kind === "workflow" ? await this.workflowRunner.listRunFiles(runId) : null;
    if (!files) throw new TaskRunNotFoundError(runId);
    return files;
  }

  /**
   * The unified feed, newest-first. A loop dispatches its maker as a child
   * agent/workflow run (`iteration.makerRunRef`) and its claude verifier as another
   * (`verifier.runRef`); those are execution detail of the loop task, so they are
   * folded **out** here (their data surfaces inside the loop's detail).
   */
  async listTaskRuns(): Promise<TaskRun[]> {
    const { runs, childRunIds } = await this.collect();
    return runs
      .filter((r) => !childRunIds.has(r.runId))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /**
   * The `/archiv` page's feed: keyset (cursor) pagination over the WHOLE archived
   * history (D9's `ARCHIVED_STATES`), newest-first, with server-side search
   * (`matchesArchiveSearch`) and department filtering (`archiveDepartmentId`) — so a
   * search or department selection reaches every archived run, not just whatever page
   * the frontend has already loaded. `before` is the opaque `<startedAt>|<runId>`
   * cursor of the previous page's oldest run; entries strictly older than it are
   * returned (the `runId` tiebreak makes the order a total order so a same-`startedAt`
   * burst never drops or repeats a run across the page boundary).
   */
  async listArchivedTaskRuns(opts: {
    search?: string;
    departments?: readonly string[];
    /** todo-14: replaces the default archived set. */
    statuses?: readonly string[];
    project?: string;
    /** Company id — matched through the run's `projectId` → project `companyId`. */
    company?: string;
    kind?: TaskRun["kind"];
    /** todo-12: drop automation-fired runs (the dashboard Runs widget). */
    excludeAutomations?: boolean;
    sort?: ArchiveSort;
    dir?: "asc" | "desc";
    before?: string;
    limit?: number;
  }): Promise<ArchivePage> {
    const { runs, childRunIds, workflowDefsById, projectCompany } = await this.collect();
    const departmentSet = opts.departments?.length ? new Set(opts.departments) : null;
    const inScope = statusScope(opts.statuses);
    const limit = Math.min(Math.max(opts.limit ?? 40, 1), 100);
    const cursor = opts.before;

    const matched = runs
      .filter((r) => !childRunIds.has(r.runId))
      .filter((r) => inScope(r.status))
      .filter((r) => matchesArchiveSearch(r, opts.search ?? ""))
      .filter((r) => !departmentSet || departmentSet.has(archiveDepartmentId(r, workflowDefsById)))
      .filter((r) => !opts.project || r.projectId === opts.project)
      .filter(
        (r) => !opts.company || (!!r.projectId && projectCompany.get(r.projectId) === opts.company),
      )
      .filter((r) => !opts.kind || r.kind === opts.kind)
      .filter((r) => !opts.excludeAutomations || !r.automationId)
      .sort(byNewestRun);

    if (opts.sort) {
      // ponytail: offset cursor — a run landing mid-walk can shift a row across pages;
      // fine for an operator table, keyset per sort key if it ever matters.
      const sorted = sortArchive(matched, opts.sort, opts.dir ?? "desc", Date.now());
      const offset = cursor?.startsWith("@") ? Number(cursor.slice(1)) || 0 : 0;
      const end = offset + limit;
      return {
        items: sorted.slice(offset, end),
        nextCursor: end < sorted.length ? `@${end}` : null,
      };
    }

    const remaining = cursor ? matched.filter((r) => archiveSortKey(r) < cursor) : matched;
    const collected = remaining.slice(0, limit + 1);
    const hasMore = collected.length > limit;
    const items = collected.slice(0, limit);
    const oldest = items[items.length - 1];
    const nextCursor = hasMore && oldest ? archiveSortKey(oldest) : null;
    return { items, nextCursor };
  }

  /**
   * Per-department archive counts (search-scoped, computed BEFORE any department
   * selection — so picking one department in the UI doesn't zero out every other
   * option's count) plus the unsearched total, for the archive page's department
   * filter and its "archive is genuinely empty" check.
   */
  async getArchiveCounts(opts: {
    search?: string;
    statuses?: readonly string[];
  }): Promise<ArchiveCounts> {
    const { runs, childRunIds, workflowDefsById } = await this.collect();
    const inScope = statusScope(opts.statuses);
    const archived = runs.filter((r) => !childRunIds.has(r.runId) && inScope(r.status));
    const counts: Record<string, number> = {};
    for (const r of archived) {
      if (!matchesArchiveSearch(r, opts.search ?? "")) continue;
      const id = archiveDepartmentId(r, workflowDefsById);
      counts[id] = (counts[id] ?? 0) + 1;
    }
    return { counts, total: archived.length };
  }

  /**
   * A single run by id — searched in the **unfolded** set, so a loop's folded
   * maker/verifier child run is still reachable (the loop detail fetches it by ref).
   * Resolves historical on-disk runs (the per-kind `listAll()` merge disk + memory).
   * A task id also resolves — to the newest run that task dispatched — because a
   * still-scheduled task's feed row carries the task id as its `runId`, so a link
   * taken before dispatch must keep working once the task has become a real run.
   */
  async getTaskRun(runId: string): Promise<TaskRun> {
    const { runs } = await this.collect({ includeSynthetic: true });
    const found =
      runs.find((r) => r.runId === runId) ??
      runs
        .filter((r) => r.taskId === runId)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    if (!found) throw new TaskRunNotFoundError(runId);
    if (found.kind !== "workflow") return found;
    // The paths the detail shows are the ones `openFolder` opens (resolved here, per run, not per feed row).
    const [folderPath, outputFilePath, operatorTodos] = await Promise.all([
      this.workflowRunner.runFolder(found.runId),
      found.outputArtifactName
        ? this.workflowRunner.artifactPath(found.runId, found.outputArtifactName)
        : null,
      this.workflowRunner.operatorTodos(found.runId).catch(() => null),
    ]);
    return {
      ...found,
      ...(folderPath ? { folderPath } : {}),
      ...(outputFilePath ? { outputFilePath } : {}),
      ...(operatorTodos ? { operatorTodos } : {}),
    };
  }

  /**
   * The logs whose mtime shows a running agent or workflow run is alive: the run's own, or
   * those of the stages (and sub-runs) executing now. Empty when it cannot be judged, e.g.
   * during a `system` stage, which runs in-process and writes no log.
   */
  activityLogPaths(runId: string): string[] {
    const attempt = <T>(fn: () => T): T | undefined => {
      try {
        return fn();
      } catch {
        return undefined;
      }
    };
    const agent = attempt(() => this.agentRunner.get(runId));
    if (agent) return [agent.logFile];
    const run = attempt(() => this.workflowRunner.get(runId));
    if (run?.status !== "running") return [];
    const children = run.pendingChild
      ? [run.pendingChild.childRunId]
      : (run.pendingBranches?.branches.flatMap((b) => (b.childRunId ? [b.childRunId] : [])) ?? []);
    if (children.length > 0) return children.flatMap((id) => this.activityLogPaths(id));
    return run.currentStageRunId ? [this.workflowRunner.stageLogPath(run.currentStageRunId)] : [];
  }

  /** Read an agent (or loop-child agent) run's log from a byte offset. */
  async getLogs(runId: string, offset: number): Promise<RunLogChunk> {
    const kind = await this.kindOf(runId);
    if (kind !== "agent") throw new TaskRunNotFoundError(runId);
    return this.agentRunner.readLog(runId, offset);
  }

  /** Read a workflow run's stage log by phase id, from a byte offset. */
  async getStageLog(
    runId: string,
    phaseId: string,
    offset: number,
    stageRunId?: string,
  ): Promise<RunLogChunk> {
    const kind = await this.kindOf(runId);
    if (kind !== "workflow") throw new TaskRunNotFoundError(runId);
    return this.workflowRunner.readStageLog(runId, phaseId, offset, stageRunId);
  }

  /**
   * Subscribe to append signals for a workflow stage's log (the SSE tail's wake
   * signal; reads still go through {@link getStageLog}). Synchronous by design —
   * the stream pump subscribes before its first read — so there is no kind check
   * here: a non-workflow id never matches a workflow run and simply never fires,
   * while the read path keeps owning the 404.
   */
  onStageLogAppend(runId: string, phaseId: string, listener: () => void): () => void {
    return this.workflowRunner.onStageLogAppend(runId, phaseId, listener);
  }

  /** Read one whitelisted run artifact (the owning runner enforces its allowlist). */
  async getArtifact(
    runId: string,
    name: string,
  ): Promise<{ name: string; content: string } | null> {
    const kind = await this.kindOf(runId);
    if (kind === "workflow") return this.workflowRunner.readArtifact(runId, name);
    if (kind === "loop") return this.loopRunner.readArtifact(runId, name);
    // An agent run has one artifact: the engine-written summary.
    if (kind === "agent" && name === "summary.md") {
      const content = await this.agentRunner.readSummary(runId);
      return content === null ? null : { name, content };
    }
    return null;
  }

  /**
   * What this run itself changed: the diff from the PR gate's last head sha (the run
   * addressing comments / fixing CI / rebasing) or, without one, from the run's start commit.
   * Null when the run is unknown, has no workspace, or git can't produce a diff.
   */
  async getChanges(runId: string): Promise<TaskRunChanges | null> {
    // `listAll()` merges disk + memory — the runners' `get()` is memory-only and throws for
    // a run past RETENTION_MS / an API restart, which is the common case here.
    const [agents, workflows, loops] = await Promise.all([
      this.agentRunner.listAll(),
      this.workflowRunner.listAll(),
      this.loopRunner.listAll(),
    ]);
    // A loop's child run shares the loop's cumulative workspace; the loop shows that diff.
    const isLoopChild = loops.some((g) =>
      g.iterations.some((it) => it.makerRunRef === runId || it.verifier.runRef === runId),
    );
    if (isLoopChild) return null;
    const workflow = workflows.find((r) => r.workflowRunId === runId);
    const loop = workflow ? undefined : loops.find((r) => r.loopRunId === runId);
    const run: AgentRun | WorkflowRun | LoopRun | undefined =
      workflow ?? loop ?? agents.find((r) => r.runId === runId);
    const repoPath = workflow?.projectPath ?? loop?.projectPath;
    const ws = run?.workspace;
    if (!run || !ws) return null;
    let task: Awaited<ReturnType<ScheduledTasksStorageService["get"]>> | undefined;
    if (run.taskId) {
      try {
        task = await this.scheduled.get(run.taskId);
      } catch (error) {
        // Task gone: nothing PR-gated to anchor on, baseRef is right. Anything else: unknown.
        if (!(error instanceof ScheduledTaskNotFoundError)) return null;
      }
    }
    const prHead =
      task?.prAddressComments?.headSha ?? task?.prFixCi?.headSha ?? task?.prRebase?.headSha;
    return this.workspace.runChanges({
      worktreePath: ws.path,
      repoPath,
      branch: ws.branch,
      from: prHead ?? ws.baseRef,
      baseRef: ws.baseRef,
    });
  }

  /**
   * Phase 43 — stop a running agent, workflow, or loop run: resolve the owning
   * runner and delegate to its own `stop`, which kills the live child through the
   * shared RunnerCore process governance (pgid kill, `interrupted` landing). A
   * scheduled run (or a kind-specific run that isn't currently running) has
   * no stop; its own runner's "not stoppable" error is normalized here to the
   * unified {@link TaskRunNotStoppableError} the controller maps to a 409.
   */
  async stop(runId: string): Promise<TaskRun> {
    const kind = await this.kindOf(runId);
    try {
      if (kind === "agent") this.agentRunner.stop(runId);
      else if (kind === "workflow") await this.workflowRunner.stop(runId);
      else if (kind === "loop") await this.loopRunner.stop(runId);
      else throw new TaskRunNotStoppableError(runId);
    } catch (error) {
      if (
        error instanceof WorkflowRunNotStoppableError ||
        error instanceof LoopRunNotStoppableError
      ) {
        throw new TaskRunNotStoppableError(runId);
      }
      throw error;
    }
    return this.getTaskRun(runId);
  }

  /**
   * Pause a running workflow run at its next stage boundary (D-PAUSE). The current
   * stage finishes; the view reads `pauseRequested` until the run parks `paused`.
   */
  async pause(runId: string): Promise<TaskRun> {
    const kind = await this.kindOf(runId);
    if (kind !== "workflow") throw new TaskRunNotPausableError(runId);
    try {
      await this.workflowRunner.requestPause(runId);
    } catch (error) {
      if (error instanceof WorkflowRunNotPausableError) throw new TaskRunNotPausableError(runId);
      throw error;
    }
    return this.getTaskRun(runId);
  }

  /**
   * Queue an operator message for a workflow run (D-MSG): delivered into the next
   * agent stage's context, addressed to `all` or one phase. Never acknowledged on the
   * agent's behalf; the view shows queued / delivered from the run record.
   */
  async sendMessage(runId: string, body: SendRunMessageInput): Promise<TaskRun> {
    const kind = await this.kindOf(runId);
    if (kind !== "workflow") throw new TaskRunNotMessageableError(runId);
    try {
      await this.workflowRunner.addOperatorMessage(runId, { text: body.text, to: body.to });
    } catch (error) {
      if (error instanceof WorkflowRunNotMessageableError) {
        throw new TaskRunNotMessageableError(runId, error.message);
      }
      throw error;
    }
    return this.getTaskRun(runId);
  }

  /**
   * Resume a run. A parked workflow/loop run resumes in place with an operator note.
   * Phase 49: an errored/interrupted AGENT run is instead re-run — a NEW run spawns
   * (with `--resume <sessionId>` when the errored run captured one, else fresh). An
   * errored/interrupted workflow/loop run CONTINUES in place from the phase/iteration
   * it stopped on (finished work is kept); only when there is nothing to continue at
   * is it re-run fresh. A task-backed continue goes through the queue
   * (`TaskSchedulerService.queueContinue`): the run reads `queued` until a run slot
   * frees. Any other kind/state → 409.
   *
   * `mode: "fresh"` throws the old context away: a NEW task from the original inputs
   * (also for a `done` run), a stopped-then-rebuilt parked workflow, or an agent re-run
   * without `--resume`. The operator `note` is never dropped — it reaches the resumed
   * stage/session or is appended to the re-run task's text.
   */
  async resume(runId: string, input: ResumeTaskRunInput = {}): Promise<TaskRun> {
    const { note, mode = "continue" } = input;
    const kind = await this.kindOf(runId);
    if (mode === "fresh") return this.resumeFresh(runId, kind, note);
    if (kind === "workflow" || kind === "loop") {
      const run = await this.getTaskRun(runId);
      // RESUME while PAUSING: the pause has not landed yet — just withdraw it.
      if (kind === "workflow" && run.status === "running" && run.pauseRequested) {
        await this.workflowRunner.cancelPause(runId);
        return this.getTaskRun(runId);
      }
      if (run.status === "done") throw new TaskRunNotResumableError(runId);
      if (run.status === "error" || run.status === "interrupted") {
        // A task-backed run waits in the queue for a run slot like any dispatch.
        if (run.taskId) {
          await this.scheduler.queueContinue(run.taskId, { kind, runRef: runId, note });
          return this.getTaskRun(runId);
        }
        // ponytail: a run with no backing task (a self-dev loop) continues uncounted.
        const continued =
          kind === "workflow"
            ? await this.workflowRunner.continueFailed(runId, note)
            : await this.loopRunner.continueFailed(runId);
        if (!continued) return this.rerunTask(run, note);
        return this.getTaskRun(runId);
      }
    }
    // A parked/paused task-backed run holds no run slot (it gave it back when it parked;
    // or it was lost on a restart / started uncounted): it waits in the queue for one
    // before resuming. A run parked on an approval is not resumed here at all — the
    // approval is the way in — so it falls through to the runner's own 409.
    if (
      (kind === "workflow" || kind === "loop") &&
      !this.scheduler.holdsRunSlot(runId) &&
      !this.parkedOnApproval(kind, runId)
    ) {
      const run = await this.getTaskRun(runId);
      if (run.taskId) {
        await this.scheduler.queueContinue(run.taskId, { kind, runRef: runId, note, parked: true });
        return this.getTaskRun(runId);
      }
    }
    if (kind === "workflow") await this.workflowRunner.resumeParked(runId, note);
    else if (kind === "loop") await this.loopRunner.resumeParked(runId, note);
    else if (kind === "agent") return this.rerunAgent(runId, note);
    else throw new TaskRunNotResumableError(runId);
    return this.getTaskRun(runId);
  }

  /**
   * Skip the phase a workflow run is parked on (retries exhausted): it continues at the next
   * phase as if the phase had passed. Only parked workflow runs; anything else → 409. Like
   * {@link resume}, a task-backed run that holds no run slot waits in the queue for one.
   */
  async skipParked(runId: string): Promise<TaskRun> {
    const kind = await this.kindOf(runId);
    if (kind !== "workflow") throw new TaskRunNotResumableError(runId);
    const run = await this.getTaskRun(runId);
    if (run.status !== "parked") throw new TaskRunNotResumableError(runId);
    if (run.taskId && !this.scheduler.holdsRunSlot(runId)) {
      await this.scheduler.queueContinue(run.taskId, {
        kind: "workflow",
        runRef: runId,
        parked: true,
        skip: true,
      });
      return this.getTaskRun(runId);
    }
    await this.workflowRunner.skipParked(runId);
    return this.getTaskRun(runId);
  }

  /** True for a workflow run parked on an approval (the approval, not a resume, continues it). */
  private parkedOnApproval(kind: "workflow" | "loop", runId: string): boolean {
    if (kind !== "workflow") return false;
    try {
      const run = this.workflowRunner.get(runId);
      return run.status === "parked" && run.parkedReason === "approval";
    } catch {
      return false;
    }
  }

  /** `resume` with `mode: "fresh"` — see the routing table on {@link resume}. */
  private async resumeFresh(
    runId: string,
    kind: Exclude<RunKind, "scheduled">,
    note: string | undefined,
  ): Promise<TaskRun> {
    if (kind !== "agent" && kind !== "workflow" && kind !== "loop") {
      throw new TaskRunNotResumableError(runId);
    }
    const run = await this.getTaskRun(runId);
    if (run.status === "done") return this.rerunTask(run, note);
    if (run.status === "error" || run.status === "interrupted") {
      if (kind === "agent" && !run.taskId) {
        const newRun = await this.agentRunner.rerun(runId, { note, fresh: true });
        return this.getTaskRun(newRun.runId);
      }
      return this.rerunTask(run, note);
    }
    // A parked/paused workflow is stopped (→ interrupted, kept as history) and rebuilt.
    if (
      kind === "workflow" &&
      (run.status === "parked" || run.status === "paused" || run.status === "awaiting-approval")
    ) {
      // No backing task → nothing to rebuild from; refuse BEFORE stopping it.
      if (!run.taskId) throw new TaskRunNotResumableError(runId);
      await this.workflowRunner.stop(runId);
      return this.rerunTask(run, note);
    }
    throw new TaskRunNotResumableError(runId);
  }

  /**
   * Phase 49: re-run an agent run that ended in error/interrupted (a running or
   * otherwise-stated agent run has nothing to re-run → 409). A task-backed run is
   * queued for a run slot and re-run by the scheduler (`--resume` when a session id was
   * captured), which re-points the task at the NEW run; the queued old run is returned.
   * A run with no task re-runs at once and the NEW run is returned.
   */
  private async rerunAgent(runId: string, note?: string): Promise<TaskRun> {
    const run = await this.getTaskRun(runId);
    if (run.status !== "error" && run.status !== "interrupted") {
      throw new TaskRunNotResumableError(runId);
    }
    if (run.taskId) {
      await this.scheduler.queueContinue(run.taskId, { kind: "agent", runRef: runId, note });
      return this.getTaskRun(runId);
    }
    const newRun = await this.agentRunner.rerun(runId, { note });
    return this.getTaskRun(newRun.runId);
  }

  /**
   * Re-run a failed/interrupted workflow or loop run: a NEW task from the original
   * task's inputs (text, paths, attachment set, tool grants, output, target), through
   * the normal create path so budget/staffing/approval gates all apply again. The old
   * run stays as history. A run with no backing task has nothing to rebuild from (409).
   * Returns the new task's view (`pending` until its background dispatch spawns).
   * An operator `note` is appended to the copied task text.
   */
  private async rerunTask(run: TaskRun, note?: string): Promise<TaskRun> {
    if (!run.taskId) throw new TaskRunNotResumableError(run.runId);
    const task = await this.scheduled.get(run.taskId);
    const trimmed = note?.trim();
    const result = await this.scheduler.createTask(
      {
        title: task.title || undefined,
        text: trimmed ? `${task.text}\n\nOperator note: ${trimmed}` : task.text,
        paths: task.paths,
        attachmentSetId: task.attachmentSetId,
        toolGrants: task.toolGrants,
        output: task.output,
        target: task.target,
        // The operator's re-run click: never the original's source (an `automation` stamp
        // would force `immediate` and skip the run-slot cap a re-run respects today).
        source: operatorTaskSource(task.target),
      },
      undefined,
      task.projectId,
      undefined,
      true,
    );
    return this.getTaskRun(result.outcome === "dispatched" ? result.runRef : result.task.id);
  }

  /**
   * Hand a run's task over to another unit (todo-8): a NEW task for the operator's
   * explicit target (classifier skipped), through the normal create path so budget/
   * staffing/approval gates apply. Its text is the original loop plus a handover
   * section naming the original run, its folder and artifacts (PR, branch, output
   * file, outcome) and the operator's note. When the original branch still resolves,
   * the new run's worktree is cut from it server-side (`baseBranch`) so the work is
   * continued, never via a git command in the text. A run that would resume on its own
   * is stopped first (no double work / two PRs); an unstoppable one, a live run or a
   * not-yet-dispatched task → {@link TaskRunNotHandoverableError}.
   */
  async handover(runId: string, input: HandoverTaskRunInput): Promise<TaskRun> {
    const run = await this.getTaskRun(runId);
    if (NOT_HANDOVERABLE.has(run.status)) throw new TaskRunNotHandoverableError(runId);
    const task = run.taskId
      ? await this.scheduled.get(run.taskId).catch((error: unknown) => {
          if (error instanceof ScheduledTaskNotFoundError) return undefined;
          throw error;
        })
      : undefined;
    const [agents, workflows, loops] = await Promise.all([
      this.agentRunner.listAll(),
      this.workflowRunner.listAll(),
      this.loopRunner.listAll(),
    ]);
    const workflow = workflows.find((r) => r.workflowRunId === runId);
    const raw: AgentRun | WorkflowRun | LoopRun | undefined =
      workflow ?? loops.find((r) => r.loopRunId === runId) ?? agents.find((r) => r.runId === runId);
    const folder = workflow ? await this.workflowRunner.runFolder(runId) : raw?.cwd;
    const branch = raw?.workspace?.branch;
    // The original worktree shares the project's refs; a pruned one reads as unresolved.
    const baseBranch =
      branch && raw?.workspace && (await this.workspace.branchExists(raw.workspace.path, branch))
        ? branch
        : undefined;

    const lines = [
      "---",
      `Handed over from run ${runId} (${run.processor?.name ?? run.owner}, ${run.status}). Finish the task the original run did not.`,
      folder ? `Original run folder (read its files for context): ${folder}` : null,
      run.prOutput ? `Original PR: ${run.prOutput.url}` : null,
      baseBranch
        ? `Original branch: your worktree already starts from ${baseBranch}; continue the original work, don't redo it.`
        : branch
          ? `Original branch: ${branch} — it could not be resolved, so your worktree starts from the default base; reuse the original run folder for context.`
          : null,
      run.outputArtifactName
        ? `Original output file: ${run.outputArtifactName} (in the run folder)`
        : null,
      run.taskOutcomeSummary ? `Original outcome: ${run.taskOutcomeSummary}` : null,
      input.note ? `Operator note: ${input.note}` : null,
    ].filter((l): l is string => l !== null);
    const handoverText = lines.join("\n");
    const loop = (task?.text ?? run.taskText ?? run.prompt) || run.title || runId;
    // The handover section must survive the cap; the loop is what gets cut.
    const room = TASK_TEXT_MAX - handoverText.length - 2;
    const loopText = loop.length > room ? `${loop.slice(0, Math.max(0, room - 1))}…` : loop;
    if (STOP_BEFORE_HANDOVER.has(run.status)) {
      await this.stop(runId).catch((error: unknown) => {
        if (error instanceof TaskRunNotStoppableError) throw new TaskRunNotHandoverableError(runId);
        throw error;
      });
    }
    const result = await this.scheduler.createTask(
      {
        title: task?.title || run.taskTitle || undefined,
        text: `${loopText}\n\n${handoverText}`.slice(0, TASK_TEXT_MAX),
        paths: task?.paths,
        attachmentSetId: task?.attachmentSetId,
        toolGrants: task?.toolGrants,
        output: task?.output,
        target: input.target,
        // The operator's handover click (same reasoning as the re-run).
        source: operatorTaskSource(input.target),
        ...(baseBranch ? { baseBranch } : {}),
      },
      undefined,
      task?.projectId ?? run.projectId,
      undefined,
      true,
    );
    return this.getTaskRun(result.outcome === "dispatched" ? result.runRef : result.task.id);
  }

  /**
   * Phase 24 Part D: assign (or clear, with `null`) a run's project — an explicit
   * operator action, distinct from the path-derived `matchProject` attribution a
   * task gets at creation time. Persists onto the run's backing scheduled-task
   * record (the join `enrichRunWithTask`/`scheduledTaskToView` read from), since
   * that record — not the per-kind run — is `projectId`'s source of truth. A run
   * with no backing task (e.g. a self-dev loop started outside the task flow) has
   * nowhere durable to persist the assignment, so it is returned unchanged.
   */
  async assignProject(runId: string, projectId: string | null): Promise<TaskRun> {
    const run = await this.getTaskRun(runId);
    const taskId = run.kind === "scheduled" ? run.runId : run.taskId;
    if (taskId) await this.scheduled.setProjectId(taskId, projectId);
    return this.getTaskRun(runId);
  }

  /** Permanently delete a run and all its artifacts. */
  async delete(runId: string): Promise<void> {
    const kind = await this.kindOf(runId);
    if (kind === "agent") await this.agentRunner.delete(runId);
    else if (kind === "workflow") await this.workflowRunner.delete(runId);
    else if (kind === "loop") await this.loopRunner.delete(runId);
    else throw new TaskRunNotFoundError(runId);
  }

  /**
   * Which runner owns `runId`. Tries the in-memory registries first (the hot path —
   * a tailed/stopped/resumed run is almost always live), then falls back to the
   * on-disk histories so a historical run still resolves. Returns null-throwing
   * {@link TaskRunNotFoundError} when no trace exists in any store.
   */
  private async kindOf(runId: string): Promise<Exclude<RunKind, "scheduled">> {
    if (tryGet(() => this.agentRunner.get(runId))) return "agent";
    if (tryGet(() => this.workflowRunner.get(runId))) return "workflow";
    if (tryGet(() => this.loopRunner.get(runId))) return "loop";
    const { runs } = await this.collect({ includeSynthetic: true });
    const found = runs.find((r) => r.runId === runId);
    if (found && found.kind !== "scheduled") return found.kind;
    throw new TaskRunNotFoundError(runId);
  }

  /**
   * The full unfolded set of run views (every agent/workflow/loop run + still-waiting
   * scheduled task), with processor + task enrichment attached, plus the set of loop
   * child run ids the feed folds out, and the workflow-definition lookup the archive
   * endpoints join through for department attribution ({@link archiveDepartmentId}).
   */
  private async collect(opts: { includeSynthetic?: boolean } = {}): Promise<{
    runs: TaskRun[];
    childRunIds: Set<string>;
    workflowDefsById: ReadonlyMap<string, Workflow>;
    /** projectId → companyId, for the archive's company filter (todo-14). */
    projectCompany: ReadonlyMap<string, string>;
  }> {
    const [
      agents,
      workflows,
      loops,
      scheduled,
      agentDefs,
      workflowDefs,
      loopDefs,
      projects,
      approvals,
    ] = await Promise.all([
      // Goal planner/verifier/director runs are engine plumbing: out of every run list, but
      // by-id lookups (`getTaskRun`, `kindOf`) pass `includeSynthetic` so they stay openable.
      this.agentRunner
        .listAll()
        .then((all) =>
          opts.includeSynthetic
            ? all
            : all.filter((r) => !isGoalSyntheticRun({ runId: r.runId, owner: r.agentId })),
        ),
      this.workflowRunner.listAll(),
      this.loopRunner.listAll(),
      this.scheduled.list(),
      this.agentsStore.list(),
      this.workflowsStore.list(),
      this.loopsStore.list(),
      this.projectsStore.list(),
      this.approvals.list(),
    ]);

    const names: NameMaps = {
      agent: new Map(agentDefs.map((d) => [d.id, d.name ?? d.id])),
      workflow: new Map(workflowDefs.map((d) => [d.id, d.name ?? d.id])),
      loop: new Map(loopDefs.map((d) => [d.id, d.name ?? d.id])),
    };
    const projectNames: ProjectNameMaps = {
      byId: new Map(projects.map((p) => [p.id, p.name])),
      // `path` is optional (Phase 98, machine-local) — only projects that have one
      // on this machine's registry contribute a path→name entry.
      byPath: new Map(projects.flatMap((p) => (p.path ? [[p.path, p.name] as const] : []))),
    };
    const tasksById = new Map(scheduled.map((t) => [t.id, t]));
    // Task-backed park sites key the approval by the task id (`runId: task.id`).
    const pendingTaskIds = new Set(
      approvals.filter((a) => a.status === "pending").map((a) => a.runId),
    );
    const workflowDefsById = new Map(workflowDefs.map((d) => [d.id, d]));

    const childRunIds = new Set<string>();
    for (const g of loops) {
      for (const it of g.iterations) {
        if (it.makerRunRef) childRunIds.add(it.makerRunRef);
        if (it.verifier.runRef) childRunIds.add(it.verifier.runRef);
      }
    }
    // A `workflow` phase's sub-run is execution detail of its parent run.
    for (const p of workflows) if (p.parentRunId) childRunIds.add(p.workflowRunId);
    const workflowsById = new Map(workflows.map((w) => [w.workflowRunId, w]));
    const pendingApprovals = approvals.filter((a) => a.status === "pending");

    const runViews: TaskRun[] = [
      ...agents.map((r) =>
        resolveProjectDisplay(
          enrichRunWithTask(
            this.withProcessor(agentRunToView(r, projectNames), names),
            tasksById,
            pendingTaskIds,
          ),
          projectNames,
        ),
      ),
      ...workflows.map((r) => {
        const blockedBy = blockedSubRuns(r, workflowsById, workflowDefsById);
        const view = resolveProjectDisplay(
          enrichRunWithTask(
            this.withProcessor(
              workflowRunToView(
                r,
                projectNames,
                workflowDefsById.get(r.workflowId),
                waitingDescendant(r, workflowsById),
                pendingApprovals,
              ),
              names,
            ),
            tasksById,
            pendingTaskIds,
          ),
          projectNames,
        );
        return blockedBy.length ? { ...view, blockedBy } : view;
      }),
      ...loops.map((r) =>
        resolveProjectDisplay(
          enrichRunWithTask(
            this.withProcessor(loopRunToView(r, projectNames), names),
            tasksById,
            pendingTaskIds,
          ),
          projectNames,
        ),
      ),
      // A held/queued/pending/scheduled task already carries its own `projectId` (set at
      // create time — see `TaskSchedulerService.createTask`'s held/queued/pending/deferred
      // branches), but `scheduledTaskToView` itself only stamps that id, leaving `project`
      // (the display NAME the web actually renders — `TaskCard`'s footer, `RunDetail`'s meta
      // cell value) hardcoded `""`. Every other run-kind view above resolves its name via
      // `resolveProjectDisplay`; this one must too, or a roadmap pickup parked behind the
      // budget/concurrency cap reads as project-less until it dispatches.
    ];
    const taskIdsWithRun = new Set(runViews.flatMap((r) => (r.taskId ? [r.taskId] : [])));
    const runs: TaskRun[] = [
      ...runViews,
      ...scheduled.flatMap((t) => {
        // `pending` is the brief window between the runner exposing the run and
        // `markDispatched` flipping the task: both exist, the run is the truth. Only
        // `pending` is suppressed — queued/held/scheduled are genuine waits (a re-queued
        // task keeps its place).
        if (t.status === "pending" && taskIdsWithRun.has(t.id)) return [];
        // A queued continue is shown on its run (see `enrichRunWithTask`).
        if (t.continueRun && taskIdsWithRun.has(t.id)) return [];
        const view = scheduledTaskToView(t);
        return view ? [resolveProjectDisplay(view, projectNames)] : [];
      }),
    ];
    const projectCompany = new Map(
      projects.flatMap((p) => (p.companyId ? [[p.id, p.companyId] as const] : [])),
    );
    const folded = foldReviewPasses(runs, tasksById);
    for (const id of folded.passRunIds) childRunIds.add(id);
    return { runs: folded.runs, childRunIds, workflowDefsById, projectCompany };
  }

  /** Attach the processor metadata for an agent/workflow/loop run view. */
  private withProcessor(view: TaskRun, names: NameMaps): TaskRun {
    const processor = processorFor(view.kind, view.owner, names);
    return processor ? { ...view, processor } : view;
  }
}

/** Run a synchronous runner `get`, returning whether it found the run (swallows not-found). */
function tryGet<T>(fn: () => T): boolean {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
}

/** The processor for a run-kind/owner pair, falling its name back to the id when the definition is gone. */
function processorFor(kind: RunKind, owner: string, names: NameMaps): Processor | undefined {
  if (kind === "agent" || kind === "workflow" || kind === "loop") {
    if (!owner) return undefined;
    return { kind, id: owner, name: names[kind].get(owner) ?? owner };
  }
  return undefined;
}

/** Total-order sort key for a run in the archive feed — `startedAt` first (chronological),
 * `runId` as a tiebreak so a same-`startedAt` burst never collides across a cursor page
 * boundary. Lexicographic comparison works directly since `startedAt` is ISO 8601. */
function archiveSortKey(run: TaskRun): string {
  return `${run.startedAt}|${run.runId}`;
}

/** todo-14: the status predicate of an archive query — the given list, else the archived set. */
function statusScope(statuses?: readonly string[]): (status: TaskRun["status"]) => boolean {
  if (!statuses?.length) return isArchived;
  const set = new Set(statuses);
  return (status) => set.has(status);
}

/** Wall-clock run length in ms; an unfinished run counts up to `now`. */
function runDurationMs(run: TaskRun, now: number): number {
  const end = run.taskOutcomeFinishedAt ? Date.parse(run.taskOutcomeFinishedAt) : now;
  return end - Date.parse(run.startedAt);
}

/** todo-14: the archive sorted by one column; ties keep the newest-first order (stable sort). */
function sortArchive(
  runs: readonly TaskRun[],
  sort: ArchiveSort,
  dir: "asc" | "desc",
  now: number,
): TaskRun[] {
  const cmp: (a: TaskRun, b: TaskRun) => number = {
    started: (a: TaskRun, b: TaskRun) => archiveSortKey(a).localeCompare(archiveSortKey(b)),
    title: (a: TaskRun, b: TaskRun) => runTitle(a).localeCompare(runTitle(b)),
    state: (a: TaskRun, b: TaskRun) => a.status.localeCompare(b.status),
    duration: (a: TaskRun, b: TaskRun) => runDurationMs(a, now) - runDurationMs(b, now),
    cost: (a: TaskRun, b: TaskRun) => (a.costUsd ?? 0) - (b.costUsd ?? 0),
  }[sort];
  const sign = dir === "asc" ? 1 : -1;
  return [...runs].sort((a, b) => sign * cmp(a, b));
}

/** Newest-first comparator for the archive feed, by {@link archiveSortKey}. */
function byNewestRun(a: TaskRun, b: TaskRun): number {
  return archiveSortKey(b).localeCompare(archiveSortKey(a));
}

/**
 * Bind each PR review pass to the run that opened its PR (`ScheduledTask.reworkOfTaskId`): the
 * origin lists it in `reviewPasses`, the pass links back, and `passRunIds` takes it out of the
 * feed. A pass whose origin has no run stays a row of its own.
 */
export function foldReviewPasses(
  runs: TaskRun[],
  tasksById: ReadonlyMap<string, ScheduledTask>,
): { runs: TaskRun[]; passRunIds: Set<string> } {
  const originRuns = new Map<string, TaskRun>();
  for (const run of runs) {
    if (!run.taskId || run.kind === "scheduled") continue;
    const other = originRuns.get(run.taskId);
    if (!other || other.startedAt < run.startedAt) originRuns.set(run.taskId, run);
  }
  const passRunIds = new Set<string>();
  const passes = new Map<string, TaskRunReviewPass[]>();
  const links = new Map<string, NonNullable<TaskRun["reworkOf"]>>();
  for (const run of runs) {
    const task = run.taskId ? tasksById.get(run.taskId) : undefined;
    if (!task?.reworkOfTaskId) continue;
    const origin = originRuns.get(task.reworkOfTaskId);
    links.set(run.runId, {
      taskId: task.reworkOfTaskId,
      ...(origin ? { runId: origin.runId } : {}),
    });
    if (!origin) continue;
    passRunIds.add(run.runId);
    passes.set(origin.runId, [
      ...(passes.get(origin.runId) ?? []),
      {
        runId: run.runId,
        taskId: task.id,
        status: run.status,
        startedAt: run.startedAt,
        ...(task.prAddressComments ? { state: task.prAddressComments.state } : {}),
      },
    ]);
  }
  return {
    passRunIds,
    runs: runs.map((run) => {
      const reworkOf = links.get(run.runId);
      const reviewPasses = passes
        .get(run.runId)
        ?.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
        .slice(-100);
      return reworkOf || reviewPasses
        ? { ...run, ...(reworkOf ? { reworkOf } : {}), ...(reviewPasses ? { reviewPasses } : {}) }
        : run;
    }),
  };
}

// ── Pure converters (ported from apps/web/features/runs/run.ts) ──────────────

/**
 * Resolve a run's raw `project` reference (an agent run's free-form label — an
 * id, a name, or a browser-relative path with no registry entry) against the
 * registry by id, falling back to the reference itself unresolved.
 */
function resolveAgentProjectLabel(projectRef: string, projectNames: ProjectNameMaps): string {
  return projectNames.byId.get(projectRef) ?? projectRef;
}

function agentRunToView(r: AgentRun, projectNames: ProjectNameMaps): TaskRun {
  return {
    runId: r.runId,
    kind: "agent",
    owner: r.agentId,
    status: r.status,
    pct: r.pct,
    title: r.title,
    prompt: r.prompt,
    project: resolveAgentProjectLabel(r.project, projectNames),
    startedAt: r.startedAt,
    logBase: "agents",
    taskId: r.taskId,
    resumeAt: r.resumeAt,
    limitResumeCycles: r.limitResumeCycles,
    costUsd: r.costUsd,
    // Phase 49: surface the captured session id so the detail's re-run button knows
    // whether it can continue the session (`--resume`) or must start fresh.
    sessionId: r.sessionId,
    ...(r.engine ? { engine: r.engine } : {}),
    ...(r.engineModel ? { engineModel: r.engineModel } : {}),
  };
}

/** A workflow run's engine, as its latest stage that recorded one ran on it. */
function engineOfStages(
  stageRuns: readonly { engine?: TaskRun["engine"]; engineModel?: string }[],
): Pick<TaskRun, "engine" | "engineModel"> {
  const last = [...stageRuns].reverse().find((s) => s.engine);
  if (!last?.engine) return {};
  return { engine: last.engine, ...(last.engineModel ? { engineModel: last.engineModel } : {}) };
}

/**
 * The run's target-project display label, resolved from the resolved project's
 * absolute `projectPath` — never the run's own sandbox `cwd` (a workflow/loop run's
 * `cwd` is its per-phase sandbox root, named `${id}_${startedMs}`, which reads as a
 * meaningless id when shown as "project"). Falls back to the path's basename when
 * the project isn't (or is no longer) in the registry; "" when the run has no
 * resolved project at all (sandbox-only).
 */
function resolveSandboxProjectLabel(
  projectPath: string | undefined,
  projectNames: ProjectNameMaps,
): string {
  if (!projectPath) return "";
  return projectNames.byPath.get(projectPath) ?? path.basename(projectPath);
}

/**
 * The deepest sub-run a parent parked on `child` is really waiting on (its gate, its
 * retries park), or undefined when the run is not parked on a child. Sub-runs are hidden
 * from the feed, so the parent has to surface their wait.
 */
export function waitingDescendant(
  r: WorkflowRun,
  byId: ReadonlyMap<string, WorkflowRun>,
): WorkflowRun | undefined {
  let leaf: WorkflowRun | undefined;
  const seen = new Set<string>();
  for (
    let cur = r;
    cur.status === "parked" &&
    cur.parkedReason === "child" &&
    (cur.pendingChild || cur.pendingBranches);
  ) {
    if (seen.has(cur.workflowRunId)) break;
    seen.add(cur.workflowRunId);
    // A parallel parent waits on its first parked branch.
    const childId =
      cur.pendingChild?.childRunId ??
      cur.pendingBranches?.branches.find(
        (b) => b.status === "parked" || b.status === "paused-limit",
      )?.childRunId;
    const next = childId ? byId.get(childId) : undefined;
    if (!next) break;
    leaf = cur = next;
  }
  return leaf;
}

const MAX_BLOCKED_SUB_RUNS = 20;

/**
 * The parked sub-runs (leaves, any depth) a run is waiting on — a `workflow` phase's child or
 * `parallel` branches. A sub-run that cannot be found is skipped.
 */
export function blockedSubRuns(
  run: WorkflowRun,
  byId: ReadonlyMap<string, WorkflowRun>,
  defsById: ReadonlyMap<string, Workflow>,
): BlockedSubRun[] {
  const leaves: BlockedSubRun[] = [];
  const seen = new Set<string>([run.workflowRunId]);
  const visit = (parent: WorkflowRun): void => {
    if (parent.status !== "running" && parent.parkedReason !== "child") return;
    const children = parent.pendingChild
      ? [{ id: parent.pendingChild.childRunId, branch: undefined }]
      : (parent.pendingBranches?.branches ?? []).map((b) => ({ id: b.childRunId, branch: b.id }));
    for (const { id, branch } of children) {
      const child = id && !seen.has(id) ? byId.get(id) : undefined;
      if (!child || leaves.length >= MAX_BLOCKED_SUB_RUNS) continue;
      seen.add(child.workflowRunId);
      if (child.pendingChild || child.pendingBranches) {
        visit(child);
      } else if (child.status === "parked" || child.status === "paused-limit") {
        const phaseId = child.parked?.phaseId ?? child.pendingGate?.phaseId ?? child.currentStage;
        leaves.push({
          runId: child.workflowRunId,
          workflowId: child.workflowId,
          // An inline branch's synthetic workflow is not in the store: name it by its branch.
          name: defsById.get(child.workflowId)?.name ?? branch ?? child.workflowId,
          ...(phaseId ? { phaseId } : {}),
        });
      }
    }
  };
  visit(run);
  return leaves;
}

function workflowRunToView(
  r: WorkflowRun,
  projectNames: ProjectNameMaps,
  workflow?: Workflow,
  waitingOn?: WorkflowRun,
  pendingApprovals: readonly Approval[] = [],
): TaskRun {
  // Parked on a sub-run: the status, parked surface and approval are the sub-run's.
  const w = waitingOn ?? r;
  const approval = waitingOn
    ? pendingApprovals.find(
        (a) =>
          a.runId === waitingOn.workflowRunId || a.runId.startsWith(`${waitingOn.workflowRunId}.`),
      )
    : undefined;
  // A directed task's per-run override wins; absent that, the workflow definition's
  // own `outputs:` is the default sink (mirrors the delivery path's own fallback —
  // `run.outputsOverride ?? workflow.outputs` in WorkflowRunnerService.runOutputs).
  const fileOutput =
    r.outputsOverride?.find((o) => o.type === "file") ??
    workflow?.outputs?.find((o) => o.type === "file");
  const costUsd = sumStageCosts(r.stageRuns);
  const status: TaskRun["status"] =
    w.status === "paused-limit"
      ? "paused-limit"
      : w.status === "parked"
        ? w.parkedReason === "paused"
          ? "paused"
          : w.parkedReason === "retries" || w.parkedReason === "limit"
            ? "parked"
            : "awaiting-approval"
        : w.status === "failed"
          ? "error"
          : w.status === "done"
            ? "done"
            : w.status === "interrupted"
              ? "interrupted"
              : "running";
  return {
    runId: r.workflowRunId,
    kind: "workflow",
    owner: r.workflowId,
    status,
    pct: null,
    title: "",
    prompt: r.currentStage ? `fáze: ${r.currentStage}` : "",
    project: resolveSandboxProjectLabel(r.projectPath, projectNames),
    startedAt: r.startedAt,
    logBase: null,
    taskId: r.taskId,
    ...(r.runOutcome ? { runOutcome: r.runOutcome } : {}),
    parked: w.parked,
    ...(approval ? { approvalId: approval.id } : {}),
    resumeAt: r.resumeAt,
    limitResumeCycles: r.limitResumeCycles,
    checkpoints: r.checkpoints,
    stageRuns: r.stageRuns,
    ...engineOfStages(r.stageRuns),
    currentStage: r.currentStage,
    ...(r.pendingChild
      ? { pendingChild: { phaseId: r.pendingChild.phaseId, childRunId: r.pendingChild.childRunId } }
      : {}),
    ...(r.pendingBranches
      ? {
          pendingBranches: {
            phaseId: r.pendingBranches.phaseId,
            branches: r.pendingBranches.branches.map((b) => ({
              id: b.id,
              workflow: b.workflow,
              ...(b.childRunId ? { childRunId: b.childRunId } : {}),
              ...(b.status ? { status: b.status } : {}),
              ...(b.costUsd !== undefined ? { costUsd: b.costUsd } : {}),
            })),
          },
        }
      : {}),
    currentStageStartedAt: r.currentStageStartedAt,
    ...(r.pauseRequested ? { pauseRequested: true } : {}),
    ...(r.operatorMessages?.length ? { messages: r.operatorMessages } : {}),
    ...(r.pendingDiffstat ? { diffstat: r.pendingDiffstat } : {}),
    outputArtifactName: fileOutput?.from,
    costUsd,
  };
}

function loopRunToView(r: LoopRun, projectNames: ProjectNameMaps): TaskRun {
  const status: TaskRun["status"] =
    r.status === "paused-limit"
      ? "paused-limit"
      : r.status === "parked"
        ? "parked"
        : r.status === "failed"
          ? "error"
          : r.status === "done"
            ? "done"
            : r.status === "interrupted"
              ? "interrupted"
              : "running";
  return {
    runId: r.loopRunId,
    kind: "loop",
    owner: r.loopId,
    status,
    pct: null,
    title: "",
    prompt: r.currentIteration != null ? `iterace ${r.currentIteration + 1}` : "",
    project: resolveSandboxProjectLabel(r.projectPath, projectNames),
    startedAt: r.startedAt,
    logBase: null,
    taskId: r.taskId,
    resumeAt: r.resumeAt,
    limitResumeCycles: r.limitResumeCycles,
    loopId: r.loopId,
    iterations: r.iterations,
    loopParked: r.parked,
    loopParkedReason: r.parkedReason,
  };
}

/** The PR a PR-action task was born from: first present stamp wins. */
function sourcePrOf(task: ScheduledTask): TaskRunSourcePr | undefined {
  const stamps = [
    ["review", task.prReview],
    ["rebase", task.prRebase],
    ["address-comments", task.prAddressComments],
    ["fix-ci", task.prFixCi],
    ["ci-triage", task.prCiTriage],
  ] as const;
  for (const [kind, stamp] of stamps) {
    if (stamp) return { kind, repo: stamp.repo, number: stamp.number, url: stamp.url };
  }
  return undefined;
}

function enrichRunWithTask(
  run: TaskRun,
  tasksById: ReadonlyMap<string, ScheduledTask>,
  pendingTaskIds: ReadonlySet<string>,
): TaskRun {
  if (!run.taskId) return run;
  const task = tasksById.get(run.taskId);
  if (!task) return run;
  // A finished run whose task still holds a PR-inbox gate (review post, rebase
  // force-push, review-fix push) is waiting on the operator, not done. The pending
  // approval itself counts too: the stamp lands only after the approval exists, so a
  // refetch triggered by `approval-requested` may see the approval but not the stamp yet.
  const gated =
    [task.prReview, task.prRebase, task.prAddressComments, task.prFixCi, task.prCiTriage].some(
      (gate) => gate?.state === "awaiting-approval",
    ) || pendingTaskIds.has(task.id);
  // An operator "continue" waiting for a run slot reads as queued on the run itself.
  const continuing = task.status === "queued" && task.continueRun?.runRef === run.runId;
  const sourcePr = sourcePrOf(task);
  return {
    ...run,
    ...(sourcePr ? { sourcePr } : {}),
    ...(task.automationId ? { automationId: task.automationId } : {}),
    ...(task.goalId ? { goalId: task.goalId } : {}),
    ...(gated && run.status === "done" ? { status: "awaiting-approval" as const } : {}),
    // Only on the task's current run: an earlier, restarted one is just history.
    ...(task.stuck && task.runRef === run.runId ? { stuck: task.stuck } : {}),
    ...(continuing ? { status: "queued" as const } : {}),
    taskTitle: task.title || task.text,
    taskText: task.text,
    taskOutcome: task.outcome?.status,
    taskOutcomeSummary: task.outcome?.summary,
    taskOutcomeFinishedAt: task.outcome?.finishedAt,
    taskOutputKind: task.output?.type,
    // The structured PR result (url + line totals) when the task's `pr` output opened a
    // PR — what makes the detail render the compact link + coloured `+/−` surface.
    ...(task.outcome?.pr ? { prOutput: task.outcome.pr } : {}),
    // The per-file diffstat: the PR-gate park's would-publish one (already on the run)
    // wins, else the published PR's rows.
    ...(!run.diffstat && task.outcome?.pr?.files
      ? {
          diffstat: {
            files: task.outcome.pr.files,
            additions: task.outcome.pr.additions,
            deletions: task.outcome.pr.deletions,
          },
        }
      : {}),
    attachments: task.attachments,
    // Phase 65: carried alongside `attachments` so the detail can build the
    // open-file serve URL (`GET /api/tasks/attachments/:setId/:name`).
    ...(task.attachmentSetId ? { attachmentSetId: task.attachmentSetId } : {}),
    // F2c: the switchboard's stage-1 classification trace, enriched onto the run
    // exactly like every other task-sourced field here — read-model-only.
    ...(task.classification ? { classification: task.classification } : {}),
    // The engagement id lives on the scheduled task; agent/workflow/loop run
    // views don't carry it themselves, so join it in here (scheduled rows set it
    // directly). This is what lets the feed be filtered by project and the project
    // detail summarise its runs. Runs with no owning task (e.g. a self-dev loop)
    // simply keep no projectId and fall outside every project filter.
    ...(task.projectId ? { projectId: task.projectId } : {}),
    // The roadmap issue this run was released for (the reverse of
    // `RoadmapItem.runs[].taskId`, written by the gate). Paired with `projectId`
    // above it is the whole address the detail needs to link back to the issue —
    // no roadmap-store read here, which would close a module cycle (the roadmap
    // module already depends on tasks). The label rides along so a deleted or
    // renamed item still renders as what it was at release time.
    ...(task.roadmapItemId ? { roadmapItemId: task.roadmapItemId } : {}),
    ...(task.roadmapItemLabel ? { roadmapItemLabel: task.roadmapItemLabel } : {}),
    // ZB-04a / O-06 — the department this run's dispatched unit belongs to,
    // stamped on the task record at dispatch time. Drives spend-by-department and
    // activity/archive department filters.
    ...(task.department ? { department: task.department } : {}),
  };
}

/**
 * The task's `projectId` (the engagement FK) is the authoritative source for a
 * run's project — it wins over the kind-specific `project` label (an agent run's
 * free-form reference, or a workflow/loop run's resolved-path guess) whenever it
 * resolves to a registered project. Runs with no owning task, or whose project was
 * since deleted, keep their existing `project` label unchanged.
 */
function resolveProjectDisplay(run: TaskRun, projectNames: ProjectNameMaps): TaskRun {
  if (!run.projectId) return run;
  const name = projectNames.byId.get(run.projectId);
  return name ? { ...run, project: name } : run;
}

/** Owner id a routed target reads as: the stored definition id, or the orchestrator id. */
function targetOwner(target: TaskTarget | undefined): string {
  if (!target) return "";
  return taskTargetId(target);
}

/** A processor for a scheduled task's chosen target, when it references a stored definition. */
function scheduledProcessor(target: TaskTarget | undefined): Processor | undefined {
  if (!target) return undefined;
  if (target.kind === "agent" || target.kind === "workflow" || target.kind === "loop") {
    return { kind: target.kind, id: target.id, name: target.name };
  }
  return undefined;
}

function scheduledTaskToView(t: ScheduledTask): TaskRun | null {
  if (t.status === "dispatched") return null;
  const status: TaskRun["status"] =
    t.status === "scheduled"
      ? "scheduled"
      : t.status === "queued"
        ? "queued"
        : t.status === "held"
          ? "held"
          : t.status === "pending"
            ? "pending"
            : t.status === "cancelled"
              ? "interrupted"
              : "error";
  const processor = scheduledProcessor(t.target);
  const sourcePr = sourcePrOf(t);
  return {
    runId: t.id,
    kind: "scheduled",
    owner: targetOwner(t.target),
    status,
    pct: null,
    title: t.title,
    prompt: t.text,
    project: "",
    startedAt: new Date(t.scheduledAt).toISOString(),
    logBase: null,
    ...(processor ? { processor } : {}),
    projectId: t.projectId,
    // A roadmap release that got queued/held (rather than dispatching straight
    // away) is still the issue's run — it must carry the back-ref too, or the
    // link would blink out exactly while the operator is waiting on a slot.
    roadmapItemId: t.roadmapItemId,
    roadmapItemLabel: t.roadmapItemLabel,
    ...(sourcePr ? { sourcePr } : {}),
    ...(t.automationId ? { automationId: t.automationId } : {}),
    ...(t.goalId ? { goalId: t.goalId } : {}),
    heldReason: t.heldReason,
    ...(t.stuck ? { stuck: t.stuck } : {}),
    approvalId: t.approvalId,
    deferredLimit: t.deferredReason === "limit",
  };
}
