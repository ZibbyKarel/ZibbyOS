import { Injectable, type OnModuleInit } from "@nestjs/common";
import { type RoadmapItem, ceilingAllows, verbsAllow } from "@zibby/contracts";
import { sanitizeInbound } from "../shared/text/untrusted-envelope";
import { AutonomyService } from "../autonomy/autonomy.service";
import { RoadmapGateService } from "../roadmap/roadmap-gate.service";
import { RoadmapStore } from "../roadmap/roadmap.store";
import { ScheduledTasksStorageService } from "../tasks/scheduled-tasks.storage.service";
import { GoalActionExecutor, reportFromGoal } from "./goal-action-executor";
import type { GoalFactsContext, GoalFactsSource } from "./goal-facts";

const FACTS_MAX = 20;
const DESCRIPTION_MAX = 300;

type HeldBy = NonNullable<NonNullable<RoadmapItem["triageRecommendation"]>["heldBy"]>;
const HELD_WHY: Record<HeldBy, string> = {
  budget: "the cycle's budget is used up",
  truncated: "its text is truncated for the planner",
  chain: "it was filed by the work on a ticket an agent filed",
};

/** The planner sees only the start of such a ticket, so it may not accept it. */
const isTruncated = (item: RoadmapItem) => item.description.length > DESCRIPTION_MAX;

/** The tickets agents filed in the instance's project that still wait for a decision, oldest first. */
@Injectable()
export class TicketFactsSource implements GoalFactsSource {
  readonly name = "triage";

  constructor(private readonly roadmap: RoadmapStore) {}

  async collect({ goal, instanceKey }: GoalFactsContext): Promise<unknown> {
    // A goal that may not decide them must not be woken by them either.
    if (instanceKey === "_" || !ceilingAllows(goal.ceiling, "triage-ticket")) return undefined;
    if (!verbsAllow(goal.verbs, "triage-ticket")) return undefined;
    const waiting = (await this.roadmap.list(instanceKey))
      // A recommended ticket waits for the operator: re-offering it would pay for another plan.
      .filter((i) => i.lifecycle === "triage" && !i.triageRecommendation)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, FACTS_MAX);
    if (!waiting.length) return undefined;
    return waiting.map((i) => ({
      itemId: i.id,
      name: i.name,
      ...(isTruncated(i)
        ? {
            description: `${i.description.slice(0, DESCRIPTION_MAX)} […truncated]`,
            truncated: true,
          }
        : { description: i.description }),
      fromTaskId: i.discoveredFrom?.taskId,
    }));
  }
}

/**
 * The `triage-ticket` action on a ticket an agent filed: at `auto` the goal accepts or rejects it,
 * at `semi` it only records a recommendation and the operator decides, and so it does at `auto`
 * for an accept it may not make (`heldBy` on the recommendation). Accepting starts
 * nothing itself. {@link GoalActionExecutor} has already applied the ceiling, the verbs and the
 * expiry; the autonomy check is here because `STARTING_ACTIONS` would allow it only at `auto`.
 * The project is the instance's own, and the gate refuses any ticket not in `triage` (the
 * executor reports what it throws).
 */
@Injectable()
export class GoalTicketTriage implements OnModuleInit {
  constructor(
    private readonly executor: GoalActionExecutor,
    private readonly gate: RoadmapGateService,
    private readonly autonomy: AutonomyService,
    private readonly roadmap: RoadmapStore,
    private readonly tasks: ScheduledTasksStorageService,
  ) {}

  /** What about this ticket forbids a goal to accept it, or `undefined` when nothing does. */
  private async ticketHold(projectId: string, itemId: string): Promise<HeldBy | undefined> {
    const item = await this.roadmap.get(projectId, itemId);
    if (isTruncated(item)) return "truncated";
    if (!item.discoveredFrom) return undefined;
    // One generation only, else accepted tickets file new ones without end. It is judged by the
    // origin ticket and that ticket's epic; what cannot be checked counts as a chain.
    let originId = item.discoveredFrom.itemId;
    if (!originId) {
      // The filing task may have been given its ticket only after this one was filed.
      const task = await this.tasks.get(item.discoveredFrom.taskId).catch(() => null);
      if (!task) return "chain";
      originId = task.roadmapItemId;
      if (!originId) return undefined;
    }
    const origin = await this.roadmap.get(projectId, originId).catch(() => null);
    if (!origin || origin.discoveredFrom) return "chain";
    if (!origin.parentId) return undefined;
    const epic = await this.roadmap.get(projectId, origin.parentId).catch(() => null);
    return !epic || epic.discoveredFrom ? "chain" : undefined;
  }

  onModuleInit(): void {
    this.executor.register("triage-ticket", async (a, ctx) => {
      const { projectId } = ctx;
      const notDone = (why: string) =>
        reportFromGoal(ctx, `Not done: triage-ticket ${a.decision} ${a.itemId} — ${why}.`);
      if (!projectId) return notDone("the goal instance has no project");
      if (ctx.autonomy === "manual" || ctx.reportOnly) {
        return notDone("Starting and deciding goals is Manual here");
      }
      if (this.autonomy.isPaused()) return notDone("Autonomy is paused");
      const auto = ctx.autonomy === "auto";
      // The ticket's own hold first: a recommended ticket is not offered again, so it has to last.
      const heldBy =
        a.decision !== "accept"
          ? undefined
          : ((await this.ticketHold(projectId, a.itemId)) ??
            (auto && ctx.budgetExhausted ? "budget" : undefined));
      const why = !auto ? "Semi-auto" : heldBy && HELD_WHY[heldBy];
      if (why) {
        await this.gate.recommend(projectId, a.itemId, {
          decision: a.decision,
          reason: sanitizeInbound(a.reason, 500) || "No reason given.",
          ...(heldBy ? { heldBy } : {}),
          goalId: ctx.goal.id,
          at: ctx.now.toISOString(),
        });
        ctx.timeline(
          "note",
          `Ticket ${a.itemId}: recommended ${a.decision} (the operator decides: ${why}) — ${a.reason}`,
        );
        return;
      }
      if (a.decision === "accept") await this.gate.accept(projectId, a.itemId);
      else await this.gate.close(projectId, a.itemId, { resolution: "wont-do" }, "triage");
      ctx.timeline("note", `Ticket ${a.itemId} ${a.decision}ed: ${a.reason}`);
    });
  }
}
