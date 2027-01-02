import * as path from "node:path";
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from "@nestjs/common";
import type { AgentRun, NoteDomain, Project, WorkflowRun } from "@zibby/contracts";
import { AgentRunnerService } from "../agents/agent-runner.service";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { WorkflowRunnerService } from "../workflows/workflow-runner.service";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import { matchesAgentRunId } from "../kb/kb-scope.service";
import { summaryBody } from "../agents/agent-run-summary";
import { ScheduledTasksStorageService } from "../tasks/scheduled-tasks.storage.service";
import type { RunProjectResolver } from "./recall.helper";
import type { BoardRun } from "../blackboard/board-run";
import { BlackboardStore } from "../blackboard/blackboard.store";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { fileExists, writeFileAtomic } from "../shared/file-storage/file-utils";
import { runDomainOf, shelfDailyLink } from "./department-shelf";
import { lessonLines } from "./project-lessons";
import { VaultService, localDate } from "./vault.service";
import { isPrimaryInstance } from "../shared/instance-role";

/** Marker file written into a run's cwd once it has been recorded (at-most-once). */
const MARKER = "memory-recorded.json";

/** Agent run statuses that are terminal (the run is finished and won't change). */
const TERMINAL_AGENT = new Set<AgentRun["status"]>(["done", "error", "interrupted"]);
/** Workflow run statuses that are terminal. `parked` is a pause, not an end. */
const TERMINAL_WORKFLOW = new Set<WorkflowRun["status"]>(["done", "failed"]);

/** A longer chain of sub-runs is a loop or a bug. */
const MAX_PARENTS = 10;

/**
 * Writes a durable trace of every finished run into the vault's episodic `raw/daily/`
 * note, and its decisions and lessons into the project note (Phase 4): the second half of the run lifecycle (ground → work → **record**).
 * Mirrors {@link TaskSchedulerService}'s outcome write-back — subscribe to both
 * runners on init, sweep their lists on bootstrap (a run that finished across a
 * restart is rebuilt from disk WITHOUT re-emitting its terminal status, so the
 * subscription alone would miss it).
 *
 * Lives in its own module above Memory/Agents/Workflows: grounding makes
 * Agents/Workflows → Memory an edge, so the recorder (which needs the reverse) can
 * never live inside MemoryModule without a DI cycle.
 *
 * Idempotency is at-most-once: a marker file is written into the run's cwd BEFORE
 * the vault writes, so a crash mid-record loses at most one daily line but can
 * never duplicate one (the daily append has no dedup of its own).
 */
