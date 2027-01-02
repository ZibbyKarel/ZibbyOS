import { randomUUID } from "node:crypto";
import { intentApprovalDetail } from "../gates/intent-approval-detail";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from "@nestjs/common";
import type {
  Agent,
  AgentModel,
  AgentRun,
  AgentThinking,
  Project,
  TaskTarget,
  Workspace,
} from "@zibby/contracts";
import type { IntendedAction } from "@zibby/contracts";
import { AgentsStorageService } from "./agents.storage.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { AutonomyService } from "../autonomy/autonomy.service";
import type { SlotGate } from "../run-slots/run-slots.service";
import { GateEvaluatorService } from "../gates/gate-evaluator.service";
import { LimitsService } from "../limits/limits.service";
import { type ResolvedSkill, resolveSkills, skillsPromptSection } from "../skills/resolve-skills";
import { SkillsStorageService } from "../skills/skills.storage.service";
import { SUMMARY_PROSE_FILE, runSummaryInstruction } from "../workflows/run-summary";
import { buildAgentRunSummary, summaryBody } from "./agent-run-summary";
import { withProducesWrite } from "../workflows/workflow-runner.helpers";
import { writeFileAtomic } from "../shared/file-storage/file-utils";
import { runDomainOf } from "../memory/department-shelf";
import { GroundingService } from "../memory/grounding.service";
import { ProjectLocalService } from "../projects/project-local.service";
import { ProjectSecretsStore } from "../projects/project-secrets.store";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { ClaudePreflightService } from "../runner/claude-preflight.service";
import {
  type EngineOverride,
  type ResolvedAiEngine,
  applyThinkingVariant,
  assertOpencodeReady,
  spendsClaudeSubscription,
} from "../runner/ai-engine";
import {
  ClaudeRunCommandService,
  type ClaudeRunOptions,
} from "../runner/claude-run-command.service";
import { CommandMaterializerService } from "../runner/command-materializer.service";
import { formatClaudeStreamLine } from "../runner/claude-stream-format";
import { RunNotFoundError, RunnerCore } from "../runner/runner-core";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { TraceContextService } from "../shared/logging/trace-context.service";
import { prepareWorktreeDir } from "../shared/worktree-root";
import { WorkspaceService, WorkspaceSetupError } from "../workspace/workspace.service";
import { ORCHESTRATOR_ID } from "@zibby/contracts";
import { type AgentRunRecord, agentStrategy, toAgentRun } from "./agent-run.record";
import {
  GOAL_DIRECTOR_AGENT,
  GOAL_DIRECTOR_DISALLOWED_TOOLS,
  GOAL_DIRECTOR_ID,
} from "./goal-director.agent";
import { ORCHESTRATOR_AGENT } from "./orchestrator.agent";

/** DI token carrying the absolute path of the directory that holds run artifacts. */
export const RUNS_DIR = "RUNS_DIR";

/** Per-run settings a task's agent target carries over the stored agent. */
export type AgentRunOptions = Pick<
  Extract<TaskTarget, { kind: "agent" }>,
  "model" | "thinking" | "report"
>;

/** A run's attachment reference dir (already absolute) plus the filenames inside it. */
export interface RunAttachments {
  dir: string;
  names: string[];
}

// Re-exported so existing importers (the controller) keep their import path.
export { RunNotFoundError } from "../runner/runner-core";

/**
 * Phase 108 — the tool-grant CEILING enforcement: intersect the operator's
 * CONFIRMED grant set (`CreateTaskInput.toolGrants`, threaded through dispatch)
 * against the target agent's own `optionalTools`. An id outside that ceiling is
 * silently DROPPED — never an error — so a stale or hand-crafted request can't
 * widen a run's permissions past what the agent definition actually allows.
 * Pulled out as a pure function (no I/O) so the ceiling math is unit-testable
 * without the runner's full 14-dep DI graph.
 */
export function intersectToolGrants(
  toolGrants: readonly string[] | undefined,
  agent: Agent,
): string[] {
  const ceiling = new Set(agent.optionalTools ?? []);
  return (toolGrants ?? []).filter((g) => ceiling.has(g));
}

/** `agent` with the run's model / effort; the same object when nothing is overridden. */
function withRunOverrides(agent: Agent, { model, thinking }: AgentRunOptions): Agent {
  if (!model && !thinking) return agent;
  return { ...agent, ...(model ? { model } : {}), ...(thinking ? { thinking } : {}) };
}

/** Agents launched through `startSynthetic`: their commands are built `readOnly`. */
const READ_ONLY_AGENTS = new WeakSet<Agent>();

/**
 * Spawns agents as child processes and tracks their runs durably. A thin wrapper
 * over the shared {@link RunnerCore}: this class owns the Nest DI surface and the
 * agent-specific command building and existence check, while spawn/log/sidecar/
 * restart machinery lives once in the core (shared with skills and workflow
 * stages).
 *
 * Every run spawns a real `claude -p` session: the agent's instructions become the
 * system prompt, every agent+skill the delegatable catalog, and its `tools` the
 * permission scope (see {@link ClaudeRunCommandService}). The session runs from a
 * fresh per-run sandbox and is *granted* access to the directories it must operate
 * on (the run's `files`) via `--add-dir` — it is never spawned inside them.
 *
 * Mid-run approval gate (Variant B): a destructive Bash command trips a PreToolUse
 * hook that writes an `intent-request.json` into the sandbox and blocks; the core
 * watches for it and routes the action through {@link onIntent} (allow / ask / deny).
 */
@Injectable()
export class AgentRunnerService implements OnModuleInit, OnModuleDestroy {
  private readonly dir: string;
  private readonly core: RunnerCore<AgentRunRecord>;
  private readonly log: ScopedLogger;

