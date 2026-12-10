import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { LoopRun } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoopRunnerService } from "./loop-runner.service";

const logger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};

describe("LoopRunnerService.reconstruct — maker re-attach vs the Law 3 boot gate", () => {
  let dir: string;
  let agentStatus: string | undefined;
  let workflowRun: { status: string; parkedReason?: string } | undefined;
  let goalAutoResume: boolean;
  let drive: ReturnType<typeof vi.fn>;
  let service: LoopRunnerService;

  async function seed(over: Partial<LoopRun> & { loopRunId: string }, kind: "agent" | "workflow") {
    const root = path.join(dir, over.loopRunId);
    await fs.mkdir(root, { recursive: true });
    const run: LoopRun = {
      loopId: "fix-it",
      status: "running",
      currentIteration: 1,
      iterations: [
        {
          index: 1,
          makerKind: kind,
          makerRunRef: "maker_1",
          verifier: { kind: "claude", satisfied: false, output: "" },
          startedAt: new Date().toISOString(),
          status: "running",
        },
      ],
      startedAt: new Date().toISOString(),
      cwd: root,
      ...over,
    };
    await fs.writeFile(path.join(root, "run.json"), JSON.stringify(run), "utf8");
    return run;
  }

  function build(kind: "agent" | "workflow") {
    drive = vi.fn(async () => {});
    service = new LoopRunnerService(
      dir,
      {
        get: vi.fn(async () => ({
          id: "fix-it",
          objective: "fix",
          instructions: "",
          maker: { kind, ref: "x" },
        })),
      } as never,
      {
        get: vi.fn(() => {
          if (agentStatus === undefined) throw new Error("gone");
          return { status: agentStatus };
        }),
      } as never,
      {
        get: vi.fn(() => {
          if (!workflowRun) throw new Error("gone");
          return workflowRun;
        }),
      } as never,
      { get: vi.fn(async () => null), list: vi.fn(async () => []) } as never,
      {} as never,
      {} as never,
      { record: vi.fn(async () => {}) } as never,
      logger as never,
      { run: (_c: unknown, fn: () => unknown) => fn(), getTraceId: () => undefined } as never,
      { current: () => ({ goalAutoResume }) } as never,
      {} as never,
      {} as never,
    );
    (service as unknown as { drive: unknown }).drive = drive;
    (service as unknown as { composeResumeContext: unknown }).composeResumeContext = vi.fn(
      async () => "",
    );
    return service as unknown as { reconstruct(): Promise<void>; runs: Map<string, LoopRun> };
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "loop-reconstruct-"));
    goalAutoResume = false;
    agentStatus = undefined;
    workflowRun = undefined;
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each(["running", "paused-limit", "awaiting-approval"])(
    "goalAutoResume off: an agent maker that is %s is re-attached (no park, no re-dispatch)",
    async (status) => {
      agentStatus = status;
      await seed({ loopRunId: "loop_a" }, "agent");
      const svc = build("agent");
      await svc.reconstruct();
      await vi.waitFor(() => expect(drive).toHaveBeenCalledTimes(1));
      expect(drive.mock.calls[0]?.[4]).toEqual({ startIndex: 1, attachRunRef: "maker_1" });
      expect(svc.runs.get("loop_a")?.status).toBe("running");
    },
  );

  it("goalAutoResume off: a workflow maker parked on an approval is re-attached", async () => {
    workflowRun = { status: "parked", parkedReason: "approval" };
    await seed({ loopRunId: "loop_w" }, "workflow");
    const svc = build("workflow");
    await svc.reconstruct();
    await vi.waitFor(() => expect(drive).toHaveBeenCalledTimes(1));
    expect(drive.mock.calls[0]?.[4]).toEqual({ startIndex: 1, attachRunRef: "maker_1" });
    expect(svc.runs.get("loop_w")?.status).toBe("running");
  });

  it.each([["interrupted"], [undefined]])(
    "goalAutoResume off: a dead/missing maker (%s) parks awaiting-resume and is NOT re-dispatched",
    async (status) => {
      agentStatus = status;
      await seed({ loopRunId: "loop_d" }, "agent");
      const svc = build("agent");
      await svc.reconstruct();
      const run = svc.runs.get("loop_d");
      expect(run?.status).toBe("parked");
      expect(run?.parkedReason).toBe("awaiting-resume");
      expect(drive).not.toHaveBeenCalled();
    },
  );

  it("goalAutoResume on: a dead maker is re-dispatched with resume context (unchanged)", async () => {
    goalAutoResume = true;
    agentStatus = "interrupted";
    await seed({ loopRunId: "loop_r" }, "agent");
    const svc = build("agent");
    await svc.reconstruct();
    await vi.waitFor(() => expect(drive).toHaveBeenCalledTimes(1));
    expect(drive.mock.calls[0]?.[4]).toMatchObject({ startIndex: 1, resumeContext: "" });
    expect(drive.mock.calls[0]?.[4]).not.toHaveProperty("attachRunRef");
  });
});
