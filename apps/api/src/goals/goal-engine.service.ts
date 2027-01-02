import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from "@nestjs/common";
import {
  AUTOMATION_LEVEL_RANK,
  type AutomationLevel,
  GOAL_STEPS_MAX,
  type Goal,
  type GoalAction,
  type GoalInstance,
  type GoalPlan,
  GoalPlanSchema,
  type GoalState,
  type GoalStep,
  type Project,
  goalExpired,
  isGoalScopeArmed,
} from "@zibby/contracts";
import type { Subscription } from "rxjs";
import { ActivityEventsService } from "../activity/activity-events.service";
import { ActivityLogService } from "../activity/activity-log.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { AutonomyService } from "../autonomy/autonomy.service";
import { BudgetLedgerStore } from "../budget/ledger.store";
import { WatcherHealthRegistry } from "../health/watcher-health.registry";
import { MachineConfigStore } from "../machine/machine-config.store";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { isPrimaryInstance } from "../shared/instance-role";
import { TickingWatcherBase } from "../shared/ticking-watcher-base";
import { SystemConfigStore } from "../system/system-config.store";
import { TaskRunsService } from "../tasks/task-runs.service";
import {
  GoalActionContext,
  GoalActionExecutor,
  type GoalBudgetLeft,
  type GoalEffect,
  parkInstance,
  reportFromGoal,
} from "./goal-action-executor";
import { findingText } from "./goal-brief";
import { latestCycleStart } from "./goal-cadence";
import {
  type GoalFacts,
  GoalFactsService,
  type GoalTaskFact,
  goalFingerprint,
  isTaskInFlight,
  taskFactsOf,
} from "./goal-facts";
import {
  type DirectorTurnOutcome,
  GOAL_DIRECTOR,
  type GoalDirectorPort,
} from "./goal-director.port";
import { GOAL_PLANNER, type GoalPlanner, PlannerLimitError, goalPlanNoteId } from "./goal-planner";
import { isPlannerRun } from "./goal-synthetic-agents";
import { GoalRoadmapMirrorService } from "./goal-roadmap-mirror";
import { GoalStateStore } from "./goal-state.store";
import { GoalVerifierService } from "./goal-verifier.service";
import { GoalsStorageService } from "./goals.storage.service";
import { GoalDecisionService } from "./goal-decision.service";
import { GoalMessageService } from "./goal-message.service";

/** Consecutive planner failures before an instance parks (`failed`). */
export const MAX_PLAN_FAILURES = 3;

/** A planner run longer than this counts as a failure (a hung run would stall every goal). */
export const PLAN_TIMEOUT_MS = 10 * 60 * 1000;

/** Head of every failed-verification park text (also how a resumed instance recognises one). */
const VERIFY_FAILED = "Ověření selhalo: ";
/** Tail of a failed-verification park: the instance is not re-planned this cycle. */
const NO_REPLAN = " Cíl tento cyklus znovu neplánuji.";

const HOUR_MS = 60 * 60 * 1000;
const NO_PROJECT = "_";

/** The one timeline line (kind `held`) written when an instance becomes held. */
export const HELD_TEXT =
  "Held: Starting and deciding goals is Manual here, so ZIBBY starts nothing for this goal on its own. Raise the level or wake the goal for one pass that waits for your approval.";

/**
 * The goal heartbeat (spec "Engine"): `systemConfig.goalEngineTickMs` (default 60 s,
 * `0` disables, primary instance only — tests drive {@link tick} directly). Per enabled
 * goal: resolve instances from the scope, cycle bookkeeping, then per instance the
 * deadline park, the wake check and — only when the deterministic facts fingerprint
 * changed, `wakeAt` passed or one of its refs went dirty — one planner call whose
 * actions the {@link GoalActionExecutor} applies under the goal's ceiling. **A waiting
 * instance costs no model call.**
 *
 * Autonomy ("starting and deciding goals", `autoDecideGoals` at the instance's place, fail
 * closed): `manual` holds the instance (`held: "autonomy-manual"`, one `held` timeline line) —
 * no facts, plan, park or spend, like a pause; `semi` plans and starts tasks and loops, while
 * `pr-action` / `merge` become reports and messages wait for approval
 * ({@link GoalActionContext.autonomy}); `auto` acts. An operator wake on a held instance
 * (`operatorWake`) buys one report-only pass: it runs as `semi` but starts nothing
 * ({@link GoalActionContext.reportOnly}). Pause wins over all of it.
 *
 * State is written only through {@link GoalStateStore.update} (the path lock). The
 * planner runs outside the lock and its result is applied to the freshly read instance,
 * so an operator wake/resume made meanwhile is not overwritten.
 *
 * Approvals settling and `task-outcome` activity only mark refs dirty; the tick always
 * re-reads the truth. One goal or instance failing never blocks the others.
 */
@Injectable()
export class GoalEngineService extends TickingWatcherBase implements OnModuleInit, OnModuleDestroy {
  protected readonly log: ScopedLogger;
  protected readonly watcherId = "goal-engine" as const;
  private unsubscribe: (() => void) | null = null;
  private readonly subscriptions: Subscription[] = [];
  /** Task / approval ids that changed since the last tick. */
  private readonly dirtyRefs = new Set<string>();
  /** `<goal>:<instance>` keys woken (a verdict landed) since their director turn started. */
  private readonly directorWoken = new Set<string>();

  constructor(
    private readonly goals: GoalsStorageService,
    private readonly store: GoalStateStore,
    private readonly projects: ProjectsStorageService,
    private readonly facts: GoalFactsService,
    @Inject(GOAL_PLANNER) private readonly planner: GoalPlanner,
    private readonly executor: GoalActionExecutor,
    private readonly ledger: BudgetLedgerStore,
    private readonly activity: ActivityLogService,
    private readonly activityEvents: ActivityEventsService,
    private readonly approvals: ApprovalsService,
    private readonly systemConfig: SystemConfigStore,
    private readonly watcherHealthRegistry: WatcherHealthRegistry,
    logger: LoggerService,
    /** Optional so engine tests without messaging can `new` it; the module always provides it. */
    @Optional() private readonly messages?: GoalMessageService,
    @Optional() private readonly decisions?: GoalDecisionService,
    @Optional() private readonly autonomy?: AutonomyService,
    /** Multi-company arming filter; absent = every company armed. */
    @Optional() private readonly machineConfig?: MachineConfigStore,
    /** Judges a planner `done` against the goal's predicate; absent = `done` is trusted. */
    @Optional() private readonly verifier?: GoalVerifierService,
    /** Runs a director goal's turn; absent = `engine: "director"` goals fall back to the planner. */
    @Optional() @Inject(GOAL_DIRECTOR) private readonly director?: GoalDirectorPort,
    /** Reads a finished run's summary.md for its finding; absent = the task fact alone. */
    @Optional() private readonly taskRuns?: TaskRunsService,
    /** Writes each stored instance's steps to the roadmap; absent = no mirror. */
    @Optional() private readonly roadmapMirror?: GoalRoadmapMirrorService,
  ) {
    super();
    this.log = logger.child(GoalEngineService.name);
  }

