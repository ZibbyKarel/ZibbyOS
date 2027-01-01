import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ScheduledTask, StuckState, TaskRun } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import {
  RESTART_NOTE,
  StuckRunWatcherService,
  stuckThresholdMs,
} from "./stuck-run-watcher.service";

const fakeLogger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};
const T0 = Date.parse("2027-01-01T00:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000);

describe("StuckRunWatcherService", () => {
  let dir: string;
  let log: string;
  let task: ScheduledTask;
  let run: TaskRun;
  let paths: string[];
  let calls: string[];
  let activity: { record: ReturnType<typeof vi.fn> };
  let taskRuns: {
    getTaskRun: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    resume: ReturnType<typeof vi.fn>;
    activityLogPaths: ReturnType<typeof vi.fn>;
  };
  let storage: { list: () => Promise<ScheduledTask[]>; markStuck: ReturnType<typeof vi.fn> };

  const make = (config: Parameters<typeof fakeSystemConfigStore>[0] = {}) =>
    new StuckRunWatcherService(
      storage as never,
      taskRuns as never,
      fakeSystemConfigStore(config),
      activity as never,
      { register: () => {} } as never,
      fakeLogger as never,
    );

  /** Set the log's mtime, i.e. the run's last sign of life. */
  const touch = (minutes: number) => fs.utimes(log, at(minutes), at(minutes));

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "stuck-run-"));
    log = path.join(dir, "run.log");
    await fs.writeFile(log, "x");
    await touch(0);
    task = { id: "t1", title: "T", text: "x", status: "dispatched", runRef: "r1" } as ScheduledTask;
    run = {
      runId: "r1",
      kind: "agent",
      status: "running",
      sessionId: "s1",
      startedAt: at(0).toISOString(),
    } as TaskRun;
    paths = [log];
    calls = [];
    activity = { record: vi.fn(async () => {}) };
    taskRuns = {
      getTaskRun: vi.fn(async () => ({ ...run })),
      stop: vi.fn(async () => {
        calls.push("stop");
        run.status = "interrupted";
      }),
      resume: vi.fn(async () => {
        calls.push("resume");
      }),
      activityLogPaths: vi.fn(() => paths),
    };
    storage = {
      list: async () => [task],
      markStuck: vi.fn(async (_id: string, stuck: StuckState) => {
        calls.push("markStuck");
        task = { ...task, stuck };
      }),
    };
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("restarts a silent agent run: mark, stop, then continue with the restart note", async () => {
    const watcher = make();
    await watcher.tick(at(29));
    expect(calls).toEqual([]);

    await watcher.tick(at(30));

    expect(calls).toEqual(["markStuck", "stop", "resume"]);
    expect(task.stuck).toMatchObject({ restarts: 1, pendingRestart: true, idleMinutes: 30 });
    expect(taskRuns.resume).toHaveBeenCalledWith("r1", { mode: "continue", note: RESTART_NOTE });
    expect(activity.record.mock.calls[0]![0].kind).toBe("run-restarted-stuck");
  });

  it("waits twice as long before the second restart (backoff)", async () => {
    expect(stuckThresholdMs(30, 1)).toBe(60 * 60_000);
    task = { ...task, stuck: { restarts: 1, idleMinutes: 30 } };
    const watcher = make();
    await watcher.tick(at(45));
    expect(calls).toEqual([]);
    await watcher.tick(at(61));
    expect(task.stuck).toMatchObject({ restarts: 2 });
  });

  it("gives up after stuckRunMaxRestarts", async () => {
    task = { ...task, stuck: { restarts: 2, idleMinutes: 60 } };

    await make().tick(at(121));

    expect(task.stuck?.gaveUpAt).toBeDefined();
    expect(calls).toEqual(["markStuck", "stop"]);
    expect(activity.record.mock.calls[0]![0]).toMatchObject({
      kind: "run-stuck",
      refs: { taskId: "t1", runRef: "r1" },
    });
  });

  it("gives up at once for an agent run without a session", async () => {
    delete run.sessionId;
    await make().tick(at(31));
    expect(task.stuck).toMatchObject({ restarts: 0, gaveUpAt: at(31).toISOString() });
    expect(taskRuns.resume).not.toHaveBeenCalled();
  });

  it("finishes a pending restart after an API restart", async () => {
    task = { ...task, stuck: { restarts: 1, pendingRestart: true, idleMinutes: 30 } };
    run.status = "interrupted";
    await make().tick(at(1));
    expect(calls).toEqual(["resume"]);
  });

  it.each(["awaiting-approval", "paused-limit", "parked", "queued"] as const)(
    "ignores a %s run",
    async (status) => {
      run.status = status;
      await make().tick(at(999));
      expect(calls).toEqual([]);
    },
  );

  it("does not count a wait for the operator as silence", async () => {
    const watcher = make();
    run.status = "awaiting-approval";
    await watcher.tick(at(600));
    run.status = "running";
    await watcher.tick(at(601));
    expect(calls).toEqual([]);
    await watcher.tick(at(630));
    expect(calls).toContain("markStuck");
  });

  it("does not judge a workflow in a system stage, but restarts it in a later silent stage", async () => {
    run = { ...run, kind: "workflow" };
    delete run.sessionId;
    paths = []; // a system stage has no log
    const watcher = make();
    await watcher.tick(at(500));
    expect(calls).toEqual([]);

    paths = [log];
    await watcher.tick(at(529));
    expect(calls).toEqual([]);
    await watcher.tick(at(530));
    expect(calls).toEqual(["markStuck", "stop", "resume"]);
  });

  it("forgets the wait of a run that is no longer live", async () => {
    const watcher = make();
    run.status = "awaiting-approval";
    await watcher.tick(at(600));

    task = { ...task, status: "cancelled" };
    await watcher.tick(at(601));
    task = { ...task, status: "dispatched" };
    run.status = "running";
    await watcher.tick(at(602));

    // Without the forgotten wait the run is judged by its log, silent since minute 0.
    expect(calls).toContain("markStuck");
  });

  it("stuckRunMinutes 0 disables it", async () => {
    await make({ stuckRunMinutes: 0 }).tick(at(999));
    expect(calls).toEqual([]);
  });
});