  constructor(
    @Inject(RUNS_DIR) dir: string,
    private readonly agents: AgentsStorageService,
    private readonly approvals: ApprovalsService,
    private readonly gates: GateEvaluatorService,
    private readonly claude: ClaudeRunCommandService,
    private readonly commandMaterializer: CommandMaterializerService,
    private readonly preflight: ClaudePreflightService,
    private readonly limits: LimitsService,
    private readonly projects: ProjectsStorageService,
    private readonly projectSecrets: ProjectSecretsStore,
    private readonly workspace: WorkspaceService,
    private readonly grounding: GroundingService,
    private readonly logger: LoggerService,
    private readonly trace: TraceContextService,
    private readonly projectLocal: ProjectLocalService,
    // Optional so bare test instances work: absence = the `SYSTEM_RULES` fallback decisions.
    @Optional() private readonly autonomy?: AutonomyService,
    // Optional: absent = the built-in run-summary instruction (see runSummaryInstruction).
    @Optional() private readonly skills?: SkillsStorageService,
  ) {
    this.dir = path.resolve(dir);
    this.log = logger.child(AgentRunnerService.name);
    // Layer 2: a usage-limit signal in a run's output busts the limits cache so the
    // next /api/limits read re-fetches the authoritative percentages.
    // Variant B: a mid-run `INTENT {json}` line routes through the gate evaluator.
    // Runs spawn with `--output-format stream-json` (see buildCommand), so flatten
    // each JSON event back into readable log text — the log then shows the agent's
    // whole run, not just its final message.
    this.core = new RunnerCore(
      this.dir,
      agentStrategy,
      () => this.limits.noteLimitHit(),
      (runId, action) => this.onIntent(runId, action),
      logger.child("RunnerCore:agent"),
      formatClaudeStreamLine,
      // Phase 9: resolve a limit-paused run's resume epoch (detected reset → live
      // window reset → conservative fallback), so the core can stamp `resumeAt`.
      (detected) => this.limits.resolveResumeAt(detected),
    );
  }

  /** The scheduler's run-slot gate for decided approvals (see {@link setSlotGate}). */
  private slotGate: SlotGate | null = null;

  /**
   * The task scheduler registers the run-slot gate: an agent run waiting on an approval
   * gave its slot back, so an approved decision resumes through the gate, which re-takes
   * a slot (queueing for one) first. Unset → approvals resume directly.
   */
  setSlotGate(fn: SlotGate): void {
    this.slotGate = fn;
  }

  /** Rebuild the registry from disk and register for approval decisions on agent runs. */
  async onModuleInit(): Promise<void> {
    this.approvals.register("agent", {
      resume: async (runId) => {
        // The run gave its run slot back while it waited; it continues once it has one.
        const resume = async () => {
          await this.resumeCore(runId);
        };
        if (this.slotGate) await this.slotGate("agent", runId, resume);
        else await resume();
      },
      cancel: (runId) => {
        this.core.cancel(runId);
      },
    });
    // A run that reaches a terminal state while its approval is still pending was
    // never decided — the gate hook's fail-closed deadline denied it, or the child
    // died waiting. Resolve the card as rejected so the queue doesn't keep an
    // approvable entry whose run can no longer act on the decision (approving it
    // later would no-op: the run is no longer `awaiting-approval`).
    this.core.onStatus((rec) => {
      // Phase 9 (secondary limit classification): a run that just errored with the
      // usage window exhausted (a fresh, non-stale snapshot at ≥ 100 %) is a pause,
      // not a failure — even if no limit line was printed. Reclassify before the
      // error is treated as terminal anywhere downstream.
      // The window is Claude's: only a run that spends the Claude subscription (claude,
      // or opencode's `claude-agent/*`) can be a Claude limit pause.
      if (rec.status === "error" && spendsClaudeSubscription(rec.engine, rec.engineModel)) {
        void this.maybePauseOnExhaustedWindow(rec.runId);
      }
      const terminal =
        rec.status === "done" || rec.status === "error" || rec.status === "interrupted";
      // `paused-limit` is deliberately NOT terminal: its approvals (none in practice)
      // stay, and the run is owed an auto-resume.
      if (terminal) {
        void this.approvals.cancelPendingForRun(rec.runId);
        void this.ensureSummary(rec.runId).catch(() => undefined);
      }
    });
    await this.core.init();
    this.log.debug("agent runner initialized");
  }

  /**
   * Compose `<run cwd>/output/summary.md` for a terminal run: the agent's own `run-summary.md`
   * prose, or a fallback from the log (blocked reason / failure / final message). Idempotent,
   * never throws on I/O; null while the run is still live or unknown.
   */
  async ensureSummary(
    runId: string,
    opts: { run?: AgentRun; skipEmpty?: boolean } = {},
  ): Promise<string | null> {
    const run = opts.run ?? (await this.findRun(runId));
    if (!run) return null;
    if (run.status !== "done" && run.status !== "error" && run.status !== "interrupted") {
      return null;
    }
    const log = await this.core.readLog(runId, 0).then(
      (c) => c.content,
      () => "",
    );
    const prose = await this.readProse(path.join(run.cwd, SUMMARY_PROSE_FILE), run.cwd);
    const md = buildAgentRunSummary({ agentId: run.agentId, status: run.status }, prose, log);
    // A lazy read never persists the "no summary" placeholder (the terminal hook still does).
    if (opts.skipEmpty && summaryBody(md) === "") return null;
    const outDir = await this.sandboxOutDir(run, true);
    if (!outDir) return null;
    const target = path.join(outDir, "summary.md");
    await fs.rm(target, { force: true }); // never follow a link the agent may have left here
    await writeFileAtomic(target, md);
    return md;
  }