  onModuleInit(): void {
    this.arm();
    this.unsubscribe = this.systemConfig.onChange(() => this.arm());
    this.watcherHealthRegistry.register(() => this.watcherHealth());
    this.subscriptions.push(
      this.approvals.settled().subscribe((e) => this.markDirty(e.approvalId)),
      this.activityEvents.stream().subscribe((e) => {
        if (e.kind === "task-outcome" && e.entry.refs.taskId) {
          this.markDirty(e.entry.refs.taskId);
        }
      }),
    );
  }

  onModuleDestroy(): void {
    this.stopTimer();
    this.unsubscribe?.();
    for (const s of this.subscriptions) s.unsubscribe();
  }

  protected tickMs(): number {
    return this.systemConfig.current().goalEngineTickMs;
  }

  protected async runTick(): Promise<void> {
    await this.tick();
  }

  /** Mark a task/approval id dirty (the event subscriptions; exposed for tests). */
  markDirty(ref: string): void {
    // A secondary never ticks, so it would only grow the set.
    if (isPrimaryInstance()) this.dirtyRefs.add(ref);
  }

  async tick(now: Date = new Date()): Promise<void> {
    // Autonomy paused: nothing new starts — no plan, no park, no failure count. The dirty
    // refs stay queued and every goal simply continues on the first tick after resume.
    if (this.autonomy?.isPaused()) return;
    const dirty = new Set(this.dirtyRefs);
    this.dirtyRefs.clear();
    // Sources that fetch once per tick (the PR inbox) drop their per-tick memo here.
    this.facts.beginTick();
    let projects: Promise<{ id: string; companyId?: string; system?: Project["system"] }[]> | null =
      null;
    const listProjects = () => (projects ??= this.projects.list());
    const machine = await this.machineConfig?.read();
    const goals: Goal[] = [];
    const expired: Goal[] = [];
    for (const g of await this.goals.list()) {
      // Another machine's company: not ticked here, its state stays as it is.
      if (!g.enabled || !isGoalScopeArmed(g.scope, await listProjects(), machine)) continue;
      // The mandate ended: no bookkeeping (a new cycle would un-park), facts or plan.
      if (goalExpired(g, now)) expired.push(g);
      else goals.push(g);
    }
    for (const goal of expired) {
      await this.parkExpired(goal).catch((error: unknown) =>
        this.log.warn("parking an expired goal failed", {
          goalId: goal.id,
          error: errorText(error),
        }),
      );
    }
    /** Refs a successfully processed instance saw; never put back. */
    const consumed = new Set<string>();
    let goalFailed = false;
    for (const goal of goals) {
      try {
        await this.tickGoal(goal, now, dirty, consumed, listProjects);
      } catch (error) {
        goalFailed = true;
        this.log.warn("goal tick failed for one goal — others unaffected", {
          goalId: goal.id,
          error: errorText(error),
        });
      }
    }
    // A failed goal's instances were never reached, so its refs are unknown: put back what
    // no processed instance consumed. Other goals do not re-plan off them.
    if (goalFailed) for (const ref of dirty) if (!consumed.has(ref)) this.dirtyRefs.add(ref);
  }

  private async instanceKeys(
    goal: Goal,
    listProjects: () => Promise<{ id: string; companyId?: string; system?: Project["system"] }[]>,
  ): Promise<string[]> {
    const scope = goal.scope;
    switch (scope.kind) {
      case "none":
        return [NO_PROJECT];
      case "projects":
        return [...new Set(scope.projectIds)];
      case "company":
        return (await listProjects())
          .filter((p) => p.companyId === scope.companyId)
          .map((p) => p.id);
      case "all":
        // Never plan autonomous work on the derived recipes project.
        return (await listProjects()).filter((p) => !p.system?.derived).map((p) => p.id);
    }
  }

  private async tickGoal(
    goal: Goal,
    now: Date,
    dirty: Set<string>,
    consumed: Set<string>,
    listProjects: () => Promise<{ id: string; companyId?: string; system?: Project["system"] }[]>,
  ): Promise<void> {
    const keys = await this.instanceKeys(goal, listProjects);
    // Resolved before bookkeeping: a held key's seeding writes no "started" lines.
    const levels = new Map<string, AutomationLevel>();
    for (const key of keys) levels.set(key, await this.startLevel(key));
    const heldKeys = new Set(keys.filter((k) => levels.get(k) === "manual"));
    const effects: GoalEffect[] = [];
    let stale: { approvalId: string; instance: string }[] = [];
    let staleDecisions: string[] = [];
    let previousCycle = -1;
    const state = await this.store.update(goal.id, goal.createdAt, (s) => {
      previousCycle = s.cycle.index;
      const pending = (s.messages ?? []).flatMap((m) =>
        m.status === "pending" && m.approvalId
          ? [{ approvalId: m.approvalId, instance: m.instance }]
          : [],
      );
      const openDecisions = (s.decisions ?? []).flatMap((d) =>
        d.status === "pending" && d.approvalId ? [d.approvalId] : [],
      );
      bookkeep(goal, s, keys, now, effects, heldKeys);
      // A new cycle dropped the drafts and proposals: their approvals go too.
      if (!s.messages) stale = pending;
      if (!s.decisions) staleDecisions = openDecisions;
    });
    await this.flush(goal, state.cycle.index, effects);
    // A new cycle restarts the director's per-cycle counters (its journal and criteria stay).
    if (goal.engine === "director" && this.director && state.cycle.index !== previousCycle) {
      for (const key of Object.keys(state.instances)) {
        await this.director.resetCycle(goal.id, key).catch((error: unknown) =>
          this.log.warn("director cycle reset failed", {
            goalId: goal.id,
            error: errorText(error),
          }),
        );
      }
    }
    if (stale.length) await this.messages?.rejectStale(goal, state.cycle.index, stale);
    if (staleDecisions.length) await this.decisions?.rejectStale(staleDecisions);
    for (const key of Object.keys(state.instances).sort()) {
      try {
        await this.tickInstance(goal, state, key, now, dirty);
        const instance = state.instances[key];
        for (const ref of instance ? instanceRefs(instance) : []) consumed.add(ref);
      } catch (error) {
        // The refs this instance consumed go back, so the next tick still sees them.
        const instance = state.instances[key];
        for (const ref of instance ? instanceRefs(instance) : []) {
          if (dirty.has(ref)) this.dirtyRefs.add(ref);
        }
        this.log.warn("goal instance tick failed — other instances unaffected", {
          goalId: goal.id,
          instance: key,
          error: errorText(error),
        });
      }
    }
  }

