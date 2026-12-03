import { constants, createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Put,
  Res,
  StreamableFile,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import { ChatFileIdSchema, ChatFileWriteBodySchema } from "@zibby/contracts";
import type { Response } from "express";
import { ChatFilesService } from "./chat-files.service";

const TEXT = "text/plain; charset=utf-8";
const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ...Object.fromEntries(
    "txt json yaml yml ts tsx js mjs css csv log py sh toml xml"
      .split(" ")
      .map((ext) => [`.${ext}`, TEXT]),
  ),
};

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
        type: CONTENT_TYPES[path.extname(name).toLowerCase()] ?? "application/octet-stream",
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
