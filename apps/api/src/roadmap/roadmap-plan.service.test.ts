import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { RoadmapItem, RoadmapPlanInput } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initInstanceRole, resetInstanceRoleForTest } from "../shared/instance-role";
import { RoadmapPlanInvalidError, RoadmapPlanService } from "./roadmap-plan.service";
import { RoadmapPlanStore } from "./roadmap-plan.store";

const logger = { child: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) } as never;

const task = (key: string, dependsOn: string[] = []) => ({
  key,
  name: `Task ${key}`,
  description: "",
  dependsOn,
});
const epic = (key: string, projectId: string, tasks: ReturnType<typeof task>[]) => ({
  key,
  projectId,
  name: `Epic ${key}`,
  description: "",
  tasks,
});
const input: RoadmapPlanInput = {
  direction: "Launch",
  epics: [
    // The dependency is listed after its dependent on purpose.
    epic("api", "acme", [task("b", ["a"]), task("a")]),
    epic("web", "beta", [task("c")]),
  ],
};

describe("RoadmapPlanService", () => {
  let dir: string;
  let store: RoadmapPlanStore;
  let put: ReturnType<typeof vi.fn>;
  let playBulk: ReturnType<typeof vi.fn>;
  let approvals: {
    requestApproval: ReturnType<typeof vi.fn>;
    register: ReturnType<typeof vi.fn>;
    list: ReturnType<typeof vi.fn>;
  };
  let record: ReturnType<typeof vi.fn>;
  let service: RoadmapPlanService;

  const items = () => put.mock.calls.map(([i]) => i as RoadmapItem);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "roadmap-plan-"));
    store = new RoadmapPlanStore(dir);
    put = vi.fn(async (item: RoadmapItem) => item);
    playBulk = vi.fn(async () => []);
    approvals = {
      requestApproval: vi.fn(async () => ({ id: "ap-1" })),
      register: vi.fn(),
      list: vi.fn(async () => []),
    };
    record = vi.fn(async () => undefined);
    const projects = {
      get: vi.fn(async (id: string) => {
        if (id !== "acme" && id !== "beta") throw new Error("not found");
        return { id };
      }),
    };
    service = new RoadmapPlanService(
      store,
      { put } as never,
      { playBulk } as never,
      projects as never,
      approvals as never,
      { record } as never,
      logger,
    );
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("registers as the roadmap-plan runner", () => {
    service.onModuleInit();
    expect(approvals.register).toHaveBeenCalledWith("roadmap-plan", service);
  });

  it("propose stores a pending plan and requests one roadmap-plan approval", async () => {
    const { plan, approvalId } = await service.propose(input, "conv-1");
    expect(approvalId).toBe("ap-1");
    expect(approvals.requestApproval).toHaveBeenCalledTimes(1);
    expect(approvals.requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "roadmap-plan", runId: plan.id, risk: "medium" }),
    );
    const { detail } = approvals.requestApproval.mock.calls[0]![0] as { detail: string };
    expect(detail).toContain("Směr: Launch");
    expect(detail).toContain("acme · Epic Epic api");
    expect(detail).toContain("  - Task b (po: Task a)");
    expect(await store.get(plan.id)).toMatchObject({
      status: "pending",
      approvalId: "ap-1",
      requestedBy: "conv-1",
    });
    expect(put).not.toHaveBeenCalled();
    expect(playBulk).not.toHaveBeenCalled();
  });

  it("the approval detail shows every description in full, indented, newlines kept", async () => {
    const long = `first line\n\n- second **bold**\n${"x".repeat(3900)}END`;
    await service.propose({
      direction: "d",
      epics: [
        {
          ...epic("e", "acme", [{ ...task("a"), description: long }]),
          description: "Why\nand what",
        },
      ],
    });
    const { detail } = approvals.requestApproval.mock.calls[0]![0] as { detail: string };
    expect(detail).toContain("acme · Epic Epic e\n  Why\n  and what\n  - Task a\n");
    expect(detail).toContain(
      long
        .split("\n")
        .map((line) => `      ${line}`)
        .join("\n"),
    );
  });

  it.each([
    ['unknown project "ghost"', [epic("e", "ghost", [task("a")])]],
    ['duplicate task key "a"', [epic("e", "acme", [task("a"), task("a")])]],
    ['duplicate epic key "e"', [epic("e", "acme", [task("a")]), epic("e", "acme", [task("b")])]],
    ['unknown key "zz"', [epic("e", "acme", [task("a", ["zz"])])]],
    [
      'depends on "x" in another project',
      [epic("e", "acme", [task("a", ["x"])]), epic("f", "beta", [task("x")])],
    ],
    ["cycle", [epic("e", "acme", [task("a", ["b"]), task("b", ["a"])])]],
  ])("propose refuses: %s", async (message, epics) => {
    const run = service.propose({ direction: "d", epics });
    await expect(run).rejects.toThrow(RoadmapPlanInvalidError);
    await expect(run).rejects.toThrow(message);
    expect(approvals.requestApproval).not.toHaveBeenCalled();
    expect(await store.list()).toEqual([]);
  });

  it("resume creates epics and tasks per project and plays the tasks in plan order", async () => {
    const { plan } = await service.propose(input);
    await service.resume(plan.id);

    const epics = items().filter((i) => i.level === "epic");
    expect(epics.map((e) => [e.projectId, e.name])).toEqual([
      ["acme", "Epic api"],
      ["beta", "Epic web"],
    ]);
    for (const item of items()) {
      expect(item).toMatchObject({
        origin: "zibby-decomposed",
        source: { kind: "manual" },
        lifecycle: "todo",
      });
    }
    const byName = (name: string) => items().find((i) => i.name === name)!;
    const [a, b, c] = [byName("Task a"), byName("Task b"), byName("Task c")];
    expect(b.parentId).toBe(epics[0]!.id);
    expect(b.dependsOn).toEqual([a.id]);
    expect(items().indexOf(a)).toBeLessThan(items().indexOf(b));
    expect(playBulk.mock.calls).toEqual([
      ["acme", [b.id, a.id]],
      ["beta", [c.id]],
    ]);
    expect(await store.get(plan.id)).toMatchObject({
      status: "applied",
      createdItemIds: { acme: [epics[0]!.id, a.id, b.id], beta: [epics[1]!.id, c.id] },
    });
  });

  it("resume is idempotent, also when called twice at once", async () => {
    const { plan } = await service.propose(input);
    await Promise.all([service.resume(plan.id), service.resume(plan.id)]);
    await service.resume(plan.id);
    expect(put).toHaveBeenCalledTimes(5);
    expect(playBulk).toHaveBeenCalledTimes(2);
  });

  it("resume after a partial failure marks the plan failed and does not replay", async () => {
    const { plan } = await service.propose(input);
    put.mockImplementation(async (item: RoadmapItem) => {
      if (item.name === "Epic web") throw new Error("disk full");
      return item;
    });
    await service.resume(plan.id);
    const stored = await store.get(plan.id);
    expect(stored).toMatchObject({ status: "failed", error: "disk full" });
    expect(stored.createdItemIds?.acme).toHaveLength(3);

    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({
      kind: "roadmap-item-outcome",
      summary: "Roadmap plan failed: disk full",
      refs: {
        runRef: plan.id,
        action: "roadmap.plan.dispatch",
        status: "failed",
        approvalId: "ap-1",
      },
    });

    put.mockClear();
    playBulk.mockClear();
    await service.resume(plan.id);
    expect(put).not.toHaveBeenCalled();
    expect(playBulk).not.toHaveBeenCalled();
  });

  it("cancel marks the plan rejected and creates nothing", async () => {
    const { plan } = await service.propose(input);
    await service.cancel(plan.id);
    await service.resume(plan.id);
    expect((await store.get(plan.id)).status).toBe("rejected");
    expect(put).not.toHaveBeenCalled();
    expect(playBulk).not.toHaveBeenCalled();
  });

  it("at boot, an approved but still pending plan fails without being applied", async () => {
    const { plan } = await service.propose(input);
    const other = await service.propose(input);
    approvals.list.mockResolvedValue([{ id: "ap-9", kind: "roadmap-plan", runId: plan.id }]);
    await service.onApplicationBootstrap();

    expect(approvals.list).toHaveBeenCalledWith("approved");
    const stored = await store.get(plan.id);
    expect(stored.status).toBe("failed");
    expect(stored.error).toContain("may already exist");
    expect((await store.get(other.plan.id)).status).toBe("pending");
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: `Roadmap plan failed: ${stored.error}`,
        refs: expect.objectContaining({ runRef: plan.id, approvalId: "ap-9" }),
      }),
    );

    await service.resume(plan.id);
    await service.onApplicationBootstrap();
    expect(record).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();
    expect(playBulk).not.toHaveBeenCalled();
  });

  it("a secondary instance leaves pending plans alone at boot", async () => {
    const { plan } = await service.propose(input);
    approvals.list.mockResolvedValue([{ id: "ap-9", kind: "roadmap-plan", runId: plan.id }]);
    vi.stubEnv("ZIBBY_ROLE", "secondary");
    initInstanceRole({ port: 0 });
    await service.onApplicationBootstrap();
    vi.unstubAllEnvs();
    resetInstanceRoleForTest();
    expect((await store.get(plan.id)).status).toBe("pending");
    expect(record).not.toHaveBeenCalled();
  });
});
