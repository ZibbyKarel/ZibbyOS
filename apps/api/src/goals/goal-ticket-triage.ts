import { Injectable, type OnModuleInit } from "@nestjs/common";
import { type RoadmapItem, ceilingAllows, verbsAllow } from "@zibby/contracts";
import { sanitizeInbound } from "../shared/text/untrusted-envelope";
import { AutonomyService } from "../autonomy/autonomy.service";
import { RoadmapGateService } from "../roadmap/roadmap-gate.service";
import { RoadmapStore } from "../roadmap/roadmap.store";
import { type GoalActionContext, GoalActionExecutor, reportFromGoal } from "./goal-action-executor";
import type { GoalFactsContext, GoalFactsSource } from "./goal-facts";

const FACTS_MAX = 20;
const DESCRIPTION_MAX = 300;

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
 * for an accept it may not make ({@link GoalTicketTriage.acceptBlocker}). Accepting starts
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
  ) {}

  /** Why an `auto` goal still may not accept this ticket, or `undefined` when it may. */
  private async acceptBlocker(
    ctx: GoalActionContext,
    projectId: string,
    itemId: string,
  ): Promise<string | undefined> {
    if (ctx.budgetExhausted) return "the cycle's budget is used up";
    const item = await this.roadmap.get(projectId, itemId);
    if (isTruncated(item)) return "its text is truncated for the planner";
    const originId = item.discoveredFrom?.itemId;
    if (!originId) return undefined;
    // One generation only, else accepted tickets file new ones without end. A missing origin
    // cannot be checked, so it counts too.
    const origin = await this.roadmap.get(projectId, originId).catch(() => null);
    return !origin || origin.discoveredFrom
      ? "it was filed by the work on a ticket an agent filed"
      : undefined;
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
      const why =
        ctx.autonomy !== "auto"
          ? "Semi-auto"
          : a.decision === "accept"
            ? await this.acceptBlocker(ctx, projectId, a.itemId)
            : undefined;
      if (why) {
        await this.gate.recommend(projectId, a.itemId, {
          decision: a.decision,
          reason: sanitizeInbound(a.reason, 500),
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
