import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityLogService } from "../../activity/activity-log.service";
import type { ApprovalsService } from "../../approvals/approvals.service";
import { initInstanceRole, resetInstanceRoleForTest } from "../../shared/instance-role";
import { SelfApiProposalService } from "./self-api-proposal.service";
import { SelfApiProposalStore } from "./self-api-proposal.store";
import { type SelfApiClient, SelfApiExecutor } from "./self-api.executor";

type Entity = Record<string, unknown>;

const LISTS: Record<string, string> = {
  listWorkflows: "workflows",
  listAgents: "agents",
  listSkills: "skills",
  listAutomations: "automations",
  listGoals: "goals",
  listRoadmapItems: "roadmapItems",
  listProjects: "projects",
  listTeams: "teams",
  listCompanies: "companies",
  getDepartments: "departments",
  listLoops: "loops",
};
const ITEM: Record<string, string> = {
  Workflow: "workflows",
  Agent: "agents",
  Skill: "skills",
  Automation: "automations",
  Team: "teams",
  Company: "companies",
  Goal: "goals",
};

const interactive = { interactive: true, conversationId: "c1" };
const remote = { interactive: false, conversationId: "c1" };

describe("chat self-API gated writes", () => {
  let dir: string;
  let data: Record<string, Map<string, Entity>>;
  let writes: string[];
  let store: SelfApiProposalStore;
  let service: SelfApiProposalService;
  let exec: SelfApiExecutor;
  let record: ReturnType<typeof vi.fn>;
  let approvals: {
    requestApproval: ReturnType<typeof vi.fn>;
    register: ReturnType<typeof vi.fn>;
    list: ReturnType<typeof vi.fn>;
  };

  /** An in-memory API: get / create / update / delete / list per router. */
  const client: SelfApiClient = (router, route) => {
    const listOf = LISTS[route];
    if (listOf) {
      return async () => ({ status: 200, body: [...(data[listOf]?.values() ?? [])] });
    }
    const [, verb, noun] = /^(get|create|update|delete)(\w+)$/.exec(route) ?? [];
    if (!verb || !noun || ITEM[noun] !== router) return undefined;
    return async ({ params, body }) => {
      const table = data[router]!;
      const id = params?.id ?? String((body as Entity).id);
      if (verb !== "get") writes.push(`${verb} ${router}/${id}`);
      if (verb === "create") {
        table.set(id, body as Entity);
        return { status: 201, body };
      }
      const found = table.get(id);
      if (!found) return { status: 404, body: { message: "not found" } };
      if (verb === "delete") table.delete(id);
      if (verb === "update") table.set(id, { ...found, ...(body as Entity) });
      return { status: 200, body: structuredClone(table.get(id) ?? { id }) };
    };
  };

  const records = () => store.list();
  const only = async () => (await records())[0]!;
  const approvalDetail = () => approvals.requestApproval.mock.calls[0]![0].detail as string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "self-api-"));
    for (const sub of ["agents", "workflows", "skills", "goals"])
      await fs.mkdir(path.join(dir, sub));
    await fs.writeFile(path.join(dir, "agents", "writer.md"), "---\nx-extra: 1\n---\nWrite.\n");
    await fs.mkdir(path.join(dir, "skills", "kdp"));
    await fs.writeFile(path.join(dir, "skills", "kdp", "SKILL.md"), "skill");
    await fs.writeFile(path.join(dir, "skills", "kdp", "notes.txt"), "extra");
    const table = (...items: Entity[]) => new Map(items.map((i) => [String(i.id), i]));
    data = {
      agents: table({ id: "writer", instructions: "Write.", departments: ["dev"] }),
      workflows: table({ id: "ship", phases: [{ id: "p1", type: "agent", agent: "writer" }] }),
      skills: table({ id: "kdp", instructions: "skill" }),
      automations: table({ id: "nightly", name: "Nightly" }),
      teams: table({ id: "core" }, { id: "kb", knowledgeBase: { path: "x" } }),
      companies: table({ id: "acme", name: "Acme" }),
      goals: table({ id: "grow", name: "Grow" }, { id: "idle", name: "Idle" }),
      projects: table({ id: "shop" }),
      roadmapItems: table({ id: "item-1", goalId: "grow" }, { id: "item-2" }),
    };
    writes = [];
    record = vi.fn(async () => undefined);
    approvals = {
      requestApproval: vi.fn(async () => ({ id: "ap-1" })),
      register: vi.fn(),
      list: vi.fn(async () => []),
    };
    const activity = { record } as unknown as ActivityLogService;
    store = new SelfApiProposalStore(path.join(dir, "proposals"));
    service = new SelfApiProposalService(
      store,
      approvals as unknown as ApprovalsService,
      activity,
      client,
      {
        agents: path.join(dir, "agents"),
        workflows: path.join(dir, "workflows"),
        skills: path.join(dir, "skills"),
        goals: path.join(dir, "goals"),
      },
    );
    exec = new SelfApiExecutor(client, activity, service);
  });

  afterEach(async () => {
    resetInstanceRoleForTest();
    vi.unstubAllEnvs();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const editInstructions = (ctx = remote) =>
    exec.call(
      "agents.updateAgent",
      { params: { id: "writer" }, body: { instructions: "New." } },
      ctx,
    );

  it("an interactive body edit applies at once", async () => {
    const res = await editInstructions(interactive);
    expect(res.ok).toBe(true);
    expect(writes).toEqual(["update agents/writer"]);
    expect(approvals.requestApproval).not.toHaveBeenCalled();
    expect(record.mock.calls[0]![0].kind).toBe("self-api-write");
  });

  it("a remote body edit is parked with the full new body, and no context means remote", async () => {
    const long = "line\n".repeat(5000);
    const res = await exec.call("agents.updateAgent", {
      params: { id: "writer" },
      body: { instructions: long },
    });
    expect(res.text).toContain("ap-1");
    expect(writes).toEqual([]);
    expect(approvalDetail()).toContain(long);
    expect(approvalDetail()).toContain("--- instructions (před)\nWrite.");
    expect(await only()).toMatchObject({ state: "proposed", approvalId: "ap-1", kind: "update" });
  });

  it("a remote edit without a proposeKey applies at once", async () => {
    await exec.call(
      "agents.updateAgent",
      { params: { id: "writer" }, body: { name: "W" } },
      remote,
    );
    expect(writes).toEqual(["update agents/writer"]);
  });

  it("approving applies once; a second resume is a no-op", async () => {
    await editInstructions();
    const { id } = await only();
    await service.resume(id);
    await service.resume(id);
    expect(writes).toEqual(["update agents/writer"]);
    expect((await only()).state).toBe("applied");
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("a value changed meanwhile makes the proposal stale and writes nothing", async () => {
    await editInstructions();
    data.agents!.set("writer", { id: "writer", instructions: "By the operator." });
    await service.resume((await only()).id);
    expect(writes).toEqual([]);
    expect((await only()).state).toBe("stale");
    expect(record.mock.calls[0]![0].kind).toBe("self-api-write-failed");
  });

  it("a rejected proposal never writes", async () => {
    await editInstructions();
    const { id } = await only();
    await service.cancel(id);
    await service.resume(id);
    expect(writes).toEqual([]);
    expect((await only()).state).toBe("rejected");
  });

  it("refuses tool grants and engines", async () => {
    for (const body of [{ tools: ["bash"] }, { engine: "opencode" }, { status: "active" }]) {
      const res = await exec.call(
        "agents.updateAgent",
        { params: { id: "writer" }, body },
        interactive,
      );
      expect(res.ok).toBe(false);
    }
    expect(writes).toEqual([]);
  });

  it.each([interactive, remote])("refuses a workflow model pin or a missing agent", async (ctx) => {
    for (const [phase, message] of [
      [{ id: "p1", type: "agent", agent: "writer", engine: "opencode" }, /enginu/],
      [{ id: "p1", type: "agent", agent: "writer", openaiModel: "gpt-6-luna" }, /enginu/],
      [{ id: "p1", type: "agent", agent: "ghost" }, /ghost/],
    ] as const) {
      const res = await exec.call(
        "workflows.updateWorkflow",
        { params: { id: "ship" }, body: { phases: [phase] } },
        ctx,
      );
      expect(res.ok).toBe(false);
      expect(res.text).toMatch(message);
    }
    expect(writes).toEqual([]);
    expect(await records()).toEqual([]);
  });

  const createSkill = (ctx = remote, id = "fresh") =>
    exec.call("skills.createSkill", { body: { id, name: "Fresh", instructions: "Do." } }, ctx);

  it("creates at once in the operator's turn, parks otherwise", async () => {
    await createSkill(interactive, "one");
    expect(writes).toEqual(["create skills/one"]);
    const res = await createSkill(remote, "two");
    expect(res.text).toContain("ap-1");
    expect(writes).toHaveLength(1);
    expect(approvalDetail()).toContain("+++ instructions (po)\nDo.");
    await service.resume((await only()).id);
    expect(writes).toEqual(["create skills/one", "create skills/two"]);
  });

  it("a remote create whose id was taken meanwhile does not overwrite", async () => {
    await createSkill();
    data.skills!.set("fresh", { id: "fresh", instructions: "Theirs." });
    await service.resume((await only()).id);
    expect(writes).toEqual([]);
    expect((await only()).state).toBe("stale");
  });

  const remove = (op: string, id: string, ctx = remote) => exec.call(op, { params: { id } }, ctx);

  it("a remote delete writes nothing and creates one approval", async () => {
    const res = await remove("agents.deleteAgent", "writer");
    const parked = await only();
    expect(res.text).toContain(parked.id);
    expect(res.text).toContain('workflow „ship"');
    expect(writes).toEqual([]);
    expect(approvals.requestApproval).toHaveBeenCalledTimes(1);
    expect(approvalDetail()).toContain('workflow „ship"');
    expect(parked.before).toMatchObject({ id: "writer", instructions: "Write." });
  });

  it("approving a delete deletes once, with the file kept beside the record", async () => {
    await remove("agents.deleteAgent", "writer");
    const { id } = await only();
    await service.resume(id);
    await service.resume(id);
    expect(writes).toEqual(["delete agents/writer"]);
    const copy = path.join(store.filesDir(id), "writer.md");
    await expect(fs.readFile(copy, "utf8")).resolves.toContain("x-extra");
  });

  it("an entity changed since the proposal is not deleted", async () => {
    await remove("agents.deleteAgent", "writer");
    data.agents!.set("writer", { id: "writer", instructions: "Changed." });
    await service.resume((await only()).id);
    expect(writes).toEqual([]);
    expect((await only()).state).toBe("stale");
  });

  it("an interactive delete snapshots the entity, deletes and names the record", async () => {
    const res = await remove("skills.deleteSkill", "kdp", interactive);
    const done = await only();
    expect(res.ok).toBe(true);
    expect(res.text).toContain(done.id);
    expect(done).toMatchObject({ state: "applied", kind: "delete", before: { id: "kdp" } });
    expect(writes).toEqual(["delete skills/kdp"]);
    const extra = path.join(store.filesDir(done.id), "kdp", "notes.txt");
    await expect(fs.readFile(extra, "utf8")).resolves.toBe("extra");
  });

  it.each([interactive, remote])("a failing snapshot write means no delete", async (ctx) => {
    vi.spyOn(store, "save").mockRejectedValue(new Error("disk full"));
    const res = await remove("agents.deleteAgent", "writer", ctx);
    expect(res.ok).toBe(false);
    expect(writes).toEqual([]);
    expect(approvals.requestApproval).not.toHaveBeenCalled();
  });

  it("a file that cannot be copied means no delete", async () => {
    await fs.rm(path.join(dir, "agents", "writer.md"));
    const res = await remove("agents.deleteAgent", "writer", interactive);
    expect(res.ok).toBe(false);
    expect(writes).toEqual([]);
  });

  it("refuses to delete a team that has a knowledge base", async () => {
    const res = await remove("teams.deleteTeam", "kb", interactive);
    expect(res.ok).toBe(false);
    expect(writes).toEqual([]);
    expect((await remove("teams.deleteTeam", "core", interactive)).ok).toBe(true);
  });

  it("fails a change cut off by a restart instead of applying it", async () => {
    await editInstructions();
    const parked = await only();
    approvals.list.mockResolvedValue([{ kind: "self-api-edit", runId: parked.id }]);
    vi.stubEnv("ZIBBY_ROLE", "primary");
    initInstanceRole({ port: 0 });
    await service.onApplicationBootstrap();
    expect((await only()).state).toBe("failed");
    expect(writes).toEqual([]);
    expect(record.mock.calls[0]![0].kind).toBe("self-api-write-failed");
  });

  describe("goals", () => {
    const FILES = [
      "grow.goal.md",
      "state/grow/state.json",
      "state/grow/timeline.jsonl",
      "state/grow/director/_/ledger.md",
      "state/grow/director/_/journal.jsonl",
    ];
    beforeEach(async () => {
      for (const file of [...FILES, "idle.goal.md"]) {
        const target = path.join(dir, "goals", file);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, file);
      }
    });

    const copied = (recordId: string, file: string) =>
      fs.readFile(path.join(store.filesDir(recordId), file), "utf8");

    it("keeps a copy of everything the delete removes, and lists its roadmap items", async () => {
      const res = await remove("goals.deleteGoal", "grow", interactive);
      expect(res.ok).toBe(true);
      expect(res.text).toContain('položka roadmapy „item-1"');
      expect(res.text).not.toContain("item-2");
      expect(writes).toEqual(["delete goals/grow"]);
      const { id } = await only();
      for (const file of FILES) await expect(copied(id, file)).resolves.toBe(file);
    });

    it("deletes a goal that never ran: the state folder is optional", async () => {
      expect((await remove("goals.deleteGoal", "idle", interactive)).ok).toBe(true);
      await expect(copied((await only()).id, "idle.goal.md")).resolves.toBe("idle.goal.md");
    });

    it("parks a remote delete; state ticking meanwhile does not make it stale", async () => {
      await remove("goals.deleteGoal", "grow");
      expect(writes).toEqual([]);
      expect(approvals.requestApproval).toHaveBeenCalledTimes(1);
      await fs.writeFile(path.join(dir, "goals", "state", "grow", "state.json"), "ticked");
      const { id } = await only();
      await service.resume(id);
      expect(writes).toEqual(["delete goals/grow"]);
      await expect(copied(id, "state/grow/state.json")).resolves.toBe("ticked");
    });

    it("does not delete when the definition changed since the proposal", async () => {
      await remove("goals.deleteGoal", "grow");
      data.goals!.set("grow", { id: "grow", name: "Renamed" });
      await service.resume((await only()).id);
      expect(writes).toEqual([]);
      expect((await only()).state).toBe("stale");
    });

    it.each([interactive, remote])("a failing copy means no delete", async (ctx) => {
      // A file where the copies' folder should go: every copy fails.
      const original = store.filesDir.bind(store);
      const blocker = path.join(dir, "blocker");
      await fs.writeFile(blocker, "x");
      vi.spyOn(store, "filesDir").mockImplementation((id) => path.join(blocker, original(id)));
      await remove("goals.deleteGoal", "grow", ctx);
      if (!ctx.interactive) await service.resume((await only()).id);
      expect(writes).toEqual([]);
      expect((await only()).state).toBe("failed");
    });
  });
});
