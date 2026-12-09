import { Injectable } from "@nestjs/common";
import type {
  AgentModel,
  AgentRun,
  AgentThinking,
  Goal,
  GoalDirectorSession,
  GoalJournalKind,
} from "@zibby/contracts";
import { AgentRunnerService } from "../agents/agent-runner.service";
import { BudgetLedgerStore } from "../budget/ledger.store";
import { ProjectLocalUnresolvedError } from "../projects/projects.errors";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { WAKE_FLOOR_MS } from "./goal-action-executor";
import { type DirectorTuning, buildDirectorBrief } from "./goal-director-brief";
import { GoalDirectorRunRegistry } from "./goal-director-run.registry";
import type {
  DirectorTurnContext,
  DirectorTurnOutcome,
  GoalDirectorPort,
} from "./goal-director.port";
import { GoalDirectorStore } from "./goal-director.store";
import { GoalCatalogService } from "./goal-catalog.service";
import { PlannerLimitError } from "./goal-planner";
import { stopRun, waitForRun } from "./goal-synthetic-run";

export { buildDirectorBrief } from "./goal-director-brief";

/** One director turn that runs longer is stopped and counts as a no-progress turn. */
export const DIRECTOR_TURN_TIMEOUT_MS = 30 * 60 * 1000;
/** Every Nth turn starts a fresh claude session (bounded context; ledger and journal carry the state). */
export const DIRECTOR_SESSION_RESET_EVERY = 20;
/** The wake used when a turn names none and nothing is in flight, so stall turns keep ticking. */
export const DIRECTOR_FALLBACK_WAKE_MS = 15 * 60 * 1000;

/** Contract defaults of `goal.director` (the schema defaults apply only on parse). */
export function directorTuning(goal: Goal): DirectorTuning {
  return {
    stallTurns: goal.director?.stallTurns ?? 3,
    maxReplans: goal.director?.maxReplans ?? 3,
    maxTurnsPerCycle: goal.director?.maxTurnsPerCycle ?? 40,
  };
}

/**
 * Model and effort of a turn per escalation level. 0 = the goal's configured model/effort
 * (default opus/high); 1 = opus/high; 2 = opus with the highest effort the agent schema allows
 * (`high` is its ceiling), so level 2 differs from 1 only when level 0 was configured lower.
 */
