import { Injectable } from "@nestjs/common";
import {
  type CreateDepartmentInput,
  type Department,
  type DepartmentId,
  type DepartmentRoster,
  type DepartmentState,
  type DepartmentWithStatus,
  type FailedRunNotification,
  type SubtaskSummary,
  type UnownedEntity,
  type UpdateDepartmentInput,
} from "@zibby/contracts";
import type { Approval } from "@zibby/contracts";
import type { TaskRun } from "@zibby/contracts";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { IntegrationsStorageService } from "../integrations/integrations.storage.service";
import { MandateStorageService } from "../mandate/mandate.storage.service";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import { TaskParentsService } from "../tasks/task-parents.service";
import { TaskRunsService } from "../tasks/task-runs.service";
import { DepartmentSeenStore } from "./department-seen.store";
import { type RunReadState, RunReadStore } from "./run-read.store";
import { DepartmentsStorageService } from "./departments.storage.service";

/**
 * Precedence when several conditions apply to the SAME department — waiting-on-you
 * must never be masked by ambient activity. Distinct from {@link LIST_ORDER_RANK}:
 * this only decides which single `state` wins for one department.
 */
const STATE_PRECEDENCE: Record<DepartmentState, number> = {
  waiting: 0,
  error: 1,
  running: 2,
  report: 3,
  idle: 4,
};

/**
 * `list()`'s severity ordering ACROSS departments: `waiting` first, then `report`,
 * then `running`, then `idle` — a Tier-2 report outranks quiet ambient Tier-1 work
 * for "what needs a look" purposes, even though `running` outranks `report` in
 * {@link STATE_PRECEDENCE} for a single department's headline state.
 */
const LIST_ORDER_RANK: Record<DepartmentState, number> = {
  waiting: 0,
  error: 1,
  report: 2,
  running: 3,
  idle: 4,
};

interface Aggregate {
  state: DepartmentState;
  tier2Count: number;
  tier3Count: number;
  errorCount: number;
  errorRunIds: string[];
}

/** A workflow run owned by a department, kept around for the approval-attribution pass. */
interface OwnedWorkflowRun {
  runId: string;
  owner: DepartmentId;
}

/**
 * Phase 82 — real aggregation, replacing the phase-80 stub. A thin layer over
 * EXISTING domain services (workflows storage for `department`
 * attribution, the unified task-runs feed for run state, the approvals service
 * for pending Tier-3 items) — it duplicates no run/approval semantics, only
 * reads and correlates.
 *
 * Per department, in precedence order `waiting > running > report > idle`:
 * - `running`: an owned workflow OR an owned agent (Phase 126g — `Agent.department`,
 *   the same field the roster already reads) has a currently-`running` run.
 * - `waiting` (+ `tier3Count`): pending approvals attributable to an owned
 *   workflow's run. Attribution mirrors the web's `approvalForRun` matching
 *   (`apps/web/features/runs/run.ts`) — a `workflow-output` approval's `runId`
 *   IS the workflow run id; a `workflow-stage` approval's `runId` is the STAGE
 *   run id, prefixed with the workflow run id (`${workflowRunId}.${phaseId}_…`).
 *   Every other approval kind (`agent`, `channel`, `task`, `proposed-task`,
 *   `task-output`, `jira-issue`, `machine`, `agent-proposal`) has no workflow to
 *   attribute through and is silently excluded — no data loss, the global
 *   approvals surface still shows it; this is a lens.
 * - `report` (+ `tier2Count`): owned workflow OR agent runs that went terminal
 *   (`done` or `error`) after the department's `lastSeenAt` (`DepartmentSeenStore`).
 *   `WorkflowRun` carries no completion timestamp of its own,
 *   so this uses the best available signal: the backing task's
 *   `taskOutcomeFinishedAt` when the run was dispatched from one, else the
 *   run's own `startedAt` (close enough for a coarse "since last visit" read —
 *   phase 82 scope; a run's own finish time can be added later without
 *   affecting this shape).
 *
 * Loop-kind (and not-yet-dispatched `scheduled`-kind) runs are deliberately left
 * unattributed (D16, `docs/plans/phase-126g-department-orb-agent-runs.md`) — no
 * `department` concept exists anywhere on the loop schemas.
 *
 * Counts are independent of the headline `state` — a department can carry a
 * `tier2Count` while its state reads `waiting` because a Tier-3 item outranks it.
 */
