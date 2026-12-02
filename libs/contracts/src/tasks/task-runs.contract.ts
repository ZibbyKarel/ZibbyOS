import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { RunLogChunkSchema } from "../agents/agent-run.schema";
import { EmptyBodySchema, ErrorSchema } from "../common.schema";
import {
  ArchiveCountsQuerySchema,
  ArchiveCountsSchema,
  ArchivePageQuerySchema,
  ArchivePageSchema,
  AssignTaskRunProjectSchema,
  HandoverTaskRunSchema,
  OpenTaskRunFolderSchema,
  ResumeTaskRunSchema,
  RunFilesSchema,
  SendRunMessageSchema,
  TaskRunArtifactSchema,
  TaskRunChangesSchema,
  TaskRunSchema,
} from "./task-run.schema";

const c = initContract();

const RunIdParam = z.object({ runId: z.string() });

/**
 * The unified task-run surface (replaces the per-kind `agentRuns` / `workflowRuns` /
 * `loopRuns` run routes). A task is the entity that runs; the agent/workflow/loop that
 * processes it is metadata on the row. Every lifecycle sub-resource takes a bare
 * `runId` and the backend resolves the owning runner — run ids are not reliably
 * distinguishable by shape, so the resolver is load-bearing.
 *
 * There is no start route here on purpose: the only way to start work is `POST /tasks`
 * (create a task carrying an assigned target, or let the classifier pick one). These
 * routes are lifecycle-on-an-existing-run. Logs stay byte-offset polled (the log file
 * on disk is the source of truth — same rationale the agent run logs already follow).
 */