export function directorModel(
  goal: Goal,
  level: number,
): { model: AgentModel; thinking: AgentThinking } {
  if (level <= 0) {
    return { model: goal.director?.model ?? "opus", thinking: goal.director?.effort ?? "high" };
  }
  return { model: "opus", thinking: "high" };
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * One turn of a director goal (see `docs/api/goals.md`, Goal director). `runTurn` builds the wake
 * brief, launches the long-lived strategist through `AgentRunnerService.startDirector` (resuming
 * its stored claude session), waits for the run, then reads what `finish_turn` recorded and
 * maintains the stall / re-plan / escalation / park bookkeeping in `session.json`. It returns an
 * outcome; the ENGINE applies it to the instance (the director never writes instance state here).
 */
@Injectable()
export class GoalDirectorService implements GoalDirectorPort {
  private readonly log: ScopedLogger;
  /** Test seam: the turn timeout. */
  turnTimeoutMs = DIRECTOR_TURN_TIMEOUT_MS;

  constructor(
    private readonly runner: AgentRunnerService,
    private readonly store: GoalDirectorStore,
    private readonly registry: GoalDirectorRunRegistry,
    private readonly catalog: GoalCatalogService,
    private readonly ledger: BudgetLedgerStore,
    logger: LoggerService,
  ) {
    this.log = logger.child(GoalDirectorService.name);
  }

  async resetCycle(goalId: string, instanceKey: string): Promise<void> {
    await this.store.updateSession(goalId, instanceKey, (s) => {
      s.turnsThisCycle = 0;
      s.stall = 0;
      s.replans = 0;
      delete s.replanPending;
    });
    // A cadence goal starts every cycle with unmet criteria; the journal notes it.
    const count = await this.store.resetVerdicts(goalId, instanceKey);
    if (count > 0) {
      const session = await this.store.readSession(goalId, instanceKey);
      await this.journal(
        goalId,
        instanceKey,
        session.turn,
        "turn",
        "Nový cyklus: kritéria resetována",
      );
    }
  }

  private async journal(
    goalId: string,
    key: string,
    turn: number,
    kind: GoalJournalKind,
    text: string,
    extra: { runId?: string; ok?: boolean } = {},
  ): Promise<void> {
    await this.store.appendJournal(goalId, key, {
      ts: new Date().toISOString(),
      turn,
      kind,
      text: text.slice(0, 4000),
      ...extra,
    });
  }

  async runTurn(
    goal: Goal,
    instanceKey: string,
    project: string,
    ctx: DirectorTurnContext,
  ): Promise<DirectorTurnOutcome> {
    const tuning = directorTuning(goal);
    const fallbackWakeAt = new Date(ctx.now.getTime() + DIRECTOR_FALLBACK_WAKE_MS).toISOString();
    const replan = (await this.store.readSession(goal.id, instanceKey)).replanPending === true;

    // The turn is counted BEFORE the launch, so a crash mid-turn still spends the allowance.
    const session = await this.store.updateSession(goal.id, instanceKey, (s) => {
      s.turn += 1;
      s.turnsThisCycle += 1;
      delete s.pendingTurnResult;
      delete s.replanPending;
    });
    const turn = session.turn;

    if (session.turnsThisCycle > tuning.maxTurnsPerCycle) {
      const text = `Director dosáhl limitu ${tuning.maxTurnsPerCycle} tahů v tomto cyklu.`;
      await this.store.updateSession(goal.id, instanceKey, (s) => {
        s.turnsThisCycle = 0; // an operator resume buys a fresh allowance
        s.stall = 0;
      });
      await this.journal(goal.id, instanceKey, turn, "park", text);
      return {
        summary: text,
        progress: false,
        fallbackWakeAt,
        park: { reason: "budget", text },
      };
    }

    const [criteria, ledger, journal, catalog] = await Promise.all([
      this.store.readCriteria(goal.id, instanceKey),
      this.store.readLedger(goal.id, instanceKey),
      this.store.readJournal(goal.id, instanceKey, 30),
      this.catalog.list().catch(() => undefined),
    ]);
    const notes = [...session.pendingOperatorNotes];
    const brief = buildDirectorBrief({
      goal,
      instanceKey,
      now: ctx.now.toISOString(),
      cycle: ctx.cycle,
      instance: ctx.instance,
      budgetLeft: ctx.budgetLeft,
      autonomy: ctx.autonomy,
      reportOnly: ctx.reportOnly,
      criteria,
      ledger,
      journal,
      session,
      facts: ctx.facts,
      ...(catalog ? { catalog } : {}),
      notes,
      tuning,
      replan,
    });

    const { model, thinking } = directorModel(goal, session.modelLevel);
    // A forced re-plan and every Nth turn start a fresh session: the ledger and journal carry the state.
    const fresh = replan || turn % DIRECTOR_SESSION_RESET_EVERY === 0;
    const resumeSessionId = fresh ? undefined : session.sessionId;

    const registered: string[] = [];
    let run: AgentRun | undefined;
    let failure: string | undefined;
    let status = "error";
    try {
      run = await this.start(goal, instanceKey, project, brief, turn, {
        model,
        thinking,
        ...(resumeSessionId ? { resumeSessionId } : {}),
        onRunId: (id) => {
          registered.push(id);
          this.registry.register(id, {
            goalId: goal.id,
            instanceKey,
            project,
            turn,
            startedAt: new Date().toISOString(),
          });
        },
      });
      // The brief's notes are delivered: drop exactly those (a note posted meanwhile stays).
      if (notes.length) {
        await this.store.updateSession(goal.id, instanceKey, (s) => {
          s.pendingOperatorNotes = s.pendingOperatorNotes.slice(notes.length);
        });
      }
      await ctx.recordRun(run.runId);
      const waited = await this.wait(run.runId, ctx.signal);
      status = waited.status;
      failure = waited.failure;
      if (status === "paused-limit") {
        const { resumeAt } = this.runner.get(run.runId);
        if (resumeAt != null) {
          // A usage limit is not a stall: the turn does not count.
          await this.store.updateSession(goal.id, instanceKey, (s) => {
            s.turnsThisCycle = Math.max(0, s.turnsThisCycle - 1);
            if (replan) s.replanPending = true;
          });
          throw new PlannerLimitError(run.runId, resumeAt);
        }
      }
    } finally {
      for (const id of registered) this.registry.unregister(id);
      if (run) await this.recordCost(project, run.runId);
    }

    if (!run) throw new Error("the director run did not start");
    return this.settle(goal, instanceKey, turn, tuning, {
      runId: run.runId,
      status,
      failure,
      now: ctx.now,
      fallbackWakeAt,
    });
  }

  private async start(
    goal: Goal,
    instanceKey: string,
    project: string,
    brief: string,
    turn: number,
    opts: Parameters<AgentRunnerService["startDirector"]>[3],
  ): Promise<AgentRun> {
    const title = `Goal ${goal.name} — turn ${turn}${instanceKey === "_" ? "" : ` (${instanceKey})`}`;
    try {
      return await this.runner.startDirector(brief, project, title, opts);
    } catch (error) {
      // No local clone of the project: run without a project cwd (like the verifier).
      if (!(error instanceof ProjectLocalUnresolvedError) || !project) throw error;
      return this.runner.startDirector(brief, "", title, opts);
    }
  }

  /** Wait for the run under the turn timeout; a timeout / abort stops it and is a failure text. */
  private async wait(
    runId: string,
    outer: AbortSignal,
  ): Promise<{ status: string; failure?: string }> {
    const abort = new AbortController();
    const onOuter = (): void => abort.abort();
    if (outer.aborted) abort.abort();
    else outer.addEventListener("abort", onOuter, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, this.turnTimeoutMs);
    try {
      return { status: await waitForRun(this.runner, runId, abort.signal) };
    } catch (error) {
      stopRun(this.runner, runId);
      return {
        status: "aborted",
        failure: timedOut
          ? `the turn timed out after ${Math.round(this.turnTimeoutMs / 60_000)} minutes`
          : errorText(error),
      };
    } finally {
      clearTimeout(timer);
      outer.removeEventListener("abort", onOuter);
    }
  }

  /**
   * After the run: store the claude session id, read and clear `finish_turn`'s result (trusted
   * only for this turn), then the stall counter, re-plan, escalation and park rules, all in one
   * session update. A run that errored, timed out, was stopped for an approval or never called
   * `finish_turn` counts as a no-progress turn and is journaled.
   */
  private async settle(
    goal: Goal,
    key: string,
    turn: number,
    tuning: DirectorTuning,
    run: {
      runId: string;
      status: string;
      failure: string | undefined;
      now: Date;
      fallbackWakeAt: string;
    },
  ): Promise<DirectorTurnOutcome> {
    const sessionId = this.runner.get(run.runId).sessionId;
    // Filled inside the session update (a closure, so TS cannot narrow plain locals).
    const acc: {
      pending?: GoalDirectorSession["pendingTurnResult"];
      park?: DirectorTurnOutcome["park"];
      replanned: boolean;
      escalated: boolean;
      progress: boolean;
    } = { replanned: false, escalated: false, progress: false };

    const after = await this.store.updateSession(goal.id, key, (s) => {
      if (sessionId) s.sessionId = sessionId;
      acc.pending = s.pendingTurnResult?.turn === turn ? s.pendingTurnResult : undefined;
      delete s.pendingTurnResult;
      s.lastTurnAt = new Date().toISOString();
      acc.progress = acc.pending?.progress === true && run.status === "done";
      if (acc.progress) s.stall = 0;
      else s.stall += 1;
      if (s.stall >= tuning.stallTurns) {
        s.replans += 1;
        s.stall = 0;
        s.replanPending = true;
        acc.replanned = true;
        if (s.replans === 2) {
          s.modelLevel = Math.min(2, s.modelLevel + 1);
          acc.escalated = true;
        }
        if (s.replans > tuning.maxReplans) {
          acc.park = {
            reason: "needs-operator",
            text:
              acc.pending?.question?.trim() ||
              `Director se zasekl: ${acc.pending?.summary ?? s.lastSummary ?? "bez shrnutí"}`,
          };
          // A resume starts the strategy over with a fresh allowance.
          s.replans = 0;
          s.stall = 0;
        }
      }
    });
    const { pending, park, progress } = acc;

    if (!pending) {
      const why =
        run.failure ??
        (run.status === "done" ? "finished without finish_turn" : `run ended ${run.status}`);
      await this.journal(goal.id, key, turn, "turn", `No progress: ${why}.`, {
        runId: run.runId,
        ok: false,
      });
    }
    if (acc.replanned) {
      await this.journal(
        goal.id,
        key,
        turn,
        "replan",
        `No progress for ${tuning.stallTurns} turns: forcing a re-plan.`,
      );
    }
    if (acc.escalated) {
      await this.journal(
        goal.id,
        key,
        turn,
        "escalate",
        "Model level raised after repeated re-plans.",
      );
    }
    if (park) await this.journal(goal.id, key, turn, "park", park.text);

    const floor = run.now.getTime() + WAKE_FLOOR_MS;
    const wanted = pending?.nextWakeAt ? Date.parse(pending.nextWakeAt) : undefined;
    const nextWakeAt =
      wanted !== undefined && !Number.isNaN(wanted)
        ? new Date(Math.max(wanted, floor)).toISOString()
        : undefined;
    this.log.info("director turn settled", {
      goalId: goal.id,
      instance: key,
      turn,
      status: run.status,
      progress,
      stall: after.stall,
      replans: after.replans,
    });
    return {
      summary: pending?.summary ?? `Tah bez výsledku: ${run.failure ?? run.status}.`,
      progress,
      ...(nextWakeAt ? { nextWakeAt } : {}),
      fallbackWakeAt: run.fallbackWakeAt,
      ...(pending?.question?.trim() ? { question: pending.question.trim() } : {}),
      ...(park ? { park } : {}),
    };
  }

  private async recordCost(project: string, runId: string): Promise<void> {
    try {
      const { costUsd } = this.runner.get(runId);
      if (costUsd === undefined) return;
      await this.ledger.recordCost({
        at: new Date().toISOString(),
        ...(project ? { projectId: project } : {}),
        taskId: runId,
        runRef: runId,
        kind: "goal-director",
        costUsd,
      });
    } catch (error) {
      this.log.warn("goal director cost line not written", { runId, error: errorText(error) });
    }
  }
}