@Injectable()
export class DepartmentsService {
  constructor(
    private readonly workflows: WorkflowsStorageService,
    private readonly taskRuns: TaskRunsService,
    private readonly approvals: ApprovalsService,
    private readonly seen: DepartmentSeenStore,
    private readonly agents: AgentsStorageService,
    private readonly integrations: IntegrationsStorageService,
    private readonly mandate: MandateStorageService,
    /** ZB-04a §5: {@link subtasks} serves off the ONE parent/subtask read model. */
    private readonly taskParents: TaskParentsService,
    /** D-022: departments are data — every read goes through the store. */
    private readonly store: DepartmentsStorageService,
    /** The notification bell's read state — a failed run counts as an error until read. */
    private readonly runRead: RunReadStore,
  ) {}

  /** The bell: every unread failed run, newest first, with its owning department. */
  async notifications(): Promise<FailedRunNotification[]> {
    const [runs, read, owners] = await Promise.all([
      this.taskRuns.listTaskRuns(),
      this.runRead.state(),
      this.owners(),
    ]);
    return runs
      .filter((run) => isUnreadFailure(run, read))
      .map((run) => {
        const department = owners(run);
        return {
          runId: run.runId,
          title: run.taskTitle || run.title || run.owner,
          ...(department ? { department } : {}),
          failedAt: completionSignal(run),
        };
      })
      .sort((a, b) => b.failedAt.localeCompare(a.failedAt));
  }

  /** Mark `runIds` read — or, when omitted, every currently unread failure. */
  async markRead(runIds?: readonly string[]): Promise<FailedRunNotification[]> {
    const ids = runIds ?? (await this.notifications()).map((n) => n.runId);
    await this.runRead.markRead(ids);
    return this.notifications();
  }

  /** Resolves a run to the department owning its workflow/agent, if any. */
  private async owners(): Promise<(run: TaskRun) => DepartmentId | undefined> {
    const [workflows, agents] = await Promise.all([this.workflows.list(), this.agents.list()]);
    const workflowOwner = new Map<string, DepartmentId>();
    for (const p of workflows) if (p.department) workflowOwner.set(p.id, p.department);
    const agentOwner = new Map<string, DepartmentId>();
    for (const a of agents) if (a.departments?.[0]) agentOwner.set(a.id, a.departments[0]);
    return (run) =>
      run.kind === "workflow"
        ? workflowOwner.get(run.owner)
        : run.kind === "agent"
          ? agentOwner.get(run.owner)
          : undefined;
  }

  /**
   * All eight departments with real status, sorted for LISTS/BRIEFINGS: `waiting`
   * first (by `tier3Count` desc), then `report` (by `tier2Count` desc), then
   * `running`, then `idle`; registry order is the stable tiebreak ("report
   * severity, not recency, drives ordering" — design doc). The web department
   * STRIP does not consume this ordering — it keeps every node at a FIXED
   * position (nodes never move); this sort exists for feeds that read the list
   * top-to-bottom, not for the strip's layout.
   */
  async list(): Promise<DepartmentWithStatus[]> {
    const departments = await this.store.list();
    const aggregates = await this.aggregateAll(departments);
    const rows = departments.map((department) => withAggregate(department, aggregates));
    return [...rows].sort((a, b) => {
      const rankDiff = LIST_ORDER_RANK[a.state] - LIST_ORDER_RANK[b.state];
      if (rankDiff !== 0) return rankDiff;
      if (a.state === "waiting") return b.tier3Count - a.tier3Count;
      if (a.state === "error") return b.errorCount - a.errorCount;
      if (a.state === "report") return b.tier2Count - a.tier2Count;
      return 0; // Array#sort is stable → registry order survives as the tiebreak.
    });
  }

  /** A single department by id; throws `DepartmentNotFoundError` for an unknown id. */
  async get(id: string): Promise<DepartmentWithStatus> {
    const department = await this.find(id);
    const aggregates = await this.aggregateAll();
    return withAggregate(department, aggregates);
  }

  /** D-022: create a department; duplicate id → `DepartmentConflictError`. */
  async create(input: CreateDepartmentInput): Promise<Department> {
    return this.store.create({ ...input, createdAt: new Date().toISOString() });
  }

