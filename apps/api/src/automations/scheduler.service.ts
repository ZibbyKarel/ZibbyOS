import { randomUUID } from "node:crypto";
import { Injectable, type OnModuleDestroy, type OnModuleInit, Optional } from "@nestjs/common";
import {
  type Automation,
  type AutomationFire,
  type Signal,
  type TaskTarget,
  isCompanyArmed,
} from "@zibby/contracts";
import { AgentFactoryService } from "../agent-factory/agent-factory.service";
import { BriefingService } from "../briefing/briefing.service";
import { ExternalSkillsService } from "../external-skills/external-skills.service";
import { VaultIngestService } from "../memory/vault-ingest.service";
import { VaultLintService } from "../memory/vault-lint.service";
import { VaultPruneService } from "../memory/vault-prune.service";
import { SlackDigestService } from "../slack-digest/slack-digest.service";
import { MemoryDistillerService } from "../memory/memory-distiller.service";
import { PatternExtractorService } from "../patterns/pattern-extractor.service";
import { GapDetectorService } from "../gaps/gap-detector.service";
import { WatcherHealthRegistry } from "../health/watcher-health.registry";
import { ArchService } from "../arch/arch.service";
import { ReviewLearningService } from "../review-learning/review-learning.service";
import { SelfKnowledgeService } from "../self-knowledge/self-knowledge.service";
import { MachineConfigStore } from "../machine/machine-config.store";
import { SecurityService } from "../security/security.service";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { TraceContextService } from "../shared/logging/trace-context.service";
import { TickingWatcherBase } from "../shared/ticking-watcher-base";
import { SystemConfigStore } from "../system/system-config.store";
import { TaskSchedulerService } from "../tasks/task-scheduler.service";
import { AutomationFiresStore } from "./automation-fires.store";
import { AutomationsStorageService } from "./automations.storage.service";
import { SignalBusService } from "./signal-bus.service";
import { latestMatchBetween, matchesCron } from "./cron";
import { SchedulerHeartbeatStore } from "./scheduler-heartbeat.store";
import { isPrimaryInstance } from "../shared/instance-role";

type FireLink = NonNullable<Parameters<AutomationFiresStore["begin"]>[3]>;

/** What a dispatch produced: its ref, and `runRef` only when that ref is a live run. */
interface DispatchResult {
  ref: string;
  runRef?: string;
}

/**
 * The heartbeat (Phase 5). A once-a-minute tick fires due cron automations,
 * starting their target run through the normal runners — so any external-effect
 * action still hits the approval gate (autonomy of planning, not of destructive
 * action). Idempotent per minute (a run won't double-fire within the same wall
 * minute); after a restart one catch-up fire covers the latest missed slot (see
 * recoverAfterRestart). Event triggers are fired via the manual `trigger` path (no event bus yet).
 */
@Injectable()
export class SchedulerService extends TickingWatcherBase implements OnModuleInit, OnModuleDestroy {
  private unsubscribe: (() => void) | null = null;
  /** Pending while boot recovery is still claiming slots; ticks wait on it. */
  private claimsDone: Promise<void> | null = null;
  /** Wall-clock of the last tick (any path, incl. test-driven `tick()`) — the M8
   * department probe's heartbeat. Distinct from the base's timer-path-only F6c
   * field (which is private up there, so this needed its own name). */
  private lastTickAtM8: string | null = null;
  protected readonly log: ScopedLogger;
  protected readonly watcherId = "scheduler" as const;