export const taskRunsContract = c.router(
  {
    listTaskRuns: {
      method: "GET",
      path: "/tasks/runs",
      responses: {
        200: z.array(TaskRunSchema),
      },
      summary: "The unified task feed (per-kind runs + waiting tasks, merged), newest first",
    },

    // Literal `/tasks/runs/archive*` routes MUST stay above `getTaskRun`'s
    // `/tasks/runs/:runId`: @ts-rest/nest registers routes in key order and Express
    // matches first-wins, so a parameterised sibling declared earlier swallows them.
    listArchivedTaskRuns: {
      method: "GET",
      path: "/tasks/runs/archive",
      query: ArchivePageQuerySchema,
      responses: {
        200: ArchivePageSchema,
      },
      summary: "Cursor-paginated, search/department-filtered archive (newest-first)",
    },

    getArchivedTaskRunCounts: {
      method: "GET",
      path: "/tasks/runs/archive/counts",
      query: ArchiveCountsQuerySchema,
      responses: {
        200: ArchiveCountsSchema,
      },
      summary: "Per-department archive counts (search-scoped) + the unsearched total",
    },

    getTaskRun: {
      method: "GET",
      path: "/tasks/runs/:runId",
      pathParams: RunIdParam,
      responses: {
        200: TaskRunSchema,
        404: ErrorSchema,
      },
      summary: "Get a single task run by id (resolves historical on-disk runs too)",
    },

    getTaskRunLogs: {
      method: "GET",
      path: "/tasks/runs/:runId/logs",
      pathParams: RunIdParam,
      query: z.object({
        offset: z.coerce.number().int().nonnegative().optional(),
      }),
      responses: {
        200: RunLogChunkSchema,
        404: ErrorSchema,
      },
      summary: "Read an agent (or loop-child agent) run's log from a byte offset",
    },

    getTaskRunStageLogs: {
      method: "GET",
      path: "/tasks/runs/:runId/stages/:phaseId/logs",
      pathParams: z.object({ runId: z.string(), phaseId: z.string() }),
      query: z.object({
        offset: z.coerce.number().int().nonnegative().optional(),
        // One specific execution (round) of the phase; must be a recorded stage run of it.
        stageRunId: z.string().min(1).optional(),
      }),
      responses: {
        200: RunLogChunkSchema,
        404: ErrorSchema,
      },
      summary: "Read a workflow run's stage log from a byte offset",
    },

    getTaskRunArtifact: {
      method: "GET",
      path: "/tasks/runs/:runId/artifacts/:name",
      pathParams: z.object({ runId: z.string(), name: z.string() }),
      responses: {
        200: TaskRunArtifactSchema,
        404: ErrorSchema,
      },
      summary: "Read a whitelisted run artifact (PR draft, diffstat, verdict, handoffs)",
    },

    getTaskRunChanges: {
      method: "GET",
      path: "/tasks/runs/:runId/changes",
      pathParams: RunIdParam,
      responses: {
        200: TaskRunChangesSchema,
        404: ErrorSchema,
      },
      summary:
        "The unified diff of what this run changed (from its start commit), not the whole PR",
    },

    openTaskRunFolder: {
      method: "POST",
      path: "/tasks/runs/:runId/open-folder",
      pathParams: RunIdParam,
      body: OpenTaskRunFolderSchema,
      responses: {
        200: z.object({ path: z.string() }),
        404: ErrorSchema,
      },
      summary:
        "Open a workflow run's output folder (the book/ deliverable, else the run root) in Finder, or one of its artifacts in the default app",
    },

    stopTaskRun: {
      method: "POST",
      path: "/tasks/runs/:runId/stop",
      pathParams: RunIdParam,
      body: EmptyBodySchema,
      responses: {
        200: TaskRunSchema,
        404: ErrorSchema,
        // The run isn't currently running, or its kind has no stop (chain/scheduled).
        409: ErrorSchema,
      },
      summary: "Stop a running task (agent, workflow, or loop runs)",
    },

    resumeTaskRun: {
      method: "POST",
      path: "/tasks/runs/:runId/resume",
      pathParams: RunIdParam,
      body: ResumeTaskRunSchema,
      responses: {
        200: TaskRunSchema,
        404: ErrorSchema,
        // The run's kind/state has no resume: a running/done run, a workflow/loop run
        // that is neither parked nor errored/interrupted, or one with no backing task.
        409: ErrorSchema,
      },
      summary:
        "Resume a run: a parked workflow/loop run (with an operator note), or re-run an " +
        "errored/interrupted agent run (returns the NEW run — with --resume when a session " +
        "id was captured, else a fresh run of the same task), or continue an errored/interrupted " +
        "workflow/loop run in place from where it stopped (falls back to a NEW task from the " +
        "original task's inputs when nothing ran yet)",
    },

    skipParkedPhaseTaskRun: {
      method: "POST",
      path: "/tasks/runs/:runId/skip-parked",
      pathParams: RunIdParam,
      body: EmptyBodySchema,
      responses: {
        200: TaskRunSchema,
        404: ErrorSchema,
        // Not a workflow run parked on exhausted retries (or a usage-limit flap).
        409: ErrorSchema,
      },
      summary:
        "Skip the parked phase: a retries-parked workflow run continues at the phase after the " +
        "parked one, as if it had passed (like a loop's `then: continue`)",
    },

    pauseTaskRun: {
      method: "POST",
      path: "/tasks/runs/:runId/pause",
      pathParams: RunIdParam,
      body: EmptyBodySchema,
      responses: { 200: TaskRunSchema, 404: ErrorSchema, 409: ErrorSchema },
      summary: "Request a pause: the running workflow parks at the next stage boundary",
    },

    handoverTaskRun: {
      method: "POST",
      path: "/tasks/runs/:runId/handover",
      pathParams: RunIdParam,
      body: HandoverTaskRunSchema,
      responses: {
        // The NEW task's view (`pending` until its background dispatch spawns).
        200: TaskRunSchema,
        404: ErrorSchema,
        // Live / not yet dispatched, or a self-resuming run that can't be stopped.
        409: ErrorSchema,
        // The target can't take the task (empty catalog / department roster).
        422: ErrorSchema,
        // The claude CLI is unavailable.
        503: ErrorSchema,
      },
      summary:
        "Hand a run's task over to another agent/workflow/department with its goal, folder and artifacts",
    },

    sendTaskRunMessage: {
      method: "POST",
      path: "/tasks/runs/:runId/messages",
      pathParams: RunIdParam,
      body: SendRunMessageSchema,
      responses: { 200: TaskRunSchema, 404: ErrorSchema, 409: ErrorSchema },
      summary: "Queue an operator message, delivered into the next stage's context",
    },

    listTaskRunFiles: {
      method: "GET",
      path: "/tasks/runs/:runId/files",
      pathParams: RunIdParam,
      responses: { 200: RunFilesSchema, 404: ErrorSchema },
      summary: "List a workflow run's folder (read-only tree; no file contents)",
    },

    deleteTaskRun: {
      method: "DELETE",
      path: "/tasks/runs/:runId",
      pathParams: RunIdParam,
      responses: {
        200: z.object({ runId: z.string() }),
        404: ErrorSchema,
      },
      summary: "Delete a run and all its artifacts",
    },

    assignTaskRunProject: {
      method: "PATCH",
      path: "/tasks/runs/:runId/project",
      pathParams: RunIdParam,
      body: AssignTaskRunProjectSchema,
      responses: {
        200: TaskRunSchema,
        404: ErrorSchema,
      },
      summary:
        "Assign a run into a project, or clear it back to 'bez projektu' with a null projectId",
    },
  },
  {
    pathPrefix: "/api",
    strictStatusCodes: true,
  },
);

export type TaskRunsContract = typeof taskRunsContract;