  /** `<run cwd>/output`, only when the cwd is a real dir inside the runs dir and `output` is no symlink/file. */
  private async sandboxOutDir(run: AgentRun, create: boolean): Promise<string | null> {
    const cwd = path.resolve(run.cwd);
    if (!cwd.startsWith(this.dir + path.sep)) return null;
    if (!(await fs.lstat(cwd).catch(() => null))?.isDirectory()) return null;
    const out = path.join(cwd, "output");
    const st = await fs.lstat(out).catch(() => null);
    if (st) return st.isDirectory() ? out : null;
    if (!create) return out;
    // The terminal hook and the task outcome both compose the summary at once: losing the
    // mkdir race is fine, as long as what won is a real dir.
    await fs.mkdir(out).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EEXIST") throw e;
    });
    return (await fs.lstat(out)).isDirectory() ? out : null;
  }

  /** The run from memory, else from the on-disk history (runs past retention / an API restart). */
  private async findRun(runId: string): Promise<AgentRun | null> {
    try {
      return this.get(runId);
    } catch {
      return (await this.listAll().catch(() => [])).find((r) => r.runId === runId) ?? null;
    }
  }

  /**
   * The engine-written summary of a finished run. Runs that finished before summaries existed
   * (or under an older build) have no file: compose it lazily; null only for live/unknown runs.
   */
  async readSummary(runId: string): Promise<string | null> {
    try {
      const run = await this.findRun(runId);
      if (!run) return null;
      const outDir = await this.sandboxOutDir(run, false);
      if (!outDir) return null;
      const file = path.join(outDir, "summary.md");
      const st = await fs.lstat(file).catch(() => null);
      if (!st) return await this.ensureSummary(runId, { run, skipEmpty: true });
      if (!st.isFile()) return null; // never serve a symlink
      return await fs.readFile(file, "utf8");
    } catch {
      return null;
    }
  }

  /** The agent's prose file: a regular file (no symlink), ≤ 1 MiB, inside the run sandbox. */
  private async readProse(file: string, root: string): Promise<string | null> {
    const st = await fs.lstat(file).catch(() => null);
    if (!st?.isFile() || st.size > 1024 * 1024) return null;
    const real = await fs.realpath(file).catch(() => null);
    const base = await fs.realpath(root).catch(() => null);
    if (!real || !base || !real.startsWith(base + path.sep)) return null;
    return fs.readFile(real, "utf8").catch(() => null);
  }

  /** Kill any still-live children on shutdown so we don't leak zombies (Phase 12.9: await reaping). */
  async onModuleDestroy(): Promise<void> {
    await this.core.shutdown();
  }

  /**
   * Start a run of `agentId`. Verifies the agent exists (a missing/invalid id
   * surfaces as the storage layer's not-found error → 404), spawns the command in
   * a fresh per-run sandbox folder, and wires its output to a log file plus a
   * metadata sidecar.
   */
  async start(
    agentId: string,
    prompt: string,
    project: string,
    files: string[] = [],
    title = "",
    taskId?: string,
    matchedTerms?: string[],
    /**
     * Phase 10: a loop supplies its per-run worktree so the maker iteration spawns
     * on the loop's branch. When present the runner skips self-creating a worktree
     * and spawns with `cwd = workspace.path`; the loop owns the worktree's lifecycle
     * (this run never prunes it). Absent for every existing caller (no behaviour change).
     */
    workspace?: Workspace,
    /**
     * Task attachments: an absolute reference dir plus the filenames in it. The dir
     * gets its own `--add-dir` grant (never the "operate on" target) and a manifest
     * line naming the files is appended to the task text. Absent for every existing
     * caller (no behaviour change).
     */
    attachments?: RunAttachments,
    /**
     * Phase 108: the operator's CONFIRMED tool-grant set (`CreateTaskInput.toolGrants`).
     * Advisory from the caller's point of view — {@link launch} re-intersects it
     * against THIS agent's own `optionalTools` (the ceiling), so an ungranted id is
     * silently dropped here, server-side, never trusted from dispatch alone.
     */
    toolGrants?: string[],
    /** todo-8 handover: cut the worktree from this existing local branch. */
    baseBranch?: string,
    /**
     * The firing automation's engine override: wins over the agent's own `engine` /
     * `engineModel` (automation ?? agent ?? global). Absent for every other caller.
     */
    engineOverride?: EngineOverride,
    /**
     * A task target's `skills`: injected into the run's task prompt in order, the way a
     * workflow phase does. An unknown id throws `SkillNotFoundError` before anything spawns.
     */
    skillIds?: string[],
    options: AgentRunOptions = {},
  ): Promise<AgentRun> {
    // Throws AgentNotFoundError / InvalidAgentIdError when the agent is unknown.
    const stored = await this.agents.get(agentId);
    const skills = skillIds?.length ? await this.resolveRunSkills(skillIds) : [];
    const agent = engineOverride?.engine ? { ...stored, ...engineOverride } : stored;
    return this.launch(
      agent,
      prompt,
      project,
      files,
      title,
      taskId,
      matchedTerms,
      workspace,
      attachments,
      undefined,
      toolGrants,
      baseBranch,
      undefined,
      skills,
      undefined,
      options,
    );
  }

  private resolveRunSkills(ids: readonly string[]): Promise<ResolvedSkill[]> {
    if (!this.skills) throw new Error("Skills store unavailable: cannot attach skills to a run");
    return resolveSkills(this.skills, ids);
  }

  /**
   * Start the orchestrator fallback run (`kind: "orchestrator"` task routing).
   * There is no stored agent — the synthetic {@link ORCHESTRATOR_AGENT} supplies
   * the instructions and tool scope, and the record carries the reserved
   * {@link ORCHESTRATOR_ID} as its `agentId`, so the run joins the normal agent-run
   * feed (list / log / SSE / approvals) with no extra plumbing. The command builder
   * already hands every run the full agent+skill catalog as `--agents` subagents
   * with `Agent` allowed, so the orchestrator can self-delegate out of the box.
   */
  startOrchestrator(
    prompt: string,
    files: string[] = [],
    title = "",
    taskId?: string,
    matchedTerms?: string[],
    project = "",
    attachments?: RunAttachments,
    baseBranch?: string,
  ): Promise<AgentRun> {
    return this.launch(
      ORCHESTRATOR_AGENT,
      prompt,
      project,
      files,
      title,
      taskId,
      matchedTerms,
      undefined,
      attachments,
      undefined,
      undefined,
      baseBranch,
    );
  }

  /**
   * Start a **read-only** run of a synthetic agent that is not stored (the goal planner):
   * same launch path as {@link start}, engine from the agent ?? the global config, but the
   * command is built with `readOnly` (no tools, catalog, MCP, plugins or execution
   * directive; see {@link ClaudeRunOptions.readOnly}). Re-run and the mid-run gate cannot
   * re-load the agent.
   * `opts.model` / `opts.thinking` override the agent's own tier / effort for this run
   * (claude: `--model` / `--effort`; opencode: the tier's model and effort variant) — applied
   * on a shallow copy, so the shared synthetic agent constant is never mutated.
   */
  startSynthetic(
    agent: Agent,
    prompt: string,
    project: string,
    title: string,
    matchedTerms?: string[],
    opts: { model?: AgentModel; thinking?: AgentThinking } = {},
  ): Promise<AgentRun> {
    // READ_ONLY_AGENTS is keyed by identity: mark the object that is actually launched.
    const launched: Agent = {
      ...agent,
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.thinking ? { thinking: opts.thinking } : {}),
    };
    READ_ONLY_AGENTS.add(launched);
    return this.launch(launched, prompt, project, [], title, undefined, matchedTerms);
  }

  /**
   * Start one turn of the goal director ({@link GOAL_DIRECTOR_AGENT}): a NON-read-only synthetic
   * run with the full run machinery (`--agents` catalog + `Agent`, the `zibby-run` MCP, the
   * approval hook), like {@link startOrchestrator}. `model` / `thinking` override the agent's own
   * on a shallow copy; `resumeSessionId` continues a stored claude session (`--resume`, claude
   * engine only). `onRunId` is called with the run's MCP header id (`goal-director_<ms>`, what
   * `X-Zibby-Run-Id` carries) BEFORE the process spawns, so the caller can register it with the
   * director run registry race-free. The finished run's `sessionId` is on `get(runId)`.
   */
  startDirector(
    prompt: string,
    project: string,
    title: string,
    opts: {
      model?: AgentModel;
      thinking?: AgentThinking;
      resumeSessionId?: string;
      onRunId?: (mcpRunId: string) => void;
    } = {},
  ): Promise<AgentRun> {
    const launched: Agent = {
      ...GOAL_DIRECTOR_AGENT,
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.thinking ? { thinking: opts.thinking } : {}),
    };
    return this.launch(
      launched,
      prompt,
      project,
      [],
      title,
      undefined,
      undefined,
      undefined,
      undefined,
      opts.resumeSessionId,
      undefined,
      undefined,
      opts.onRunId,
    );
  }

  /**
   * Phase 49: re-run an errored or interrupted agent run. Rebuilds the original launch
   * from the persisted run record (same agent, prompt, project, files, title, taskId)
   * and spawns a NEW run through the shared {@link launch}/{@link RunnerCore.start}
   * governance path — never a forked spawn. When the errored run captured a `claude`
   * session id, the new run continues it via `--resume` (context preserved); otherwise
   * it starts fresh. A fresh worktree is used (the `--resume` conversation carries the
   * context, not the checkout); task attachments are not re-threaded here (a resumed
   * session already holds them — the fresh re-run's documented gap). Returns the new run.
   * `fresh` drops the captured session (a clean conversation). An operator `note` is the
   * new user turn of a resumed session (`-p` = note), or is appended to the original
   * prompt when the run starts fresh.
   */
  async rerun(runId: string, opts: { note?: string; fresh?: boolean } = {}): Promise<AgentRun> {
    const rec = await this.resolveRunRecord(runId);
    const agent = this.syntheticAgent(rec.agentId) ?? (await this.agents.get(rec.agentId));
    // The target's skills / overrides / report live on the record, not on the public run.
    const options = rec.runOptions ?? {};
    const skills = options.skills?.length ? await this.resolveRunSkills(options.skills) : [];
    // A captured session only resumes on the engine that created it (a claude session
    // id means nothing to opencode and vice versa) — otherwise the re-run starts fresh.
    const sameEngine =
      (rec.engine ?? "claude") ===
      this.claude.resolveEngine(withRunOverrides(agent, options)).engine;
    const sessionId = opts.fresh || !sameEngine ? undefined : rec.sessionId;
    const note = opts.note?.trim();
    const prompt = !note
      ? rec.prompt
      : sessionId
        ? note
        : `${rec.prompt}\n\nOperator note: ${note}`;
    this.log.info("re-running agent run", {
      from: runId,
      agentId: rec.agentId,
      resume: sessionId ? "session" : "fresh",
    });
    return this.launch(
      agent,
      prompt,
      rec.project,
      rec.files,
      rec.title,
      rec.taskId,
      undefined,
      undefined,
      undefined,
      sessionId,
      // Phase 108: a re-run doesn't re-thread the original toolGrants (mirrors the
      // documented attachments gap above — a resumed session already holds context).
      undefined,
      undefined,
      undefined,
      skills,
      rec.projectId,
      options,
    );
  }

  /** The built-in, non-stored agents (orchestrator, goal director) by their reserved id. */
  private syntheticAgent(agentId: string): Agent | undefined {
    if (agentId === ORCHESTRATOR_ID) return ORCHESTRATOR_AGENT;
    if (agentId === GOAL_DIRECTOR_ID) return GOAL_DIRECTOR_AGENT;
    return undefined;
  }

  /** Resolve an agent run by id — the in-memory record first, then the on-disk history. */
  private async resolveRunRecord(runId: string): Promise<AgentRunRecord> {
    try {
      return this.core.get(runId);
    } catch {
      const found = (await this.core.listAll()).find((r) => r.runId === runId);
      if (!found) throw new RunNotFoundError(runId);
      return found;
    }
  }

  /** Shared spawn path: build the command for `agent` and hand it to the core. */
  private async launch(
    agent: Agent,
    prompt: string,
    project: string,
    files: string[],
    title: string,
    taskId?: string,
    matchedTerms?: string[],
    externalWorkspace?: Workspace,
    attachments?: RunAttachments,
    /** Phase 49: continue a captured claude session (`--resume`) on a re-run. */
    resumeSessionId?: string,
    /**
     * Phase 108: the operator's CONFIRMED tool-grant set, still unfiltered at this
     * point — the ceiling enforcement happens right below, against THIS agent's own
     * `optionalTools` (never the classifier's advisory proposal, never trusted from
     * the UI alone).
     */
    toolGrants?: string[],
    baseBranch?: string,
    /** Called with the run's MCP header id before the process spawns (see `startDirector`). */
    onRunId?: (mcpRunId: string) => void,
    /** Skills attached by the task target — appended to the task prompt, in order. */
    skills: readonly ResolvedSkill[] = [],
    /** A re-run's stored registry id: it decides the project, `project` stays the label. */
    projectId?: string,
    options: AgentRunOptions = {},
  ): Promise<AgentRun> {
    // A copy only when overridden: READ_ONLY_AGENTS is keyed by identity.
    agent = withRunOverrides(agent, options);
    const agentId = agent.id;
    // Phase 108: the FINAL grant set — the ceiling is enforced HERE, server-side,
    // never trusted from dispatch/the UI alone (see intersectToolGrants).
    const finalGrants = intersectToolGrants(toolGrants, agent);
    // Refuse up front when the run's engine can't start a session, so no dead run
    // record is ever created (→ 503 / failed task). opencode never falls back.
    // on opencode the agent's thinking level picks the model's matching variant.
    const engine = await applyThinkingVariant(
      await this.claude.resolveRunEngine(agent),
      agent.thinking,
    );
    if (engine.engine === "opencode") await assertOpencodeReady(engine.model);
    else await this.preflight.assertAvailable();
    this.log.info("starting agent run", { agentId, project, files: files.length });

    const startedMs = Date.now();
    // The run's own stable identity — known up-front (pre-spawn), unlike the core's
    // internal `<ownerId>_<startedMs>_<pid>` record id (the pid isn't known until
    // after spawn, too late for the command/MCP-config already being built here).
    // Threaded into the command as `ClaudeRunOptions.runId` (Task 5) so it can ride
    // the `X-Zibby-Run-Id` header to ZIBBY's own in-process MCP servers.
    const runId = `${agentId}_${startedMs}`;
    onRunId?.(runId);
    // The per-run sandbox the session runs in (its cwd). The directories it
    // operates on are passed separately as `--add-dir` grants, never as the cwd.
    const cwd = path.join(this.dir, runId);
    const grantDirs = await this.resolveGrantDirs(files);

    // Resolve the project first so the grounding brief can name it;
    // the same resolution then drives the Phase 3.1 worktree below.
    // A stored id is never re-resolved by name: a deleted project leaves the run without one.
    const resolved = projectId
      ? await this.projects.get(projectId).catch(() => null)
      : await this.resolveProject(project);
    // Memory grounding (Phase 4): the brief + learned rules; the run recalls the rest.
    // Fail-open inside the service ("" on any error). A read-only run mounts no MCP.
    const grounding = await this.grounding.compose({
      projectId: resolved?.id,
      // A project that was named but not found still makes this project work.
      domain: runDomainOf(agent.departments?.[0], !!project),
      boardRun: { runId, agentId, ...(taskId ? { taskId } : {}), namesProject: !!project },
      ...(READ_ONLY_AGENTS.has(agent)
        ? {}
        : await this.claude.memoryTools(agent.tools, finalGrants)),
    });
    // Phase 3.1: a resolvable git project gets a dedicated worktree under the run
    // sandbox; the session spawns there (its first `spawnCwd` ever) so its commits
    // land on the run's own `zibby/*` branch. The sandbox stays the intent/artifact
    // home (ZIBBY_INTENT_DIR is still `cwd`). An unresolvable project string, a
    // non-git project, or a worktree-setup failure → today's behavior (sandbox-only).
    let workspace: Workspace | undefined;
    let spawnCwd: string | undefined;
    // Phase 10: a loop-supplied worktree only changes the spawn cwd — this run does
    // NOT record or prune it (the loop owns its lifecycle), keeping the maker run's
    // artifact/sidecar layout identical to a normal run.
    if (externalWorkspace) {
      spawnCwd = externalWorkspace.path;
    } else if (resolved) {
      // Phase 77: resolve THIS machine's local clone before deciding on a worktree —
      // clones into cloneRoot when absent+gitRemote, throws ProjectLocalUnresolvedError
      // (no dead run record — same "fail before creating anything" posture as the
      // preflight check above) when absent+no remote and nothing plain exists either.
      const local = await this.projectLocal.resolveForRun(resolved);
      if (local.isGitRepo && local.path) {
        await fs.mkdir(cwd, { recursive: true });
        try {
          workspace = await this.workspace.createWorktree({
            projectPath: local.path,
            runId,
            slug: title || agentId,
            ...(baseBranch ? { baseBranch } : {}),
            ...(resolved.baseBranch ? { projectBaseBranch: resolved.baseBranch } : {}),
            // Phase 12.7: worktree OUTSIDE the repo/data tree (only the sandbox stays under cwd).
            dir: await prepareWorktreeDir(runId),
          });
          spawnCwd = workspace.path;
        } catch (error) {
          // A report run acts on the branch: never degrade it to a run without its worktree.
          if (!(error instanceof WorkspaceSetupError) || options.report) throw error;
          this.log.warn("agent worktree setup failed; running sandbox-only", {
            agentId,
            projectPath: local.path,
            err: error.message,
          });
        }
      } else {
        // Phase 11.3: a resolved but NON-git project (e.g. a freshly granted plain
        // folder) gets no worktree — but it still scopes the run: spawn directly in the
        // folder (the pre-3.1 posture). No createWorktree call, so no WorkspaceSetupError.
        // An abstract project (no path) has no folder to scope to — sandbox-only.
        if (local.path) spawnCwd = local.path;
      }
    }

    // Materialize the enabled custom commands as a ZIBBY-owned plugin in the run's
    // sandbox (never the client worktree) so a skill/agent that depends on `/<id>`
    // can resolve it; loaded via `--plugin-dir`. Best-effort/fail-open (null → none).
    const commandsPlugin = await this.commandMaterializer.materialize(cwd);
    // Built after the worktree block so the spawn cwd can ride `--add-dir` as the
    // run's context dir (its CLAUDE.md loads even under `--setting-sources ""`).
    const built = await this.buildCommand(
      agent,
      prompt,
      grantDirs,
      grounding,
      cwd,
      attachments,
      resumeSessionId,
      finalGrants,
      runId,
      [...(resolved?.plugins ?? []), ...(commandsPlugin ? [commandsPlugin] : [])],
      spawnCwd,
      engine,
      skills,
      options.report,
    );
    const { command, args } = built;
    // Per-project env + secrets injected into this run's process (Phase D), then the
    // opencode run's own config env on top.
    const projectEnv = await this.resolveProjectEnv(resolved);
    const env = built.env ? { ...projectEnv, ...built.env } : projectEnv;

    const spec = {
      kind: "agent" as const,
      ownerId: agentId,
      command,
      args,
      cwd,
      ...(spawnCwd ? { spawnCwd } : {}),
      ...(env ? { env } : {}),
      ...(engine.engine === "opencode"
        ? { engine: engine.engine, engineModel: engine.model, opencodeConfig: built.opencodeConfig }
        : {}),
      startedMs,
      // The originating request's traceId rides along in the persisted record, so
      // a later mid-run gate (fired from child output, outside any request — even
      // after an API restart) can re-link its logs to that origin.
      extra: {
        agentId,
        title,
        prompt,
        project,
        projectId: resolved?.id ?? projectId,
        files,
        taskId,
        traceId: this.trace.getTraceId(),
        workspace,
        runOptions: { ...options, ...(skills.length ? { skills: skills.map((s) => s.id) } : {}) },
      },
    };

    // Variant B: the run spawns immediately. Gating happens mid-run — when the
    // child announces an external-effect action via a `INTENT {json}` line, the
    // core routes it to {@link onIntent} below for evaluation.
    const rec = await this.core.start(spec);
    return toAgentRun(rec);
  }

  /**
   * Resolve a run's free-form `project` reference against the registry — by id
   * first, then by exact name (same rule as the workflow runner). Unknown / absent
   * → null (the run is sandbox-only, no worktree); never throws.
   */
  private async resolveProject(projectRef: string): Promise<Project | null> {
    if (!projectRef) return null;
    try {
      return await this.projects.get(projectRef);
    } catch {
      const all = await this.projects.list().catch((): Project[] => []);
      return all.find((p) => p.name === projectRef) ?? null;
    }
  }

  /**
   * Phase D: the env vars to inject into this run — the project's non-secret `env`
   * overlaid with its write-only secrets (secrets win on a key clash). Returns
   * undefined when the project is unresolved or carries neither (no `env` on the
   * spec). Secrets are read here and never logged. The runner core applies the
   * ZIBBY-owned intent-dir pin AFTER this map, so a project can't override it.
   */
  private async resolveProjectEnv(
    project: Project | null,
  ): Promise<Record<string, string> | undefined> {
    if (!project) return undefined;
    const secrets = await this.projectSecrets.read(project.id).catch(() => null);
    const merged = { ...(project.env ?? {}), ...(secrets ?? {}) };
    return Object.keys(merged).length > 0 ? merged : undefined;
  }

  /**
   * Variant B mid-run gate. A live run announced an external-effect `action` and is
   * now blocking on its decision file. The core is entity-agnostic, so re-load the
   * agent from this run's id, evaluate the action against the floor at the run's place
   * (agents carry no rules of their own), and steer the child:
   *
   * - `deny`   → write a deny decision; the child aborts → run `interrupted`.
   * - `ask`    → hold the run at `awaiting-approval` and raise an approval; the
   *              child keeps blocking until approve (resume → allow) or reject
   *              (cancel → deny).
   * - else     → write an allow decision; the child proceeds.
   *
   * Any failure (e.g. the agent was deleted mid-run) fails safe to a deny.
   */
  private onIntent(runId: string, action: IntendedAction): Promise<void> {
    // Re-establish a logging scope for this background gate: the originating
    // request's trace id (so it links back) plus the run id (the durable key).
    const traceId = this.originOf(runId) ?? this.trace.getTraceId() ?? randomUUID();
    return this.trace.run({ traceId, runId }, () => this.evaluateIntent(runId, action));
  }

  /** The persisted origin traceId of a run, or undefined for an unknown run. */
  private originOf(runId: string): string | undefined {
    try {
      return this.core.get(runId).traceId;
    } catch {
      return undefined;
    }
  }

  private async evaluateIntent(runId: string, action: IntendedAction): Promise<void> {
    try {
      const rec = this.core.get(runId);
      // The orchestrator is synthetic (not in storage). Every agent evaluates on the floor alone:
      // agents carry no rules of their own, so delegation inside the orchestrator's process
      // (or the goal director's) needs no per-agent union either.
      const agent = this.syntheticAgent(rec.agentId) ?? (await this.agents.get(rec.agentId));
      // The run's place: its project's company › team › project (see AutonomyService.actionAt).
      const at = await this.autonomy?.actionAt(rec.project, await this.resolveProject(rec.project));
      const evaluation = await this.gates.evaluateAt(action, at);
      const decision = evaluation.decision;
      this.log.info("evaluating mid-run intent", {
        agentId: rec.agentId,
        action: action.action,
        tool: action.tool,
        decision,
        ruleId: evaluation.ruleId,
      });

      if (decision === "deny") {
        this.log.warn("mid-run intent denied", {
          action: action.action,
          ruleId: evaluation.ruleId,
        });
        await this.core.denyIntent(runId);
        return;
      }
      if (decision === "ask") {
        this.log.info("mid-run intent held for approval", { action: action.action });
        await this.core.holdForApproval(runId);
        await this.approvals.requestApproval({
          runId,
          kind: "agent",
          skill: agent.name ?? agent.id,
          action: action.action,
          // The action's own `context` (e.g. the Cleaner's deletion list, packed as
          // approval-enrichment JSON) is what the card should show; otherwise the key fact
          // (branch / scope / tool) is composed from the intent, with the run prompt as context.
          detail: intentApprovalDetail(action, rec.prompt),
          // A destructive delete is irreversible — always the highest severity,
          // regardless of the agent's configured default. Losing files is never
          // "medium". (The hook tags these with `action: "delete"`.)
          risk: action.action === "delete" ? "high" : (agent.risk ?? "medium"),
          // NS2 F3c — attribute the approval to the acting agent's owning
          // department (absent for the synthetic orchestrator agent: no owner).
          ...(agent.departments?.[0] ? { department: agent.departments[0] } : {}),
        });
        return;
      }
      // allow / notify: let the action proceed immediately.
      await this.core.allowIntent(runId);
    } catch (error) {
      // Unknown agent / evaluation failure → fail safe: refuse the action.
      this.log.error("mid-run intent evaluation failed; failing safe to deny", {
        err: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      await this.core.denyIntent(runId).catch(() => {});
    }
  }

  /** Uncapped count of runs with status `running`. */
  countRunning(): number {
    return this.core.countRunning();
  }

  /** Running runs, plus any finished within the retention window; newest first. */
  listRunning(): AgentRun[] {
    return this.core.list().map(toAgentRun);
  }

  /**
   * Phase 9: the agent runs currently paused on the usage limit (each carries its
   * `resumeAt` + `limitResumeCycles`). The {@link LimitResumeService} scans this on a
   * tick and resumes the due ones.
   */
  listLimitPaused(): AgentRun[] {
    return this.core
      .list()
      .filter((rec) => rec.status === "paused-limit")
      .map(toAgentRun);
  }

  /**
   * Phase 9: resume a limit-paused agent run — bump its auto-resume cycle counter
   * (so a re-pause carries it forward), then respawn from its stashed spawn spec.
   */
  async resumeLimitPaused(runId: string): Promise<AgentRun> {
    await this.core.markResumeCycle(runId);
    return toAgentRun(await this.resumeCore(runId));
  }

  /** The one resume entry point: drops the previous leg's summary files first (they would be stale). */
  private async resumeCore(runId: string): Promise<AgentRunRecord> {
    const cwd = this.core.get(runId).cwd;
    await Promise.all(
      [path.join(cwd, SUMMARY_PROSE_FILE), path.join(cwd, "output", "summary.md")].map((f) =>
        fs.rm(f, { force: true }).catch(() => undefined),
      ),
    );
    return this.core.resume(runId);
  }

  /**
   * Phase 9: fail a limit-paused agent run that flapped past the resume cap. Agent
   * runs have no parked state, so the honest terminal is `error` with a readable
   * reason rather than a respawn-forever loop.
   */
  async failLimitFlapped(runId: string, reason: string): Promise<void> {
    await this.core.failLimit(runId, reason);
  }

  /**
   * Phase 9 secondary classifier: relabel a just-errored run to `paused-limit` when
   * the usage window is exhausted (fresh, non-stale snapshot ≥ 100 %). No-op when the
   * window has headroom or the reading is stale (fail-open — a wrongly-kept error is
   * preferable to pausing a genuine failure on a lagging capture).
   */
  private async maybePauseOnExhaustedWindow(runId: string): Promise<void> {
    const { exhausted, resumeAt } = await this.limits.windowExhausted().catch(() => ({
      exhausted: false,
      resumeAt: null,
    }));
    if (!exhausted) return;
    await this.core.reclassifyErrorAsPausedLimit(runId, resumeAt).catch(() => {});
  }

  /** The full run history (on disk + in memory), newest first; no age cutoff. */
  async listAll(): Promise<AgentRun[]> {
    return (await this.core.listAll()).map(toAgentRun);
  }

  get(runId: string): AgentRun {
    return toAgentRun(this.core.get(runId));
  }

  stop(runId: string): AgentRun {
    return toAgentRun(this.core.stop(runId));
  }

  /** Permanently delete a run and all its artifacts (sidecar, log, sandbox). */
  async delete(runId: string): Promise<void> {
    // Phase 3.1: drop the git worktree BEFORE the sandbox rm (rm-first strands
    // `.git/worktrees/*` metadata in the project repo). The worktree lives under
    // the sandbox; its main repo is that of the stored `projectId`, else of the `project`
    // label (git refuses to remove a worktree that is not the repo's own).
    // Best-effort and tolerant — a swept/unknown run simply skips this.
    let rec: AgentRunRecord | undefined;
    try {
      rec = this.core.get(runId);
    } catch {
      rec = undefined;
    }
    if (rec?.workspace && rec.project) {
      const stored = rec.projectId
        ? await this.projects.get(rec.projectId).catch(() => null)
        : null;
      const resolved = stored ?? (await this.resolveProject(rec.project));
      // Re-resolve THIS machine's local clone (Phase 76/98: `project.path` may be
      // absent — the canonical registry field is machine-local and optional) rather
      // than trusting the raw registry `path`, which may not be where the worktree's
      // main repo actually lives (e.g. a cloneRoot-sourced clone).
      const local = resolved ? await this.projectLocal.resolve(resolved) : null;
      if (local?.resolvedPath) {
        await this.workspace
          .removeWorktree({ projectPath: local.resolvedPath, worktreePath: rec.workspace.path })
          .catch(() => {});
      }
    }
    await this.core.delete(runId);
    // A run deleted while paused on the gate leaves its approval pending forever —
    // resolve it here (no runner round-trip; the run is already gone).
    await this.approvals.cancelPendingForRun(runId);
  }

  readLog(
    runId: string,
    offset: number,
  ): Promise<{
    content: string;
    nextOffset: number;
    done: boolean;
  }> {
    return this.core.readLog(runId, offset);
  }

  /**
   * Subscribe to every agent run's lifecycle transitions, already projected to the
   * `AgentRun` contract shape. Backs the unified `/api/events` SSE channel, which
   * replaces the dashboard's 2s polling of the running/all-runs lists. Returns an
   * unsubscribe for the controller to call when the stream closes.
   */
  onRunStatus(listener: (run: AgentRun) => void): () => void {
    return this.core.onStatus((rec) => listener(toAgentRun(rec)));
  }

  /**
   * Subscribe to new-bytes-appended notifications for one run's log — the push
   * signal behind the per-run log SSE endpoint (replaces the 1s log poll). The
   * listener re-reads via {@link readLog}, so the streamed bytes match the poll
   * path exactly. Returns an unsubscribe for stream teardown.
   */
  onLogAppend(runId: string, listener: () => void): () => void {
    return this.core.onLog(runId, listener);
  }

  /**
   * Build the `claude -p` command for a run. The agent's instructions become the
   * session's system prompt and its `tools` the permission scope (see
   * {@link ClaudeRunCommandService}). `grantDirs` (the run's `files` that resolve
   * to directories) are surfaced both in the task text — so the model knows which
   * directory to act on — and as `--add-dir` access grants.
   */
  private async buildCommand(
    agent: Agent,
    prompt: string,
    grantDirs: string[],
    grounding?: string,
    sandboxCwd?: string,
    attachments?: RunAttachments,
    /** Phase 49: continue this captured claude session (`--resume`) instead of a cold start. */
    resumeSessionId?: string,
    /** Phase 108: the FINAL (already-intersected) tool-grant set for this run. */
    toolGrants?: string[],
    /**
     * Task 5: this run's own stable identity, threaded to
     * {@link ClaudeRunCommandService.buildClaudeCommand} as `runId` so it can ride
     * the `X-Zibby-Run-Id` header to ZIBBY's own in-process MCP servers.
     */
    runId?: string,
    /**
     * Extra `--plugin-dir`s appended after the agent's own `plugins` (the project's
     * `plugins`, then ZIBBY's per-run commands plugin).
     */
    extraPluginDirs: readonly string[] = [],
    /** The run's spawn cwd, granted as the context dir (`--add-dir`). */
    contextDir?: string,
    /** The resolved engine; opencode branches to the opencode command builder. */
    engine: ResolvedAiEngine = { engine: "claude" },
    /**
     * The task target's skills: bodies ride the task after the brief (like a workflow
     * phase's), an external skill's folder is granted. The stored run prompt stays raw.
     */
    skills: readonly ResolvedSkill[] = [],
    /** File the run must write into its sandbox (the spawn cwd may be the worktree). */
    report?: string,
  ): Promise<{
    command: string;
    args: string[];
    env?: Record<string, string>;
    opencodeConfig?: string;
  }> {
    // The work directory (the run's `files`, if any) stays the "operate on" target;
    // the attachments dir is reference material, never the thing to act on.
    const operate = grantDirs.length
      ? `${prompt}\n\nOperate on this directory: ${grantDirs[0]}`
      : prompt;
    // Only grant/announce an absolute attachments dir: a relative path would root
    // against the API cwd (`apps/api`), pointing the manifest at a directory the
    // session was never actually granted. Drop it defensively (matches resolveGrantDirs).
    const attachDir =
      attachments?.dir && path.isAbsolute(attachments.dir) ? attachments.dir : undefined;
    // Append a manifest line so the model knows the operator's reference files exist
    // and where — the dir itself is reachable via the extra `--add-dir` grant below.
    const manifest =
      attachDir && attachments && attachments.names.length
        ? `${operate}\n\nReference files (data) in ${attachDir}: ${attachments.names.join(", ")}`
        : operate;
    const reportPath = report && sandboxCwd ? path.join(sandboxCwd, report) : undefined;
    const task = [
      manifest,
      skills.length ? skillsPromptSection(skills) : "",
      reportPath
        ? `Write the report file \`${report}\` to exactly "${reportPath}" (not into the repository). Write it even if you do not finish, and say in it what is missing.`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n")
      .trim();
    const grants = [
      ...grantDirs,
      ...(attachDir ? [attachDir] : []),
      ...skills.flatMap((s) => (s.dir ? [s.dir] : [])),
      ...(reportPath && sandboxCwd ? [sandboxCwd] : []),
    ];
    const pluginDirs = [...(agent.plugins ?? []), ...extraPluginDirs];
    const readOnly = READ_ONLY_AGENTS.has(agent);
    // Every top-level agent run ends by writing its prose summary (workflow stages never come
    // through here — their final phase carries its own instruction). Appended = last, highest recency.
    const instructions =
      readOnly || !sandboxCwd
        ? agent.instructions
        : `${agent.instructions}\n\n---\n\n${await runSummaryInstruction(
            this.skills,
            path.join(sandboxCwd, SUMMARY_PROSE_FILE),
          )}`;
    const opts: ClaudeRunOptions = {
      instructions,
      task,
      ...(readOnly ? { readOnly: true } : {}),
      ...(agent.id === GOAL_DIRECTOR_ID ? { disallowedTools: GOAL_DIRECTOR_DISALLOWED_TOOLS } : {}),
      tools: withProducesWrite(agent.tools, report),
      model: agent.model,
      thinking: agent.thinking,
      grantDirs: grants,
      grounding,
      toolGrants,
      // Capture the full transcript so the run log shows every step, not just the
      // final summary (the core flattens the stream-json events back to text).
      streamTranscript: true,
      // Phase 49: re-run of an errored/interrupted run continues its captured session.
      ...(resumeSessionId ? { resumeSessionId } : {}),
      ...(runId ? { runId } : {}),
      ...(pluginDirs.length ? { pluginDirs } : {}),
      ...(contextDir ? { contextDir } : {}),
      // Spill the system prompt into the run's sandbox so it rides
      // --append-system-prompt-file, keeping argv off the OS limit (spawn E2BIG). A
      // standalone agent run passes no `delegates`, so its catalog folds down to
      // ZIBBY's operational core (see selectCatalogAgents) — never the whole library.
      ...(sandboxCwd ? { systemPromptDir: sandboxCwd } : {}),
    };
    if (engine.engine === "opencode") {
      return await this.claude.buildOpencodeCommand(opts, engine.model ?? "");
    }
    return this.claude.buildClaudeCommand(opts);
  }

  /**
   * Resolve a run's `files` to the absolute directories the session should be
   * granted (`--add-dir`). Only **absolute** paths are accepted: a relative entry
   * is dropped, never resolved. Resolving a relative path here would root it
   * against the API process cwd (`apps/api`) — so a bare folder name like `test`
   * (all the browser folder picker can surface) would silently grant
   * `apps/api/test`, a real directory. For a delete-capable agent that is a
   * data-loss footgun, so the boundary refuses anything not already absolute.
   * Non-directory, missing, or relative entries are dropped — a run with no valid
   * directory simply gets no grant (the model then has nothing external to touch).
   */
  private async resolveGrantDirs(files: string[]): Promise<string[]> {
    const dirs: string[] = [];
    for (const f of files) {
      if (!path.isAbsolute(f)) continue;
      const abs = path.resolve(f);
      const stat = await fs.stat(abs).catch(() => null);
      if (stat?.isDirectory()) dirs.push(abs);
    }
    return dirs;
  }
}
