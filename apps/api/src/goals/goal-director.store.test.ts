import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  GOAL_CRITERIA_MAX,
  GOAL_JOURNAL_VIEW_MAX,
  GOAL_LEDGER_MAX_CHARS,
  type GoalJournalEntry,
} from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CriterionInput,
  GoalCriteriaError,
  GoalDirectorStore,
  JOURNAL_MAX_LINES,
} from "./goal-director.store";
import { InvalidGoalIdError } from "./goals.errors";

const NOW = "2026-12-09T00:00:00.000Z";
const crit = (id: string, text = `text ${id}`): CriterionInput => ({
  id,
  text,
  verify: { kind: "judge", spec: "check it" },
});
const entry = (turn: number, text = `t${turn}`): GoalJournalEntry => ({
  ts: NOW,
  turn,
  kind: "turn",
  text,
});

describe("GoalDirectorStore", () => {
  let dir: string;
  let store: GoalDirectorStore;
  const instDir = () => path.join(dir, "state", "g", "director", "_");

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "goal-director-"));
    store = new GoalDirectorStore(dir);
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it("adds criteria, updates unpassed ones, never removes", async () => {
    expect(await store.readCriteria("g", "_")).toEqual([]);
    await store.defineCriteria("g", "_", [crit("a"), crit("b")]);
    const next = await store.defineCriteria("g", "_", [crit("a", "new text"), crit("c")]);
    expect(next.map((c) => [c.id, c.text])).toEqual([
      ["a", "new text"],
      ["b", "text b"],
      ["c", "text c"],
    ]);
    expect(await store.readCriteria("g", "_")).toEqual(next);
  });

  it("protects passed criteria and the cap, writing nothing on rejection", async () => {
    await store.defineCriteria("g", "_", [crit("a")]);
    await store.recordVerdicts("g", "_", [{ id: "a", passes: true, evidence: "ok" }], NOW);
    await expect(store.defineCriteria("g", "_", [crit("a", "changed")])).rejects.toMatchObject({
      reason: "passed-immutable",
    });
    // identical re-definition is fine and keeps the verdict
    const same = await store.defineCriteria("g", "_", [crit("a")]);
    expect(same[0]).toMatchObject({ passes: true, evidence: "ok" });

    const many = Array.from({ length: GOAL_CRITERIA_MAX }, (_, i) => crit(`x${i}`));
    await expect(store.defineCriteria("g", "_", many)).rejects.toBeInstanceOf(GoalCriteriaError);
    expect(await store.readCriteria("g", "_")).toHaveLength(1);
  });

  it("recordVerdicts is the only writer of passes/evidence and ignores unknown ids", async () => {
    await store.defineCriteria("g", "_", [crit("a"), crit("b")]);
    const res = await store.recordVerdicts(
      "g",
      "_",
      [
        { id: "a", passes: true, evidence: "proof" },
        { id: "zzz", passes: true },
      ],
      NOW,
    );
    expect(res.find((c) => c.id === "a")).toMatchObject({
      passes: true,
      evidence: "proof",
      checkedAt: NOW,
    });
    expect(res.find((c) => c.id === "b")?.passes).toBe(false);
    expect(res).toHaveLength(2);
  });

  it("resetVerdicts clears passes, evidence and checkedAt but keeps text and verify", async () => {
    await store.defineCriteria("g", "_", [
      { id: "a", text: "A", verify: { kind: "operator", spec: "ask" } },
      { id: "b", text: "B", verify: { kind: "judge", spec: "check" } },
    ]);
    await store.recordVerdicts(
      "g",
      "_",
      [{ id: "a", passes: true, evidence: "ok" }],
      "2026-01-01T00:00:00.000Z",
    );
    expect(await store.resetVerdicts("g", "_")).toBe(2);
    const after = await store.readCriteria("g", "_");
    expect(after).toEqual([
      { id: "a", text: "A", verify: { kind: "operator", spec: "ask" }, passes: false },
      { id: "b", text: "B", verify: { kind: "judge", spec: "check" }, passes: false },
    ]);
    expect(await store.resetVerdicts("g", "other")).toBe(0);
  });

  it("reads an empty ledger and truncates an oversized one with a marker", async () => {
    expect(await store.readLedger("g", "_")).toBe("");
    await store.writeLedger("g", "_", "hello");
    expect(await store.readLedger("g", "_")).toBe("hello");
    const stored = await store.writeLedger("g", "_", "x".repeat(GOAL_LEDGER_MAX_CHARS + 500));
    expect(stored.length).toBeLessThanOrEqual(GOAL_LEDGER_MAX_CHARS);
    expect(stored).toContain("truncated");
    expect(await store.readLedger("g", "_")).toBe(stored);
  });

  it("journals newest-first, skips corrupt lines, validates entries", async () => {
    await store.appendJournal("g", "_", entry(1));
    await fs.appendFile(path.join(instDir(), "journal.jsonl"), "{broken\n");
    await store.appendJournal("g", "_", entry(2));
    const read = await store.readJournal("g", "_");
    expect(read.map((e) => e.turn)).toEqual([2, 1]);
    expect((await store.readJournal("g", "_", 1)).map((e) => e.turn)).toEqual([2]);
    await expect(
      store.appendJournal("g", "_", { ...entry(3), kind: "nope" } as unknown as GoalJournalEntry),
    ).rejects.toThrow();
    expect(await store.readJournal("nobody", "_")).toEqual([]);
  });

  it("rewrites an oversized journal to its last lines", async () => {
    const file = path.join(instDir(), "journal.jsonl");
    await fs.mkdir(instDir(), { recursive: true });
    const lines = Array.from({ length: JOURNAL_MAX_LINES }, (_, i) => JSON.stringify(entry(i)));
    await fs.writeFile(file, `${lines.join("\n")}\n`);
    await store.appendJournal("g", "_", entry(99999));
    const raw = (await fs.readFile(file, "utf8")).split("\n").filter(Boolean);
    expect(raw).toHaveLength(JOURNAL_MAX_LINES);
    expect(JSON.parse(raw[0] ?? "").turn).toBe(1);
    expect((await store.readJournal("g", "_", 1))[0]?.turn).toBe(99999);
  });

  it("session defaults when missing or corrupt, and updates atomically", async () => {
    const def = await store.readSession("g", "_");
    expect(def).toMatchObject({
      turn: 0,
      turnsThisCycle: 0,
      stall: 0,
      replans: 0,
      modelLevel: 0,
      pendingOperatorNotes: [],
    });
    await store.updateSession("g", "_", (s) => {
      s.turn = 3;
      s.pendingOperatorNotes.push("hi");
    });
    expect(await store.readSession("g", "_")).toMatchObject({
      turn: 3,
      pendingOperatorNotes: ["hi"],
    });
    await fs.writeFile(path.join(instDir(), "session.json"), "{nope");
    expect((await store.readSession("g", "_")).turn).toBe(0);
  });

  it("serialises concurrent session updates", async () => {
    await Promise.all(
      Array.from({ length: 10 }, () =>
        store.updateSession("g", "_", (s) => {
          s.turn += 1;
        }),
      ),
    );
    expect((await store.readSession("g", "_")).turn).toBe(10);
  });

  it("builds a view and removes a goal's director files", async () => {
    await store.defineCriteria("g", "_", [crit("a")]);
    await store.writeLedger("g", "_", "ledger");
    for (let i = 0; i < GOAL_JOURNAL_VIEW_MAX + 5; i++) {
      await store.appendJournal("g", "_", entry(i));
    }
    const view = await store.view("g", "_");
    expect(view.criteria).toHaveLength(1);
    expect(view.ledger).toBe("ledger");
    expect(view.journal).toHaveLength(GOAL_JOURNAL_VIEW_MAX);
    expect(view.journal[0]?.turn).toBe(GOAL_JOURNAL_VIEW_MAX + 4);
    expect(view.session.turn).toBe(0);
    await store.removeGoal("g");
    await store.removeGoal("g");
    expect(await store.readCriteria("g", "_")).toEqual([]);
  });

  it("sanitizes instance keys and rejects invalid goal ids", async () => {
    await store.writeLedger("g", "../../evil/x", "a");
    expect(await store.readLedger("g", ".._.._evil_x")).toBe("a");
    await store.writeLedger("g", "..", "b");
    expect(await store.readLedger("g", "_")).toBe("b");
    await expect(fs.stat(path.join(dir, "evil"))).rejects.toThrow();
    await expect(store.readCriteria("../x", "_")).rejects.toBeInstanceOf(InvalidGoalIdError);
  });
});