@Injectable()
export class RunRecorderService
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy, RunProjectResolver
{
  private readonly logger = new Logger(RunRecorderService.name);
  private readonly unsubscribers: Array<() => void> = [];

  constructor(
    private readonly vault: VaultService,
    private readonly agentRunner: AgentRunnerService,
    private readonly workflowRunner: WorkflowRunnerService,
    private readonly projects: ProjectsStorageService,
    private readonly agentsStore: AgentsStorageService,
    private readonly workflowsStore: WorkflowsStorageService,
    private readonly tasks: ScheduledTasksStorageService,
    @Optional() private readonly board?: BlackboardStore,
  ) {}

  onModuleInit(): void {
    this.unsubscribers.push(
      this.agentRunner.onRunStatus((run) => {
        if (!TERMINAL_AGENT.has(run.status)) return;
        void this.recordAgent(run);
        this.closeWorking((authorRunId) => matchesAgentRunId(run.runId, authorRunId));
      }),
      this.workflowRunner.onRunStatus((run) => {
        if (!TERMINAL_WORKFLOW.has(run.status)) return;
        void this.recordWorkflow(run);
        this.closeWorking((authorRunId) => authorRunId === run.workflowRunId);
      }),
    );
  }

  /**
   * Sweep both runners for terminal runs that finished without being recorded —
   * the load-bearing path for runs that ended across a restart (init rebuilds them
   * from disk but does not re-emit their terminal status).
   */
  async onApplicationBootstrap(): Promise<void> {
    // A secondary sees the primary's runs read-only; recording them is the primary's job.
    if (!isPrimaryInstance()) return;
    for (const run of this.agentRunner.listRunning()) {
      if (TERMINAL_AGENT.has(run.status)) await this.recordAgent(run);
    }
    for (const run of this.workflowRunner.list()) {
      if (TERMINAL_WORKFLOW.has(run.status)) await this.recordWorkflow(run);
    }
  }

  onModuleDestroy(): void {
    for (const unsub of this.unsubscribers.splice(0)) unsub();
  }

  /** A finished run no longer "works on" anything on the blackboard. */
  private closeWorking(isRun: (authorRunId: string) => boolean): void {
    void this.board
      ?.finishRun(isRun)
      .catch((error) => this.logger.warn(`could not close working records: ${String(error)}`));
  }

  /** Reserve a run for recording: skip if already done, else write the marker first. */
  private async claim(cwd: string): Promise<boolean> {
    const marker = path.join(cwd, MARKER);
    if (await fileExists(marker)) return false;
    try {
      await writeFileAtomic(marker, JSON.stringify({ recordedAt: new Date().toISOString() }));
      return true;
    } catch (error) {
      // A run whose sandbox was already cleaned (deleted run) — nothing to record.
      this.logger.warn(`could not write recorder marker at ${marker}: ${String(error)}`);
      return false;
    }
  }

  private async recordAgent(run: AgentRun): Promise<void> {
    if (!(await this.claim(run.cwd))) return;
    try {
      const projectId = run.projectId ?? (await this.resolveProjectRef(run.project));
      const title = run.title ? ` ${run.title}` : "";
      const link = projectId ? ` · [[${projectId}]]` : "";
      // F4a: an owned run also links its department's shelf — an unowned run (or a
      // lookup failure) is silently skipped, never fails the recording.
      const owner = (await this.agentsStore.get(run.agentId).catch(() => null))?.departments?.[0];
      const shelf = owner ? ` · ${shelfDailyLink(owner)}` : "";
      const lessons = await this.recordLessons(projectId, run.runId, () =>
        this.agentRunner.ensureSummary(run.runId, { run }),
      );
      await this.vault.appendDaily(
        `run ${run.runId} (${run.agentId})${title} → ${run.status}${link}${shelf}${lessons}`,
      );
    } catch (error) {
      this.logger.warn(`failed to record agent run ${run.runId}: ${String(error)}`);
    }
  }

  private async recordWorkflow(run: WorkflowRun): Promise<void> {
    if (!(await this.claim(run.cwd))) return;
    try {
      const projectId = await this.projectOfWorkflow(run);
      const suffix = projectId ? ` · [[${projectId}]]` : "";
      const stages = run.stageRuns.length;
      const outcome = run.runOutcome ? ` (${run.runOutcome})` : "";
      const owner = (await this.workflowsStore.get(run.workflowId).catch(() => null))?.department;
      const shelf = owner ? ` · ${shelfDailyLink(owner)}` : "";
      const lessons = await this.recordLessons(projectId, run.workflowRunId, async () => {
        const file = await this.workflowRunner.readArtifact(run.workflowRunId, "summary.md");
        return file?.content;
      });
      await this.vault.appendDaily(
        `workflow ${run.workflowRunId} (${run.workflowId}) → ${run.status}${outcome} · ${stages} stages${suffix}${shelf}${lessons}`,
      );
    } catch (error) {
      this.logger.warn(`failed to record workflow run ${run.workflowRunId}: ${String(error)}`);
    }
  }

  /**
   * Copy the run summary's decisions and lessons into the project note; returns the daily
   * line's suffix. Best effort: a failure is logged and never costs the daily line.
   */
  private async recordLessons(
    projectId: string | null,
    runId: string,
    summary: () => Promise<string | null | undefined>,
  ): Promise<string> {
    if (!projectId) return "";
    try {
      const lines = lessonLines(summaryBody((await summary()) ?? ""), runId, localDate());
      if (lines.length === 0) return "";
      const written = await this.vault.appendLessons(projectId, lines);
      return written?.full ? " · lessons section full" : "";
    } catch (error) {
      this.logger.warn(`failed to record lessons of run ${runId}: ${String(error)}`);
      return "";
    }
  }

  /** The project of an agent run (header or persisted id) or a workflow run, or null. */
  async projectIdForRun(runId: string): Promise<string | null> {
    const agents = await this.agentRunner.listAll().catch((): AgentRun[] => []);
    const agent = agents.find((r) => matchesAgentRunId(r.runId, runId));
    if (agent) return agent.projectId ?? this.resolveProjectRef(agent.project);
    const workflows = await this.workflowRunner.listAll().catch((): WorkflowRun[] => []);
    const workflow = workflows.find((r) => r.workflowRunId === runId);
    return workflow ? this.projectOfWorkflow(workflow) : null;
  }

  /** F8: only a Personal Office run that names no project is personal. */
  async domainForRun(runId: string): Promise<NoteDomain | undefined> {
    const agents = await this.agentRunner.listAll().catch((): AgentRun[] => []);
    const agent = agents.find((r) => matchesAgentRunId(r.runId, runId));
    if (agent) {
      const owner = (await this.agentsStore.get(agent.agentId).catch(() => null))?.departments?.[0];
      return runDomainOf(owner, !!(agent.projectId || agent.project));
    }
    const workflows = await this.workflowRunner.listAll().catch((): WorkflowRun[] => []);
    const workflow = workflows.find((r) => r.workflowRunId === runId);
    if (!workflow) return undefined;
    const definition = await this.workflowsStore.get(workflow.workflowId).catch(() => null);
    return runDomainOf(definition?.department, !!(workflow.projectId || workflow.projectPath));
  }

  /**
   * Who a run is on the blackboard. Unlike {@link projectIdForRun} it fails closed: null for
   * an unknown run and for a run that names a project nobody can resolve, so such a run never
   * falls back to the shared, project-less scope. A sub-run takes its parent's project.
   */
  async boardRun(runId: string, phaseId?: string): Promise<BoardRun | null> {
    const agents = await this.agentRunner.listAll().catch((): AgentRun[] => []);
    const agent = agents.find((r) => matchesAgentRunId(r.runId, runId));
    if (agent) {
      const projectId = agent.projectId ?? (await this.resolveProjectRef(agent.project));
      if (!projectId && agent.project) return null;
      const owner = (await this.agentsStore.get(agent.agentId).catch(() => null))?.departments?.[0];
      return {
        runId,
        ...(projectId ? { projectId } : {}),
        domain: runDomainOf(owner, !!projectId) ?? "work",
        agentId: agent.agentId,
        ...(agent.taskId ? { taskId: agent.taskId } : {}),
      };
    }
    const workflows = await this.workflowRunner.listAll().catch((): WorkflowRun[] => []);
    const workflow = workflows.find((r) => r.workflowRunId === runId);
    if (!workflow) return null;
    const definition = await this.workflowsStore.get(workflow.workflowId).catch(() => null);
    let projectId: string | null = null;
    let named = !!definition?.project;
    let taskId: string | undefined;
    let current: WorkflowRun | undefined = workflow;
    for (let i = 0; current && !projectId && i < MAX_PARENTS; i += 1) {
      projectId = await this.projectOfWorkflow(current);
      taskId ??= current.taskId;
      const task = current.taskId ? await this.tasks.get(current.taskId).catch(() => null) : null;
      named ||= !!(current.projectPath || task?.projectId);
      const parentId: string | undefined = current.parentRunId;
      if (!parentId) break;
      current = workflows.find((r) => r.workflowRunId === parentId);
      // A parent that cannot be found may have named a project.
      if (!current) named = true;
    }
    if (!projectId && named) return null;
    const phase = definition?.phases.find((p) => p.id === phaseId);
    return {
      runId,
      ...(projectId ? { projectId } : {}),
      domain: runDomainOf(definition?.department, !!projectId) ?? "work",
      agentId: phase?.agent ?? workflow.workflowId,
      ...(taskId ? { taskId } : {}),
    };
  }

  /** The stored id, else its task's project (older runs carry no path), else the path's. */
  private async projectOfWorkflow(run: WorkflowRun): Promise<string | null> {
    if (run.projectId) return run.projectId;
    const task = run.taskId ? await this.tasks.get(run.taskId).catch(() => null) : null;
    if (task?.projectId) {
      const project = await this.projects.get(task.projectId).catch(() => null);
      if (project) return project.id;
    }
    return this.resolveProjectByPath(run.projectPath);
  }

  /** Resolve a free-form project label (id or exact name) to its id, or null. */
  private async resolveProjectRef(ref: string): Promise<string | null> {
    if (!ref) return null;
    try {
      return (await this.projects.get(ref)).id;
    } catch {
      const all = await this.projects.list().catch((): Project[] => []);
      return all.find((p) => p.name === ref)?.id ?? null;
    }
  }

  /** Resolve a persisted absolute project path to its registry id, or null. */
  private async resolveProjectByPath(projectPath: string | undefined): Promise<string | null> {
    if (!projectPath) return null;
    const all = await this.projects.list().catch((): Project[] => []);
    return all.find((p) => p.path === projectPath)?.id ?? null;
  }
}