  constructor(
    private readonly storage: AutomationsStorageService,
    private readonly logger: LoggerService,
    private readonly trace: TraceContextService,
    private readonly briefing: BriefingService,
    private readonly distiller: MemoryDistillerService,
    private readonly patterns: PatternExtractorService,
    private readonly gaps: GapDetectorService,
    private readonly systemConfig: SystemConfigStore,
    private readonly agentFactory: AgentFactoryService,
    private readonly taskScheduler: TaskSchedulerService,
    private readonly selfKnowledge: SelfKnowledgeService,
    private readonly security: SecurityService,
    private readonly arch: ArchService,
    private readonly watcherHealthRegistry: WatcherHealthRegistry,
    private readonly reviewLearning: ReviewLearningService,
    private readonly signalBus: SignalBusService,
    private readonly vaultLint: VaultLintService,
    private readonly externalSkills: ExternalSkillsService,
    private readonly fires: AutomationFiresStore,
    private readonly slackDigest: SlackDigestService,
    private readonly vaultIngest: VaultIngestService,
    private readonly vaultPrune: VaultPruneService,
    /** Multi-company arming filter; absent = every company armed. */
    @Optional() private readonly machineConfig?: MachineConfigStore,
    /** Persisted `lastTickAt` for the boot catch-up; absent = no catch-up, no writes. */
    @Optional() private readonly heartbeat?: SchedulerHeartbeatStore,
  ) {
    super();
    this.log = logger.child(SchedulerService.name);
  }

  async onModuleInit(): Promise<void> {
    // Signal-triggered automations dispatch through this same path (the bus is a leaf
    // module the producers inject, so it can't depend on the scheduler directly).
    this.signalBus.registerDispatcher((automation, signal) =>
      this.recordFire(automation, "signal", signal),
    );
    this.unsubscribe = this.systemConfig.onChange(() => this.arm());
    // F6c: self-register the heartbeat probe (the base's lastTickAt, stamped on the
    // timer path; the M8 `health()` below keeps its own tick()-stamped field).
    this.watcherHealthRegistry.register(() => this.watcherHealth());
    // Fires a crashed process left `running` are closed out before the loop arms.
    const interrupted = await this.fires.reconcile().catch((error): AutomationFire[] => {
      this.log.warn("fire reconcile failed", { error: String(error) });
      return [];
    });
    // Loop interval from the operator-owned system config; `0` disables it (the test
    // default — tests drive `tick()` directly). Re-arm live when the config changes.
    this.arm();
    // Re-run interrupted cron fires and catch up one missed slot — NOT awaited: a slow
    // in-process handler must never hold up API startup.
    void this.recoverAfterRestart(new Date(), interrupted ?? []).catch((error) =>
      this.log.warn("restart recovery failed", { error: String(error) }),
    );
  }

  protected tickMs(): number {
    return this.systemConfig.current().automationTickMs;
  }

  /** The timer-driven path — goes through the base's skip-if-in-flight guard. */
  protected async runTick(now?: Date): Promise<void> {
    await this.tick(now);
  }

  /** (Re-)arm the loop from `systemConfig.automationTickMs`; `0` leaves it disabled. */
  protected override arm(): void {
    super.arm();
    const tickMs = this.tickMs();
    if (tickMs > 0) {
      this.log.info("scheduler started", { tickMs });
    } else {
      this.log.debug("scheduler tick disabled (automationTickMs <= 0)");
    }
  }

  onModuleDestroy(): void {
    this.stopTimer();
    this.unsubscribe?.();
  }

  /**
   * Heartbeat for the /health probe (M8). `running` is whether the tick loop is
   * armed; `tickMs === 0` is the intentional test/CI mode (disabled, not broken).
   * `lastTickAt` is null until the first tick fires.
   */
  health(): { running: boolean; tickMs: number; lastTickAt: string | null } {
    return { running: this.isArmed(), tickMs: this.tickMs(), lastTickAt: this.lastTickAtM8 };
  }

  /** Evaluate all enabled cron automations against `now`; fire the due ones. */
  async tick(now: Date = new Date()): Promise<string[]> {
    // Wait for boot recovery's claims (not its handlers) so we neither double-fire a slot
    // it is about to claim nor advance the heartbeat past a slot it hasn't processed.
    await this.claimsDone;
    this.lastTickAtM8 = now.toISOString();
    const minute = now.toISOString().slice(0, 16);
    const fired: string[] = [];
    const machine = await this.machineConfig?.read();
    for (const automation of await this.storage.list()) {
      if (!automation.enabled || automation.trigger.type !== "cron") continue;
      if (!isCompanyArmed(automation.companyId, machine)) continue;
      if (!matchesCron(automation.trigger.expr, now)) continue;
      // Idempotence: don't fire twice within the same wall minute.
      if (automation.lastFiredAt?.slice(0, 16) === minute) continue;
      // Each cron-fired run gets its own trace scope (no request to inherit one),
      // so the run it dispatches links back to this tick.
      await this.trace.run({ traceId: randomUUID() }, () =>
        this.fire(automation, now.toISOString()),
      );
      fired.push(automation.id);
    }
    if (fired.length > 0) this.log.info("automations fired", { count: fired.length, ids: fired });
    // Written last: a crash mid-tick leaves the unfired slots inside the next catch-up window.
    await this.writeHeartbeat(now);
    return fired;
  }

