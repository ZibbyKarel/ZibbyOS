import { Injectable, type OnApplicationBootstrap, type OnModuleInit } from "@nestjs/common";
import {
  type RoadmapItem,
  type RoadmapPlan,
  type RoadmapPlanInput,
  RoadmapPlanInputSchema,
} from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import { ApprovalsService, type ResumableRunner } from "../approvals/approvals.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { isPrimaryInstance } from "../shared/instance-role";
import { collisionResistantId, withPathLock } from "../shared/file-storage";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { RoadmapGateService } from "./roadmap-gate.service";
import { RoadmapPlanStore } from "./roadmap-plan.store";
import { RoadmapStore } from "./roadmap.store";

/** The plan was refused at propose time; the message lists each problem. */
export class RoadmapPlanInvalidError extends Error {
  constructor(public readonly problems: readonly string[]) {
    super(`Invalid roadmap plan: ${problems.join("; ")}`);
    this.name = "RoadmapPlanInvalidError";
  }
}

type PlanTask = RoadmapPlanInput["epics"][number]["tasks"][number];

/** Tasks ordered so each comes after the ones it depends on; `null` on a cycle. */
function dependencyOrder(tasks: readonly PlanTask[]): PlanTask[] | null {
  const known = new Set(tasks.map((t) => t.key));
  const placed = new Set<string>();
  const order: PlanTask[] = [];
  while (order.length < tasks.length) {
    const next = tasks.filter(
      (t) => !placed.has(t.key) && t.dependsOn.every((d) => !known.has(d) || placed.has(d)),
    );
    if (next.length === 0) return null;
    for (const t of next) {
      placed.add(t.key);
      order.push(t);
    }
  }
  return order;
}

/**
 * Direction intake: a multi-project epic/task plan behind ONE `roadmap-plan` approval.
 * Approving creates the items and plays the tasks through the roadmap gate; nothing is
 * created before. The approval is never auto-approved (no producer approves this kind).
 */
@Injectable()
export class RoadmapPlanService implements OnModuleInit, OnApplicationBootstrap, ResumableRunner {
  private readonly log: ScopedLogger;

  constructor(
    private readonly plans: RoadmapPlanStore,
    private readonly roadmap: RoadmapStore,
    private readonly gate: RoadmapGateService,
    private readonly projects: ProjectsStorageService,
    private readonly approvals: ApprovalsService,
    private readonly activity: ActivityLogService,
    logger: LoggerService,
  ) {
    this.log = logger.child(RoadmapPlanService.name);
  }

  onModuleInit(): void {
    this.approvals.register("roadmap-plan", this);
  }