  private async tickInstance(
    goal: Goal,
    state: GoalState,
    key: string,
    now: Date,
    dirty: Set<string>,
  ): Promise<void> {
    const before = state.instances[key];
    // Parked stays parked until the operator resumes it or a new cycle starts.
    if (!before || before.status === "parked" || before.status === "done") return;
    // Re-read here, not reused from bookkeeping: a sibling's plan can take minutes.
    const stored = await this.startLevel(key);
    // Manual: nothing starts on its own — no facts, plan, park, failure count or spend.
    if (stored === "manual" && !before.operatorWake) return this.hold(goal, state, key, before);
    // A wake on a held instance runs this one pass report-only (it stays held, nothing starts).
    const level: AutomationLevel = stored === "manual" ? "semi" : stored;
    const released = stored !== "manual" && before.held !== undefined;
    const work = structuredClone(before);
    delete work.operatorWake;
    if (released) delete work.held;
    const facts = await this.facts.collect({ goal, instanceKey: key, instance: before, now });
    // The planner must see accurate step state: a finished task settles its step first.
    reconcileSteps(work, facts);
    const carriedPruned = pruneCarried(work, facts);
    const remainingBudget = await this.remainingBudget(goal, state, before, now);
    const ctx = new GoalActionContext(
      goal,
      key,
      work,
      facts,
      now,
      remainingBudget,
      (taskId, actionId) => this.persistTask(goal, state.cycle.index, key, taskId, actionId),
    );
    ctx.autonomy = level;
    ctx.reportOnly = stored === "manual";
    // A task parked on the operator is reported once, even when nothing else wakes the planner.
    // Its own line: behind a `||` it could be short-circuited away.
    const found = await this.recordFindings(ctx, facts);
    const announced = announceWaiting(ctx, facts) || carriedPruned || found;
    const settle = () =>
      announced ? this.apply(goal, state, key, before, ctx) : Promise.resolve();
    // An operator resume in this cycle overrides the deadline park for the cycle, and the
    // budget park only until one more run is recorded past the resume (else a one-off goal
    // would pay for a planner run on every wake for good).
    const resumed = before.resumedCycle === state.cycle.index;
    const budgetGrace =
      resumed && before.resumedRuns !== undefined && before.taskIds.length <= before.resumedRuns;

    const deadline = state.cycle.deadlineAt;
    if (!resumed && deadline && now.getTime() >= Date.parse(deadline)) {
      parkInstance(ctx, "deadline", `Deadline ${deadline} passed.`);
      return this.apply(goal, state, key, before, ctx);
    }
    if (!budgetGrace && ctx.budgetExhausted) {
      // Work still in flight: wait for it without paying for another plan; once it ends,
      // the instance parks here.
      if (this.inFlight(facts, before)) return settle();
      parkInstance(ctx, "budget", "The cycle's budget is used up.");
      return this.apply(goal, state, key, before, ctx);
    }

    // Inside a usage-limit window every planner run would only hit the limit again.
    if (before.limitedUntil && now.getTime() < Date.parse(before.limitedUntil)) return settle();
    delete work.limitedUntil;

    const fingerprint = goalFingerprint(facts);
    const wakeDue = before.wakeAt !== undefined && now.getTime() >= Date.parse(before.wakeAt);
    const isDirty = instanceRefs(before).some((ref) => dirty.has(ref));
    // A released hold re-plans: refs that settled meanwhile were consumed unseen.
    if (fingerprint === before.fingerprint && !wakeDue && !isDirty && !released) return settle();

    ctx.activity("goal-woke", `${ctx.label}: planning`);
    if (goal.engine === "director" && this.director) {
      return this.directorTurn({
        goal,
        state,
        key,
        before,
        ctx,
        facts,
        now,
        level,
        released,
        announced,
        budgetLeft: remainingBudget,
        director: this.director,
      });
    }
    const firstPlan = before.feasibility === undefined;
    const abort = new AbortController();
    let plan;
    const autoDecide =
      goal.directional && this.decisions ? this.decisions.decisionLevel(goal, level) : undefined;
    if (autoDecide) work.autoDecide = autoDecide;
    try {
      const raw = await withTimeout(
        this.planner.plan({
          goal,
          instanceKey: key,
          ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
          instance: work.steps ? { ...before, steps: work.steps } : before,
          cycle: state.cycle,
          facts,
          ceiling: goal.ceiling,
          remainingBudget,
          nudges: state.nudges,
          ...(this.messages
            ? { autoCommunicate: await this.messages.communicationLevel(goal, key) }
            : {}),
          ...(autoDecide ? { autoDecide } : {}),
          autonomy: level,
          ...(ctx.reportOnly ? { reportOnly: true } : {}),
          decisionsThisMonth: state.decisionsThisMonth,
          now: now.toISOString(),
          firstPlan,
          signal: abort.signal,
          // The planner's own run counts against the cycle's budget (live, like a task).
          recordRun: (runId) => ctx.recordTask(runId),
        }),
        PLAN_TIMEOUT_MS,
        abort,
      );
      const parsed = GoalPlanSchema.safeParse(raw);
      if (!parsed.success) throw new Error(`unparseable plan: ${parsed.error.issues[0]?.message}`);
      if (firstPlan && !parsed.data.feasibility) {
        throw new Error("the first plan of the cycle has no feasibility");
      }
      plan = parsed.data;
    } catch (error) {
      // Fingerprint cleared, so the next tick retries even when it was only a dirty ref.
      delete work.fingerprint;
      if (error instanceof PlannerLimitError) {
        work.status = "waiting";
        work.limitedUntil = new Date(error.resumeAt).toISOString();
        ctx.timeline("note", `Usage limit reached; planning again after ${work.limitedUntil}.`);
        return this.apply(goal, state, key, before, ctx);
      }
      const failures = (before.planFailures ?? 0) + 1;
      work.planFailures = failures;
      ctx.timeline(
        "plan-failed",
        `Planner failed (${failures}/${MAX_PLAN_FAILURES}): ${errorText(error)}`,
      );
      if (failures >= MAX_PLAN_FAILURES) {
        parkInstance(ctx, "failed", `Planner failed ${failures} times in a row.`);
      }
      return this.apply(goal, state, key, before, ctx);
    }

    delete work.planFailures;
    // The plan can take minutes: re-read the level and run the actions at the stricter of the two.
    // A level lowered to manual meanwhile starts nothing (a report-only pass: starting actions
    // become reports; the next tick holds).
    const freshStored = await this.startLevel(key);
    if (freshStored === "manual") ctx.reportOnly = true;
    const fresh: AutomationLevel = freshStored === "manual" ? "semi" : freshStored;
    if (AUTOMATION_LEVEL_RANK[fresh] < AUTOMATION_LEVEL_RANK[ctx.autonomy]) {
      ctx.autonomy = fresh;
      if (work.autoDecide && this.decisions)
        work.autoDecide = this.decisions.decisionLevel(goal, fresh);
    }
    // The planner re-states what it waits on; a consumed wakeAt never re-fires.
    delete work.waitingOn;
    delete work.wakeAt;
    if (plan.steps) work.steps = mergeSteps(work.steps, plan.steps);
    if (plan.plan.trim()) work.planNoteId = goalPlanNoteId(goal.id, key);
    if (firstPlan && plan.feasibility) {
      work.feasibility = plan.feasibility;
      ctx.timeline("feasibility", plan.feasibility);
      if (plan.atRisk) reportFromGoal(ctx, `Cíl je ohrožený: ${plan.feasibility}`);
    }
    await this.executor.execute(await this.verifyDone(goal, key, plan, facts, ctx), ctx);

    // The facts the next tick will see, with the actions' own changes (a new wakeAt, a
    // started task, the planner's own run). Read through ctx: the handlers mutated it after
    // the deletes above (TS narrows `work`). A parked instance keeps no fingerprint.
    let after: GoalFacts | null = null;
    if (ctx.instance.status !== "parked") {
      try {
        after = await this.facts.collect({ goal, instanceKey: key, instance: work, now });
      } catch (error) {
        // The actions already ran and must be applied. Fall back to the pre-plan facts: the
        // fingerprint stays what this plan saw, so the same facts never re-plan in a loop.
        ctx.timeline("note", `Facts after the actions unreadable: ${errorText(error)}`);
        after = facts;
      }
    }
    if (ctx.instance.status !== "done" && ctx.instance.status !== "parked") {
      if (ctx.instance.waitingOn?.length || ctx.instance.wakeAt) work.status = "waiting";
      // Fresh facts: an id recorded this tick (the planner's run) is known, not "in flight".
      else if (this.inFlight(after ?? facts, work)) {
        // Only the operator can move what is left: waiting, not acting.
        const live = taskFactsOf(after ?? facts).filter(isTaskInFlight);
        work.status =
          live.length > 0 && live.every((t) => t.state === "waiting-operator")
            ? "waiting"
            : "acting";
      } else work.status = "planning";
      // The park summary ("Planner failed 3 times in a row.") is history once a plan went through.
      delete work.summary;
    }
    // The actions' own changes must not wake the planner again.
    if (after) work.fingerprint = goalFingerprint(after);
    return this.apply(goal, state, key, before, ctx);
  }

