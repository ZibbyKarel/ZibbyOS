import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { ClaudeUnavailableError } from "../runner/claude-preflight.service";
import { TaskRunsController } from "./task-runs.controller";
import { DepartmentEmptyRosterError, EmptyCatalogError } from "./task-scheduler.service";

type Handover = (req: unknown) => Promise<{ status: number }>;

function handoverWith(error: Error): Handover {
  const runs = { handover: vi.fn(async () => Promise.reject(error)) };
  const impl = new TaskRunsController(runs as never).handler() as unknown as {
    handoverTaskRun: Handover;
  };
  return impl.handoverTaskRun;
}

const req = {
  params: { runId: "r1" },
  body: { target: { kind: "workflow", id: "delivery", name: "Delivery" } },
};

describe("TaskRunsController handoverTaskRun", () => {
  it("maps an empty catalog / empty department roster to 422", async () => {
    expect((await handoverWith(new EmptyCatalogError())(req)).status).toBe(422);
    expect((await handoverWith(new DepartmentEmptyRosterError("eng"))(req)).status).toBe(422);
  });

  it("maps an unavailable claude CLI to 503", async () => {
    expect((await handoverWith(new ClaudeUnavailableError("no cli"))(req)).status).toBe(503);
  });
});

describe("TaskRunsController openRunFile", () => {
  const ctl = (filePath: () => Promise<string>) =>
    new TaskRunsController({ filePath: vi.fn(filePath) } as never);

  it("404s an unpreviewable extension without touching the service", async () => {
    const filePath = vi.fn();
    const c = new TaskRunsController({ filePath } as never);
    await expect(c.openRunFile("r1", "run.json")).rejects.toThrow(NotFoundException);
    await expect(c.openRunFile("r1", "x.html")).rejects.toThrow(NotFoundException);
    await expect(c.openRunFile("r1", undefined)).rejects.toThrow(NotFoundException);
    expect(filePath).not.toHaveBeenCalled();
  });

  it("404s when the service rejects the path", async () => {
    const c = ctl(() => Promise.reject(new Error("nf")));
    await expect(c.openRunFile("r1", "../x.pdf")).rejects.toThrow(NotFoundException);
  });

  it("streams a previewable file", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-file-"));
    const file = path.join(dir, "a.pdf");
    await fs.writeFile(file, "pdf");
    const out = await ctl(async () => file).openRunFile("r1", "book/a.pdf");
    expect(out.getHeaders().type).toBe("application/pdf");
    out.getStream().destroy();
    await fs.rm(dir, { recursive: true, force: true });
  });
});
