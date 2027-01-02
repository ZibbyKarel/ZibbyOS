import { existsSync, promises as fs } from "node:fs";
import * as path from "node:path";
import { type Project, type WorkflowRun } from "@zibby/contracts";
import { writeFileAtomic } from "../shared/file-storage/file-utils";
import { resolveWorktreeRoot } from "../shared/worktree-root";
import {
  ACTIVE_WORK_FILE,
  type ActiveWork,
  buildActiveWork,
  oneLine,
  overlaps,
} from "./active-work";
import { renderProgress } from "./progress";
import { SUMMARY_PROSE_FILE, buildRunSummary, deriveRunOutcome } from "./run-summary";
import type { WorkflowRunnerService } from "./workflow-runner.service";

/** Run statuses that keep a task with no outcome out of the active-work overview. */
const DEAD_RUN_STATUSES = new Set(["done", "error", "failed", "interrupted"]);

/** What RunReports reads from the runner, looked up at call time. */
export interface RunReportsHost {
  readonly tasks: WorkflowRunnerService["tasks"];
  readonly runs: WorkflowRunnerService["runs"];
  readonly readAggregate: WorkflowRunnerService["readAggregate"];
  readonly runStatusProbe: WorkflowRunnerService["runStatusProbe"];
  readonly workspace: WorkflowRunnerService["workspace"];
  readonly log: WorkflowRunnerService["log"];
  readonly workflows: WorkflowRunnerService["workflows"];
  readonly latestStageDir: WorkflowRunnerService["latestStageDir"];
  readonly resolveInside: WorkflowRunnerService["resolveInside"];
  readonly projectForRun: WorkflowRunnerService["projectForRun"];
  readonly worktreeDirty: WorkflowRunnerService["worktreeDirty"];
  readonly collectOperatorTodos: WorkflowRunnerService["collectOperatorTodos"];
}

/**
 * The markdown a run leaves for people and stages to read: progress, active work and the summary.
 */
export class RunReports {
  constructor(private readonly host: RunReportsHost) {}

  private get tasks() {
    return this.host.tasks;
  }
  private get runs() {
    return this.host.runs;
  }
  private get readAggregate() {
    return this.host.readAggregate;
  }
  private get runStatusProbe() {
    return this.host.runStatusProbe;
  }
  private get workspace() {
    return this.host.workspace;
  }
  private get log() {
    return this.host.log;
  }
  private get workflows() {
    return this.host.workflows;
  }
  private get latestStageDir() {
    return this.host.latestStageDir;
  }
  private get resolveInside() {
    return this.host.resolveInside;
  }
  private get projectForRun() {
    return this.host.projectForRun;
  }
  private get worktreeDirty() {
    return this.host.worktreeDirty;
  }
  private get collectOperatorTodos() {
    return this.host.collectOperatorTodos;
  }

  /** Rewrite `<run cwd>/PROGRESS.md` from the aggregate (pure {@link renderProgress}). */
  async writeProgress(run: WorkflowRun, phaseIds: readonly string[]): Promise<void> {
    await fs
      .writeFile(path.join(run.cwd, "PROGRESS.md"), renderProgress(run, phaseIds), "utf8")
      .catch(() => {
        // Best-effort: a failed PROGRESS write degrades the surface, not the run.
      });
  }

  /**
   * #19: write `active-work.md` into the stage folder — the project's other dispatched,
   * unfinished tasks with their worktree's branch and files — and return those sharing a
   * file with this run. A snapshot, best effort: any failure means no file.
   */
  async writeActiveWork(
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

  /**
   * Engine-written `output/summary.md` + `run.runOutcome` for a run that reached a
   * terminal state or parked on exhausted retries. Called from {@link writeAggregate} (the one choke point every
   * terminal transition passes through) BEFORE the aggregate is persisted, so the
   * outcome lands in `run.json`. Never throws and never touches `status`.
   * ponytail: the prose comes only from the chain's last phase, if it ran — a tool/OpenAI last phase yields the fallback body.
   */
  async writeRunSummary(run: WorkflowRun): Promise<void> {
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
}