  /**
   * A `pending` plan whose approval is already approved was interrupted while being applied
   * (or never started). It is failed, not applied again: some items may already exist. Only
   * the primary does this, so a second instance cannot fail a plan being applied right now.
   */
  async onApplicationBootstrap(): Promise<void> {
    if (!isPrimaryInstance()) return;
    try {
      const approved = new Map(
        (await this.approvals.list("approved"))
          .filter((a) => a.kind === "roadmap-plan")
          .map((a) => [a.runId, a.id]),
      );
      for (const plan of await this.plans.list()) {
        const approvalId = approved.get(plan.id);
        if (plan.status !== "pending" || !approvalId) continue;
        await this.fail(
          { ...plan, approvalId },
          "ZIBBY stopped before the approved plan was fully applied; it was not applied again. " +
            "Some of its items may already exist: check the board and propose the rest anew.",
          plan.createdItemIds ?? {},
        );
      }
    } catch (error) {
      this.log.warn("interrupted roadmap plans could not be checked", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async propose(
    input: RoadmapPlanInput,
    requestedBy?: string,
  ): Promise<{ plan: RoadmapPlan; approvalId: string }> {
    const parsed = RoadmapPlanInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new RoadmapPlanInvalidError(
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      );
    }
    const problems = await this.problems(parsed.data);
    if (problems.length > 0) throw new RoadmapPlanInvalidError(problems);

    const plan: RoadmapPlan = {
      ...parsed.data,
      id: collisionResistantId("roadmap-plan"),
      status: "pending",
      ...(requestedBy ? { requestedBy } : {}),
      createdAt: new Date().toISOString(),
    };
    await this.plans.save(plan);
    const approval = await this.approvals.requestApproval({
      runId: plan.id,
      kind: "roadmap-plan",
      skill: "roadmap",
      action: "roadmap.plan.dispatch",
      detail: describePlan(plan),
      risk: "medium",
    });
    const stored: RoadmapPlan = { ...plan, approvalId: approval.id };
    await this.plans.save(stored);
    return { plan: stored, approvalId: approval.id };
  }

  /** Approve → create the items and play the tasks. Only a `pending` plan is ever applied. */
  async resume(runId: string): Promise<void> {
    await withPathLock(`roadmap-plan:${runId}`, async () => {
      let plan: RoadmapPlan;
      try {
        plan = await this.plans.get(runId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.log.warn("approved roadmap plan is unreadable", { planId: runId, error: message });
        this.recordFailure(runId, `the approved plan is unreadable: ${message}`);
        return;
      }
      if (plan.status !== "pending") return;
      await this.apply(plan);
    });
  }

  async cancel(runId: string): Promise<void> {
    await withPathLock(`roadmap-plan:${runId}`, async () => {
      const plan = await this.plans.get(runId).catch(() => null);
      if (plan?.status !== "pending") return;
      await this.plans.save({ ...plan, status: "rejected", decidedAt: new Date().toISOString() });
    });
  }

  private async apply(plan: RoadmapPlan): Promise<void> {
    const createdItemIds: Record<string, string[]> = {};
    // Never throws: the decision is already stored, a failure is recorded on the plan.
    try {
      // Ids first: a task's `dependsOn` may name a task of another epic in the same project.
      const ids = new Map(
        plan.epics.flatMap((e) => e.tasks.map((t) => [t.key, collisionResistantId("roadmap")])),
      );
      for (const projectId of new Set(plan.epics.map((e) => e.projectId))) {
        const epics = plan.epics.filter((e) => e.projectId === projectId);
        const created = (createdItemIds[projectId] = [] as string[]);
        const put = async (
          item: Pick<RoadmapItem, "id" | "level" | "name" | "description" | "dependsOn"> &
            Partial<Pick<RoadmapItem, "parentId">>,
        ) => {
          await this.roadmap.put({
            ...item,
            projectId,
            source: { kind: "manual" },
            origin: "zibby-decomposed",
            lifecycle: "todo",
            attachments: [],
            dependsOnFromSource: [],
            runs: [],
            syncNotes: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
          created.push(item.id);
        };

        const parents = new Map<string, string>();
        for (const epic of epics) {
          const id = collisionResistantId("roadmap");
          await put({
            id,
            level: "epic",
            name: epic.name,
            description: epic.description,
            dependsOn: [],
          });
          for (const task of epic.tasks) parents.set(task.key, id);
        }
        // Dependencies first, so no item ever points at one that is not on disk yet.
        const tasks = epics.flatMap((e) => e.tasks);
        for (const task of dependencyOrder(tasks) ?? tasks) {
          await put({
            id: ids.get(task.key)!,
            level: "task",
            parentId: parents.get(task.key),
            name: task.name,
            description: task.description,
            dependsOn: task.dependsOn.map((key) => ids.get(key)!),
          });
        }
        await this.plans.save({ ...plan, createdItemIds });
        await this.gate.playBulk(
          projectId,
          tasks.map((t) => ids.get(t.key)!),
        );
      }
      const decidedAt = new Date().toISOString();
      await this.plans.save({ ...plan, status: "applied", createdItemIds, decidedAt });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.fail(plan, message, createdItemIds);
    }
  }

  /** Stores the plan as `failed` and tells the operator; never throws. */
  private async fail(
    plan: RoadmapPlan,
    error: string,
    createdItemIds: Record<string, string[]>,
  ): Promise<void> {
    this.log.warn("roadmap plan could not be applied", { planId: plan.id, error });
    await this.plans
      .save({
        ...plan,
        status: "failed",
        error,
        createdItemIds,
        decidedAt: new Date().toISOString(),
      })
      .catch(() => undefined);
    this.recordFailure(plan.id, error, plan.approvalId);
  }

  private recordFailure(planId: string, error: string, approvalId?: string): void {
    void this.activity.record({
      kind: "roadmap-item-outcome",
      summary: `Roadmap plan failed: ${error}`,
      refs: {
        runRef: planId,
        action: "roadmap.plan.dispatch",
        status: "failed",
        ...(approvalId ? { approvalId } : {}),
      },
    });
  }

  /** Every reason the plan cannot be applied as written. */
  private async problems(plan: RoadmapPlanInput): Promise<string[]> {
    const problems: string[] = [];
    for (const projectId of new Set(plan.epics.map((e) => e.projectId))) {
      await this.projects.get(projectId).catch(() => {
        problems.push(`unknown project "${projectId}"`);
      });
    }
    const epicKeys = new Set<string>();
    const projectOfTask = new Map<string, string>();
    for (const epic of plan.epics) {
      if (epicKeys.has(epic.key)) problems.push(`duplicate epic key "${epic.key}"`);
      epicKeys.add(epic.key);
      for (const task of epic.tasks) {
        if (projectOfTask.has(task.key)) problems.push(`duplicate task key "${task.key}"`);
        projectOfTask.set(task.key, epic.projectId);
      }
    }
    for (const epic of plan.epics) {
      for (const task of epic.tasks) {
        for (const dep of task.dependsOn) {
          const target = projectOfTask.get(dep);
          if (!target) problems.push(`task "${task.key}" depends on unknown key "${dep}"`);
          else if (target !== epic.projectId) {
            problems.push(`task "${task.key}" depends on "${dep}" in another project`);
          }
        }
      }
    }
    if (problems.length === 0 && !dependencyOrder(plan.epics.flatMap((e) => e.tasks))) {
      problems.push("dependsOn forms a cycle");
    }
    return problems;
  }
}

/**
 * The approval's text: plain lines, one per epic and task, each followed by its whole
 * description. The descriptions are what the agents execute, so nothing is cut.
 */
function describePlan(plan: RoadmapPlan): string {
  const names = new Map(plan.epics.flatMap((e) => e.tasks.map((t) => [t.key, t.name])));
  const indented = (text: string, indent: string) =>
    text.trim() ? text.split(/\r?\n/).map((line) => `${indent}${line}`) : [];
  const lines = [`Směr: ${plan.direction}`];
  for (const epic of plan.epics) {
    lines.push("", `${epic.projectId} · Epic ${epic.name}`, ...indented(epic.description, "  "));
    for (const task of epic.tasks) {
      const deps = task.dependsOn.map((key) => names.get(key) ?? key);
      lines.push(`  - ${task.name}${deps.length ? ` (po: ${deps.join(", ")})` : ""}`);
      lines.push(...indented(task.description, "      "));
    }
  }
  return lines.join("\n");
}
