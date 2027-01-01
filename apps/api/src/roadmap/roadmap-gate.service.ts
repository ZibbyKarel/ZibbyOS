import { Inject, Injectable, forwardRef } from "@nestjs/common";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import type {
  CloseRoadmapItemInput,
  DepartmentId,
  Project,
  ProjectBudget,
  RoadmapItem,
  RoadmapItemRun,
  RoadmapLimitHold,
  RoutingProposal,
  TaskOutput,
  TaskRouting,
  TaskTarget,
} from "@zibby/contracts";
import { isGated, isGoalOwned, priorityRank, stackParent } from "@zibby/contracts";
import { parsePrNumber } from "../git-host/git-host-url";
import { ActivityLogService } from "../activity/activity-log.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { BudgetLedgerStore } from "../budget/ledger.store";
import { ProjectLocalService } from "../projects/project-local.service";
// 125e — see `project-pr.service.ts`'s import comment for why this needs `forwardRef`.
import { ProjectPrService } from "../projects/project-pr.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { ResolvedProjectService } from "../projects/resolved-project.service";
import { collisionResistantId, withPathLock } from "../shared/file-storage";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { AttachmentStorageService } from "../tasks/attachment-storage.service";
import { ScheduledTasksStorageService } from "../tasks/scheduled-tasks.storage.service";
import { TaskClassifierService } from "../tasks/task-classifier.service";
import { TaskRunsService } from "../tasks/task-runs.service";
import { TaskSchedulerService } from "../tasks/task-scheduler.service";
import { writeRoadmapBackRef } from "./roadmap-back-ref";
import { RoadmapDecompositionService } from "./roadmap-decomposition.service";
import {
  type RoadmapStack,
  bareName,
  buildRoadmapRoutingText,
  buildRoadmapTaskText,
} from "./roadmap-task-text";
import { InvalidDuplicateError, RoadmapItemLifecycleError } from "./roadmap.errors";
import { RoadmapStore } from "./roadmap.store";
import { RoutingProposalStore } from "./routing-proposal.store";
import { inFlightCount, reviewPassTaskIds, ticketLimitVerdict } from "./ticket-limits";
import { TICKET_CONTEXT_FILE, type TicketRun, buildTicketContext } from "./ticket-context";

/**
 * The department a roadmap release falls back to when the switchboard can't tell
 * whose domain an item belongs to. Dev, because a roadmap item is by
 * construction delivery work on a code project — and because dev is the only
 * department that owns both a delivery workflow and specialist agents, so it is
 * the one that can actually make the "small change vs. full workflow" call.
 *
 * Only a FALLBACK: `TaskClassifierService.classifyDepartment` still gets to pick
 * any seated department, so a research- or content-shaped item can legitimately
 * route to research. If a project ever needs a different default, this is the value
 * to promote to a `RoadmapConfig` field — not a reason to widen it speculatively
 * now.
 */
export const DEFAULT_ROADMAP_DEPARTMENT: DepartmentId = "dev";

/** Parse a PR number out of a GitHub (`.../pull/123`) or GitLab (`.../-/merge_requests/123`) url; `undefined` if it doesn't match. */
export function parsePrNumberFromUrl(url: string): number | undefined {
  return parsePrNumber(url) ?? undefined;
}

/** `running`/`awaiting-merge` have work in flight, `done` is finished: none can be closed. */
const UNCLOSABLE: readonly RoadmapItem["lifecycle"][] = ["running", "awaiting-merge", "done"];

/** Shared with ticket-tools: throws {@link InvalidDuplicateError}. */
export function assertDuplicateTarget(
  itemId: string,
  duplicateOf: string,
  items: RoadmapItem[],
): void {
  const seen = new Set<string>();
  let next: string | undefined = duplicateOf;
  while (next !== undefined && !seen.has(next)) {
    if (next === itemId) {
      const reason = next === duplicateOf ? "it is the item itself" : "it leads back to the item";
      throw new InvalidDuplicateError(itemId, duplicateOf, reason);
    }
    seen.add(next);
    const target = items.find((i) => i.id === next);
    if (!target && next === duplicateOf) {
      throw new InvalidDuplicateError(itemId, duplicateOf, "there is no such item");
    }
    next = target?.duplicateOf;
  }
}

/**
 * Phase 125e — the dependency gate: the ONE thing that decides when a roadmap item
 * may become a real `ScheduledTask`. See `docs/plans/phase-125-project-roadmap.md`
 * ("The dependency problem", "Lifecycle", "Play → task") and `docs/api/roadmap.md`
 * for the full picture; this docblock covers only this service's own shape.
 *
 * **Where a dispatch may come from.** Two provenances, and only two: an operator's
 * `play`/`playBulk`/`restart`/`resume` click, or {@link autoPickup} on a project
 * that the Autonomy `autoImplement` toggle covers (Global → Company → Team tree,
 * off while Autonomy is off). The toggle IS the operator's consent —
 * standing instead of per-item. Neither provenance reaches past the merge gate:
 * this service only ever creates a task on its own branch and waits, so Law 3
 * ("no autonomous commit to the outside world") holds unchanged — nothing here
 * merges, pushes to a shared branch, or deploys.
 *
 * **Play records intent only.** `play`/`playBulk`/`restart` stamp `lifecycle:
 * "enqueued"` + `enqueuedAt` and immediately attempt a {@link drain} — they never
 * create a task themselves. `override` sets the Tier-3 `overrideBlocked` flag and,
 * if the item is already `enqueued`, also attempts a drain.
 *
 * **The gate.** {@link drain} lists a project's `enqueued` items, sorts them FIFO by
 * `enqueuedAt`, and releases (creates a task for) every one NOT `isGated` (imported
 * from `@zibby/contracts`, never reimplemented). It asks one question only — "are
 * this item's dependencies done, or can it stack on its one awaiting-merge parent" —
 * and answers it for as many items as qualify. A stacked release (todo-1) starts from
 * the parent run's `branch` and opens its PR against it (`baseBranch`/`prBaseBranch`).
 *
 * **Limits.** Before a release the gate applies the project's `wipLimit`,
 * `ticketMaxAttempts` and `ticketCostCapUsd`, and holds the item `enqueued` with
 * `limitHold` (fail closed when they cannot be read).
 *
 * **Run concurrency is NOT this gate's job.** Without those limits the gate releases
 * everything unblocked; how much actually runs is decided by run slots
 * (`RunSlots`: global `maxConcurrentRuns` + the project's `budget.maxConcurrent`).
 * `TaskSchedulerService.createTask` owns it — it decides whether a release dispatches
 * immediately or gets `queued`/held, and it is what
 * keeps an `autoImplement` project from starting a whole twenty-task epic at once. Either
 * way the roadmap item is `running` the moment its task exists; the task's own
 * queued-vs-dispatched fate is the scheduler's business.
 *
 * **Lifecycle completion** (`running` → `awaiting-merge`/`done`/`failed`) is driven
 * by {@link reconcileRunning}, which reads the gate-created task's own `outcome` —
 * NOT by a hook from `TaskSchedulerService` (that would need a second circular
 * provider edge on top of the one `ProjectPrService` already carries for the merge
 * signal; reading the task back by id avoids it entirely). Wiring a periodic call
 * to `reconcileRunning`/`reconcileAwaitingMerge` is 125h's job (the roadmap tick);
 * this service ships the fully-tested mechanism now.
 *
 * **Release signals** (`awaiting-merge` → `done`): {@link onMerge} is
 * `ProjectPrService.recordMerge`'s eager, fire-and-forget hook; {@link
 * reconcileAwaitingMerge} is the poll counterpart (a later sub-phase's tick calls it
 * per project), reading `ProjectPrService.isMerged` — fail-CLOSED, so an unreadable
 * PR state never releases a downstream item.
 */
/**
 * todo-1 — rebases a stacked child PR onto its (retargeted) base after the parent merged.
 * Registered at bootstrap by whoever owns the rebase run; the push it ends in waits for
 * approval there, never here.
 */