  /** D-022: patch a department (id immutable); unknown id → `DepartmentNotFoundError`. */
  async update(id: string, patch: UpdateDepartmentInput): Promise<Department> {
    return this.store.update(id, patch);
  }

  /** Write-boundary guard for other modules: throws `DepartmentNotFoundError` for an unknown id. */
  assertExists(id: string): Promise<void> {
    return this.store.assertExists(id);
  }

  /**
   * Acknowledge `id`'s Tier-2 reports (the operator opened its drawer) —
   * resets its `report` window to now and returns the refreshed entry. Tier-3
   * (`waiting`) items are untouched: they resolve only through the approvals
   * flow, a different acknowledgment model (design doc).
   */
  async markSeen(id: string): Promise<DepartmentWithStatus> {
    const department = await this.find(id);
    await this.seen.markSeen(department.id);
    return this.get(id);
  }

  /**
   * NS2 F1b — every stored workflow/agent that still has no `department`. A
   * report list, not a health signal (the health read-model is a closed infra
   * enum — not the place for an ownership gap): the owner-backfill sweep runs
   * once at boot, so this is `[]` in steady state and only surfaces a NEWLY
   * unowned entity (a hand-edited file). Integrations are excluded — their
   * membership is derived, not stored, so there is no ownership gap to report.
   */
  async listUnowned(): Promise<UnownedEntity[]> {
    const [workflows, agents] = await Promise.all([this.workflows.list(), this.agents.list()]);
    return [
      ...workflows
        .filter((p) => !p.department)
        .map((p) => ({ kind: "workflow" as const, id: p.id })),
      ...agents
        .filter((a) => !a.departments?.length)
        .map((a) => ({ kind: "agent" as const, id: a.id })),
    ];
  }

  /**
   * The roster for `id`: owned agents (stored `department`) plus a DERIVED
   * integration set. Integrations carry no owner tag — ops (the heartbeat
   * watcher) sees every integration, comms (the outward voice) sees the
   * reply-enabled ones (`mandate.reply`, per-channel override over the default),
   * every other department sees none. `monitors` is the subset of that set that
   * are GitHub/GitLab integrations with a `ci` stream — there is no standalone monitor
   * entity. Throws `DepartmentNotFoundError` for an unknown id, same as
   * {@link get}. Workflows are deliberately excluded — the roster tab's canvas
   * already sources those client-side.
   */
  async roster(id: string): Promise<DepartmentRoster> {
    const department = await this.find(id);
    const [agents, integrations, mandate] = await Promise.all([
      this.agents.list(),
      this.integrations.list(),
      this.mandate.read(),
    ]);
    const ownedAgents = agents.filter((a) => a.departments?.includes(department.id));
    const rosterIntegrations =
      department.id === "ops"
        ? integrations
        : department.id === "com"
          ? integrations.filter((i) => mandate.channels[i.id]?.reply ?? mandate.defaults.reply)
          : [];
    const monitors = rosterIntegrations.filter(
      (i) =>
        (i.config.kind === "github" || i.config.kind === "gitlab") &&
        i.config.streams.includes("ci"),
    );
    return {
      agents: ownedAgents.map((a) => ({ id: a.id, name: a.name })),
      integrations: rosterIntegrations.map((i) => ({ id: i.id, name: i.name, kind: i.kind })),
      monitors: monitors.map((i) => ({ id: i.id, name: i.name, kind: i.kind })),
    };
  }

  /**
   * ZB-04a §5 — this department's subtasks (ZB-03's Subtasks tab): every
   * `GET /api/tasks/parents` subtask row stamped `department === id`, empty
   * unless legacy chain subtasks exist on disk. Throws
   * `DepartmentNotFoundError` for an unknown id, same as {@link get}.
   */
  async subtasks(id: string): Promise<SubtaskSummary[]> {
    const department = await this.find(id);
    return this.taskParents.getDepartmentSubtasks(department.id);
  }

  private async find(id: string): Promise<Department> {
    return this.store.get(id);
  }