  /**
   * One director turn in place of the planner call. The turn is long and its tools change the
   * instance meanwhile (`goal_act`, `finish_turn`, a verdict marking it done), so unlike the
   * planner path this never writes back a pre-turn working copy: what the tick owns is cleared
   * before the turn (`wakeAt`, `waitingOn`, the wake marks) and, after it, written onto the FRESH
   * instance (status, `wakeAt`, fingerprint, failure counters, a park) under the state lock. A
   * `done` or tool-made park that landed meanwhile wins.
   */
  private async directorTurn(p: {
    goal: Goal;
    state: GoalState;
    key: string;
    before: GoalInstance;
    ctx: GoalActionContext;
    facts: GoalFacts;
    now: Date;
    level: AutomationLevel;
    released: boolean;
    announced: boolean;
    budgetLeft: GoalBudgetLeft;
    director: GoalDirectorPort;
  }): Promise<void> {
    const { goal, state, key, before, ctx, facts, now } = p;
    const wakeKey = `${goal.id}:${key}`;
    // The reconcile / announce changes of this tick are stored first, as on every other path.
    if (p.announced) {
      await this.apply(goal, state, key, before, ctx);
      ctx.effects.length = 0;
    }
    // The pass starts now: what woke it is consumed (the director re-states waits and wakes).
    this.directorWoken.delete(wakeKey);
    await this.store.update(goal.id, goal.createdAt, (s) => {
      const cur = s.instances[key];
      if (!cur || s.cycle.index !== state.cycle.index) return;
      if (cur.status === "parked" || cur.status === "done") return;
      delete cur.waitingOn;
      delete cur.wakeAt;
      delete cur.limitedUntil;
      delete cur.operatorWake;
      if (p.released) delete cur.held;
    });

    const abort = new AbortController();
    let outcome: DirectorTurnOutcome;
    try {
      outcome = await p.director.runTurn(goal, key, ctx.projectId ?? "", {
        cycle: state.cycle,
        instance: before,
        facts,
        budgetLeft: p.budgetLeft,
        autonomy: p.level,
        reportOnly: ctx.reportOnly,
        now,
        signal: abort.signal,
        // The director's own run counts against the cycle's budget (live, like a task).
        recordRun: (runId) => ctx.recordTask(runId),
      });
    } catch (error) {
      const limit = error instanceof PlannerLimitError ? error : undefined;
      await this.settleDirector(goal, state, key, ctx, (cur) => {
        if (cur.status === "done" || cur.status === "parked") return;
        // Fingerprint cleared, so the next tick retries.
        delete cur.fingerprint;
        if (limit) {
          cur.status = "waiting";
          cur.limitedUntil = new Date(limit.resumeAt).toISOString();
          ctx.timeline(
            "note",
            `Usage limit reached; the director continues after ${cur.limitedUntil}.`,
          );
          return;
        }
        const failures = (cur.planFailures ?? 0) + 1;
        cur.planFailures = failures;
        ctx.timeline(
          "plan-failed",
          `Director turn failed (${failures}/${MAX_PLAN_FAILURES}): ${errorText(error)}`,
        );
        if (failures >= MAX_PLAN_FAILURES) {
          const text = `Director failed ${failures} times in a row.`;
          cur.status = "parked";
          cur.parkedReason = "failed";
          cur.summary = text;
          ctx.timeline("parked", text, { reason: "failed" });
          ctx.activity("goal-parked", `${ctx.label}: ${text}`, { status: "failed" });
        }
      });
      return;
    }

    // The facts the next tick will see: the instance as the turn left it (tasks the director
    // started, waits it set) plus the wake this tick is about to store (facts carry `wakeAt`).
    const fresh = (await this.store.read(goal.id, goal.createdAt)).instances[key];
    let after: GoalFacts = facts;
    let wake: string | undefined;
    if (fresh) {
      try {
        const inFlight = this.inFlight(
          await this.facts.collect({ goal, instanceKey: key, instance: fresh, now }),
          fresh,
        );
        wake =
          outcome.nextWakeAt ??
          (!inFlight && !fresh.waitingOn?.length && !fresh.wakeAt
            ? outcome.fallbackWakeAt
            : undefined);
        if (wake && fresh.wakeAt && Date.parse(fresh.wakeAt) <= Date.parse(wake)) wake = undefined;
        after = await this.facts.collect({
          goal,
          instanceKey: key,
          instance: wake ? { ...fresh, wakeAt: wake } : fresh,
          now,
        });
      } catch (error) {
        ctx.timeline("note", `Facts after the turn unreadable: ${errorText(error)}`);
      }
    }
    const woken = this.directorWoken.delete(wakeKey);
    await this.settleDirector(goal, state, key, ctx, (cur) => {
      if (cur.status === "done") {
        ctx.timeline("note", `Director: ${outcome.summary}`);
        return;
      }
      delete cur.planFailures;
      if (cur.status === "parked" && !outcome.park) {
        ctx.timeline("note", `Director: ${outcome.summary}`);
        return;
      }
      if (outcome.park) {
        const { reason, text } = outcome.park;
        cur.status = "parked";
        cur.parkedReason = reason;
        cur.summary = text;
        delete cur.fingerprint;
        delete cur.wakeAt;
        delete cur.waitingOn;
        ctx.timeline("parked", text, { reason });
        ctx.activity("goal-parked", `${ctx.label}: ${text}`, { status: reason });
        return;
      }
      ctx.timeline(
        "note",
        `Director: ${outcome.summary}${outcome.progress ? "" : " (bez pokroku)"}`,
      );
      if (outcome.question) reportFromGoal(ctx, `Director se ptá: ${outcome.question}`);
      delete cur.summary;
      const live = taskFactsOf(after).filter(isTaskInFlight);
      const inFlight = this.inFlight(after, cur);
      // Nothing else will wake the instance: the director's own wake (or the stall-turn fallback).
      if (wake) cur.wakeAt = wake;
      if (cur.waitingOn?.length || cur.wakeAt) cur.status = "waiting";
      else if (inFlight) {
        cur.status =
          live.length > 0 && live.every((t) => t.state === "waiting-operator")
            ? "waiting"
            : "acting";
      } else cur.status = "planning";
      // A wake that landed meanwhile (verdict, operator) keeps its cleared fingerprint.
      if (woken || cur.fingerprint !== before.fingerprint) delete cur.fingerprint;
      else cur.fingerprint = goalFingerprint(after);
    });
  }