/** A goal-owned item is dispatched by the goal engine only; the gate refuses to start it. */
function assertNotGoalOwned(item: RoadmapItem): void {
  if (isGoalOwned(item)) {
    throw new RoadmapItemLifecycleError(
      item.projectId,
      item.id,
      `is driven by goal ${item.goalId}`,
    );
  }
}

export type StackRebaser = (projectId: string, prNumber: number, title: string) => Promise<void>;

@Injectable()
export class RoadmapGateService {
  private readonly log: ScopedLogger;
  private stackRebaser: StackRebaser | undefined;

  constructor(
    private readonly roadmap: RoadmapStore,
    private readonly projects: ProjectsStorageService,
    private readonly projectLocal: ProjectLocalService,
    private readonly taskScheduler: TaskSchedulerService,
    /** The stage-1 "whose domain is this?" call for a release — see {@link classifyDepartment}. */
    private readonly classifier: TaskClassifierService,
    private readonly scheduledTasks: ScheduledTasksStorageService,
    private readonly taskRuns: TaskRunsService,
    @Inject(forwardRef(() => ProjectPrService)) private readonly projectPr: ProjectPrService,
    private readonly activity: ActivityLogService,
    private readonly decomposition: RoadmapDecompositionService,
    /** NS2 F10 — the parked Tier-3 routing questions (see {@link parkForRouting}). */
    private readonly proposals: RoutingProposalStore,
    /** NS2 F10 — the gate a parked routing question waits behind. */
    private readonly approvals: ApprovalsService,
    /** Where a release's `ticket-context.md` set is stored — see {@link withTicketContext}. */
    private readonly attachments: AttachmentStorageService,
    private readonly resolvedProjects: ResolvedProjectService,
    private readonly ledger: BudgetLedgerStore,
    logger: LoggerService,
  ) {
    this.log = logger.child(RoadmapGateService.name);
  }

  // ---------------------------------------------------------------------
  // Play / override / restart / resume
  // ---------------------------------------------------------------------

  /**
   * Enqueue a `todo` item; 409 (via {@link RoadmapItemLifecycleError}) on any
   * other lifecycle. An EPIC is routed to {@link playEpic} first — "Play on
   * an epic" (master plan, 125g) never goes through the ordinary
   * todo-gated enqueue+drain path below, since an epic's own `lifecycle`
   * never advances (see `RoadmapDecompositionService`'s class docblock).
   */
  async play(projectId: string, itemId: string): Promise<RoadmapItem> {
    const item = await this.roadmap.get(projectId, itemId);
    assertNotGoalOwned(item);
    if (item.level === "epic") return this.playEpic(projectId, item);
    if (item.lifecycle !== "todo") {
      throw new RoadmapItemLifecycleError(
        projectId,
        itemId,
        `is already in flight (lifecycle "${item.lifecycle}")`,
      );
    }
    await this.enqueue(projectId, itemId, "todo");
    await this.drain(projectId);
    return this.roadmap.get(projectId, itemId);
  }

  /**
   * "Play on an epic" (125g, master plan's decisions table): with children,
   * enqueue every `todo` child via the EXISTING `playBulk` FIFO path (never
   * duplicated here); childless, dispatch a decomposition run instead
   * (`RoadmapDecompositionService.dispatch`) — unless the epic itself is
   * `external`/`done`, which 409s instead (see the childless branch below;
   * Important #2 review finding). Either way the epic ITSELF is
   * returned unchanged (its own `lifecycle` is never touched by Play — see
   * `RoadmapDecompositionService`'s docblock for why), so repeatedly
   * pressing Play on the same epic — before and after it gains children —
   * is always a safe, idempotent action rather than a one-shot gate.
   */
  private async playEpic(projectId: string, epic: RoadmapItem): Promise<RoadmapItem> {
    if (epic.resolution) {
      throw new RoadmapItemLifecycleError(projectId, epic.id, "is closed — reopen it first");
    }
    if (epic.lifecycle === "triage") {
      throw new RoadmapItemLifecycleError(projectId, epic.id, "waits in triage — accept it first");
    }
    const items = await this.roadmap.list(projectId);
    const children = items.filter((i) => i.parentId === epic.id);
    if (children.length > 0) {
      const todoChildIds = children.filter((c) => c.lifecycle === "todo").map((c) => c.id);
      if (todoChildIds.length > 0) await this.playBulk(projectId, todoChildIds);
      return this.roadmap.get(projectId, epic.id);
    }
    // Important #2 review finding: a childless epic that is `external`/`done`
    // must not be decomposed — someone (or the source) is already on it, the
    // same not-safe-to-start guard a task gets via the `todo` check above.
    // An epic that already has children is unaffected by this branch.
    if (["external", "done", "archived"].includes(epic.lifecycle)) {
      throw new RoadmapItemLifecycleError(
        projectId,
        epic.id,
        `is already in flight (lifecycle "${epic.lifecycle}")`,
      );
    }
    return this.decomposition.dispatch(projectId, epic);
  }

  /**
   * Bulk play ("zařadit vše"). Preserves `itemIds`' order for FIFO — each id's
   * `enqueuedAt` is stamped a millisecond apart so array order survives even when
   * every id is processed within the same tick. An id that doesn't resolve to a real
   * item 404s the WHOLE call (a client bug, fail fast); an id that resolves but
   * isn't `todo` is silently skipped (idempotent — a multi-select naturally mixes
   * lifecycles once some cards are already in flight) rather than aborting the batch.
   * An EPIC id is skipped the same way (125g: an epic is never enqueued/released
   * through this generic path — it is only ever reached via {@link playEpic}'s
   * own "has children" branch, which calls this method with TASK ids only; a
   * bulk-play payload that happens to include an epic id — a multi-select
   * spanning the epic row — must not fall through to a bogus release() call).
   */
  async playBulk(projectId: string, itemIds: string[]): Promise<RoadmapItem[]> {
    const base = Date.now();
    const touched: string[] = [];
    for (let i = 0; i < itemIds.length; i += 1) {
      const itemId = itemIds[i]!;
      const item = await this.roadmap.get(projectId, itemId); // 404s on an unknown/unsafe id
      if (item.level === "epic" || item.lifecycle !== "todo" || isGoalOwned(item)) continue;
      try {
        await this.enqueue(projectId, itemId, "todo", base + i);
      } catch (error) {
        if (error instanceof RoadmapItemLifecycleError) continue; // changed since the read
        throw error;
      }
      touched.push(itemId);
    }
    await this.drain(projectId);
    return Promise.all(touched.map((id) => this.roadmap.get(projectId, id)));
  }

  /**
   * Tier-3 "pustit i tak". Sets the flag on any lifecycle (it only takes effect the
   * next time the gate evaluates the item); if the item is currently `enqueued`,
   * also attempts an immediate drain so a truly-blocked-only-by-this-dependency item
   * releases right away instead of waiting for the next unrelated drain trigger.
   */
  async override(
    projectId: string,
    itemId: string,
    overrideBlocked: boolean,
  ): Promise<RoadmapItem> {
    const updated = await this.roadmap.update(projectId, itemId, (current) => ({
      ...current,
      overrideBlocked,
      updatedAt: new Date().toISOString(),
    }));
    if (updated.lifecycle === "enqueued") await this.drain(projectId);
    return this.roadmap.get(projectId, itemId);
  }

  /**
   * Restart a `failed` item with a brand-new task — the same enqueue+drain path as
   * `play`, just gated on `failed` instead of `todo`. Chosen (over silently reusing
   * the old run) because a `failed` item, by definition, never produced a usable
   * artifact — there is nothing safe to resume from; a fresh worktree off the
   * current `origin/<default>` is the only sound starting point. The prior run stays
   * in `runs[]` (history), a new entry is appended once the gate releases it.
   */
  async restart(projectId: string, itemId: string): Promise<RoadmapItem> {
    const item = await this.roadmap.get(projectId, itemId);
    assertNotGoalOwned(item);
    if (item.lifecycle !== "failed") {
      throw new RoadmapItemLifecycleError(
        projectId,
        itemId,
        `can only be restarted from "failed" (currently "${item.lifecycle}")`,
      );
    }
    await this.enqueue(projectId, itemId, "failed");
    await this.drain(projectId);
    return this.roadmap.get(projectId, itemId);
  }

