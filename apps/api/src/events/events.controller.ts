import { Controller, type MessageEvent, Sse } from "@nestjs/common";
import type { AgentRun, LoopRun, WorkflowRun } from "@zibby/contracts";
import { Observable, map, merge } from "rxjs";
import { ActivityEventsService } from "../activity/activity-events.service";
import { AgentRunnerService } from "../agents/agent-runner.service";
import { ApprovalsService } from "../approvals/approvals.service";
import { AutomationFiresStore } from "../automations/automation-fires.store";
import { BlackboardStore } from "../blackboard/blackboard.store";
import { ChannelEventsService } from "../channels/channel-events.service";
import { DownloadEventsService } from "../downloads/download-events.service";
import { AiEngineSwitchService } from "../ai-engine-switch/ai-engine-switch.service";
import { GoalStateStore } from "../goals/goal-state.store";
import { LoopRunnerService } from "../loops/loop-runner.service";
import { WorkflowRunnerService } from "../workflows/workflow-runner.service";
import { fromRunStatus, heartbeats } from "../shared/sse/sse";

/**
 * The single multiplexed status channel. One `EventSource` per client carries
 * every agent-run and workflow-run transition, replacing the dashboard's
 * continuous polling of the running list, the all-runs history (both 2s) and the
 * workflow aggregate (1s). Events are a thin invalidation signal — the client
 * refetches the matching query off them — so the list endpoints remain the single
 * source of truth and the server only speaks on a real transition. A merged
 * heartbeat keeps the connection alive through idle periods.
 */
@Controller()
export class EventsController {
  constructor(
    private readonly agents: AgentRunnerService,
    private readonly workflows: WorkflowRunnerService,
    private readonly loops: LoopRunnerService,
    private readonly channels: ChannelEventsService,
    private readonly activity: ActivityEventsService,
    private readonly approvals: ApprovalsService,
    private readonly fires: AutomationFiresStore,
    private readonly goalStates: GoalStateStore,
    private readonly downloads: DownloadEventsService,
    private readonly engineSwitch: AiEngineSwitchService,
    private readonly blackboard: BlackboardStore,
  ) {}

  @Sse("api/events")
  events(): Observable<MessageEvent> {
    return merge(
      fromRunStatus<AgentRun>(
        "agent-runs",
        (listener) => this.agents.onRunStatus(listener),
        (run) => ({ runId: run.runId, status: run.status }),
      ),
      fromRunStatus<WorkflowRun>(
        "workflow-runs",
        (listener) => this.workflows.onRunStatus(listener),
        (run) => ({ runId: run.workflowRunId, status: run.status }),
      ),
      // Phase 10: loop-run transitions — the web feed invalidates the loop-runs
      // query off this scope (unknown-scope tolerant, like the others).
      fromRunStatus<LoopRun>(
        "loop-runs",
        (listener) => this.loops.onRunStatus(listener),
        (run) => ({ runId: run.loopRunId, status: run.status }),
      ),
      // Additive `"channel-items"` scope — the web RunEventsProvider ignores
      // scopes it doesn't know, so this is safe to merge in (decision 15).
      this.channels.stream().pipe(
        map(
          (e): MessageEvent => ({
            data: JSON.stringify({ scope: "channel-items", itemId: e.itemId, state: e.state }),
          }),
        ),
      ),
      // Additive `"activity"` scope — same unknown-scope tolerance (decision 7).
      // The feed/briefing card refetch off `{ kind, at }`; the activity log module
      // is global, so EventsModule needs no new import.
      this.activity.stream().pipe(
        map(
          (e): MessageEvent => ({
            data: JSON.stringify({ scope: "activity", kind: e.kind, at: e.at, entry: e.entry }),
          }),
        ),
      ),
      // todo-17 — a decision whose runner effect finished (gate stamp discarded, push done).
      // The `approval-*` activity fires before that, so the run feed / PR list refetch here too.
      this.approvals
        .settled()
        .pipe(map((e): MessageEvent => ({ data: JSON.stringify({ scope: "approvals", ...e }) }))),
      // todo-4 — an automation fire started or finished (cron, manual or signal). The
      // automations list (`lastFire`) and the fire history refetch off this scope.
      new Observable<MessageEvent>((subscriber) =>
        this.fires.onChange((e) =>
          subscriber.next({ data: JSON.stringify({ scope: "automation-fires", ...e }) }),
        ),
      ),
      // goals-mandates — a goal's state or timeline changed (engine tick, wake, resume).
      // The web refetches the `["goals"]` query prefix off this scope.
      new Observable<MessageEvent>((subscriber) =>
        this.goalStates.onChange((goalId) =>
          subscriber.next({ data: JSON.stringify({ scope: "goals", goalId }) }),
        ),
      ),
      // The AI engine switch changed (requested, queued, applied, or its active count moved).
      new Observable<MessageEvent>((subscriber) =>
        this.engineSwitch.onChange(() =>
          subscriber.next({ data: JSON.stringify({ scope: "ai-engine-switch" }) }),
        ),
      ),
      // A download batch changed state, or its progress moved (at most once a second per batch).
      new Observable<MessageEvent>((subscriber) =>
        this.downloads.onChange((batchId) =>
          subscriber.next({ data: JSON.stringify({ scope: "downloads", batchId }) }),
        ),
      ),
      // The link collector changed: no content, the web refetches it (and needs the operator token to).
      new Observable<MessageEvent>((subscriber) =>
        this.downloads.onCollectorChange(() =>
          subscriber.next({ data: JSON.stringify({ scope: "downloads", collector: true }) }),
        ),
      ),
      // The agent blackboard changed (at most once a second): no content, the web refetches it.
      new Observable<MessageEvent>((subscriber) =>
        this.blackboard.onChange(() =>
          subscriber.next({ data: JSON.stringify({ scope: "blackboard" }) }),
        ),
      ),
      heartbeats(),
    );
  }
}