  /**
   * Run `mutate` on the FRESH stored instance under the state lock (a new cycle or a removed
   * instance drops the result with a timeline note), then flush the context's effects.
   */
  private async settleDirector(
    goal: Goal,
    state: GoalState,
    key: string,
    ctx: GoalActionContext,
    mutate: (cur: GoalInstance) => void,
  ): Promise<void> {
    let dropped: string | null = null;
    const fresh = await this.store.update(goal.id, goal.createdAt, (s) => {
      const cur = s.instances[key];
      if (!cur) dropped = "the instance was removed";
      else if (s.cycle.index !== state.cycle.index) dropped = "a new cycle started";
      if (dropped || !cur) return;
      mutate(cur);
    });
    if (!dropped) {
      await this.flush(goal, state.cycle.index, ctx.effects);
      await this.roadmapMirror?.sync(goal, key, fresh.instances[key]);
      return;
    }
    await this.store.appendTimeline(goal.id, {
      at: new Date().toISOString(),
      cycle: fresh.cycle.index,
      instance: key,
      kind: "note",
      text: `Director turn result dropped: ${dropped}.`,
    });
  }

  /**
   * A planner `done` on a goal with a `predicate` is only believed after the independent
   * verifier agrees, and the verifier runs at most once per cycle (`verifiedAt`, reset on
   * rollover). A fail, a verifier error, or a second `done` in the same cycle parks the
   * instance `failed` and drops the plan's actions: no re-plan, no new tasks this cycle.
   * Goals without a predicate, or without a verifier, keep the trusted `done`.
   */
  private async verifyDone(
    goal: Goal,
    key: string,
    plan: GoalPlan,
    facts: GoalFacts,
    ctx: GoalActionContext,
  ): Promise<GoalAction[]> {
    const predicate = goal.predicate?.trim();
    if (!this.verifier || !predicate) return plan.actions;
    const hasDone = plan.actions.some((a) => a.type === "done");
    // Everything since the last plan "finished" with nothing usable: a failed verification,
    // with or without a done (else the planner re-starts the empty task forever).
    const unusable = unusableSinceLastPlan(ctx.instance.taskIds, facts);
    if (unusable.length > 0) {
      ctx.instance.verifiedAt ??= ctx.now.toISOString();
      const titles = unusable.map((t) => t.title ?? t.id).join(", ");
      parkInstance(
        ctx,
        "failed",
        `${VERIFY_FAILED}úloha nevrátila použitelné shrnutí (${titles}).${NO_REPLAN}`,
      );
      return [];
    }
    if (!hasDone) return plan.actions;
    if (ctx.instance.verifiedAt) {
      // A resumed instance keeps its park text (the last verdict) until a plan goes through.
      const last = ctx.instance.summary;
      parkInstance(
        ctx,
        "failed",
        last?.startsWith(VERIFY_FAILED)
          ? last
          : `${VERIFY_FAILED}cíl byl v tomto cyklu už ověřen (${ctx.instance.verifiedAt}).${NO_REPLAN}`,
      );
      return [];
    }
    ctx.instance.verifiedAt = ctx.now.toISOString();
    const abort = new AbortController();
    let evidence: string;
    let passes = false;
    try {
      const [verdict] = await withTimeout(
        this.verifier.verify({
          goal,
          instanceKey: key,
          project: ctx.projectId ?? "",
          criteria: [{ id: "predicate", text: predicate }],
          evidence: `Facts:\n${JSON.stringify(facts, null, 2)}\n\nPlan:\n${plan.plan}`,
          signal: abort.signal,
          recordRun: (runId) => ctx.recordTask(runId),
        }),
        PLAN_TIMEOUT_MS,
        abort,
      );
      passes = verdict?.passes === true;
      evidence = verdict?.evidence ?? "no verdict";
    } catch (error) {
      evidence = errorText(error);
    }
    if (passes) return plan.actions;
    parkInstance(
      ctx,
      "failed",
      `${VERIFY_FAILED}${evidence.trim().replace(/[.\s]+$/, "") || "bez důkazu"}.${NO_REPLAN}`,
    );
    return [];
  }

  /** The effective `autoDecideGoals` at the instance's place; anything unresolvable is manual. */
  private async startLevel(key: string): Promise<AutomationLevel> {
    if (!this.messages) return "manual";
    return this.messages.goalStartLevel(key).catch(() => "manual" as const);
  }

  /**
   * The goal's `expiresAt` passed: every open instance parks `expired` (timeline + activity, so
   * the operator hears it once). Nothing else is touched; an operator resume re-parks next tick.
   */
  private async parkExpired(goal: Goal): Promise<void> {
    const text = `The mandate expired at ${goal.expiresAt}.`;
    const effects: GoalEffect[] = [];
    const state = await this.store.update(goal.id, goal.createdAt, (s) => {
      for (const [key, cur] of Object.entries(s.instances)) {
        if (cur.status === "parked" || cur.status === "done") continue;
        cur.status = "parked";
        cur.parkedReason = "expired";
        cur.summary = text;
        delete cur.fingerprint;
        delete cur.wakeAt;
        delete cur.waitingOn;
        const projectId = key === NO_PROJECT ? undefined : key;
        const label = projectId ? `${goal.name} — ${projectId}` : goal.name;
        effects.push(
          { type: "timeline", instance: key, kind: "parked", text, refs: { reason: "expired" } },
          {
            type: "activity",
            kind: "goal-parked",
            summary: `${label}: ${text}`,
            refs: {
              goalId: goal.id,
              itemId: key,
              ...(projectId ? { projectId } : {}),
              status: "expired",
            },
          },
        );
      }
    });
    await this.flush(goal, state.cycle.index, effects);
  }

  /** Mark the instance held, with one timeline line on the transition only (idle stays silent). */
  private async hold(goal: Goal, state: GoalState, key: string, before: GoalInstance) {
    if (before.held === "autonomy-manual") return;
    let held = false;
    await this.store.update(goal.id, goal.createdAt, (s) => {
      const current = s.instances[key];
      if (!current || s.cycle.index !== state.cycle.index || current.held) return;
      if (current.status === "parked" || current.status === "done") return;
      current.held = "autonomy-manual";
      held = true;
    });
    if (!held) return;
    await this.store.appendTimeline(goal.id, {
      at: new Date().toISOString(),
      cycle: state.cycle.index,
      instance: key,
      kind: "held",
      text: HELD_TEXT,
    });
  }

