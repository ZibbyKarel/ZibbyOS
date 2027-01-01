import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type ScheduledTask } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ScheduledTasksStorageService } from "./scheduled-tasks.storage.service";

type Extra = { prBaseBranch?: string };

describe("ScheduledTasksStorageService prBaseBranch", () => {
  let dir: string;
  let storage: ScheduledTasksStorageService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(tmpdir(), "zibby-tasks-prbase-"));
    storage = new ScheduledTasksStorageService(dir);
    await storage.onModuleInit();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  const now = Date.now();
  const iso = new Date(now).toISOString();
  const creators: Array<
    [string, (s: ScheduledTasksStorageService, x: Extra) => Promise<ScheduledTask>]
  > = [
    ["create", (s, x) => s.create({ text: "t", scheduledAt: now, ...x }, iso)],
    ["createQueued", (s, x) => s.createQueued("task_q", { text: "t", ...x }, undefined, now)],
    ["createHeld", (s, x) => s.createHeld("task_h", { text: "t", ...x }, undefined, "cap", now)],
    ["createPending", (s, x) => s.createPending("task_p", { text: "t", ...x }, undefined, now)],
    [
      "createDeferredLimit",
      (s, x) => s.createDeferredLimit("task_d", { text: "t", ...x }, undefined, now + 1000, now),
    ],
  ];

  it.each(creators)("persists prBaseBranch on %s, absent when not given", async (_name, make) => {
    const withBase = await make(storage, { prBaseBranch: "zibby/run-a" });
    expect(withBase.prBaseBranch).toBe("zibby/run-a");
    expect((await storage.get(withBase.id)).prBaseBranch).toBe("zibby/run-a");

    const other = new ScheduledTasksStorageService(await fs.mkdtemp(path.join(dir, "b-")));
    await other.onModuleInit();
    const without = await make(other, {});
    expect(without.prBaseBranch).toBeUndefined();
    expect("prBaseBranch" in (await other.get(without.id))).toBe(false);
  });
});
