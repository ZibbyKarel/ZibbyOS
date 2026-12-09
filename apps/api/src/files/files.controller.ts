import { constants, createReadStream } from "node:fs";
import type { IncomingMessage } from "node:http";
import { open } from "node:fs/promises";
import path from "node:path";
import {
  BadRequestException,
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  ForbiddenException,
  Get,
  Injectable,
  NotFoundException,
  Param,
  Put,
  Res,
  StreamableFile,
  UnsupportedMediaTypeException,
  UseGuards,
} from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { ChatFileIdSchema, ChatFileWriteBodySchema, filesContract } from "@zibby/contracts";
import type { Response } from "express";
import { ChatFilesService, PANEL_CONTENT_TYPES } from "./chat-files.service";

/** Only markdown / plain-text files can be written back (never html, svg or binaries). */
const WRITABLE = new Set(
  ".md .markdown txt json yaml yml ts tsx js mjs css csv log py sh toml xml"
    .split(" ")
    .map((e) => (e.startsWith(".") ? e : `.${e}`)),
);

/**
 * Streams the bytes of a file the chat registered via `ChatFilesService` (todo-44). Raw `@Get`
 * like the task attachments route: binary streaming doesn't fit the ts-rest JSON contract. Only
 * registered ids are served, each re-checked at read time; `CSP: sandbox` keeps an HTML file
 * from running scripts even when opened directly, and `nosniff` pins the declared type.
 */
@Controller()
export class FilesController {
  constructor(private readonly files: ChatFilesService) {}

  @Get("/api/files/:fileId")
  async openFile(
    @Param("fileId") fileId: string,
    @Res({ passthrough: true }) res: Pick<Response, "setHeader">,
  ): Promise<StreamableFile> {
    if (!ChatFileIdSchema.safeParse(fileId).success) throw new NotFoundException("File not found");
    const filePath = await this.files.resolve(fileId);
    if (!filePath) throw new NotFoundException("File not found");
    // O_NOFOLLOW closes the check-then-read race: a path swapped for a symlink since `resolve`
    // fails (ELOOP), and a vanished file fails (ENOENT). Either is a plain 404, no path leaked.
    const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW).catch(
      () => null,
    );
    if (!handle) throw new NotFoundException("File not found");
    try {
      const name = path.basename(filePath);
      // A raw non-ASCII / quote char in the header throws ERR_INVALID_CHAR: ASCII fallback + RFC 5987 name.
      const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
      const disposition = `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
      res.setHeader("Content-Security-Policy", "sandbox");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "no-store");
      return new StreamableFile(createReadStream(filePath, { fd: handle }), {
        type: PANEL_CONTENT_TYPES[path.extname(name).toLowerCase()] ?? "application/octet-stream",
        disposition,
      });
    } catch (err) {
      // The stream never took ownership of the fd, so close it here.
      await handle.close().catch(() => undefined);
      throw err;
    }
  }

  /**
   * The operator edits a text / markdown file from the chat's file panel. Same registry and
   * path checks as the read route (`resolve`), restricted to {@link WRITABLE} extensions and 1 MiB;
   * the file must already exist (no create) and a symlink is never followed.
   */
  @Put("/api/files/:fileId")
  async writeFile(@Param("fileId") fileId: string, @Body() body: unknown): Promise<{ ok: true }> {
    if (!ChatFileIdSchema.safeParse(fileId).success) throw new NotFoundException("File not found");
    const parsed = ChatFileWriteBodySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Invalid body");
    const filePath = await this.files.resolve(fileId);
    if (!filePath) throw new NotFoundException("File not found");
    if (!WRITABLE.has(path.extname(filePath).toLowerCase())) {
      throw new UnsupportedMediaTypeException("Only text and markdown files can be edited");
    }
    // No O_CREAT / O_TRUNC: open the existing file first, truncate only once it is ours to write.
    const handle = await open(filePath, constants.O_WRONLY | constants.O_NOFOLLOW).catch(
      () => null,
    );
    if (!handle) throw new NotFoundException("File not found");
    try {
      await handle.truncate(0);
      await handle.writeFile(parsed.data.text, "utf8");
    } finally {
      await handle.close().catch(() => undefined);
    }
    return { ok: true };
  }
}

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * The folder browser and the panel's file registration read the operator's home directory, so
 * they answer only callers on this machine (the desktop app and the local dev web) — same
 * request-level loopback check as `ChatMcpAuthGuard`. It does not keep the phone out: `tailscale
 * serve` proxies it from loopback. The instance token (todo-39) is what gates remote callers.
 */
@Injectable()
export class LoopbackOnlyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<IncomingMessage>();
    if (LOOPBACK_ADDRESSES.has(req.socket.remoteAddress ?? "")) return true;
    throw new ForbiddenException("Only available on this machine.");
  }
}

/** `filesContract` (todo-28): list a folder, rename / copy / move entries, register a file the operator clicked. */
@Controller()
@UseGuards(LoopbackOnlyGuard)
export class FoldersController {
  constructor(private readonly files: ChatFilesService) {}

  @TsRestHandler(filesContract)
  handler() {
    return tsRestHandler(filesContract, {
      listFolder: async ({ query }) => {
        const res = await this.files.listFolder(query.path);
        return res.ok
          ? { status: 200 as const, body: res.listing }
          : { status: res.status, body: { message: `Cannot list this folder: ${res.reason}` } };
      },
      renameEntry: async ({ body }) => {
        const res = await this.files.renameEntry(body.path, body.name);
        return res.ok
          ? { status: 200 as const, body: res.entry }
          : { status: res.status, body: { message: `Cannot rename: ${res.reason}` } };
      },
      pasteEntries: async ({ body }) => {
        const res = await this.files.paste(body);
        return res.ok
          ? { status: 200 as const, body: res.result }
          : {
              status: res.status,
              body: { message: `Cannot ${body.mode === "copy" ? "copy" : "move"}: ${res.reason}` },
            };
      },
      registerFile: async ({ body }) => {
        const res = await this.files.register(body.path);
        return res.ok
          ? { status: 200 as const, body: { fileId: res.fileId, path: res.path } }
          : { status: 403 as const, body: { message: `Cannot show this file: ${res.reason}` } };
      },
    });
  }
}