  /** A task of the instance is still running (or was started and has no facts yet). */
  private inFlight(facts: GoalFacts, instance: GoalInstance): boolean {
    const tasks = taskFactsOf(facts);
    const known = new Set(tasks.map((t) => t.id));
    return tasks.some(isTaskInFlight) || instance.taskIds.some((id) => !known.has(id));
  }

  private async remainingBudget(
    goal: Goal,
    state: GoalState,
    instance: GoalInstance,
    now: Date,
  ): Promise<GoalBudgetLeft> {
    const { maxRunsPerCycle, maxCostUsdPerCycle } = goal.budget ?? {};
    const out: GoalBudgetLeft = {};
    if (maxRunsPerCycle !== undefined) out.runs = maxRunsPerCycle - instance.taskIds.length;
    if (maxCostUsdPerCycle !== undefined) {
      const spent = await this.ledger.sumCostForTasks(
        instance.taskIds,
        new Date(state.cycle.startedAt),
        now,
      );
      out.costUsd = maxCostUsdPerCycle - spent;
    }
    return out;
  }

  /**
   * `GoalActionContext.recordTask`: the task id and the action id that started it land in the
   * stored instance at once, in one update (a crash cannot separate them).
   */
  private async persistTask(
    goal: Goal,
    cycle: number,
    key: string,
    taskId: string,
    actionId?: string,
  ): Promise<void> {
    await this.store.update(goal.id, goal.createdAt, (fresh) => {
      const current = fresh.instances[key];
      if (!current || fresh.cycle.index !== cycle) return;
      if (!current.taskIds.includes(taskId)) current.taskIds.push(taskId);
      if (actionId && !current.appliedActionIds?.includes(actionId)) {
        (current.appliedActionIds ??= []).push(actionId);
      }
    });
  }

  /** Write the working copy onto the fresh instance under the lock, then the effects. */
  /**
   * One `finding` timeline event per newly finished task (a settled outcome), however many
   * ticks or restarts see it: the written events are the memory. It informs the next brief and
   * the operator only, never the facts, the mandate or an approval. A held, parked or done
   * instance does not get here (late), and a task whose cycle ended unseen is lost. Best
   * effort: a failure is logged. Returns whether it added any.
   */
  private async recordFindings(ctx: GoalActionContext, facts: GoalFacts): Promise<boolean> {
    // A settled outcome only: a dead run (no outcome) can still be resumed, and planner or
    // verifier runs in `taskIds` never have one.
    const finished = taskFactsOf(facts).filter((t) => t.outcome !== null);
    if (!finished.length) return false;
    try {
      const events = await this.store.timeline(ctx.goal.id, {
        instance: ctx.instanceKey,
        kind: "finding",
      });
      const known = new Set(events.map((e) => e.refs?.taskId));
      let found = false;
      for (const task of finished) {
        if (known.has(task.id)) continue;
        const summary = task.runId
          ? await this.taskRuns?.getArtifact(task.runId, "summary.md").catch(() => null)
          : null;
        ctx.timeline("finding", findingText(task, summary?.content ?? null), {
          taskId: task.id,
          ...(task.runId ? { runId: task.runId } : {}),
        });
        found = true;
      }
      return found;
    } catch (error) {
      this.log.warn("goal findings not recorded", {
        goalId: ctx.goal.id,
        instance: ctx.instanceKey,
        error: errorText(error),
      });
      return false;
    }
  }

  private async apply(
    goal: Goal,
    state: GoalState,
    key: string,
    before: GoalInstance,
    ctx: GoalActionContext,
  ): Promise<void> {
    await this.applyInstance(goal, state, key, before, ctx);
  }

  /** {@link apply}, reporting whether the result was stored (`false` = stale, dropped). */
  private async applyInstance(
    goal: Goal,
    state: GoalState,
    key: string,
    before: GoalInstance,
    ctx: GoalActionContext,
  ): Promise<boolean> {
    let dropped: string | null = null;
    const fresh = await this.store.update(goal.id, goal.createdAt, (s) => {
      const current = s.instances[key];
      // A new cycle, a removed instance or a park meanwhile: this result is stale.
      if (!current) dropped = "the instance was removed";
      else if (s.cycle.index !== state.cycle.index) dropped = "a new cycle started";
      else if (current.status === "parked" && before.status !== "parked") {
        dropped = "the instance was parked meanwhile";
      }
      if (dropped || !current) return;
      const next = { ...ctx.instance };
      // Tasks recorded via recordTask are already stored; never lose one.
      next.taskIds = [...new Set([...current.taskIds, ...next.taskIds])];
      const applied = [...(current.appliedActionIds ?? []), ...(next.appliedActionIds ?? [])];
      if (applied.length) next.appliedActionIds = [...new Set(applied)];
      // ponytail: a wake landed while the planner ran — keep its cleared fingerprint so it
      // re-plans; finer-grained merges wait for a real need.
      if (current.fingerprint !== before.fingerprint) delete next.fingerprint;
      // A wake on a held instance that landed meanwhile still buys its pass.
      if (current.operatorWake && !before.operatorWake) next.operatorWake = true;
      s.instances[key] = next;
    });
    if (!dropped) {
      await this.flush(goal, state.cycle.index, ctx.effects);
      await this.roadmapMirror?.sync(goal, key, fresh.instances[key]);
      return true;
    }
    await this.store.appendTimeline(goal.id, {
      at: new Date().toISOString(),
      cycle: fresh.cycle.index,
      instance: key,
      kind: "note",
      text: `Tick result dropped: ${dropped}.`,
    });
    return false;
  }

  // ---- goal director (zibby-run MCP tools) ----

  /**
   * The live state a director tool reads: the goal, its current instance and what is left of the
   * cycle's budget (the same numbers the planner prompt gets). `null` = unknown goal/instance.
   */
  async directorState(
    goalId: string,
    key: string,
  ): Promise<{
    goal: Goal;
    cycle: GoalState["cycle"];
    instance: GoalInstance;
    budgetLeft: GoalBudgetLeft;
  } | null> {
    const goal = await this.goals.get(goalId).catch(() => null);
    if (!goal) return null;
    const state = await this.store.read(goal.id, goal.createdAt);
    const instance = state.instances[key];
    if (!instance) return null;
    const budgetLeft = await this.remainingBudget(goal, state, instance, new Date());
    return { goal, cycle: state.cycle, instance, budgetLeft };
  }

