import { constants, createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { Controller, Get, NotFoundException, Param, Query, StreamableFile } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { taskRunsContract } from "@zibby/contracts";
import { LoopRunNotParkedError } from "../loops/loops.errors";
import { RunNotRetriesParkedError } from "../workflows/workflow-runner.service";
import { ClaudeUnavailableError } from "../runner/claude-preflight.service";
import { DepartmentEmptyRosterError, EmptyCatalogError } from "./task-scheduler.service";
import {
  TaskRunNotFoundError,
  TaskRunNotHandoverableError,
  TaskRunNotMessageableError,
  TaskRunNotPausableError,
  TaskRunNotResumableError,
  TaskRunNotStoppableError,
  TaskRunsService,
} from "./task-runs.service";

/**
 * Implements `taskRunsContract` against {@link TaskRunsService}. An unknown run maps
 * to a 404; a stop/resume the run's kind doesn't support (or a non-parked resume) to
 * a 409. The service resolves the owning runner from a bare `runId`.
 */
/** A comma-separated query value as a list; empty/absent → undefined ("no filter"). */
function splitList(value: string | undefined): string[] | undefined {
  const list = value?.split(",").filter(Boolean);
  return list?.length ? list : undefined;
}

/**
 * Previewable run files only: images, PDF and 3D models. No html / svg (they could run script
 * from the API origin), so no `CSP: sandbox` is needed — which Chrome's PDF viewer would not survive.
 */
const PREVIEW_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".stl": "model/stl",
  ".3mf": "model/3mf",
};

@Controller()
export class TaskRunsController {
  constructor(private readonly runs: TaskRunsService) {}

