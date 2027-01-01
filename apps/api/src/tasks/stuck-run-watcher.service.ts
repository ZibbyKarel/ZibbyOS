import { promises as fs } from "node:fs";
import { Injectable, type OnModuleDestroy, type OnModuleInit, Optional } from "@nestjs/common";
import type { ScheduledTask, StuckState, TaskRun } from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import { AutonomyService } from "../autonomy/autonomy.service";
import { WatcherHealthRegistry } from "../health/watcher-health.registry";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { TickingWatcherBase } from "../shared/ticking-watcher-base";
import { SystemConfigStore } from "../system/system-config.store";
import { ScheduledTasksStorageService } from "./scheduled-tasks.storage.service";
import { TaskRunsService } from "./task-runs.service";

/** The user turn of a restarted run. A restart must not blindly repeat an outside write. */
export const RESTART_NOTE =
  "Předchozí pokus se zasekl (žádná aktivita) a byl restartován. Než cokoli zopakuješ — hlavně zápisy mimo repozitář (HTTP volání, zprávy, push) — ověř, co už proběhlo.";

/** The silence that makes a run stuck: it doubles with every restart already made (backoff). */
export function stuckThresholdMs(minutes: number, restartsSoFar: number): number {
  return minutes * 60_000 * 2 ** restartsSoFar;
}

/**
 * Detects an agent or workflow run that has gone silent (no log activity), restarts it with
 * backoff and, after `stuckRunMaxRestarts`, stops it and hands it to the operator. The state
 * is durable on the task (`ScheduledTask.stuck`), so a restart cut short by an API restart is
 * finished on the next tick. See `docs/api/tasks.md` → "Stuck runs".
 */
@Injectable()
export class StuckRunWatcherService
  extends TickingWatcherBase
  implements OnModuleInit, OnModuleDestroy
{
  protected readonly log: ScopedLogger;
  protected readonly watcherId = "stuck-run" as const;
  private unsubscribe: (() => void) | null = null;
  /**
   * When each run was last seen not running (waiting for an approval, the limit, a slot).
   * Its log is old after such a wait, which is not silence.
   */
  private readonly waitedUntil = new Map<string, number>();

  constructor(
    private readonly storage: ScheduledTasksStorageService,
    private readonly taskRuns: TaskRunsService,
    private readonly systemConfig: SystemConfigStore,
    private readonly activity: ActivityLogService,
    private readonly watcherHealthRegistry: WatcherHealthRegistry,
    logger: LoggerService,
    // Optional like the limit-resume watcher's: absence (bare unit tests) = never paused.
    @Optional() private readonly autonomy?: AutonomyService,
  ) {
    super();
    this.log = logger.child(StuckRunWatcherService.name);
  }

  onModuleInit(): void {
    this.arm();
    this.unsubscribe = this.systemConfig.onChange(() => this.arm());
    this.watcherHealthRegistry.register(() => this.watcherHealth());
  }

  onModuleDestroy(): void {
    this.stopTimer();
    this.unsubscribe?.();
  }

  protected tickMs(): number {
    return this.systemConfig.current().stuckRunTickMs;
  }

  protected async runTick(now?: Date): Promise<void> {
    await this.tick(now);
  }

  async tick(now: Date = new Date()): Promise<void> {
    // A restart starts work again, so a pause holds it too.
    if (this.autonomy?.isPaused()) return;
    if (this.systemConfig.current().stuckRunMinutes === 0) return;
    const live = new Set<string>();
    for (const task of await this.storage.list()) {
      if (task.status !== "dispatched" || !task.runRef || task.outcome) continue;
      live.add(task.runRef);
      try {
        await this.check(task, task.runRef, now);
      } catch (error) {
        this.log.warn("stuck-run check failed for one task", {
          taskId: task.id,
          runRef: task.runRef,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    for (const runRef of this.waitedUntil.keys()) {
      if (!live.has(runRef)) this.waitedUntil.delete(runRef);
    }
  }

  private async check(task: ScheduledTask, runRef: string, now: Date): Promise<void> {
    const run = await this.taskRuns.getTaskRun(runRef);
    if (run.kind !== "agent" && run.kind !== "workflow") return;
    const { stuck } = task;
    // A restart or give-up that an API restart (or a slow kill) cut short.
    if (stuck?.pendingRestart) {
      if (run.status === "interrupted" || run.status === "error") await this.continueRun(runRef);
      else if (run.status === "running") await this.taskRuns.stop(runRef);
      return;
    }
    if (run.status !== "running") {
      this.waitedUntil.set(runRef, now.getTime());
      return;
    }
    if (stuck?.gaveUpAt) {
      await this.taskRuns.stop(runRef);
      return;
    }

    const last = await this.lastActivity(run, now);
    if (last === null) return;
    const idle = now.getTime() - last;
    const config = this.systemConfig.current();
    const restarts = stuck?.restarts ?? 0;
    if (idle < stuckThresholdMs(config.stuckRunMinutes, restarts)) return;

    const idleMinutes = Math.floor(idle / 60_000);
    // An agent without a captured session could only be re-run from scratch, which might
    // repeat a write it already made.
    const restartable = run.kind === "workflow" || Boolean(run.sessionId);
    const next: StuckState =
      restartable && restarts < config.stuckRunMaxRestarts
        ? {
            restarts: restarts + 1,
            lastRestartAt: now.toISOString(),
            pendingRestart: true,
            idleMinutes,
          }
        : { ...stuck, restarts, gaveUpAt: now.toISOString(), idleMinutes };
    // Durable BEFORE the stop: the run's terminal handler reads it.
    await this.storage.markStuck(task.id, next);
    await this.taskRuns.stop(runRef);
    const restarting = next.pendingRestart === true;
    void this.activity.record({
      kind: restarting ? "run-restarted-stuck" : "run-stuck",
      summary: restarting
        ? `Stuck run restarted after ${idleMinutes} min of silence: ${task.title || task.text}`
        : `Run is stuck and needs you: ${task.title || task.text}`,
      refs: {
        taskId: task.id,
        runRef,
        ...(task.projectId ? { projectId: task.projectId } : {}),
      },
    });
    if (restarting) {
      const stopped = await this.taskRuns.getTaskRun(runRef);
      if (stopped.status === "interrupted") await this.continueRun(runRef);
    }
  }

  private async continueRun(runRef: string): Promise<void> {
    await this.taskRuns.resume(runRef, { mode: "continue", note: RESTART_NOTE });
  }

  /** Epoch ms of the run's newest sign of life; `null` when it cannot be judged. */
  private async lastActivity(run: TaskRun, now: Date): Promise<number | null> {
    const paths = this.taskRuns.activityLogPaths(run.runId);
    const mtimes: number[] = [];
    for (const path of paths) {
      const stat = await fs.stat(path).catch(() => null);
      if (stat) mtimes.push(stat.mtimeMs);
    }
    if (mtimes.length === 0) {
      // A system stage or a sub-run waiting on the operator: that time is not silence.
      this.waitedUntil.set(run.runId, now.getTime());
      this.log.debug("stuck-run: no readable log, run not judged", { runRef: run.runId });
      return null;
    }
    return Math.max(
      ...mtimes,
      Date.parse(run.startedAt),
      run.currentStageStartedAt ? Date.parse(run.currentStageStartedAt) : 0,
      this.waitedUntil.get(run.runId) ?? 0,
    );
  }
}