  /**
   * Apply ONE action of a director's `goal_act` exactly like a plan's actions: the same
   * {@link GoalActionContext} (facts, live budget, autonomy at the instance's place, task
   * persistence) through the same {@link GoalActionExecutor} (ceiling, level, budget, idempotency,
   * step and handler checks), then the working copy is stored and the effects flushed. Nothing is
   * decided here: an instance that is held (Manual), parked, done, or a paused Autonomy refuses
   * the action up front. The text is what the executor did or refused to do.
   */
  async applyDirectorAction(
    goalId: string,
    key: string,
    action: GoalAction,
  ): Promise<{ applied: boolean; text: string }> {
    const refuse = (text: string) => ({ applied: false, text });
    const goal = await this.goals.get(goalId).catch(() => null);
    if (!goal) return refuse(`Goal ${goalId} not found.`);
    if (!goal.enabled) return refuse("The goal is disabled.");
    if (goalExpired(goal)) return refuse(`The goal's mandate expired at ${goal.expiresAt}.`);
    if (this.autonomy?.isPaused()) return refuse("Autonomy is paused: nothing new starts.");
    const state = await this.store.read(goal.id, goal.createdAt);
    const before = state.instances[key];
    if (!before) return refuse(`Instance ${key} not found.`);
    if (before.status === "parked" || before.status === "done") {
      return refuse(`The instance is ${before.status}; no actions are taken.`);
    }
    const level = await this.startLevel(key);
    if (level === "manual") {
      return refuse("Held: Starting and deciding goals is Manual here; nothing is started.");
    }
    const now = new Date();
    const work = structuredClone(before);
    const facts = await this.facts.collect({ goal, instanceKey: key, instance: before, now });
    const remainingBudget = await this.remainingBudget(goal, state, before, now);
    const ctx = new GoalActionContext(
      goal,
      key,
      work,
      facts,
      now,
      remainingBudget,
      (taskId, actionId) => this.persistTask(goal, state.cycle.index, key, taskId, actionId),
    );
    ctx.autonomy = level;
    await this.executor.execute([action], ctx);
    const stored = await this.applyInstance(goal, state, key, before, ctx);
    const lines = ctx.effects.flatMap((e) => (e.type === "timeline" ? [e.text] : []));
    if (!stored)
      return refuse("The instance changed meanwhile (new cycle or parked); not applied.");
    const refused = lines.some((t) => /^(Not done|Not started|Skipped)/.test(t));
    return {
      applied: !refused,
      text: lines.length ? lines.join("\n") : `${action.type} applied.`,
    };
  }

  /** Count a run a director tool started (the verifier's) against the cycle's budget. */
  async recordDirectorRun(goalId: string, key: string, runId: string): Promise<void> {
    const goal = await this.goals.get(goalId).catch(() => null);
    if (!goal) return;
    const state = await this.store.read(goal.id, goal.createdAt);
    await this.persistTask(goal, state.cycle.index, key, runId);
  }

  /**
   * Wake one director instance (a background verdict landed): its fingerprint is cleared on disk
   * so the next tick runs a turn, and a turn that is running now keeps the wake instead of
   * overwriting it with its own fingerprint.
   */
  async wakeDirector(goalId: string, key: string): Promise<void> {
    this.directorWoken.add(`${goalId}:${key}`);
    const goal = await this.goals.get(goalId).catch(() => null);
    if (!goal) return;
    await this.store.wakeInstance(goal.id, key, goal.createdAt).catch(() => undefined);
  }

  /**
   * Finish a director instance whose every criterion the verifier passed: the same effects as the
   * executor's `done` handler (status, summary, timeline, activity). `false` = nothing changed
   * (unknown instance, already parked or done).
   */
  async markDirectorDone(goalId: string, key: string, summary: string): Promise<boolean> {
    const goal = await this.goals.get(goalId).catch(() => null);
    if (!goal) return false;
    const marked = { value: false, cycle: 0 };
    await this.store.update(goal.id, goal.createdAt, (s) => {
      const current = s.instances[key];
      if (!current || current.status === "done" || current.status === "parked") return;
      current.status = "done";
      current.summary = summary;
      delete current.waitingOn;
      delete current.wakeAt;
      marked.value = true;
      marked.cycle = s.cycle.index;
    });
    if (!marked.value) return false;
    const projectId = key === "_" ? undefined : key;
    const label = projectId ? `${goal.name} — ${projectId}` : goal.name;
    await this.flush(goal, marked.cycle, [
      { type: "timeline", instance: key, kind: "done", text: summary },
      {
        type: "activity",
        kind: "goal-done",
        summary: `${label}: ${summary}`,
        refs: { goalId: goal.id, itemId: key, ...(projectId ? { projectId } : {}) },
      },
    ]);
    return true;
  }

  private async flush(goal: Goal, cycle: number, effects: GoalEffect[]): Promise<void> {
    for (const e of effects) {
      if (e.type === "timeline") {
        await this.store.appendTimeline(goal.id, {
          at: new Date().toISOString(),
          cycle,
          instance: e.instance,
          kind: e.kind,
          text: e.text,
          ...(e.refs ? { refs: e.refs } : {}),
        });
      } else {
        await this.activity.record({ kind: e.kind, summary: e.summary, refs: e.refs });
      }
    }
  }
}

/**
 * Cycle + instance bookkeeping (runs under the state lock, no I/O): a standing goal past
 * a cadence boundary starts ONE new cycle anchored at the latest boundary (missed
 * boundaries are not replayed); a one-off goal keeps cycle 0 with the goal's deadline.
 * New in-scope projects get an instance; an instance whose project left the scope is
 * marked `done` with a note (nothing is dropped). `held` keys (manual start level) are seeded
 * silently: no `goal-started` activity and no "started" timeline line (their `held` line says it).
 */
