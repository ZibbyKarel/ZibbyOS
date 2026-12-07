import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  BadRequestException,
  type ExecutionContext,
  ForbiddenException,
  NotFoundException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChatFilesService } from "./chat-files.service";
import { FilesController, LoopbackOnlyGuard } from "./files.controller";

describe("FilesController", () => {
  let dir: string;
  const files: Record<string, string> = {};
  const service = { resolve: vi.fn(async (id: string) => files[id] ?? null) };
  const controller = new FilesController(service as unknown as ChatFilesService);
  const res = () => ({ setHeader: vi.fn() });

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "files-ctl-"));
    files["aaaaaaaaaaaaaaaa"] = path.join(dir, "page.html");
    files["bbbbbbbbbbbbbbbb"] = path.join(dir, "shot.png");
    await writeFile(files["aaaaaaaaaaaaaaaa"], "<script>alert(1)</script>");
    await writeFile(files["bbbbbbbbbbbbbbbb"], "png");
  });
  afterAll(async () => rm(dir, { recursive: true, force: true }));

  it("serves html as text/html with a sandbox CSP", async () => {
    const r = res();
    const out = await controller.openFile("aaaaaaaaaaaaaaaa", r);
    expect(out.getHeaders()).toMatchObject({
      type: "text/html; charset=utf-8",
      disposition: `inline; filename="page.html"; filename*=UTF-8''page.html`,
    });
    expect(r.setHeader).toHaveBeenCalledWith("Content-Security-Policy", "sandbox");
    expect(r.setHeader).toHaveBeenCalledWith("X-Content-Type-Options", "nosniff");
    expect(r.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  });

  it("serves a Czech filename with an ASCII fallback and a filename* header", async () => {
    const name = "poznámka-č.md";
    files["ffffffffffffffff"] = path.join(dir, name);
    await writeFile(files["ffffffffffffffff"], "# ahoj");
    const out = await controller.openFile("ffffffffffffffff", res());
    const { disposition } = out.getHeaders();
    expect(disposition).toContain(`filename*=UTF-8''${encodeURIComponent(name)}`);
    expect(disposition).toContain('filename="pozn_mka-_.md"');

    expect(disposition).toMatch(/^[\x20-\x7e]*$/);
  });

  it("serves png as image/png", async () => {
    const out = await controller.openFile("bbbbbbbbbbbbbbbb", res());
    expect(out.getHeaders().type).toBe("image/png");
  });

  it("404s an unknown id", async () => {
    await expect(controller.openFile("cccccccccccccccc", res())).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("404s, without leaking the path, a file that vanished after the check", async () => {
    files["dddddddddddddddd"] = path.join(dir, "gone.md");
    const err = await controller.openFile("dddddddddddddddd", res()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    expect(JSON.stringify((err as NotFoundException).getResponse())).not.toContain(dir);
  });

  it("refuses to follow a symlink swapped in after the check (O_NOFOLLOW)", async () => {
    const link = path.join(dir, "swapped.md");
    await symlink(files["bbbbbbbbbbbbbbbb"] ?? "", link);
    files["eeeeeeeeeeeeeeee"] = link;
    await expect(controller.openFile("eeeeeeeeeeeeeeee", res())).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("404s a malformed id without consulting the registry", async () => {
    service.resolve.mockClear();
    await expect(controller.openFile("../x", res())).rejects.toBeInstanceOf(NotFoundException);
    expect(service.resolve).not.toHaveBeenCalled();
  });

  describe("writeFile", () => {
    const put = (id: string, text: unknown) => controller.writeFile(id, { text });

    it("overwrites a registered markdown file", async () => {
      files["1111111111111111"] = path.join(dir, "edit.md");
      await writeFile(files["1111111111111111"], "old old old");
      await expect(put("1111111111111111", "# new")).resolves.toEqual({ ok: true });
      expect(await readFile(files["1111111111111111"], "utf8")).toBe("# new");
    });

    it("404s an unknown id and a traversal-looking id without touching the registry", async () => {
      await expect(put("2222222222222222", "x")).rejects.toBeInstanceOf(NotFoundException);
      service.resolve.mockClear();
      await expect(put("../x", "x")).rejects.toBeInstanceOf(NotFoundException);
      expect(service.resolve).not.toHaveBeenCalled();
    });

    it("404s a path the registry refuses (disallowed root resolves to null)", async () => {
      files["3333333333333333"] = "";
      service.resolve.mockResolvedValueOnce(null);
      await expect(put("3333333333333333", "x")).rejects.toBeInstanceOf(NotFoundException);
    });

    it("refuses html, svg and images", async () => {
      await expect(put("aaaaaaaaaaaaaaaa", "x")).rejects.toBeInstanceOf(
        UnsupportedMediaTypeException,
      );
      await expect(put("bbbbbbbbbbbbbbbb", "x")).rejects.toBeInstanceOf(
        UnsupportedMediaTypeException,
      );
      expect(await readFile(files["bbbbbbbbbbbbbbbb"] ?? "", "utf8")).toBe("png");
    });

    it("rejects a bad or oversized body", async () => {
      await expect(put("1111111111111111", 5)).rejects.toBeInstanceOf(BadRequestException);
      await expect(put("1111111111111111", "x".repeat(1_048_577))).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it("never follows a symlink and never creates a missing file", async () => {
      // swapped.md is a symlink to shot.png (see the read test): the write must not reach the png.
      await expect(put("eeeeeeeeeeeeeeee", "x")).rejects.toBeInstanceOf(NotFoundException);
      expect(await readFile(files["bbbbbbbbbbbbbbbb"] ?? "", "utf8")).toBe("png");
      await expect(put("dddddddddddddddd", "x")).rejects.toBeInstanceOf(NotFoundException);
      await expect(stat(files["dddddddddddddddd"] ?? "")).rejects.toThrow();
    });
  });
});

describe("LoopbackOnlyGuard", () => {
  const ctx = (remoteAddress: string | undefined) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ socket: { remoteAddress } }) }),
    }) as unknown as ExecutionContext;

  it("lets loopback callers through and refuses everyone else", () => {
    const guard = new LoopbackOnlyGuard();
    for (const a of ["127.0.0.1", "::1", "::ffff:127.0.0.1"])
      expect(guard.canActivate(ctx(a))).toBe(true);
    for (const a of ["100.64.0.7", "192.168.1.10", undefined]) {
      expect(() => guard.canActivate(ctx(a))).toThrow(ForbiddenException);
    }
  });
});
