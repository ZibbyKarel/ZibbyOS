import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScheduledTasksStorageService } from "./scheduled-tasks.storage.service";

describe("ScheduledTasksStorageService — live task index", () => {
  let dir: string;
  let storage: ScheduledTasksStorageService;
  const target = { kind: "agent", id: "x", name: "X" } as const;

  const dispatched = (id: string, at: number, projectId = "p1") =>
    storage.createDispatched(id, { text: id }, `run-${id}`, target, at, projectId);
  const live = async () => (await storage.listActive("p1")).map((t) => t.id);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "task-index-"));
    storage = new ScheduledTasksStorageService(dir);
    await storage.onModuleInit();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("lists only dispatched tasks without outcome of the project, newest first", async () => {
    await dispatched("t1", 1000);
    await dispatched("t2", 2000, "p2");
    await dispatched("t3", 3000);
    await storage.create({ text: "c", scheduledAt: 4000 }, new Date(4000).toISOString(), "p1");
    expect(await live()).toEqual(["t3", "t1"]);
  });

  it("does not read the directory again after the first call", async () => {
    await storage.listActive("p1");
    const spy = vi.spyOn(fs, "readdir");
    await dispatched("t3", 4000);
    expect(await live()).toEqual(["t3"]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("drops a task as soon as it gets an outcome, fails, or is deleted", async () => {
    await dispatched("t1", 1000);
    await dispatched("t4", 2000);
    await dispatched("t5", 3000);
    expect(await live()).toEqual(["t5", "t4", "t1"]);

    await storage.writeOutcome("t1", {
      status: "done",
      summary: "ok",
      finishedAt: new Date(5000).toISOString(),
    });
    await storage.markFailed("t4", "boom");
    await storage.delete("t5");

    expect(await live()).toEqual([]);
  });

  it("a full list() picks up a task file written behind the store's back", async () => {
    const task = await dispatched("t1", 1000);
    await storage.listActive("p1");
    await fs.writeFile(path.join(dir, "ext.json"), JSON.stringify({ ...task, id: "ext" }));
    expect(await live()).toEqual(["t1"]);
    await storage.list();
    expect((await live()).sort()).toEqual(["ext", "t1"]);
  });

  /** Make the next read of `id`'s file hold its (now stale) content until released. */
  function holdRead(id: string) {
    let release = (): void => {};
    let reading = (): void => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (reading = resolve));
    const read = fs.readFile.bind(fs);
    let held = false;
    vi.spyOn(fs, "readFile").mockImplementation((async (file: string, encoding: "utf8") => {
      const raw = await read(file, encoding);
      if (!held && file.endsWith(`${id}.json`)) {
        held = true;
        reading();
        await gate;
      }
      return raw;
    }) as typeof fs.readFile);
    return { release: () => release(), started };
  }

  it.each([
    ["the first listing", false],
    ["a later listing", true],
  ])("a write during %s is not overwritten by the stale snapshot", async (_label, warm) => {
    await dispatched("t1", 1000);
    if (warm) await storage.listActive("p1");
    const { release, started } = holdRead("t1");
    const listing = storage.list();
    await started;
    await storage.writeOutcome("t1", {
      status: "done",
      summary: "ok",
      finishedAt: new Date(5000).toISOString(),
    });
    release();
    await listing;
    expect(await live()).toEqual([]);
  });

  it("an older listing finishing last does not bring a finished task back", async () => {
    await dispatched("t1", 1000);
    const { release, started } = holdRead("t1");
    const older = storage.list();
    await started;
    const newer = storage.list();
    await newer;
    await storage.writeOutcome("t1", {
      status: "done",
      summary: "ok",
      finishedAt: new Date(5000).toISOString(),
    });
    release();
    await older;
    expect(await live()).toEqual([]);
  });
});