  private async writeHeartbeat(at: Date): Promise<void> {
    await this.heartbeat
      ?.write(at)
      .catch((error) => this.log.warn("heartbeat write failed", { error: String(error) }));
  }

  /**
   * Boot recovery for the primary instance. Per enabled, armed, cron automation at most
   * ONE fire: an interrupted cron fire is re-run (`rerun-after-restart`; never a rerun of
   * a rerun, so a crash loop can't repeat forever), otherwise the latest cron slot missed
   * since the persisted heartbeat fires once (`catch-up`). The claim (`lastFiredAt`) is
   * stamped BEFORE dispatch, off a fresh read of the automation, so a second quick boot or
   * the minute tick can't fire the same slot again. Claims run one automation at a time
   * but dispatches don't block each other; `tick` waits for the claims (never the
   * handlers), so it can't race them or advance the heartbeat past an unprocessed slot.
   * Manual/signal fires are not re-run (payload isn't persisted). No heartbeat = no catch-up.
   */
  private async recoverAfterRestart(now: Date, closed?: AutomationFire[]): Promise<void> {
    if (!isPrimaryInstance()) return;
    let claimsDone: () => void = () => {};
    this.claimsDone = new Promise<void>((resolve) => {
      claimsDone = resolve;
    });
    const dispatches: Promise<void>[] = [];
    try {
      const interrupted = closed ?? (await this.fires.reconcile(now));
      const heartbeat = (await this.heartbeat?.read()) ?? null;
      const machine = await this.machineConfig?.read();
      for (const listed of await this.storage.list()) {
        if (!listed.enabled || listed.trigger.type !== "cron") continue;
        if (!isCompanyArmed(listed.companyId, machine)) continue;
        try {
          const dispatch = await this.recoverAutomation(listed.id, interrupted, heartbeat, now);
          if (dispatch) dispatches.push(dispatch);
        } catch (error) {
          this.log.warn("automation recovery failed", { id: listed.id, error: String(error) });
        }
        await new Promise<void>((resolve) => setImmediate(resolve)); // keep the loop responsive
      }
      // Never move the heartbeat backwards (a tick may have written a later one).
      const existing = (await this.heartbeat?.read().catch(() => null)) ?? null;
      await this.writeHeartbeat(existing && existing > now ? existing : now);
    } finally {
      claimsDone();
    }
    await Promise.allSettled(dispatches);
  }

  /** Claims this automation's recovery fire (if any); resolves to its in-flight dispatch. */
  private async recoverAutomation(
    id: string,
    interrupted: AutomationFire[],
    heartbeat: Date | null,
    now: Date,
  ): Promise<Promise<void> | undefined> {
    // Fresh read: the listed copy may predate a claim made while we were busy elsewhere.
    const automation = await this.storage.get(id);
    if (!automation.enabled || automation.trigger.type !== "cron") return undefined;
    const expr = automation.trigger.expr;
    const lastFired = automation.lastFiredAt ? Date.parse(automation.lastFiredAt) : 0;
    let covered = 0; // an interrupted fire whose dispatch had already happened
    const cut = interrupted
      .filter((f) => f.source === "cron" && f.automationId === id)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    if (cut) {
      const startedAt = Date.parse(cut.startedAt);
      if (lastFired >= startedAt) return undefined; // already re-run/fired: quick second boot
      if (cut.reason === "rerun-after-restart") {
        covered = startedAt; // a rerun is never re-run; its slot may still be caught up below
      } else if (await this.dispatchAlreadyHappened(automation, cut.startedAt)) {
        covered = startedAt;
      } else {
        return this.claimAndFire(automation, now, {
          reason: "rerun-after-restart",
          rerunOf: cut.id,
        });
      }
    }
    if (!heartbeat || heartbeat.getTime() >= now.getTime()) return undefined;
    const after = Math.max(heartbeat.getTime(), lastFired, covered);
    const slot = latestMatchBetween(expr, new Date(after), now);
    return slot ? this.claimAndFire(automation, slot, { reason: "catch-up" }) : undefined;
  }

