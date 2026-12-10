import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Goal, GoalAction, GoalInstance } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DirectorRunRef } from "../runner/run-mcp-director.port";
import { GoalDirectorRunRegistry } from "./goal-director-run.registry";
import { GoalDirectorToolsService } from "./goal-director-tools.service";
import { GoalDirectorStore } from "./goal-director.store";
import type { GoalEngineService } from "./goal-engine.service";
import type { GoalVerdict, GoalVerifierService } from "./goal-verifier.service";
import type { GoalCatalogService } from "./goal-catalog.service";
import type { GoalFactsService } from "./goal-facts";

const goal = {
  id: "g",
  name: "Goal",
  outcome: "Ship it",
  ceiling: "tier2",
  enabled: true,
  createdAt: "2026-12-01T00:00:00.000Z",
} as unknown as Goal;
const instance = { status: "planning", taskIds: ["t1"] } as unknown as GoalInstance;
const run: DirectorRunRef = { goalId: "g", instanceKey: "_", project: "", turn: 4 };

describe("GoalDirectorToolsService", () => {
  let dir: string;
  let store: GoalDirectorStore;
  let registry: GoalDirectorRunRegistry;
  let engine: {
    directorState: ReturnType<typeof vi.fn>;
    applyDirectorAction: ReturnType<typeof vi.fn>;
    markDirectorDone: ReturnType<typeof vi.fn>;
    recordDirectorRun: ReturnType<typeof vi.fn>;
    wakeDirector: ReturnType<typeof vi.fn>;
  };
  let verify: ReturnType<typeof vi.fn>;
  let collect: ReturnType<typeof vi.fn>;
  let tools: GoalDirectorToolsService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "goal-director-tools-"));
    store = new GoalDirectorStore(dir);
    registry = new GoalDirectorRunRegistry();
    engine = {
      directorState: vi.fn(async () => ({
        goal,
        cycle: { index: 1, startedAt: "2026-12-01T00:00:00.000Z" },
        instance,
        budgetLeft: { runs: 5 },
      })),
      applyDirectorAction: vi.fn(async () => ({ applied: true, text: "Started." })),
      markDirectorDone: vi.fn(async () => true),
      recordDirectorRun: vi.fn(async () => undefined),
      wakeDirector: vi.fn(async () => undefined),
    };
    verify = vi.fn();
    collect = vi.fn(async () => ({
      tasks: {
        tasks: [
          {
            id: "t1",
            status: "done",
            state: "done",
            outcome: "done",
            summary: "built",
            runId: "r1",
          },
        ],
        wakeAt: null,
      },
    }));
    tools = new GoalDirectorToolsService(
      registry,
      store,
      engine as unknown as GoalEngineService,
      {
        list: async () => ({ agents: [{ id: "a", name: "A", description: "d" }] }),
      } as unknown as GoalCatalogService,
      { verify } as unknown as GoalVerifierService,
      { collect } as unknown as GoalFactsService,
    );
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  const judge = (id: string) => ({
    id,
    text: `crit ${id}`,
    verify: { kind: "judge" as const, spec: "s" },
  });

  it("resolves only registered runs", () => {
    registry.register("goal-director_1", { ...run, startedAt: "x" });
    expect(tools.resolve("goal-director_1")).toEqual(run);
    expect(tools.resolve("goal-director_2")).toBeNull();
    expect(tools.resolve(undefined)).toBeNull();
  });

  it("goal_get returns goal, criteria, ledger, journal and budget", async () => {
    await tools.criteriaDefine(run, [judge("a")]);
    await tools.ledgerWrite(run, "# plan");
    const out = await tools.goalGet(run);
    const body = JSON.parse(out.text) as {
      goal: { outcome: string };
      criteria: unknown[];
      ledger: string;
      budget: { runsUsed: number; left: { runs: number } };
      journal: unknown[];
    };
    expect(body.goal.outcome).toBe("Ship it");
    expect(body.criteria).toHaveLength(1);
    expect(body.ledger).toBe("# plan");
    expect(body.budget).toMatchObject({ runsUsed: 1, left: { runs: 5 } });
    expect(body.journal.length).toBeGreaterThan(0);
  });

  it("goal_get errors when the instance is gone", async () => {
    engine.directorState.mockResolvedValueOnce(null);
    expect((await tools.goalGet(run)).isError).toBe(true);
  });

  it("catalog_list returns the catalog", async () => {
    expect(JSON.parse((await tools.catalogList()).text).agents[0].id).toBe("a");
  });

  it("criteria_define maps store errors to tool errors and never passes a criterion", async () => {
    await tools.criteriaDefine(run, [judge("a")]);
    await store.recordVerdicts(
      "g",
      "_",
      [{ id: "a", passes: true, evidence: "e" }],
      "2026-12-09T00:00:00.000Z",
    );
    const refused = await tools.criteriaDefine(run, [{ ...judge("a"), text: "changed" }]);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("passed-immutable");
    const capped = await tools.criteriaDefine(
      run,
      Array.from({ length: 51 }, (_, i) => judge(`c${i}`)),
    );
    expect(capped.isError).toBe(true);
    expect(capped.text).toContain("cap");
    expect((await tools.criteriaDefine(run, [])).isError).toBe(true);
  });

  it("ledger_write reports truncation; journal_append writes a turn entry", async () => {
    const big = await tools.ledgerWrite(run, "x".repeat(30000));
    expect(big.text).toContain("truncated");
    await tools.journalAppend(run, "found a thing");
    const [latest] = await store.readJournal("g", "_", 1);
    expect(latest).toMatchObject({ kind: "turn", turn: 4, text: "found a thing" });
    expect((await tools.journalAppend(run, "  ")).isError).toBe(true);
  });

  it.each(["done", "merge", "propose"])(
    "goal_act refuses %s without touching the engine",
    async (type) => {
      const out = await tools.goalAct(run, { type, summary: "x" });
      expect(out.isError).toBe(true);
      expect(out.text).toContain("Refused");
      expect(engine.applyDirectorAction).not.toHaveBeenCalled();
    },
  );

  it("goal_act rejects an invalid action", async () => {
    const out = await tools.goalAct(run, { type: "start-task" });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("Invalid action");
    expect(engine.applyDirectorAction).not.toHaveBeenCalled();
  });

  it("goal_act passes a valid action to the engine with a generated action id and journals it", async () => {
    const out = await tools.goalAct(run, { type: "start-task", text: "do it" });
    expect(out).toEqual({ text: "Started." });
    const [, , action] = engine.applyDirectorAction.mock.calls[0] as [string, string, GoalAction];
    expect(action).toMatchObject({ type: "start-task", actionId: "dir-4-1" });
    await tools.goalAct(run, { type: "run-loop", text: "again" });
    expect((engine.applyDirectorAction.mock.calls[1] as unknown[])[2]).toMatchObject({
      actionId: "dir-4-2",
    });
    // A director-chosen id is kept (idempotency).
    await tools.goalAct(run, { type: "start-task", text: "x", actionId: "mine" });
    expect((engine.applyDirectorAction.mock.calls[2] as unknown[])[2]).toMatchObject({
      actionId: "mine",
    });
    const journal = await store.readJournal("g", "_");
    expect(journal.filter((e) => e.kind === "action")).toHaveLength(3);
    expect(journal.find((e) => e.actionId === "dir-4-1")).toMatchObject({ ok: true });
  });

  it("goal_act surfaces an executor refusal as an error", async () => {
    engine.applyDirectorAction.mockResolvedValueOnce({
      applied: false,
      text: "Not started (Semi-auto)",
    });
    const out = await tools.goalAct(run, {
      type: "pr-action",
      op: "review",
      projectId: "p",
      repo: "o/r",
      number: 1,
    });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("Not started");
    expect((await store.readJournal("g", "_", 1))[0]).toMatchObject({ kind: "action", ok: false });
  });

  it("get_run only answers for this instance's tasks and runs", async () => {
    const byTask = JSON.parse((await tools.getRun(run, { taskId: "t1" })).text);
    expect(byTask).toMatchObject({ taskId: "t1", state: "done", summary: "built", runId: "r1" });
    expect(JSON.parse((await tools.getRun(run, { runId: "r1" })).text).taskId).toBe("t1");
    expect((await tools.getRun(run, { taskId: "other" })).isError).toBe(true);
    expect((await tools.getRun(run, {})).isError).toBe(true);
  });

  it("request_verification: needs criteria and rejects unknown ids", async () => {
    expect((await tools.requestVerification(run)).isError).toBe(true);
    await tools.criteriaDefine(run, [judge("a")]);
    expect((await tools.requestVerification(run, ["zzz"])).isError).toBe(true);
    expect(verify).not.toHaveBeenCalled();
  });

  it("request_verification: all pass -> verdicts stored and the instance marked done", async () => {
    await tools.criteriaDefine(run, [
      judge("a"),
      { ...judge("b"), verify: { kind: "command", spec: "pnpm test" } },
    ]);
    await tools.ledgerWrite(run, "the ledger");
    verify.mockImplementation(
      async (input: { criteria: { id: string }[]; recordRun: (r: string) => Promise<void> }) => {
        await input.recordRun("verifier-run");
        return input.criteria.map<GoalVerdict>((c) => ({ id: c.id, passes: true, evidence: "ok" }));
      },
    );
    const out = await tools.requestVerification(run);
    expect(out.isError).toBeUndefined();
    expect(out.text).toContain("started in the background");
    await tools.whenVerificationIdle(run);
    expect(engine.wakeDirector).toHaveBeenCalledWith("g", "_");
    const input = verify.mock.calls[0]?.[0] as { evidence: string; criteria: { text: string }[] };
    expect(input.evidence).toContain("the ledger");
    expect(input.evidence).toContain("built");
    expect(input.criteria[1]?.text).toContain("pnpm test");
    expect((await store.readCriteria("g", "_")).every((c) => c.passes)).toBe(true);
    expect(engine.markDirectorDone).toHaveBeenCalledWith(
      "g",
      "_",
      expect.stringContaining("2 criteria"),
    );
    expect(engine.recordDirectorRun).toHaveBeenCalledWith("g", "_", "verifier-run");
    expect((await store.readJournal("g", "_")).some((e) => e.kind === "verify")).toBe(true);
  });

  it("request_verification: a failing criterion keeps the instance open", async () => {
    await tools.criteriaDefine(run, [judge("a"), judge("b")]);
    verify.mockResolvedValue([
      { id: "a", passes: true, evidence: "ok" },
      { id: "b", passes: false, evidence: "missing" },
    ]);
    const out = await tools.requestVerification(run);
    expect(out.text).toContain("started in the background");
    await tools.whenVerificationIdle(run);
    expect(engine.markDirectorDone).not.toHaveBeenCalled();
    expect(engine.wakeDirector).toHaveBeenCalled();
    const journal = (await store.readJournal("g", "_")).map((e) => e.text).join("\n");
    expect(journal).toContain("b: fail — missing");
    const criteria = await store.readCriteria("g", "_");
    expect(criteria.map((c) => c.passes)).toEqual([true, false]);
  });

  it("request_verification: an operator criterion is not judged and blocks done", async () => {
    await tools.criteriaDefine(run, [
      judge("a"),
      {
        id: "o",
        text: "operator ok",
        verify: { kind: "operator" as const, spec: "confirm the copy" },
      },
    ]);
    verify.mockResolvedValue([{ id: "a", passes: true, evidence: "ok" }]);
    const out = await tools.requestVerification(run);
    expect(out.text).toContain("o: needs the operator");
    await tools.whenVerificationIdle(run);
    expect(verify.mock.calls[0]?.[0].criteria.map((c: { id: string }) => c.id)).toEqual(["a"]);
    expect(engine.markDirectorDone).not.toHaveBeenCalled();
    expect((await store.readJournal("g", "_")).some((e) => e.kind === "escalate")).toBe(true);
  });

  it("request_verification: a verifier failure stores no verdict", async () => {
    await tools.criteriaDefine(run, [judge("a")]);
    verify.mockRejectedValue(new Error("limit reached"));
    const out = await tools.requestVerification(run);
    expect(out.isError).toBeUndefined();
    await tools.whenVerificationIdle(run);
    expect((await store.readCriteria("g", "_"))[0]?.passes).toBe(false);
    const journal = (await store.readJournal("g", "_")).map((e) => e.text).join("\n");
    expect(journal).toContain("limit reached");
    expect(engine.wakeDirector).toHaveBeenCalled();
  });

  it("request_verification returns at once and refuses a duplicate while one runs", async () => {
    await tools.criteriaDefine(run, [judge("a")]);
    let release: (v: GoalVerdict[]) => void = () => undefined;
    verify.mockImplementation(() => new Promise<GoalVerdict[]>((r) => (release = r)));
    const first = await tools.requestVerification(run);
    expect(first.text).toContain("started in the background");
    expect(engine.wakeDirector).not.toHaveBeenCalled();
    const second = await tools.requestVerification(run);
    expect(second.isError).toBe(true);
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(1));
    release([{ id: "a", passes: true, evidence: "ok" }]);
    await tools.whenVerificationIdle(run);
    expect(engine.markDirectorDone).toHaveBeenCalledTimes(1);
    expect(engine.wakeDirector).toHaveBeenCalledTimes(1);
  });

  it("finish_turn stores the pending turn result and floors the wake time", async () => {
    const soon = new Date(Date.now() + 60_000).toISOString();
    const out = await tools.finishTurn(run, {
      summary: "did x",
      progress: true,
      nextWakeAt: soon,
      question: "?",
    });
    expect(out.isError).toBeUndefined();
    const session = await store.readSession("g", "_");
    expect(session.lastSummary).toBe("did x");
    expect(session.pendingTurnResult).toMatchObject({ turn: 4, progress: true, question: "?" });
    expect(Date.parse(session.nextWakeAt ?? "")).toBeGreaterThan(Date.now() + 4 * 60_000);
    expect((await tools.finishTurn(run, { summary: " ", progress: false })).isError).toBe(true);
    expect(
      (await tools.finishTurn(run, { summary: "s", progress: false, nextWakeAt: "nope" })).isError,
    ).toBe(true);
  });
});
