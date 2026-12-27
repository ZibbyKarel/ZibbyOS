import { Injectable } from "@nestjs/common";
import {
  type RoadmapItem,
  RoadmapItemIdSchema,
  type ScheduledTask,
  type WorkflowRun,
} from "@zibby/contracts";
import { z } from "zod";
import { ActivityLogService } from "../activity/activity-log.service";
import { AgentRunnerService } from "../agents/agent-runner.service";
import { matchesAgentRunId } from "../kb/kb-scope.service";
import { collisionResistantId, withPathLock } from "../shared/file-storage";
import { sanitizeInbound } from "../shared/text/untrusted-envelope";
import { ScheduledTasksStorageService } from "../tasks/scheduled-tasks.storage.service";
import { WorkflowRunnerService } from "../workflows/workflow-runner.service";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import { phaseRole } from "./phase-role";
import { assertDuplicateTarget } from "./roadmap-gate.service";
import { RoadmapStore } from "./roadmap.store";

const NAME_MIN = 3;
const NAME_MAX = 200;
const DESCRIPTION_MAX = 8000;
const REASON_MAX = 1000;
/** Every ticket a task ever filed counts, so a decided one does not free a slot. */
const MAX_PER_TASK = 5;
const MAX_IN_TRIAGE = 50;
/** Sub-runs nest; a longer chain is a loop or a bug. */
const MAX_PARENTS = 10;

export const ProposeTicketSchema = z
  .object({
    name: z.string().trim().min(NAME_MIN).max(NAME_MAX),
    description: z.string().trim().min(1).max(DESCRIPTION_MAX),
  })
  .strict();

/** `duplicateOf` belongs to `duplicate` only; the service checks that pair. */
export const RequestTicketChangeSchema = z
  .object({
    change: z.enum(["done", "wont-do", "duplicate"]),
    duplicateOf: RoadmapItemIdSchema.optional(),
    reason: z.string().trim().min(1).max(REASON_MAX),
  })
  .strict();

export interface TicketToolResult {
  text: string;
  isError?: boolean;
}

/** The run behind a call, resolved from its verified run id and nothing the agent sent. */
interface RunContext {
  runId: string;
  task: ScheduledTask;
  projectId: string;
}

const fail = (text: string): TicketToolResult => ({ text, isError: true });

const invalid = (error: z.ZodError): TicketToolResult =>
  fail(
    `Invalid input: ${error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`,
  );

/** Zero-width, bidi, tag and other characters nobody sees on screen. */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/** Agent text as stored: only what the operator can see, then the inbound sanitizer. */
const visible = (text: string, max: number) => sanitizeInbound(text.replace(INVISIBLE, ""), max);

