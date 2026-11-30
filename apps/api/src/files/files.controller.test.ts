import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NotFoundException } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChatFilesService } from "./chat-files.service";
import { FilesController } from "./files.controller";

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
});
