import { createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type ArgumentsHost,
  BadRequestException,
  Body,
  Catch,
  ConflictException,
  Controller,
  Delete,
  type ExceptionFilter,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Param,
  PayloadTooLargeException,
  Post,
  Res,
  StreamableFile,
  UploadedFiles,
  UseFilters,
  UseInterceptors,
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import type { Response } from "express";
import { MulterError } from "multer";
import { tasksContract } from "@zibby/contracts";
import { requireOperatorTokenIf } from "../approvals/operator-token.guard";
import { OperatorTokenService } from "../approvals/operator-token.service";
import { ClaudeUnavailableError } from "../runner/claude-preflight.service";
import { makeErrorMapper } from "../shared/http/error-mapping";
import {
  ATTACHMENT_SET_REF_PROVIDER,
  type AttachmentSetRefProvider,
} from "./attachment-set-ref-provider";
import { AttachmentSetNotFoundError, AttachmentStorageService } from "./attachment-storage.service";
import {
  InvalidScheduledTaskIdError,
  ScheduledTaskNotFoundError,
  ScheduledTasksStorageService,
} from "./scheduled-tasks.storage.service";
import { TaskClassifierService } from "./task-classifier.service";
import { TaskParentsService } from "./task-parents.service";
import {
  DepartmentEmptyRosterError,
  EmptyCatalogError,
  TaskSchedulerService,
  operatorTaskSource,
} from "./task-scheduler.service";

const errors = makeErrorMapper("Scheduled task", {
  missing: [ScheduledTaskNotFoundError, InvalidScheduledTaskIdError],
});

/**
 * The ts-rest handler owns every task route EXCEPT the multipart upload: ts-rest can't
 * own a multipart parse, so `uploadTaskAttachments` is served by the raw `@Post` below.
 * Handing the handler this subset router keeps ts-rest from registering (and demanding an
 * impl for) that route — the contract still declares it, so OpenAPI is unaffected.
 */
const scheduledTaskRoutes = {
  classifyTask: tasksContract.classifyTask,
  createTask: tasksContract.createTask,
  listScheduledTasks: tasksContract.listScheduledTasks,
  cancelScheduledTask: tasksContract.cancelScheduledTask,
  // ZB-04a §5 — the parent/subtask read model.
  getTaskParents: tasksContract.getTaskParents,
  getTask: tasksContract.getTask,
};
// `uploadTaskAttachments` + `deleteTaskAttachment` are intentionally absent (raw routes).

/** Hard multipart limits — enforced by multer (per-file/count) and a manual set-total check. */
const MAX_FILES = 20;
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_SET_BYTES = 50 * 1024 * 1024; // 50 MB

/**
 * Fold every multer limit overflow into a single 413 so the upload boundary matches the
 * contract (which declares only 413 for an over-limit set). NestJS's platform-express
 * layer already maps `LIMIT_FILE_SIZE` → 413 (`PayloadTooLargeException`) itself, but maps
 * `LIMIT_FILE_COUNT` (and other multer errors) → 400 (`BadRequestException`) — off-contract.
 * This route has no other source of a 400, so catching `BadRequestException` here (plus a
 * raw `MulterError`, for robustness across versions) and re-emitting 413 is safe and uniform.
 */
@Catch(MulterError, BadRequestException)
class MulterLimitFilter implements ExceptionFilter {
  catch(error: MulterError | BadRequestException, host: ArgumentsHost): void {
    const mapped = new PayloadTooLargeException(error.message);
    const res = host
      .switchToHttp()
      .getResponse<{ status: (code: number) => { json: (body: unknown) => void } }>();
    res.status(mapped.getStatus()).json(mapped.getResponse());
  }
}

/** Attachment media types the browser may render inline: inert raster images only (no SVG). */
const INLINE_ATTACHMENT_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/**
 * Implements `tasksContract`. `classifyTask` is the side-effect-free verdict;
 * `createTask` is the action behind the New Task dialog — it classifies and
 * dispatches immediately, or (for a future `scheduledAt`) parks the task for the
 * {@link TaskSchedulerService} to fire later. An empty catalog surfaces as a 422.
 */
@Controller()
export class TasksController {
  constructor(
    private readonly classifier: TaskClassifierService,
    private readonly scheduler: TaskSchedulerService,
    private readonly storage: ScheduledTasksStorageService,
    private readonly attachments: AttachmentStorageService,
    private readonly parents: TaskParentsService,
    private readonly tokens: OperatorTokenService,
    /**
     * Everything that can reference an attachment set (sent chat messages, queued turns,
     * automations, roadmap items). A referenced set is immutable: appending to / removing
     * from it would silently rewrite history. Optional so a slim test module can omit it.
     */
    @Optional()
    @Inject(ATTACHMENT_SET_REF_PROVIDER)
    private readonly attachmentRefProviders: AttachmentSetRefProvider[] = [],
  ) {}

  /** 409 when any provider already references `setId` (the set is no longer pending). */
  private async assertSetPending(setId: string): Promise<void> {
    for (const provider of this.attachmentRefProviders) {
      const ids = await provider.referencedSetIds().catch((): string[] => []);
      if (ids.includes(path.basename(setId))) {
        throw new ConflictException("Attachment set is already referenced and cannot change");
      }
    }
  }

  /**
   * Multipart upload for a task's attachment set. ts-rest's single handler can't own
   * the multipart parse, so this is a plain `@Post` alongside it (same `/api/tasks`
   * surface — the app adds no global prefix). Limits are hard: max 10 MB/file and 20
   * files (multer), max 50 MB/set (manual). Any overflow → 413 (see {@link MulterLimitFilter}).
   * An optional `attachmentSetId` text field appends to that pending set (limits count the
   * whole set); a set a sent message already references → 409.
   */
  @Post("/api/tasks/attachments")
  @UseFilters(MulterLimitFilter)
  @UseInterceptors(
    FilesInterceptor("files", MAX_FILES, {
      limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES },
    }),
  )
  async uploadAttachments(
    @UploadedFiles() files: Express.Multer.File[],
    @Body() body: { attachmentSetId?: string } | undefined,
  ) {
    const uploaded = files ?? [];
    const setId = body?.attachmentSetId?.trim() || undefined;
    let existing: { count: number; bytes: number } = { count: 0, bytes: 0 };
    if (setId) {
      if (!(await this.attachments.exists(setId))) {
        throw new NotFoundException("Attachment set not found");
      }
      await this.assertSetPending(setId);
      const current = await this.attachments.list(setId);
      existing = { count: current.length, bytes: current.reduce((n, a) => n + a.size, 0) };
    }
    const total = existing.bytes + uploaded.reduce((n, f) => n + f.size, 0);
    if (total > MAX_SET_BYTES) {
      throw new PayloadTooLargeException("Attachment set exceeds 50 MB");
    }
    if (existing.count + uploaded.length > MAX_FILES) {
      throw new PayloadTooLargeException(`Attachment set exceeds ${MAX_FILES} files`);
    }
    return this.attachments.save(uploaded, setId);
  }

  /**
   * Removes ONE file from a still-pending set (the composer's per-file remove) so it is
   * really not sent — the chat turn resolves the whole set server-side. 404 for an unknown
   * set/file, 409 once the set is referenced by a sent message (immutable history).
   */
  @Delete("/api/tasks/attachments/:setId/:name")
  async removeAttachment(@Param("setId") setId: string, @Param("name") name: string) {
    if (!(await this.attachments.exists(setId))) {
      throw new NotFoundException("Attachment set not found");
    }
    await this.assertSetPending(setId);
    try {
      const files = await this.attachments.removeFile(setId, name);
      return { attachmentSetId: path.basename(setId), files };
    } catch (error) {
      if (error instanceof AttachmentSetNotFoundError) throw new NotFoundException(error.message);
      throw error;
    }
  }

  /**
   * Streams one attachment's bytes back so the "Vstup" section's open link opens it in a
   * browser tab (Phase 65). Binary streaming doesn't fit the ts-rest JSON contract (same
   * reason the multipart upload above is a plain route, not the ts-rest handler below), so
   * this is a second raw `@Get` alongside it, behind the global instance guard. `dir(setId)`
   * refuses a set id that is not one path segment; `path.basename(name)` contains the file
   * name to the set's own directory.
   *
   * The bytes and their media type are the uploader's, so they never run on the API origin:
   * `CSP: sandbox` + `nosniff` always, and only {@link INLINE_ATTACHMENT_TYPES} (inert raster
   * images) open inline — everything else (HTML, SVG, PDF, …) is a download.
   */
  @Get("/api/tasks/attachments/:setId/:name")
  async openAttachment(
    @Param("setId") setId: string,
    @Param("name") name: string,
    @Res({ passthrough: true }) res: Pick<Response, "setHeader">,
  ): Promise<StreamableFile> {
    if (!(await this.attachments.exists(setId))) {
      throw new NotFoundException("Attachment not found");
    }
    const safeName = path.basename(name);
    const filePath = path.join(this.attachments.dir(setId), safeName);
    const stat = await fs.stat(filePath).catch(() => null);
    if (!stat || !stat.isFile()) throw new NotFoundException("Attachment not found");
    const meta = await this.attachments.list(setId);
    const mediaType =
      meta.find((a) => a.name === safeName)?.mediaType ?? "application/octet-stream";
    const inline = INLINE_ATTACHMENT_TYPES.has(mediaType.toLowerCase());
    // A raw non-ASCII / quote char in the header throws ERR_INVALID_CHAR: ASCII fallback + RFC 5987 name.
    const ascii = safeName.replace(/[^\x20-\x7e]|["\\]/g, "_");
    res.setHeader("Content-Security-Policy", "sandbox");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return new StreamableFile(createReadStream(filePath), {
      type: mediaType,
      disposition: `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    });
  }

  @TsRestHandler(scheduledTaskRoutes)
  handler() {
    return tsRestHandler(scheduledTaskRoutes, {
      classifyTask: async ({ body }) => {
        const routing = await this.classifier.classify(body);
        if (!routing) {
          return {
            status: 422,
            body: { message: "No agents or workflows available to route to" },
          };
        }
        return { status: 200, body: routing };
      },

      createTask: async ({ body, headers }) => {
        // Picking the AI engine / model is operator-only, as on agents and workflows.
        requireOperatorTokenIf(
          body.engine !== undefined || body.engineModel !== undefined,
          this.tokens,
          headers,
          "Choosing a task's AI engine or model",
        );
        try {
          // The interactive path: classify + spawn run in the BACKGROUND so the dialog
          // gets an immediate `pending` task to redirect to (the run starts off the
          // response path). A dispatch failure there — empty catalog, claude
          // unavailable, anything thrown — flips the pending task to `failed` with the
          // reason (visible in the feed), so it never silently no-ops. The sync 422/503
          // mapping is kept for the non-background server callers that still throw.
          return {
            status: 201,
            // The wire only admits `operator` / `department` (Law 4); absent = the operator's.
            body: await this.scheduler.createTask(
              { ...body, source: body.source ?? operatorTaskSource(body.target) },
              undefined,
              undefined,
              undefined,
              true,
            ),
          };
        } catch (error) {
          if (error instanceof EmptyCatalogError || error instanceof DepartmentEmptyRosterError) {
            return { status: 422, body: { message: error.message } };
          }
          if (error instanceof ClaudeUnavailableError) {
            return { status: 503, body: { message: error.message } };
          }
          throw error;
        }
      },

      listScheduledTasks: async () => ({ status: 200, body: await this.storage.list() }),

      cancelScheduledTask: ({ params: { id } }) =>
        errors.or404(id, () => this.scheduler.cancel(id)),

      getTaskParents: async ({ query }) => ({
        status: 200,
        body: await this.parents.listParents(query),
      }),

      getTask: ({ params: { id } }) => errors.or404(id, () => this.parents.getTask(id)),
    });
  }
}