  /**
   * The full aggregation pass, computed once and read for both `list()` and
   * `get()` — at eight departments and a handful of runs/approvals this is
   * cheap enough that a single-id fast path would only add complexity, not
   * measurable speed.
   */
  private async aggregateAll(
    departments?: readonly Department[],
  ): Promise<Map<DepartmentId, Aggregate>> {
    const all = departments ?? (await this.store.list());
    const [runs, pendingApprovals, ownerOf, read] = await Promise.all([
      this.taskRuns.listTaskRuns(),
      this.approvals.list("pending"),
      this.owners(),
      this.runRead.state(),
    ]);

    const lastSeenById = new Map<DepartmentId, string>(
      await Promise.all(all.map(async (s) => [s.id, await this.seen.seenAt(s.id)] as const)),
    );

    const running = new Set<DepartmentId>();
    const tier2Count = new Map<DepartmentId, number>();
    const errorRuns = new Map<DepartmentId, string[]>();
    const ownedWorkflowRuns: OwnedWorkflowRun[] = [];

    for (const run of runs) {
      const owner = ownerOf(run);
      if (!owner) continue;
      if (run.kind === "workflow") ownedWorkflowRuns.push({ runId: run.runId, owner });

      if (run.status === "running") running.add(owner);

      if (isUnreadFailure(run, read)) {
        errorRuns.set(owner, [...(errorRuns.get(owner) ?? []), run.runId]);
      } else if (run.status === "done") {
        const lastSeen = lastSeenById.get(owner);
        if (lastSeen !== undefined && completionSignal(run) > lastSeen) {
          tier2Count.set(owner, (tier2Count.get(owner) ?? 0) + 1);
        }
      }
    }

    const tier3Count = new Map<DepartmentId, number>();
    for (const approval of pendingApprovals) {
      const owner = attributeApproval(approval, ownedWorkflowRuns);
      if (!owner) continue;
      tier3Count.set(owner, (tier3Count.get(owner) ?? 0) + 1);
    }

    const result = new Map<DepartmentId, Aggregate>();
    for (const s of all) {
      const t3 = tier3Count.get(s.id) ?? 0;
      const t2 = tier2Count.get(s.id) ?? 0;
      const errorRunIds = errorRuns.get(s.id) ?? [];
      const errs = errorRunIds.length;
      const candidates: DepartmentState[] = [
        ...(t3 > 0 ? (["waiting"] as const) : []),
        ...(errs > 0 ? (["error"] as const) : []),
        ...(running.has(s.id) ? (["running"] as const) : []),
        ...(t2 > 0 ? (["report"] as const) : []),
        "idle",
      ];
      const state = candidates.reduce((best, candidate) =>
        STATE_PRECEDENCE[candidate] < STATE_PRECEDENCE[best] ? candidate : best,
      );
      result.set(s.id, { state, tier2Count: t2, tier3Count: t3, errorCount: errs, errorRunIds });
    }
    return result;
  }
}

/** A failed run the operator has not read yet (the bell / a department's `errorCount`). */
function isUnreadFailure(run: TaskRun, read: RunReadState): boolean {
  return (
    run.status === "error" &&
    !read.readIds.has(run.runId) &&
    completionSignal(run) > read.readBefore
  );
}

/** Best-available completion signal for a terminal run — see the class doc for why. */
function completionSignal(run: TaskRun): string {
  return run.taskOutcomeFinishedAt ?? run.startedAt;
}

/**
 * The owned workflow run a pending approval belongs to, or `undefined` when it
 * doesn't attribute to any owned workflow. Mirrors `approvalForRun`
 * (`apps/web/features/runs/run.ts`): a `workflow-output` approval's `runId` IS
 * the workflow run id (exact match); a `workflow-stage` approval's `runId` is
 * the stage run id, which is the workflow run id plus a `.<phaseId>_…` suffix
 * (prefix match).
 */
function attributeApproval(
  approval: Pick<Approval, "runId">,
  ownedWorkflowRuns: readonly OwnedWorkflowRun[],
): DepartmentId | undefined {
  const match = ownedWorkflowRuns.find(
    (r) => approval.runId === r.runId || approval.runId.startsWith(`${r.runId}.`),
  );
  return match?.owner;
}

function withAggregate(
  department: Department,
  aggregates: Map<DepartmentId, Aggregate>,
): DepartmentWithStatus {
  const aggregate = aggregates.get(department.id) ?? {
    state: "idle",
    tier2Count: 0,
    tier3Count: 0,
    errorCount: 0,
    errorRunIds: [],
  };
  return { ...department, ...aggregate };
}