export function bookkeep(
  goal: Goal,
  s: GoalState,
  keys: string[],
  now: Date,
  effects: GoalEffect[],
  held: ReadonlySet<string> = new Set(),
): void {
  const timeline = (instance: string, kind: string, text: string) =>
    effects.push({ type: "timeline", instance, kind, text });
  const activity = (summary: string, instance?: string) =>
    effects.push({
      type: "activity",
      kind: "goal-started",
      summary,
      refs: {
        goalId: goal.id,
        ...(instance ? { itemId: instance } : {}),
        ...(instance && instance !== NO_PROJECT ? { projectId: instance } : {}),
      },
    });
  const deadlineFrom = (start: string) =>
    goal.cycleHours === undefined
      ? undefined
      : new Date(Date.parse(start) + goal.cycleHours * HOUR_MS).toISOString();

  if (goal.cadence) {
    if (s.cycle.index === 0 && s.cycle.deadlineAt === undefined) {
      const d = deadlineFrom(s.cycle.startedAt);
      if (d) s.cycle.deadlineAt = d;
    }
    const latest = latestCycleStart(goal.cadence, new Date(s.cycle.startedAt), now);
    if (latest) {
      const startedAt = latest.toISOString();
      const deadlineAt = deadlineFrom(startedAt);
      s.cycle = { index: s.cycle.index + 1, startedAt, ...(deadlineAt ? { deadlineAt } : {}) };
      s.nudges = {};
      delete s.messages;
      delete s.decisions;
      for (const [key, inst] of Object.entries(s.instances)) {
        if (!keys.includes(key)) continue;
        // Tasks the old cycle still has in flight are carried over (the facts keep only the live
        // ones, the engine drops an ended one on its next tick): the new plan counts them
        // instead of starting duplicates. The planner's own runs are not work to carry.
        const carried = [
          ...(inst.carriedTasks ?? []),
          ...inst.taskIds
            .filter((id) => !isPlannerRun(id))
            .map((id) => {
              const stepId = inst.steps?.find((st) => st.taskId === id)?.id;
              return { taskId: id, ...(stepId ? { stepId } : {}) };
            }),
        ].filter((c, i, all) => all.findIndex((x) => x.taskId === c.taskId) === i);
        s.instances[key] = {
          status: "planning",
          taskIds: [],
          ...(carried.length ? { carriedTasks: carried } : {}),
          ...(inst.planNoteId ? { planNoteId: inst.planNoteId } : {}),
          // Still held: the hold carries over, so the new cycle writes no second `held` line.
          ...(held.has(key) && inst.held ? { held: inst.held } : {}),
        };
      }
      if (keys.length === 0 || keys.some((k) => !held.has(k))) {
        timeline("*", "cycle-started", `Cycle ${s.cycle.index} started.`);
        activity(`${goal.name}: cycle ${s.cycle.index} started`);
      }
    }
  } else if (goal.deadline) {
    s.cycle.deadlineAt = goal.deadline;
  } else {
    delete s.cycle.deadlineAt;
  }

  for (const key of keys) {
    if (Object.hasOwn(s.instances, key)) continue;
    s.instances[key] = { status: "planning", taskIds: [] };
    if (held.has(key)) continue;
    timeline(key, "instance-started", "Instance started.");
    activity(key === NO_PROJECT ? `${goal.name}: started` : `${goal.name} — ${key}: started`, key);
  }
  for (const [key, inst] of Object.entries(s.instances)) {
    if (keys.includes(key) || inst.status === "done") continue;
    inst.status = "done";
    inst.summary = "Left the goal's scope.";
    delete inst.waitingOn;
    delete inst.wakeAt;
    timeline(key, "note", "The project left the goal's scope; instance closed.");
  }
}

/** Errors kept on a failed step's `note`. */
const STEP_NOTE_MAX = 300;

/**
 * The tasks started since the last plan (after the newest planner run in `taskIds`; only ids the
 * pre-plan facts know, so this plan's own run is not the boundary), when there is at least one
 * and every one finished with an unusable summary. Otherwise empty.
 */
export function unusableSinceLastPlan(taskIds: string[], facts: GoalFacts): GoalTaskFact[] {
  const byId = new Map(taskFactsOf(facts).map((t) => [t.id, t]));
  const known = taskIds.filter((id) => byId.has(id));
  let from = 0;
  known.forEach((id, i) => {
    if (isPlannerRun(id)) from = i + 1;
  });
  const recent = known
    .slice(from)
    .flatMap((id) => byId.get(id) ?? [])
    .filter((t) => t.status !== "missing");
  return recent.length > 0 && recent.every((t) => t.summaryUsable === false) ? recent : [];
}

/**
 * Settle the running steps whose task finished (before the planner runs, so it sees accurate
 * state and the done/total counts are right even if it never restates them): outcome `done` →
 * `done`; outcome `error` or a cancelled/failed/dead-lettered task → `failed` with the error.
 */
export function reconcileSteps(instance: GoalInstance, facts: GoalFacts): void {
  if (!instance.steps?.length) return;
  const byId = new Map<string, GoalTaskFact>(taskFactsOf(facts).map((t) => [t.id, t]));
  for (const step of instance.steps) {
    if (step.status !== "running" || !step.taskId) continue;
    const task = byId.get(step.taskId);
    if (!task) continue;
    if (task.outcome === "done") {
      step.status = "done";
      delete step.note;
    } else if (task.outcome === "error") {
      step.status = "failed";
      step.note = (task.error ?? "The task failed.").slice(0, STEP_NOTE_MAX);
    } else if (
      task.status === "cancelled" ||
      task.status === "failed" ||
      task.status === "dead-letter"
    ) {
      step.status = "failed";
      step.note = `The task ended: ${task.status}.`;
    }
  }
}

/**
 * Keep only the carried tasks still alive (the facts list exactly those): an ended one belongs
 * to the closed cycle. Returns whether the stored list changed.
 */
export function pruneCarried(instance: GoalInstance, facts: GoalFacts): boolean {
  const carried = instance.carriedTasks;
  if (!carried?.length) return false;
  const live = new Set(
    taskFactsOf(facts)
      .filter((t) => t.carried)
      .map((t) => t.id),
  );
  const kept = carried.filter((c) => live.has(c.taskId));
  if (kept.length === carried.length) return false;
  if (kept.length) instance.carriedTasks = kept;
  else delete instance.carriedTasks;
  return true;
}

/**
 * One `report` (timeline + operator activity) per task that starts waiting on the operator (a
 * parked run, an approval, a held task) — not repeated every tick: the ids already reported are
 * kept on the instance and forgotten once the task moves on. Returns whether anything changed.
 */
export function announceWaiting(ctx: GoalActionContext, facts: GoalFacts): boolean {
  const waiting = taskFactsOf(facts).filter((t) => t.state === "waiting-operator");
  const reported = ctx.instance.reportedWaiting ?? [];
  const now = new Set(waiting.map((t) => t.id));
  const fresh = waiting.filter((t) => !reported.includes(t.id));
  const kept = reported.filter((id) => now.has(id));
  for (const t of fresh) {
    const step = ctx.instance.steps?.find((s) => s.taskId === t.id);
    reportFromGoal(
      ctx,
      `Task ${t.id}${step ? ` [step ${step.title}]` : ""} waits on you${t.reason ? `: ${t.reason}` : "."}`,
    );
  }
  const next = [...kept, ...fresh.map((t) => t.id)];
  if (fresh.length === 0 && kept.length === reported.length) return false;
  if (next.length) ctx.instance.reportedWaiting = next;
  else delete ctx.instance.reportedWaiting;
  return true;
}

/**
 * The planner's full step list replaces the stored one (capped); a step it does not restate
 * with a `taskId` keeps the one the engine recorded. The planner's statuses win.
 */
function mergeSteps(stored: GoalStep[] | undefined, planned: GoalStep[]): GoalStep[] {
  const old = new Map((stored ?? []).map((s) => [s.id, s]));
  return planned.slice(0, GOAL_STEPS_MAX).map((step) => {
    const taskId = step.taskId ?? old.get(step.id)?.taskId;
    return { ...step, ...(taskId ? { taskId } : {}) };
  });
}

/** The refs whose settling wakes the instance: its tasks and what it waits on. */
function instanceRefs(instance: GoalInstance): string[] {
  return [
    ...instance.taskIds,
    ...(instance.carriedTasks ?? []).map((c) => c.taskId),
    ...(instance.waitingOn ?? []).map((w) => w.ref),
  ];
}

/** Rejects after `ms` and aborts `abort`, so the planner stops its model run. */
function withTimeout<T>(promise: Promise<T>, ms: number, abort: AbortController): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort.abort();
      reject(new Error(`planner timed out after ${ms} ms`));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