  /**
   * Streams one previewable file from a workflow run's own folder (`?path=book/interior.pdf`) for
   * the inline previews in the run detail and approval sheet. Raw `@Get` like the chat file and
   * attachment routes — binary streaming doesn't fit the ts-rest JSON contract. The service
   * resolves the path strictly inside the run folder; O_NOFOLLOW closes the swap-for-symlink race.
   */
  @Get("/api/tasks/runs/:runId/file")
  async openRunFile(
    @Param("runId") runId: string,
    @Query("path") rel: unknown,
  ): Promise<StreamableFile> {
    const type = typeof rel === "string" ? PREVIEW_TYPES[path.extname(rel).toLowerCase()] : null;
    if (typeof rel !== "string" || !type) throw new NotFoundException("File not found");
    const file = await this.runs.filePath(runId, rel).catch(() => null);
    const handle = file
      ? await open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null)
      : null;
    if (!handle || !file) throw new NotFoundException("File not found");
    return new StreamableFile(createReadStream(file, { fd: handle }), {
      type,
      disposition: "inline",
    });
  }

  @TsRestHandler(taskRunsContract)
  handler() {
    return tsRestHandler(taskRunsContract, {
      listTaskRuns: async () => ({ status: 200, body: await this.runs.listTaskRuns() }),

      listArchivedTaskRuns: async ({
        query: {
          search,
          departments,
          statuses,
          project,
          company,
          kind,
          automations,
          sort,
          dir,
          before,
          limit,
        },
      }) => ({
        status: 200,
        body: await this.runs.listArchivedTaskRuns({
          search,
          departments: splitList(departments),
          statuses: splitList(statuses),
          project,
          company,
          kind,
          excludeAutomations: automations === "exclude",
          sort,
          dir,
          before,
          limit,
        }),
      }),

      getArchivedTaskRunCounts: async ({ query: { search, statuses } }) => ({
        status: 200,
        body: await this.runs.getArchiveCounts({ search, statuses: splitList(statuses) }),
      }),

      getTaskRun: async ({ params: { runId } }) => {
        try {
          return { status: 200, body: await this.runs.getTaskRun(runId) };
        } catch (error) {
          if (error instanceof TaskRunNotFoundError) {
            return { status: 404, body: { message: error.message } };
          }
          throw error;
        }
      },

      getTaskRunLogs: async ({ params: { runId }, query: { offset } }) => {
        try {
          return { status: 200, body: await this.runs.getLogs(runId, offset ?? 0) };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          throw error;
        }
      },

      getTaskRunStageLogs: async ({
        params: { runId, phaseId },
        query: { offset, stageRunId },
      }) => {
        try {
          return {
            status: 200,
            body: await this.runs.getStageLog(runId, phaseId, offset ?? 0, stageRunId),
          };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          throw error;
        }
      },

      getTaskRunArtifact: async ({ params: { runId, name } }) => {
        const artifact = await this.runs.getArtifact(runId, name);
        if (!artifact) {
          return {
            status: 404,
            body: { message: `Artifact "${name}" not found for run "${runId}"` },
          };
        }
        return { status: 200, body: artifact };
      },

      getTaskRunChanges: async ({ params: { runId } }) => {
        const changes = await this.runs.getChanges(runId);
        if (!changes) return { status: 404, body: { message: `No changes for run "${runId}"` } };
        return { status: 200, body: changes };
      },

      openTaskRunFolder: async ({ params: { runId }, body }) => {
        try {
          return { status: 200, body: await this.runs.openFolder(runId, body.artifact) };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          throw error;
        }
      },

      stopTaskRun: async ({ params: { runId } }) => {
        try {
          return { status: 200, body: await this.runs.stop(runId) };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          if (error instanceof TaskRunNotStoppableError) {
            return { status: 409, body: { message: error.message } };
          }
          throw error;
        }
      },

      resumeTaskRun: async ({ params: { runId }, body }) => {
        try {
          return { status: 200, body: await this.runs.resume(runId, body) };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          if (
            error instanceof TaskRunNotResumableError ||
            error instanceof RunNotRetriesParkedError ||
            error instanceof LoopRunNotParkedError
          ) {
            return { status: 409, body: { message: error.message } };
          }
          throw error;
        }
      },

      skipParkedPhaseTaskRun: async ({ params: { runId } }) => {
        try {
          return { status: 200, body: await this.runs.skipParked(runId) };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          if (
            error instanceof TaskRunNotResumableError ||
            error instanceof RunNotRetriesParkedError
          ) {
            return { status: 409, body: { message: error.message } };
          }
          throw error;
        }
      },

      pauseTaskRun: async ({ params: { runId } }) => {
        try {
          return { status: 200, body: await this.runs.pause(runId) };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          if (error instanceof TaskRunNotPausableError) {
            return { status: 409, body: { message: error.message } };
          }
          throw error;
        }
      },

      handoverTaskRun: async ({ params: { runId }, body }) => {
        try {
          return { status: 200, body: await this.runs.handover(runId, body) };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          if (error instanceof TaskRunNotHandoverableError) {
            return { status: 409, body: { message: error.message } };
          }
          // Same mapping as `createTask` (tasks.controller): the new task can't route/spawn.
          if (error instanceof EmptyCatalogError || error instanceof DepartmentEmptyRosterError) {
            return { status: 422, body: { message: error.message } };
          }
          if (error instanceof ClaudeUnavailableError) {
            return { status: 503, body: { message: error.message } };
          }
          throw error;
        }
      },

      sendTaskRunMessage: async ({ params: { runId }, body }) => {
        try {
          return { status: 200, body: await this.runs.sendMessage(runId, body) };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          if (error instanceof TaskRunNotMessageableError) {
            return { status: 409, body: { message: error.message } };
          }
          throw error;
        }
      },
      listTaskRunFiles: async ({ params: { runId } }) => {
        try {
          return { status: 200, body: await this.runs.listFiles(runId) };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          throw error;
        }
      },

      deleteTaskRun: async ({ params: { runId } }) => {
        try {
          await this.runs.delete(runId);
          return { status: 200, body: { runId } };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          throw error;
        }
      },

      assignTaskRunProject: async ({ params: { runId }, body: { projectId } }) => {
        try {
          return { status: 200, body: await this.runs.assignProject(runId, projectId) };
        } catch (error) {
          if (isMissing(error)) return { status: 404, body: { message: notFound(runId) } };
          throw error;
        }
      },
    });
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof TaskRunNotFoundError;
}

function notFound(runId: string): string {
  return `Task run "${runId}" not found`;
}
