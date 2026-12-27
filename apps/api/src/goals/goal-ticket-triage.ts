import { Injectable, type OnModuleInit } from "@nestjs/common";
import { ceilingAllows, verbsAllow } from "@zibby/contracts";
import { AutonomyService } from "../autonomy/autonomy.service";
import { RoadmapGateService } from "../roadmap/roadmap-gate.service";
import { RoadmapStore } from "../roadmap/roadmap.store";
import { GoalActionExecutor, reportFromGoal } from "./goal-action-executor";
import type { GoalFactsContext, GoalFactsSource } from "./goal-facts";

const FACTS_MAX = 20;
const DESCRIPTION_MAX = 300;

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
      .filter((i) => i.lifecycle === "triage")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, FACTS_MAX);
    if (!waiting.length) return undefined;
    return waiting.map((i) => ({
      itemId: i.id,
      name: i.name,
      description: i.description.slice(0, DESCRIPTION_MAX),
      fromTaskId: i.discoveredFrom?.taskId,
    }));
  }
}

/**
 * The `triage-ticket` action: a goal accepts or rejects a ticket an agent filed. Accepting starts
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
  ) {}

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
      if (a.decision === "accept") await this.gate.accept(projectId, a.itemId);
      else await this.gate.close(projectId, a.itemId, { resolution: "wont-do" }, "triage");
      ctx.timeline("note", `Ticket ${a.itemId} ${a.decision}ed: ${a.reason}`);
    });
  }
}