  /** A run-backed target's fire is closed once `createTask` returns; check it got that far. */
  private async dispatchAlreadyHappened(
    automation: Automation,
    sinceIso: string,
  ): Promise<boolean> {
    const { type } = automation.target;
    if (type !== "agent" && type !== "workflow" && type !== "task") return false;
    return this.taskScheduler.hasTaskForAutomation(automation.id, sinceIso).catch(() => false);
  }

  private async claimAndFire(
    automation: Automation,
    claimAt: Date,
    link: FireLink,
  ): Promise<Promise<void>> {
    await this.storage.markFired(automation.id, claimAt.toISOString());
    return this.trace
      .run({ traceId: randomUUID() }, () =>
        this.recordFire(automation, "cron", undefined, undefined, link),
      )
      .then(
        () => undefined,
        () => undefined, // recordFire already logged the failure on the fire record
      );
  }

  /** Fire an automation now (manual/event path); returns a run reference. */
  async trigger(id: string, extraPrompt?: string): Promise<string> {
    const automation = await this.storage.get(id);
    const ref = await this.recordFire(automation, "manual", undefined, extraPrompt);
    await this.storage.markFired(id, new Date().toISOString());
    return ref;
  }

  private async fire(automation: Automation, at: string): Promise<void> {
    await this.recordFire(automation, "cron");
    await this.storage.markFired(automation.id, at);
  }