/** Two names that differ only in case, spacing, width or punctuation are the same ticket. */
function normalizedName(name: string): string {
  return name
    .replace(INVISIBLE, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The ticket tools of the `zibby-run` MCP server. An agent can only file a proposal (it lands
 * in `triage`, where nothing starts it, until someone else accepts it) and request a change of
 * the ticket its own run works on. Neither writes a lifecycle of an existing ticket, and
 * everything the agent sends is untrusted text.
 *
 * Known limit: the MCP token identifies the RUN, not the phase. "Confirmed by a reviewer"
 * therefore means "a gate phase was current when the call arrived"; a process an earlier phase
 * left behind could still call then. Closing that needs the phase inside the signed run id.
 */
@Injectable()
export class TicketToolsService {
  constructor(
    private readonly roadmap: RoadmapStore,
    private readonly workflowRuns: WorkflowRunnerService,
    private readonly agentRuns: AgentRunnerService,
    private readonly tasks: ScheduledTasksStorageService,
    private readonly activity: ActivityLogService,
    private readonly workflows: WorkflowsStorageService,
  ) {}

  async propose(runId: string, input: unknown): Promise<TicketToolResult> {
    const parsed = ProposeTicketSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    // The name becomes the task and PR title, where `@name` would notify a real account.
    const name = visible(parsed.data.name, NAME_MAX)
      .replace(/\s+/g, " ")
      .replaceAll("@", "＠")
      .trim();
    const description = visible(parsed.data.description, DESCRIPTION_MAX);
    const key = normalizedName(name);
    if (name.length < NAME_MIN || !key || !description) {
      return fail("Invalid input: the name and the description need readable text.");
    }

    const context = await this.runContext(runId);
    if (typeof context === "string") return fail(`No ticket was filed: ${context}`);
    const { projectId, task } = context;

    // One at a time per project: the duplicate check and both limits read before they write.
    return withPathLock(`roadmap-triage:${projectId}`, async () => {
      const items = await this.roadmap.list(projectId);
      const same = items.find((i) => i.lifecycle !== "done" && normalizedName(i.name) === key);
      if (same) {
        // Id and lifecycle only: the stored text may be someone else's.
        return { text: `This ticket already exists: ${same.id} (${same.lifecycle}).` };
      }
      if (items.filter((i) => i.discoveredFrom?.taskId === task.id).length >= MAX_PER_TASK) {
        return fail(`No ticket was filed: this task already filed ${MAX_PER_TASK} tickets.`);
      }
      if (items.filter((i) => i.lifecycle === "triage").length >= MAX_IN_TRIAGE) {
        return fail(
          `No ticket was filed: ${MAX_IN_TRIAGE} tickets of this project already wait in triage.`,
        );
      }
      const now = new Date().toISOString();
      const item: RoadmapItem = {
        id: collisionResistantId("roadmap"),
        projectId,
        level: "task",
        name,
        description,
        source: { kind: "manual" },
        attachments: [],
        dependsOn: [],
        dependsOnFromSource: [],
        lifecycle: "triage",
        discoveredFrom: {
          runId: context.runId,
          taskId: task.id,
          ...(task.roadmapItemId ? { itemId: task.roadmapItemId } : {}),
        },
        runs: [],
        syncNotes: [],
        createdAt: now,
        updatedAt: now,
      };
      await this.roadmap.put(item);
      void this.activity.record({
        kind: "roadmap-item-outcome",
        // The id, not the name: the activity log is read by other agents.
        summary: `An agent filed a ticket for triage: ${item.id}`,
        refs: { projectId, itemId: item.id, taskId: task.id, status: "triage" },
      });
      return { text: `Filed as ${item.id}. It waits in triage; do not work on it.` };
    });
  }

  /**
   * Record what the run asks for its own ticket. The lifecycle never changes here: the operator
   * closes a `wont-do` / `duplicate`, and the gate settles `done` when the run ends.
   */
  async requestChange(runId: string, input: unknown): Promise<TicketToolResult> {
    const parsed = RequestTicketChangeSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const { change, duplicateOf } = parsed.data;
    const reason = visible(parsed.data.reason, REASON_MAX).trim();
    if (!reason) return fail("Invalid input: the reason needs readable text.");
    if ((change === "duplicate") !== (duplicateOf !== undefined)) {
      return fail("Invalid input: duplicateOf is required for duplicate and only for it.");
    }

    const refuse = (why: string) => fail(`No change was requested: ${why}`);
    const context = await this.runContext(runId);
    if (typeof context === "string") return refuse(context);
    const { projectId, task } = context;
    const itemId = task.roadmapItemId;
    if (!itemId) return refuse("the task of this run has no ticket.");
    if (change === "done") {
      const why = await this.notAGate(runId);
      if (why) return refuse(why);
    }

    const items = await this.roadmap.list(projectId);
    if (!items.some((i) => i.id === itemId)) return refuse("the ticket was not found.");
    if (duplicateOf) {
      try {
        assertDuplicateTarget(itemId, duplicateOf, items);
      } catch (error) {
        return refuse(error instanceof Error ? error.message : "invalid duplicateOf.");
      }
    }
    const phaseId = this.workflowRun(runId)?.currentStage;
    const now = new Date().toISOString();
    let stored = false;
    await this.roadmap.update(projectId, itemId, (current) => {
      // Checked on the record being written: a restart may have handed the ticket to a new run.
      stored = current.lifecycle === "running" && current.runs.at(-1)?.taskId === task.id;
      if (!stored) return current;
      return {
        ...current,
        requestedChange: {
          change,
          ...(duplicateOf ? { duplicateOf } : {}),
          reason,
          runId: context.runId,
          taskId: task.id,
          ...(phaseId ? { phaseId } : {}),
          at: now,
        },
        updatedAt: now,
      };
    });
    if (!stored) return refuse("this run no longer works on the ticket.");
    return {
      text:
        change === "done"
          ? "Recorded. The ticket ends as done if this run finishes without changes."
          : "Recorded. The operator decides about it.",
    };
  }

  /**
   * Why the calling run may not confirm `done`, or `null` when a review or testing gate phase is
   * current. The calling run itself, never its root: a sub-run cannot confirm for its parent.
   * The run id proves the run, not the phase that called (see the class comment).
   */
  private async notAGate(runId: string): Promise<string | null> {
    const only = "only a review or testing gate phase can confirm done.";
    const run = this.workflowRun(runId);
    if (!run || run.parentRunId || run.pendingChild || run.pendingBranches) return only;
    if (run.status !== "running" || !run.currentStage) return only;
    const workflow = await this.workflows.get(run.workflowId).catch(() => null);
    const phase = workflow?.phases.find((p) => p.id === run.currentStage);
    return phaseRole(phase) === "work" ? only : null;
  }

  /** The task and project of a run, or the reason there is none. */
  private async runContext(runId: string): Promise<RunContext | string> {
    const run = this.workflowRun(runId);
    let recordId = runId;
    let taskId: string | undefined;
    if (run) {
      let root: WorkflowRun | null = run;
      for (let i = 0; root?.parentRunId && i < MAX_PARENTS; i += 1) {
        root = this.workflowRun(root.parentRunId);
      }
      if (!root || root.parentRunId) return "the run this sub-run belongs to was not found.";
      taskId = root.taskId;
    } else {
      const agentRun = (await this.agentRuns.listAll()).find((r) =>
        matchesAgentRunId(r.runId, runId),
      );
      if (!agentRun) return "this run is not known.";
      recordId = agentRun.runId;
      taskId = agentRun.taskId;
    }
    if (!taskId) return "this run has no task.";
    const task = await this.tasks.get(taskId).catch(() => null);
    if (!task) return "the task of this run was not found.";
    // A loop's child carries the loop's task; repeated iterations would file again and again.
    if (task.target?.kind === "loop") return "a loop's run cannot use the ticket tools.";
    if (!task.projectId) return "the task of this run has no project.";
    return { runId: recordId, task, projectId: task.projectId };
  }

  private workflowRun(runId: string): WorkflowRun | null {
    try {
      return this.workflowRuns.get(runId);
    } catch {
      return null;
    }
  }
}