  /**
   * Resume a `failed` item's LAST run in place, reusing `TaskRunsService.resume` —
   * the same unified resume machinery the run detail already exposes (a parked
   * workflow/loop resumes; an errored/interrupted agent run re-runs with
   * `--resume <sessionId>` when one was captured). Chosen over "restart" when the
   * run itself is resumable because it is strictly cheaper (continues the same
   * session/branch instead of starting over) — the operator gets both options on a
   * `failed` card and picks per case. 409s when the last run has no `runRef` at all
   * (never actually dispatched — e.g. `createTask` itself failed at release time) or
   * when `TaskRunsService.resume` itself rejects (not currently resumable).
   */
  async resume(projectId: string, itemId: string): Promise<RoadmapItem> {
    // Held across check, resume and write, so a close cannot land in between.
    return withPathLock(`roadmap-gate:${projectId}`, async () => {
      const item = await this.roadmap.get(projectId, itemId);
      assertNotGoalOwned(item);
      if (item.lifecycle !== "failed") {
        throw new RoadmapItemLifecycleError(
          projectId,
          itemId,
          `can only be resumed from "failed" (currently "${item.lifecycle}")`,
        );
      }
      const lastRun = item.runs[item.runs.length - 1];
      if (!lastRun?.runRef) {
        throw new RoadmapItemLifecycleError(
          projectId,
          itemId,
          "has no resumable run — use restart instead",
        );
      }
      let resumed: { runId: string };
      try {
        resumed = await this.taskRuns.resume(lastRun.runRef);
      } catch (error) {
        throw new RoadmapItemLifecycleError(
          projectId,
          itemId,
          `could not be resumed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const now = new Date().toISOString();
      return this.roadmap.update(projectId, itemId, (current) => {
        const runs = [...current.runs];
        const idx = runs.length - 1;
        const prior = runs[idx];
        if (prior) {
          runs[idx] = {
            taskId: prior.taskId,
            runRef: resumed.runId,
            startedAt: now,
            outcome: "running",
          };
        }
        // Asked by the failed attempt: it must not settle the resumed one.
        return {
          ...current,
          requestedChange: undefined,
          failureKind: undefined,
          lifecycle: "running",
          runs,
          updatedAt: now,
        };
      });
    });
  }

  // ---------------------------------------------------------------------
  // Accept / close / reopen
  // ---------------------------------------------------------------------

  /** Accept a ticket an agent filed: `triage` → `todo`. Starts nothing, so it does not drain. */
  async accept(projectId: string, itemId: string): Promise<RoadmapItem> {
    return withPathLock(`roadmap-gate:${projectId}`, () =>
      this.roadmap.update(projectId, itemId, (current) => {
        if (current.lifecycle !== "triage") {
          throw new RoadmapItemLifecycleError(
            projectId,
            itemId,
            `can only be accepted from "triage" (currently "${current.lifecycle}")`,
          );
        }
        return {
          ...current,
          lifecycle: "todo",
          triageRecommendation: undefined,
          updatedAt: new Date().toISOString(),
        };
      }),
    );
  }

  /** A goal's advice on a `triage` ticket; the ticket stays there for the operator. */
  async recommend(
    projectId: string,
    itemId: string,
    triageRecommendation: NonNullable<RoadmapItem["triageRecommendation"]>,
  ): Promise<RoadmapItem> {
    return withPathLock(`roadmap-gate:${projectId}`, () =>
      this.roadmap.update(projectId, itemId, (current) => {
        if (current.lifecycle !== "triage") {
          throw new RoadmapItemLifecycleError(
            projectId,
            itemId,
            `is not waiting in triage (currently "${current.lifecycle}")`,
          );
        }
        return { ...current, triageRecommendation, updatedAt: new Date().toISOString() };
      }),
    );
  }

  /**
   * Close an item without doing it: `archived` + a resolution. Checked and
   * written under the gate lock so it cannot race a release; the drain runs
   * after the lock is free (it takes the same one) because dependents may now
   * be unblocked. ZIBBY does not touch the tracker issue.
   */
  async close(
    projectId: string,
    itemId: string,
    input: CloseRoadmapItemInput,
    from?: RoadmapItem["lifecycle"],
  ): Promise<RoadmapItem> {
    await withPathLock(`roadmap-gate:${projectId}`, async () => {
      const item = await this.roadmap.get(projectId, itemId);
      if (
        UNCLOSABLE.includes(item.lifecycle) ||
        item.resolution ||
        // `from`: the caller may close only an item still in this state (a goal's rejection).
        (from && item.lifecycle !== from)
      ) {
        throw new RoadmapItemLifecycleError(
          projectId,
          itemId,
          `cannot be closed (${item.resolution ? "already closed" : `lifecycle "${item.lifecycle}"`})`,
        );
      }
      if (input.resolution === "duplicate") {
        assertDuplicateTarget(itemId, input.duplicateOf, await this.roadmap.list(projectId));
      }
      await this.roadmap.update(projectId, itemId, (current) => ({
        ...current,
        ...input,
        lifecycle: "archived",
        taskOverride: undefined,
        requestedChange: undefined,
        triageRecommendation: undefined,
        limitHold: undefined,
        updatedAt: new Date().toISOString(),
      }));
    });
    await this.drain(projectId);
    return this.roadmap.get(projectId, itemId);
  }

  /** Return an `archived` item (closed here, or an old synced copy) to `todo`. */
  async reopen(projectId: string, itemId: string): Promise<RoadmapItem> {
    return withPathLock(`roadmap-gate:${projectId}`, async () => {
      const item = await this.roadmap.get(projectId, itemId);
      if (item.lifecycle !== "archived") {
        throw new RoadmapItemLifecycleError(
          projectId,
          itemId,
          `can only be reopened from "archived" (currently "${item.lifecycle}")`,
        );
      }
      return this.roadmap.update(projectId, itemId, (current) => ({
        ...current,
        resolution: undefined,
        duplicateOf: undefined,
        requestedChange: undefined,
        triageRecommendation: undefined,
        limitHold: undefined,
        failureKind: undefined,
        lifecycle: "todo",
        updatedAt: new Date().toISOString(),
      }));
    });
  }

  // ---------------------------------------------------------------------
  // Auto-pickup
  // ---------------------------------------------------------------------

  /**
   * The standing-consent counterpart of `play` — what `RoadmapTickService` calls
   * each tick for a project whose effective Autonomy `autoImplement` is on. The caller owns
   * that check; this method assumes consent and only decides WHAT is eligible.
   *
   * Only `source.kind === "manual"` items are eligible (see the filter below).
   *
   * Two passes, tasks before epics — existing ready work is always preferred over
   * generating more of it:
   *
   * 1. Every unblocked `todo` TASK goes through the ordinary {@link playBulk}
   *    (never a second dispatch path): it enqueues them all and drains, so the
   *    cap — not this method — decides how many actually start. Blocked items are
   *    left alone rather than enqueued: they would sit `enqueued` until their
   *    dependency lands anyway, and a later tick picks them up the moment it
   *    clears, so the extra state buys nothing.
   * 2. Every childless epic that has NEVER been decomposed gets a decomposition
   *    run. "Never" is the whole guard — `runs.length === 0`, deliberately
   *    stricter than `hasRunningDecomposition`'s in-flight check that
   *    `playEpic` relies on. An epic whose decomposition FAILED, or whose run
   *    finished `done` without yielding a single child, must not be retried by a
   *    timer: at 60s a tick that is exactly a token-burning loop. It stays for the
   *    operator's own Play, which is unchanged and still the natural retry — the
   *    same reason a `failed` task is never auto-restarted here.
   *
   * Never throws: a decomposition that rejects (e.g. a race that armed a run
   * between the list and the dispatch) is logged and skipped, so one bad epic
   * cannot cost the project its whole pass.
   */
  async autoPickup(projectId: string): Promise<void> {
    const items = await this.roadmap.list(projectId);
    const get = (id: string) => items.find((i) => i.id === id);

    // Only ZIBBY's own (manual) items: Jira/GitHub issues are fetched live and no
    // longer mirrored to disk, so a synced copy left over here is stale and must
    // never be started on a timer.
    const own = items.filter((i) => i.source.kind === "manual" && !isGoalOwned(i));

    const todoTaskIds = own
      .filter((i) => i.level !== "epic" && i.lifecycle === "todo" && !isGated(i, get))
      .filter((i) => !(i.parentId && get(i.parentId)?.resolution)) // closed epic
      .map((i) => i.id);
    if (todoTaskIds.length > 0) await this.playBulk(projectId, todoTaskIds);

    for (const epic of own) {
      if (epic.level !== "epic") continue;
      // `triage`: nobody accepted it. `archived`: gone from the source. `external`/`done`: someone (or the
      // source itself) is already on it — the same not-safe-to-start guard a
      // task gets, extended to epics (Important #2 review finding).
      if (
        epic.lifecycle === "triage" ||
        epic.lifecycle === "archived" ||
        epic.lifecycle === "external" ||
        epic.lifecycle === "done"
      ) {
        continue;
      }
      if (epic.runs.length > 0) continue;
      // Matches `playEpic`'s own childless test exactly — every child counts,
      // archived included — so the two entry points can never disagree.
      if (items.some((i) => i.parentId === epic.id)) continue;
      try {
        await this.decomposition.dispatch(projectId, epic);
      } catch (error) {
        this.log.warn("roadmap auto-decomposition failed for one epic — others unaffected", {
          projectId,
          itemId: epic.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  // ---------------------------------------------------------------------
  // Release signals
  // ---------------------------------------------------------------------

  /** todo-1 — the rebase hook run for each stacked child once its parent merged. */
  registerStackRebaser(fn: StackRebaser): void {
    this.stackRebaser = fn;
  }

  /**
   * Eager release signal — `ProjectPrService.recordMerge`'s fire-and-forget hook.
   * Never throws (every failure is caught and logged, never surfaced) — a roadmap
   * bookkeeping failure must NEVER surface as a merge failure (Law 3/the master
   * plan): the merge already happened on GitHub regardless of what happens here.
   */
  async onMerge(projectId: string, prNumber: number): Promise<void> {
    try {
      const items = await this.roadmap.list(projectId);
      let any = false;
      for (const item of items) {
        if (item.lifecycle !== "awaiting-merge") continue;
        const last = item.runs[item.runs.length - 1];
        if (last?.prNumber !== prNumber) continue;
        // Only the signal that actually moved the parent to `done` rebases its children —
        // the eager hook and the poll can both see the same merge.
        if (await this.markDone(projectId, item.id, last, "awaiting-merge")) {
          await this.rebaseStackedChildren(projectId, item.id, prNumber);
        }
        any = true;
      }
      if (any) await this.drain(projectId);
    } catch (error) {
      this.log.warn("roadmap onMerge failed (non-fatal — the merge itself already happened)", {
        projectId,
        prNumber,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Poll counterpart of {@link onMerge} — resolves every `awaiting-merge` item's PR
   * state via `ProjectPrService.isMerged` (fail-CLOSED: an unreadable PR state never
   * releases a downstream item). Per-item try/catch so one item's failure never
   * blocks the rest. A periodic call is 125h's job; this method is the fully-tested
   * mechanism it will call.
   */
  async reconcileAwaitingMerge(projectId: string): Promise<void> {
    const items = await this.roadmap.list(projectId);
    let any = false;
    for (const item of items) {
      if (item.lifecycle !== "awaiting-merge" || isGoalOwned(item)) continue;
      const last = item.runs[item.runs.length - 1];
      if (last?.prNumber == null) continue;
      try {
        const merged = await this.projectPr.isMerged(projectId, last.prNumber);
        if (merged) {
          if (await this.markDone(projectId, item.id, last, "awaiting-merge")) {
            await this.rebaseStackedChildren(projectId, item.id, last.prNumber);
          }
          any = true;
        }
      } catch (error) {
        this.log.warn("roadmap awaiting-merge poll failed for one item — stays awaiting-merge", {
          projectId,
          itemId: item.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (any) await this.drain(projectId);
  }

  /**
   * Resolve every `running` item's task outcome (the mechanism behind "Lifecycle
   * completion" — see the class docblock for why this reads the task back by id
   * rather than a scheduler-side hook). Per-item try/catch. A `file`-output item
   * reaches `done` here directly, WITHOUT ever going through `awaiting-merge` — a
   * document can never be merged and must not wait for one.
   */
  async reconcileRunning(projectId: string): Promise<void> {
    const items = await this.roadmap.list(projectId);
    let anyMoved = false;
    for (const item of items) {
      if (item.lifecycle !== "running" || isGoalOwned(item)) continue;
      const last = item.runs[item.runs.length - 1];
      if (!last) continue;
      try {
        if (await this.reconcileOne(projectId, item, last)) anyMoved = true;
      } catch (error) {
        this.log.warn("roadmap running-item reconcile failed — stays running", {
          projectId,
          itemId: item.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    // Any move: `done` unblocks dependents, and `failed` or `awaiting-merge` may free a
    // WIP slot. (`close` clears an edge too, and drains itself.)
    if (anyMoved) await this.drain(projectId);
  }

  /** Returns `true` when the item left `running`. */
  private async reconcileOne(
    projectId: string,
    item: RoadmapItem,
    last: RoadmapItemRun,
  ): Promise<boolean> {
    const task = await this.scheduledTasks.get(last.taskId).catch(() => null);
    if (!task?.outcome) return false; // gone, or still running — nothing to reconcile yet

    if (task.outcome.status === "error") {
      await this.markFailed(
        projectId,
        item.id,
        last,
        task.outcome.summary || "Run errored with no summary captured.",
        task.stuck?.gaveUpAt ? "stuck" : undefined,
      );
      return true;
    }

    const prUrl = task.outcome.pr?.url;
    if (prUrl) {
      const updated = await this.markAwaitingMerge(
        projectId,
        item.id,
        last,
        prUrl,
        task.outcome.pr?.branch,
      );
      // todo-1 — the parent merged while this child was still running: rebase it now.
      const prNumber = updated.runs.find((r) => r.taskId === last.taskId)?.prNumber;
      // A parent merge handled concurrently by `rebaseStackedChildren` can reach this same
      // child; the rebaser (InboxRebaseService) refuses a second start for the same PR
      // (PrRefusedError), which `rebaseOneStacked` logs — so the child is rebased once.
      const parent = last.stackedOn
        ? await this.roadmap.get(projectId, last.stackedOn).catch((error: unknown) => {
            this.log.warn("roadmap stacked rebase: could not read the parent — child not rebased", {
              projectId,
              itemId: item.id,
              parentId: last.stackedOn,
              error: error instanceof Error ? error.message : String(error),
            });
            return null;
          })
        : null;
      const parentPr = parent?.lifecycle === "done" ? parent.runs.at(-1)?.prNumber : undefined;
      if (prNumber !== undefined && parentPr !== undefined) {
        await this.rebaseOneStacked(projectId, updated, prNumber, parentPr);
      }
      return true;
    }
    if (task.output?.type === "file") {
      return this.markDone(projectId, item.id, last, "running");
    }
    // `pr` only: for any other output `no-change-needed` is a default, not a checked fact.
    if (task.output?.type === "pr" && (await this.confirmedDone(projectId, item.id, last.taskId))) {
      return this.markDone(projectId, item.id, last, "running");
    }
    // Expected an artifact (a `pr` output that never produced one, or any other
    // choice) and got neither — no artifact, so the item failed (master plan:
    // "No artifact / errored → failed").
    await this.markFailed(
      projectId,
      item.id,
      last,
      "Run finished without producing an artifact (no PR or file output).",
    );
    return true;
  }

  // ---------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------

  /**
   * todo-1 — after `parentId` merged: retarget every `awaiting-merge` child stacked on it,
   * then hand it to the registered {@link StackRebaser}. Never throws — the merge already
   * happened, and the caller's drain must still run.
   */
  private async rebaseStackedChildren(
    projectId: string,
    parentId: string,
    parentPr: number,
  ): Promise<void> {
    let items: RoadmapItem[];
    try {
      items = await this.roadmap.list(projectId);
    } catch (error) {
      this.log.warn("roadmap stacked rebase: could not list items — children left as they are", {
        projectId,
        parentId,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    for (const child of items) {
      if (child.lifecycle !== "awaiting-merge") continue;
      const last = child.runs.at(-1);
      if (last?.stackedOn !== parentId || last.prNumber === undefined) continue;
      await this.rebaseOneStacked(projectId, child, last.prNumber, parentPr);
    }
  }

  /** One stacked child: retarget its PR, then rebase it unless the retarget was skipped. Never throws. */
  private async rebaseOneStacked(
    projectId: string,
    child: RoadmapItem,
    prNumber: number,
    parentPr: number,
  ): Promise<void> {
    try {
      const result = await this.projectPr.retargetPr(projectId, prNumber, parentPr);
      if (result === "skipped") return;
      if (result === "retargeted") {
        this.log.info("roadmap stacked PR retargeted onto its merged parent's base", {
          projectId,
          itemId: child.id,
          prNumber,
          parentPr,
        });
      }
      await this.stackRebaser?.(projectId, prNumber, bareName(child));
    } catch (error) {
      this.log.warn("roadmap stacked rebase failed for one child — stays awaiting-merge", {
        projectId,
        itemId: child.id,
        prNumber,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** `expected` is re-checked inside the write: the item may have been closed since it was read. */
  private async enqueue(
    projectId: string,
    itemId: string,
    expected: RoadmapItem["lifecycle"],
    atMs: number = Date.now(),
  ): Promise<void> {
    const enqueuedAt = new Date(atMs).toISOString();
    await this.roadmap.update(projectId, itemId, (current) => {
      if (current.lifecycle !== expected) {
        throw new RoadmapItemLifecycleError(
          projectId,
          itemId,
          `changed to lifecycle "${current.lifecycle}" before it could be queued`,
        );
      }
      return { ...current, lifecycle: "enqueued", enqueuedAt, updatedAt: enqueuedAt };
    });
  }

  /**
   * Release every unblocked `enqueued` item in a project, FIFO by `enqueuedAt`.
   * Locked per project (`roadmap-gate:<projectId>`) so two triggers racing (e.g. an
   * operator's `play` and an in-flight `onMerge`) can never both decide to release
   * the same item.
   *
   * No throttle here on purpose — see the class docblock: how much actually runs
   * is decided by the machine fuse in `TaskSchedulerService`, on
   * the tasks these releases create.
   */
  private async drain(projectId: string): Promise<void> {
    return withPathLock(`roadmap-gate:${projectId}`, async () => {
      const project = await this.projects.get(projectId).catch((): Project | null => null);
      if (!project) return; // project gone — nothing to dispatch into; items stay enqueued
      const items = await this.roadmap.list(projectId);
      const get = (id: string) => items.find((i) => i.id === id);
      const enqueued = items
        .filter((i) => i.lifecycle === "enqueued" && !isGoalOwned(i))
        .sort(
          (a, b) =>
            priorityRank(a.priority) - priorityRank(b.priority) ||
            (a.enqueuedAt ?? "").localeCompare(b.enqueuedAt ?? ""),
        );
      // NS2 F10 — one parked routing question per item, by construction. Without
      // this the park would loop: `autoPickup` re-enqueues every unblocked item on
      // each tick, so an `autoImplement` project would stack a fresh approval per tick for
      // the same undecidable item. Checked HERE rather than by flipping the item's
      // lifecycle out of `enqueued`, because that flip would only move the loop —
      // `autoPickup` picks `todo` items up again — while also churning a file write
      // per tick. Staying `enqueued` is the honest state anyway: the item IS in
      // flight, waiting on the operator.
      const parked = await this.pendingRoutingItemIds(projectId);
      const ready = enqueued.filter((i) => !isGated(i, get) && !parked.has(i.id));
      if (ready.length === 0) return;
      const budget = await this.readLimits(project);
      let inFlight = inFlightCount(items);
      for (const item of ready) {
        if (await this.holdByLimits(item, budget, inFlight)) continue;
        try {
          if (await this.release(project, item, items)) inFlight += 1;
        } catch (error) {
          await this.markReleaseFailed(projectId, item.id, error);
        }
      }
    });
  }

  /** Run a project's gate now: the tick and boot pick up a raised or removed limit. */
  async drainProject(projectId: string): Promise<void> {
    await this.drain(projectId);
  }

  /** The project's effective limits; `null` when they cannot be read (fail closed). */
  private async readLimits(project: Project): Promise<{ budget?: ProjectBudget } | null> {
    try {
      return { budget: await this.resolvedProjects.resolveBudgetStrict(project) };
    } catch (error) {
      this.log.warn("roadmap limits unreadable — tickets held", {
        projectId: project.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Apply the WIP limit and the ticket caps to one releasable item: writes (or clears) its
   * `limitHold` and returns `true` when it must stay `enqueued`.
   */
  private async holdByLimits(
    item: RoadmapItem,
    limits: { budget?: ProjectBudget } | null,
    inFlight: number,
  ): Promise<boolean> {
    let hold: Omit<RoadmapLimitHold, "at"> | undefined = { reason: "unreadable" };
    if (limits) {
      try {
        const { ticketMaxAttempts, ticketCostCapUsd } = limits.budget ?? {};
        const passes =
          ticketMaxAttempts === undefined && ticketCostCapUsd === undefined
            ? []
            : reviewPassTaskIds(await this.scheduledTasks.list(), item.projectId, item.id);
        const spendUsd =
          ticketCostCapUsd === undefined
            ? 0
            : await this.ledger.ticketSpendUsd(
                [...item.runs.map((r) => r.taskId), ...passes],
                // Not the first run's `startedAt`: a resume overwrites it.
                new Date(item.createdAt),
              );
        const verdict = ticketLimitVerdict({
          budget: limits.budget,
          inFlight,
          attempts: item.runs.length + passes.length,
          spendUsd,
        });
        hold = verdict.ok
          ? undefined
          : { reason: verdict.reason, used: verdict.used, cap: verdict.cap };
      } catch (error) {
        this.log.warn("roadmap ticket spend unreadable — ticket held", {
          projectId: item.projectId,
          itemId: item.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const previous = item.limitHold;
    const unchanged =
      previous?.reason === hold?.reason &&
      previous?.used === hold?.used &&
      previous?.cap === hold?.cap;
    if (unchanged) return hold !== undefined;
    const now = new Date().toISOString();
    await this.roadmap.update(item.projectId, item.id, (current) => ({
      ...current,
      limitHold: hold ? { ...hold, at: now } : undefined,
      updatedAt: now,
    }));
    // `wip` is ordinary queueing, not something to report.
    if (hold && hold.reason !== "wip" && previous?.reason !== hold.reason) {
      void this.activity.record({
        kind: "ticket-held",
        summary: `Ticket held (${hold.reason}): ${bareName(item)}`,
        refs: { projectId: item.projectId, itemId: item.id, status: hold.reason },
      });
    }
    return hold !== undefined;
  }

  /**
   * NS2 F10 — release an item to a routing target the OPERATOR has just approved
   * (`RoutingProposalService.resume`), bypassing stage-1 classification entirely: the
   * question the classifier couldn't answer has now been answered by a human, so
   * asking it again would be both wasteful and capable of disagreeing with the
   * decision being honoured.
   *
   * Takes the same per-project gate lock as {@link drain} (a fresh acquisition — the
   * approval decision arrives on its own call stack, never inside a drain), so an
   * approval landing while a drain is in flight can't double-release the item.
   * Re-reads the item under that lock and refuses anything not still `enqueued`, which
   * is the state {@link parkForRouting} leaves it in — a second approval, or an item
   * that has moved on since, is then a no-op instead of a duplicate task.
   */
  async releaseRouted(projectId: string, itemId: string, target: TaskTarget): Promise<void> {
    return withPathLock(`roadmap-gate:${projectId}`, async () => {
      const project = await this.projects.get(projectId).catch((): Project | null => null);
      if (!project) return;
      const items = await this.roadmap.list(projectId);
      const item = items.find((i) => i.id === itemId);
      if (!item || item.lifecycle !== "enqueued") {
        this.log.info("routing approval: item is no longer parked — skipping release", {
          projectId,
          itemId,
          lifecycle: item?.lifecycle ?? "missing",
        });
        return;
      }
      if (await this.holdByLimits(item, await this.readLimits(project), inFlightCount(items))) {
        // Keep the operator's answer for the drain that releases it once a limit allows.
        await this.roadmap.update(projectId, itemId, (current) => ({
          ...current,
          taskOverride: { ...current.taskOverride, target },
        }));
        return;
      }
      try {
        await this.release(project, item, items, target);
      } catch (error) {
        await this.markReleaseFailed(projectId, itemId, error);
      }
    });
  }

  /**
   * Create the item's task (Play → task) and flip it to `running`.
   *
   * NS2 F10 — `approvedTarget` is the operator-approved stage-1 target from
   * {@link releaseRouted}; when present, classification is skipped and this target is
   * used verbatim. When absent (the ordinary drain path) stage 1 runs as before, and
   * an AMBIGUOUS verdict diverts to {@link parkForRouting} instead of dispatching —
   * this method then returns `false` without creating a task and without touching `runs[]`.
   */
  private async release(
    project: Project,
    item: RoadmapItem,
    allItems: RoadmapItem[],
    approvedTarget?: TaskTarget,
  ): Promise<boolean> {
    // `project.path` is optional (Phase 98) — most projects live at
    // `<cloneRoot>/<project.id>` instead, and `resolveForRun` already knows how
    // to find that (or auto-clone it from `gitRemote` when it isn't there yet).
    // Throws `ProjectLocalUnresolvedError` only when NEITHER `path` nor a
    // cloneRoot clone nor a `gitRemote` resolves anything — caught by `drain`'s
    // per-item try/catch same as any other release failure.
    const local = await this.projectLocal.resolveForRun(project);
    // TODO 7 — the operator's edits from the new-task page replace the issue's own words and,
    // with a target, are an explicit target like an approved one (classification skipped).
    const override = item.taskOverride;
    // The assignee stays on the item (never cleared here), so a restart goes to the same target.
    const target = approvedTarget ?? override?.target ?? item.assignee;
    const worded = override?.text ? { ...item, description: override.text } : item;
    // todo-1 — stacked on an awaiting-merge parent: the worktree starts from the parent's
    // branch and the PR targets it. The note is gate-authored, so it goes in the trusted
    // footer (never truncated) and reaches the actor only — `routingText` has no footer.
    const get = (id: string) => allItems.find((i) => i.id === id);
    const parent = stackParent(item, get);
    const parentRun = parent?.runs.at(-1);
    const stackBranch = parentRun?.branch;
    const stack: RoadmapStack | undefined =
      parent && parentRun && stackBranch ? { parent, run: parentRun } : undefined;
    const text = buildRoadmapTaskText(worded, allItems, undefined, stack);
    // The item's own words, footer-free. Used for BOTH routing stages: stage 1 here and
    // stage 2 inside `createTask` (via `CreateTaskInput.routingText`), so the framing
    // `text` carries for the actor never reaches a ranker.
    const routingText = buildRoadmapRoutingText(worded);
    // The sink this release REQUIRES — the same value stamped on the task below, but
    // needed BEFORE routing, because it constrains which units are eligible at all
    // (`ClassifyTaskInput.output`). A roadmap item defaults to a PR: an imported issue
    // is by construction "implement this → PR".
    const output = item.output ?? { type: "pr" as const };
    const routing = target ? null : await this.classifyDepartment(routingText, local.path, output);
    // NS2 F10 — the Tier-3 exit. An ambiguous stage-1 verdict means the switchboard
    // weighed two departments and couldn't separate them; on this path nobody is
    // watching a preview, and guessing wrong costs an entire wrong department's run.
    // So park and ask. Returning HERE (before `createTask`) is load-bearing: the item
    // must never reach `lifecycle: "running"` without a task, or `reconcileRunning`
    // kills it as "Run finished without producing an artifact".
    if (routing?.ambiguous) {
      await this.parkForRouting(item, text, local.path, routing);
      return false;
    }
    const { attachmentSetId, contextFile } = await this.withTicketContext(item, allItems);
    const result = await this.taskScheduler.createTask(
      {
        source: "roadmap",
        title: override?.title ?? item.name,
        text: contextFile ? buildRoadmapTaskText(worded, allItems, contextFile, stack) : text,
        routingText,
        paths: local.path ? [local.path] : [],
        ...(attachmentSetId ? { attachmentSetId } : {}),
        ...(stack && stackBranch ? { baseBranch: stackBranch, prBaseBranch: stackBranch } : {}),
        output,
        ...(item.priority ? { priority: item.priority } : {}),
      },
      Date.now(),
      // trustedProjectId = item.projectId: the roadmap item's own foreign key,
      // not client-asserted text — exactly the "server-side caller already
      // matched the engagement" carve-out `createTask`'s own docblock names
      // (same pattern `channel-triage-flow.service.ts`'s tier-1 dispatch uses).
      // `paths`-based attribution (`matchProject`) can't be relied on here: it
      // only ever matches a project's STORED `path` field, which a Phase-98
      // project like this one legitimately never sets.
      project.id,
      // explicitTarget = the DEPARTMENT this item belongs to (see
      // `classifyDepartment` below), or `undefined` when no department is seated
      // — in which case this falls back to the old undirected full-catalog
      // classify rather than failing. background — false: the synchronous
      // server-side call pattern (`automations/scheduler.service.ts`), so the
      // gate always learns the real outcome (dispatched/pending/scheduled)
      // before it writes the item's `running` run record.
      //
      // NS2 F10: `approvedTarget` (an operator's answer to a parked routing
      // question) takes precedence — it IS the explicit target, and an explicit
      // target is a hard override by contract.
      target ?? routing?.target,
      false,
    );
    // The reverse edge (task -> item), so the run detail can link back to the
    // issue without scanning every project's roadmap. Best-effort on purpose:
    // the release itself already happened and the FORWARD edge below is the
    // authoritative one — a failed back-ref must never fail a dispatch.
    await writeRoadmapBackRef(this.scheduledTasks, this.log, result.task.id, item);
    await this.writeClassificationTrace(result.task.id, routing);
    const now = new Date().toISOString();
    const run: RoadmapItemRun = {
      taskId: result.task.id,
      ...(result.outcome === "dispatched" ? { runRef: result.runRef } : {}),
      startedAt: now,
      outcome: "running",
      ...(stack ? { stackedOn: stack.parent.id } : {}),
    };
    // The override is one-shot: consumed here (and by `markReleaseFailed`), so a later restart
    // uses the issue's own words. Only a routing park keeps it, for the approval's release.
    await this.roadmap.update(item.projectId, item.id, (current) => ({
      ...current,
      taskOverride: undefined,
      requestedChange: undefined,
      failureKind: undefined,
      lifecycle: "running",
      runs: [...current.runs, run],
      updatedAt: now,
    }));
    void this.activity.record({
      kind: "roadmap-item-dispatched",
      summary: `Roadmap item dispatched: ${bareName(item)}${stack ? ` (stacked on ${bareName(stack.parent)})` : ""}`,
      refs: { projectId: item.projectId, itemId: item.id, taskId: result.task.id },
    });
    return true;
  }

  /**
   * The attachment set a release hands its task: the item's own, or — when the item or
   * a ticket it depends on has run before — a NEW set of `ticket-context.md` plus copies
   * of the item's files. The item's set is never written to. Best effort: a failure is
   * logged and the release goes on with the item's own set.
   */
  private async withTicketContext(
    item: RoadmapItem,
    allItems: RoadmapItem[],
  ): Promise<{ attachmentSetId?: string; contextFile?: string }> {
    const own = item.attachmentSetId;
    try {
      const previous = item.runs.slice(-3).map((run) => this.ticketRun(item, run));
      const blockers = item.dependsOn
        .flatMap((id) => {
          const blocker = allItems.find((i) => i.id === id);
          const last = blocker?.runs.at(-1);
          return blocker && last ? [{ blocker, last }] : [];
        })
        .slice(0, 10)
        .map(({ blocker, last }) => this.ticketRun(blocker, last));
      const context = buildTicketContext(await Promise.all(previous), await Promise.all(blockers));
      if (!context) return { attachmentSetId: own };

      const buffer = Buffer.from(context, "utf8");
      const copies = await Promise.all(
        (own ? await this.attachments.list(own) : []).map(async (meta) => ({
          originalname: meta.name,
          size: meta.size,
          mimetype: meta.mediaType,
          buffer: await fs.readFile(path.join(this.attachments.dir(own!), meta.name)),
        })),
      );
      const saved = await this.attachments.save([
        {
          originalname: TICKET_CONTEXT_FILE,
          size: buffer.length,
          mimetype: "text/markdown",
          buffer,
        },
        ...copies,
      ]);
      return { attachmentSetId: saved.attachmentSetId, contextFile: TICKET_CONTEXT_FILE };
    } catch (error) {
      this.log.warn("ticket context not attached", {
        projectId: item.projectId,
        itemId: item.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return { attachmentSetId: own };
    }
  }

  /** One earlier run with its summary; an unreadable summary is `null`, never a throw. */
  private async ticketRun(item: RoadmapItem, run: RoadmapItemRun): Promise<TicketRun> {
    let summary: string | null = null;
    try {
      const runId = run.runRef ?? (await this.scheduledTasks.get(run.taskId)).runRef;
      if (runId) {
        summary = (await this.taskRuns.getArtifact(runId, "summary.md"))?.content ?? null;
      }
    } catch (error) {
      this.log.warn("earlier run summary unreadable", {
        taskId: run.taskId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return {
      item: bareName(item),
      startedAt: run.startedAt,
      outcome: run.outcome,
      ...(run.prUrl ? { prUrl: run.prUrl } : {}),
      summary,
    };
  }

  /**
   * NS2 F10 — the Tier-3 park: persist the routing question and hand the operator one
   * clear decision instead of guessing which department owns the item.
   *
   * **The item's lifecycle is left alone (`enqueued`).** Idempotency comes from
   * {@link pendingRoutingItemIds}, which {@link drain} consults before releasing — not
   * from moving the item out of the enqueued set. Moving it would not actually stop
   * the loop: `autoPickup` re-enqueues every unblocked `todo` item on each tick, so a
   * `todo` flip would re-park the same item every tick AND churn a write each time.
   * Staying `enqueued` also reads honestly on the board — the item is in flight,
   * blocked on the operator rather than on a dependency.
   *
   * Adding a dedicated `awaiting-routing` lifecycle would say it more precisely, at
   * the cost of rippling through `roadmapReadiness`, the board's columns and their
   * i18n; that is the follow-up if the enqueued reading proves confusing, not a
   * reason to hold this.
   */
  private async parkForRouting(
    item: RoadmapItem,
    text: string,
    projectPath: string | null,
    routing: TaskRouting,
  ): Promise<void> {
    const proposal: RoutingProposal = {
      id: collisionResistantId("routing"),
      projectId: item.projectId,
      itemId: item.id,
      text,
      ...(projectPath ? { projectPath } : {}),
      pick: routing.target,
      confidence: routing.confidence,
      reason: routing.reason,
      runnerUp: routing.runnerUp,
      createdAt: new Date().toISOString(),
    };
    await this.proposals.create(proposal);
    await this.approvals.requestApproval({
      runId: proposal.id,
      kind: "routing-proposal",
      skill: "switchboard",
      action: "route",
      // Both candidates, because the whole reason this is parked is that the two
      // were inseparable — showing only the winner would hide the actual question.
      detail: routingQuestion(item.name, routing),
      risk: "medium",
      ...(routing.target.kind === "department" ? { department: routing.target.id } : {}),
      ...(item.source.url ? { sourceUrl: item.source.url } : {}),
    });
    this.log.info("roadmap release parked for a routing decision", {
      projectId: item.projectId,
      itemId: item.id,
      proposalId: proposal.id,
      pick: routing.target.kind === "department" ? routing.target.id : routing.target.kind,
      confidence: routing.confidence,
    });
    void this.activity.record({
      kind: "approval-requested",
      summary: `Routing needs you: ${routingQuestion(item.name, routing)}`,
      refs: { projectId: item.projectId, itemId: item.id },
    });
  }

  /**
   * NS2 F10 — the item ids in a project that already have a parked routing question,
   * so {@link drain} can skip them instead of re-asking. A scan of a directory that
   * holds one file per OPEN question (each is deleted on approve or reject), read once
   * per drain rather than per item — the same "check before you fire again" shape as
   * the signal bus's fired-fingerprint check. Fail-open: an unreadable store yields an empty set,
   * so a broken proposals dir degrades to today's guess-and-dispatch rather than
   * wedging every release.
   */
  async pendingRoutingItemIds(projectId: string): Promise<Set<string>> {
    // try/catch, not `.catch()`: a store that throws SYNCHRONOUSLY never produces a
    // promise to attach a handler to, so `.catch()` alone would let the failure escape
    // and wedge the whole drain — the opposite of the fail-open this promises.
    try {
      const all = await this.proposals.list();
      return new Set(all.filter((p) => p.projectId === projectId).map((p) => p.itemId));
    } catch (error) {
      this.log.warn("routing-proposal scan failed — releasing without the park guard", {
        projectId,
        error: error instanceof Error ? error.message : String(error),
      });
      return new Set();
    }
  }

  /**
   * NS2 F10 — the reject side of a parked routing question: drop the proposal and put
   * the item back to `todo`.
   *
   * `todo` (rather than leaving it `enqueued`) is what makes "no, I'll handle the
   * routing" stick: an enqueued item is exactly what the next drain would pick up, and
   * with the proposal now gone the idempotency guard would no longer hold it back — so
   * it would be re-classified and re-parked. Returning it to `todo` hands it to the
   * operator, whose re-entry is Play with the department named explicitly (a hard
   * override that skips the classifier entirely).
   *
   * Reads the proposal BEFORE deleting it, since the item it points at is the only way
   * back to that lifecycle write. Never throws — the approval decision is already
   * recorded by the time this runs.
   */
  async cancelRouting(proposalId: string): Promise<void> {
    const proposal = await this.proposals.get(proposalId).catch((): RoutingProposal | null => null);
    if (proposal) {
      const now = new Date().toISOString();
      await this.roadmap
        .update(proposal.projectId, proposal.itemId, (current) => ({
          ...current,
          // Only un-enqueue an item still waiting on this question; one that has moved
          // on (a manual Play landed first) must not be dragged backwards.
          ...(current.lifecycle === "enqueued" ? { lifecycle: "todo" as const } : {}),
          updatedAt: now,
        }))
        .catch(() => null);
    }
    await this.proposals.delete(proposalId).catch(() => {});
    this.log.info("routing proposal rejected — item left with the operator", {
      proposalId,
      itemId: proposal?.itemId,
    });
  }

  /**
   * Ask the ONE question a gate release should ask the switchboard — "whose
   * domain is this?" — and let that department pick its own unit
   * (`TaskSchedulerService.resolveDepartmentTarget` →
   * `TaskClassifierService.classifyWithinDepartment`). This is the North-Star-2
   * Department Charter applied to the roadmap: *"The global classifier only picks
   * the department; the department picks the unit."*
   *
   * It replaces the previous `explicitTarget: undefined` ("the classifier picks
   * the target", the original Phase-125 Play UX decision, which predates the F2
   * federation work). The practical difference: a narrow roadmap item can now
   * land on a single owned agent — dev's `builder`, say — instead
   * of paying for Architekt → Kodér ⇄ Review → Tester → Dokumentátor, because
   * that workflow-vs-agent call is made INSIDE dev with dev's mandate and
   * `EFFORT_RULE` in the prompt.
   *
   * {@link DEFAULT_ROADMAP_DEPARTMENT} is nominated as the not-confident
   * fallback: a roadmap item is by construction delivery work on a code project.
   *
   * Never throws and never blocks a release. A classifier failure, or a
   * federation with no seated department at all, returns `null` — the caller then
   * dispatches with no explicit target, i.e. exactly the old undirected
   * behaviour. Failing a release because the ROUTING lookup fell over would be a
   * strictly worse outcome than routing it the old way.
   */
  private async classifyDepartment(
    text: string,
    projectPath: string | null,
    output: TaskOutput,
  ): Promise<TaskRouting | null> {
    try {
      const routing = await this.classifier.classifyDepartment(
        { text, paths: projectPath ? [projectPath] : [], output },
        DEFAULT_ROADMAP_DEPARTMENT,
      );
      // Belt to `classifyDepartment`'s own braces: its catalog is department-only
      // and seated-only by construction, so this can't fire — but a non-department
      // target reaching `createTask` as an explicit target would bypass the whole
      // department layer silently, which is worth one cheap check.
      if (routing && routing.target.kind !== "department") return null;
      return routing;
    } catch (error) {
      this.log.warn("roadmap department classify failed — releasing undirected instead", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Persist the stage-1 verdict onto the task so the run detail can still answer
   * "why did this land here". `TaskSchedulerService.dispatch` only builds a trace
   * when IT did the classifying, and this release hands it an explicit target —
   * so without this write the classification panel would go blank for exactly the
   * runs whose routing is most worth explaining. Best-effort, same posture as the
   * back-ref: a missing trace costs an explanation, never a dispatch.
   */
  private async writeClassificationTrace(
    taskId: string,
    routing: TaskRouting | null,
  ): Promise<void> {
    if (!routing || routing.target.kind !== "department") return;
    try {
      await this.scheduledTasks.setClassification(taskId, {
        stage1: routing.target,
        confidence: routing.confidence,
        reason: routing.reason,
        matchedTerms: routing.matchedTerms,
        department: routing.target.id,
      });
    } catch (error) {
      this.log.warn("roadmap classification trace write failed (non-fatal)", {
        taskId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** A release itself failed (e.g. `createTask` threw) — no task/run to record. */
  private async markReleaseFailed(
    projectId: string,
    itemId: string,
    error: unknown,
  ): Promise<void> {
    const reason = error instanceof Error ? error.message : String(error);
    this.log.warn("roadmap item release failed — marking failed", {
      projectId,
      itemId,
      error: reason,
    });
    await this.roadmap.update(projectId, itemId, (current) => ({
      ...current,
      // TODO 7 — a failed release consumes the operator's override too: a restart must not
      // replay the same (possibly failing) edit the operator has no way to clear.
      taskOverride: undefined,
      lifecycle: "failed",
      failureKind: undefined,
      lastFailureReason: reason,
      updatedAt: new Date().toISOString(),
    }));
    void this.activity.record({
      kind: "roadmap-item-outcome",
      summary: "Roadmap item failed to dispatch",
      refs: { projectId, itemId, status: "failed" },
    });
  }

  /**
   * A run without an artifact still finishes its ticket when a gate phase of THIS task confirmed
   * it (`request_ticket_change`) and the run itself verifiably changed nothing. The agent's word
   * alone is never enough: any other or unknown run outcome fails the item.
   */
  private async confirmedDone(projectId: string, itemId: string, taskId: string): Promise<boolean> {
    // Read again: the request may be newer than the sweep's list.
    const { requestedChange } = await this.roadmap.get(projectId, itemId);
    if (requestedChange?.change !== "done" || requestedChange.taskId !== taskId) return false;
    const run = await this.taskRuns.getTaskRun(taskId).catch(() => null);
    return run?.runOutcome === "no-change-needed";
  }

  private async markFailed(
    projectId: string,
    itemId: string,
    run: RoadmapItemRun,
    reason: string,
    failureKind?: "stuck",
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.roadmap.update(projectId, itemId, (current) => ({
      ...current,
      lifecycle: "failed",
      lastFailureReason: reason,
      failureKind,
      runs: current.runs.map((r) =>
        r.taskId === run.taskId ? { ...r, outcome: "failed" as const, finishedAt: now } : r,
      ),
      updatedAt: now,
    }));
    void this.activity.record({
      kind: "roadmap-item-outcome",
      summary: "Roadmap item run finished with no artifact — marked failed",
      refs: { projectId, itemId, status: "failed", taskId: run.taskId },
    });
  }

  private async markAwaitingMerge(
    projectId: string,
    itemId: string,
    run: RoadmapItemRun,
    prUrl: string,
    branch?: string,
  ): Promise<RoadmapItem> {
    const now = new Date().toISOString();
    const prNumber = parsePrNumberFromUrl(prUrl);
    if (prNumber === undefined) {
      this.log.warn("roadmap item's PR url did not parse a PR number — merge poll can't find it", {
        projectId,
        itemId,
        prUrl,
      });
    }
    return this.roadmap.update(projectId, itemId, (current) => ({
      ...current,
      lifecycle: "awaiting-merge",
      runs: current.runs.map((r) =>
        r.taskId === run.taskId
          ? {
              ...r,
              outcome: "awaiting-merge" as const,
              prUrl,
              ...(prNumber !== undefined ? { prNumber } : {}),
              ...(branch ? { branch } : {}),
            }
          : r,
      ),
      updatedAt: now,
    }));
  }

  /**
   * Terminal `done` — a merge (onMerge/reconcileAwaitingMerge) or a document artifact (reconcileRunning).
   * `from` is re-checked inside the locked write, so two signals for the same merge move the item
   * once: returns `true` only for the call that changed it (and only that one records the activity).
   */
  private async markDone(
    projectId: string,
    itemId: string,
    run: RoadmapItemRun,
    from: RoadmapItem["lifecycle"],
  ): Promise<boolean> {
    const now = new Date().toISOString();
    let changed = false;
    const updated = await this.roadmap.update(projectId, itemId, (current) => {
      if (current.lifecycle !== from) return current;
      changed = true;
      return {
        ...current,
        lifecycle: "done",
        runs: current.runs.map((r) =>
          r.taskId === run.taskId ? { ...r, outcome: "done" as const, finishedAt: now } : r,
        ),
        updatedAt: now,
      };
    });
    if (!changed) return false;
    void this.activity.record({
      kind: "roadmap-item-outcome",
      summary: `Roadmap item done: ${bareName(updated)}`,
      refs: { projectId, itemId, status: "done", taskId: run.taskId },
    });
    return true;
  }
}

/** A routing target's operator-facing name — a department's `name` (carried on the target), else its kind. */
function targetLabel(target: TaskTarget): string {
  if (target.kind === "department") {
    return target.name || target.id;
  }
  return "id" in target ? target.id : target.kind;
}

/**
 * NS2 F10 — the one-line question an operator reads in the approvals queue. Names
 * BOTH candidates when there is a runner-up ("Dev, or Knowledge?") and falls back to
 * the weak-winner phrasing when the router named no alternative — the two are
 * genuinely different questions, and a single generic string would flatten the more
 * actionable one.
 */
function routingQuestion(itemName: string, routing: TaskRouting): string {
  const pick = targetLabel(routing.target);
  if (!routing.runnerUp) {
    return `"${itemName}" — no department clearly owns this (best guess ${pick}). Release to ${pick}?`;
  }
  return `"${itemName}" — ${pick} or ${targetLabel(routing.runnerUp.target)}? Release to ${pick}?`;
}