  /**
   * Wrap {@link dispatch} in a fire record + log (todo-4) — every path (cron, manual,
   * signal) goes through here. A run-backed target's record carries the run ref (the
   * run owns its own lifecycle and log); an in-process handler's log is the only
   * trace it leaves. Store failures are only warned about — they never block the
   * dispatch — and a throwing handler still rejects to the caller after recording.
   */
  private async recordFire(
    automation: Automation,
    source: AutomationFire["source"],
    signal?: Signal,
    extraPrompt?: string,
    link?: FireLink,
  ): Promise<string> {
    const { id } = automation;
    const warn = (error: unknown) =>
      this.log.warn("automation fire record failed", { id, error: String(error) });
    const fire = await (
      link ? this.fires.begin(id, source, undefined, link) : this.fires.begin(id, source)
    ).catch(warn);
    const note = async (line: string) => {
      if (fire) await this.fires.appendLog(id, fire.id, line).catch(warn);
    };
    const end = async (patch: Parameters<AutomationFiresStore["finish"]>[2]) => {
      if (fire) await this.fires.finish(id, fire.id, patch).catch(warn);
    };
    const startedAt = Date.now();
    await note(
      `start target=${automation.target.type} prompt=${(automation.prompt ?? "").slice(0, 200)}${extraPrompt ? ` extra=${extraPrompt.slice(0, 200)}` : ""}`,
    );
    try {
      const { ref, runRef } = await this.dispatch(automation, signal, extraPrompt);
      await note(`done in ${Date.now() - startedAt} ms: ${ref}`);
      await end({ status: "done", result: ref, ...(runRef ? { runRef } : {}) });
      return ref;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Only the stack's frame lines — its header (and a multi-line message) is logged above.
      const frames =
        error instanceof Error
          ? (error.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line))
          : [];
      await note([`error: ${message}`, ...frames].join("\n"));
      await note(`failed in ${Date.now() - startedAt} ms`);
      await end({ status: "error", error: message });
      throw error;
    }
  }

  /**
   * Start the target run via the appropriate runner; return its id reference. A
   * `signal` (signal-trigger path) appends its title+body to the run's text/prompt
   * and attributes a `task` target to the signal's project.
   */
  private async dispatch(
    automation: Automation,
    signal?: Signal,
    extraPrompt?: string,
  ): Promise<DispatchResult> {
    const { target } = automation;
    const signalText = signal ? `${signal.title}\n\n${signal.body}` : undefined;
    const prompt =
      [automation.prompt, extraPrompt, signalText].filter(Boolean).join("\n\n") || undefined;
    this.log.info("dispatching automation", { id: automation.id, target: target.type });
    // Per-automation engine override: rides the task to an agent target's run, where it
    // wins over the agent's own engine (workflow stages keep their own engines).
    const engineOverride = automation.engine
      ? { engine: automation.engine, engineModel: automation.engineModel }
      : {};
    switch (target.type) {
      case "agent":
      case "workflow": {
        // Everything that creates a run instance counts toward the run-slot limit, so
        // an agent / workflow automation goes through the task scheduler with an
        // explicit target (skips classification). The workflow's first-phase input is
        // the automation's free-text prompt (Phase 116b), as before.
        const explicit: TaskTarget =
          target.type === "agent"
            ? { kind: "agent", id: target.agentId, name: target.agentId }
            : { kind: "workflow", id: target.workflowId, name: target.workflowId };
        const result = await this.taskScheduler.createTask(
          {
            text: prompt ?? "",
            ...(signal ? { title: signal.title.slice(0, 200) } : {}),
            target: explicit,
            source: "automation",
            automationId: automation.id,
            ...(target.type === "agent" ? engineOverride : {}),
          },
          Date.now(),
          signal?.projectId,
          explicit,
          false,
        );
        return result.outcome === "dispatched"
          ? { ref: result.runRef, runRef: result.runRef }
          : { ref: result.task.id };
      }
      case "briefing": {
        // Deterministic assembly, not a claude run — dispatch straight to the
        // briefing service and return the vault note id as the run ref. The prompt
        // steers the optional butler-voice headline ("how to write the briefing").
        const { noteId } = await this.briefing.generate(new Date(), prompt);
        return { ref: noteId };
      }
      case "memory-distill": {
        // Nightly system automation: distil durable learnings out of finished runs
        // into the vault. Not a claude run in the usual sense — a single cheap model
        // pass owned by the system; the ref is `memory-distill:<count>`.
        return { ref: await this.distiller.distill() };
      }
      case "pattern-extract": {
        // M4 nightly job: scan 30 days of approval-decision activity, draft rule
        // proposals into vault/patterns-suggestions.md; ref = `patterns:<count>`.
        const { proposals } = await this.patterns.extract(new Date(), {
          automationId: automation.id,
        });
        return { ref: `patterns:${proposals.length}` };
      }
      case "gap-detect": {
        // M5: scan recurring task creation for automatable manual work, draft
        // suggestions into the vault. Deterministic; ref = `gaps:<count>`.
        const { suggestions } = await this.gaps.detect(new Date(), {
          automationId: automation.id,
        });
        return { ref: `gaps:${suggestions.length}` };
      }
      case "agent-factory": {
        // Phase 4b: scan recurring orchestrator-fallback telemetry for a missing
        // specialist agent, park a deterministic candidate behind the
        // `agent-proposal` Tier-3 approval. Deterministic; ref = `agent-proposals:<count>`.
        const { proposed } = await this.agentFactory.detect();
        return { ref: `agent-proposals:${proposed.length}` };
      }
      case "task": {
        // Phase 116b — the "prompt automation": fire through the EXISTING task
        // workflow exactly like the New Task dialog, reusing classification, the
        // orchestrator fallback, attribution, the budget/limit/concurrency guard,
        // the approval gate, attachment feeding and toolGrants. `target.target`
        // (an @-mentioned run target) is threaded BOTH into the input and as the
        // explicit-target arg — present, it bypasses classification; absent, the
        // task classifier/orchestrator-fallback decides at fire time.
        const result = await this.taskScheduler.createTask(
          {
            text: [target.text, extraPrompt, signalText].filter(Boolean).join("\n\n"),
            ...(signal ? { title: signal.title.slice(0, 200) } : {}),
            target: target.target,
            attachmentSetId: target.attachmentSetId,
            output: target.output,
            toolGrants: target.toolGrants,
            source: "automation",
            automationId: automation.id,
            ...engineOverride,
          },
          Date.now(),
          signal?.projectId,
          target.target,
          false, // synchronous cron fire — the existing dispatch() contract
        );
        // A synchronous (`background: false`) create only ever resolves to
        // "dispatched" (a live run) or "scheduled" (held/queued/limit-deferred) —
        // "pending" is exclusively the interactive dialog's background path.
        return result.outcome === "dispatched"
          ? { ref: result.runRef, runRef: result.runRef }
          : { ref: result.task.id };
      }
      case "self-knowledge": {
        // F4c nightly system automation: deterministic re-compose + AUTO-block
        // merge write, not a claude run. Fail-open like memory-distill — a vault
        // hiccup must never kill the tick.
        try {
          const drift = await this.selfKnowledge.check();
          await this.selfKnowledge.write();
          return { ref: `self-knowledge:${drift ? "refreshed" : "clean"}` };
        } catch (error) {
          this.log.warn("self-knowledge refresh failed", { error: String(error) });
          return { ref: "self-knowledge:error" };
        }
      }
      case "vault-lint": {
        // Nightly report-only vault lint → knowledge/vault-lint.md. Fail-open.
        try {
          const r = await this.vaultLint.run();
          return { ref: `vault-lint:${r.brokenLinks}/${r.orphans}/${r.stale}` };
        } catch (error) {
          this.log.warn("vault lint failed", { error: String(error) });
          return { ref: "vault-lint:error" };
        }
      }
      case "vault-ingest": {
        // Nightly raw → wiki distillation (read-only model turn). Fail-open: `run` never throws.
        try {
          return { ref: await this.vaultIngest.run() };
        } catch (error) {
          this.log.warn("vault ingest failed", { error: String(error) });
          return { ref: "vault-ingest:error" };
        }
      }
      case "vault-prune": {
        // Monthly deterministic raw/ cleanup; pointers go to source-ledger first. Fail-open.
        try {
          return { ref: await this.vaultPrune.run() };
        } catch (error) {
          this.log.warn("vault prune failed", { error: String(error) });
          return { ref: "vault-prune:error" };
        }
      }
      case "slack-digest": {
        // Evening read-only claude turn over the day's Slack → vault `slack-<date>`.
        // Fail-open: `run` never throws; the guard is for a vault/DI surprise.
        try {
          return { ref: await this.slackDigest.run(undefined, extraPrompt) };
        } catch (error) {
          this.log.warn("slack digest failed", { error: String(error) });
          return { ref: "slack-digest:error" };
        }
      }
      case "security-scan": {
        // NS2 F5a: weekly system automation — dependency CVEs (Dependabot REST)
        // + a bounded secret scan, deterministic; ref = `security:<count>`.
        const { findings } = await this.security.scan();
        return { ref: `security:${findings.length}` };
      }
      case "arch-audit": {
        // NS2 F5c: nightly system automation — graphify god-node/community deltas
        // + a madge circular-dep check, deterministic; ref = `arch:<count>`.
        const { findings } = await this.arch.audit();
        return { ref: `arch:${findings.length}` };
      }
      case "review-learn": {
        // PR review learning v1: ingest new review comments on ZIBBY's own PRs,
        // distil them into candidate rules, park an approval for any rule that just
        // hit its 2nd occurrence. Proposes ≠ activates; ref = `review-rules:<count>`.
        const { observations } = await this.reviewLearning.learn();
        return { ref: `review-rules:${observations}` };
      }
      case "external-skills-sync": {
        // Weekly: check every installed GitHub skill. Changed upstream content is never
        // installed here, only reported (`skill-update-available`); the operator syncs it.
        const { updated } = await this.externalSkills.syncAll();
        return { ref: `external-skills:${updated.length}` };
      }
    }
  }
}
