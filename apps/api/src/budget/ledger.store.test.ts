import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BudgetLedgerStore,
  LedgerUnreadableError,
  isoWeekDates,
  monthDates,
  pragueDate,
  pragueMidnight,
  windowResets,
} from "./ledger.store";

describe("windowResets", () => {
  it("cuts on Prague midnight, next Monday and the 1st of next month (CET)", () => {
    // Wed 2026-12-09 12:00 UTC (CET = UTC+1)
    const r = windowResets(new Date("2026-12-09T12:00:00Z"));
    expect(new Date(r.daily).toISOString()).toBe("2026-12-09T23:00:00.000Z");
    expect(new Date(r.weekly).toISOString()).toBe("2026-12-13T23:00:00.000Z");
    expect(new Date(r.monthly).toISOString()).toBe("2026-12-31T23:00:00.000Z");
  });

  it("handles the DST switch (CEST = UTC+2 before, CET after)", () => {
    // Sat 2026-10-24 21:30 UTC = 23:30 CEST; DST ends Sun 2026-10-25.
    const r = windowResets(new Date("2026-10-24T21:30:00Z"));
    expect(new Date(r.daily).toISOString()).toBe("2026-10-24T22:00:00.000Z");
    expect(new Date(r.weekly).toISOString()).toBe("2026-10-25T23:00:00.000Z");
    expect(new Date(r.monthly).toISOString()).toBe("2026-10-31T23:00:00.000Z");
    expect(pragueMidnight("2026-07-01")).toBe(Date.parse("2026-06-30T22:00:00Z"));
  });

  it("a Sunday late-evening resets weekly at the coming Monday", () => {
    const r = windowResets(new Date("2026-12-13T22:30:00Z")); // Sun 23:30 CET
    expect(r.weekly).toBe(r.daily);
  });
});

describe("pragueDate", () => {
  it("cuts the day on the Europe/Prague calendar, not UTC", () => {
    // 23:30 UTC on 2026-06-12 is 01:30 the next day in Prague (summer, UTC+2).
    expect(pragueDate(new Date("2026-06-12T23:30:00.000Z"))).toBe("2026-06-13");
    expect(pragueDate(new Date("2026-06-12T08:00:00.000Z"))).toBe("2026-06-12");
  });
});

describe("isoWeekDates", () => {
  it("returns Monday..date inclusive for a mid-week day", () => {
    const dates = isoWeekDates("2026-06-12"); // a Friday
    expect(dates[0]).toBe("2026-06-08"); // Monday
    expect(dates[dates.length - 1]).toBe("2026-06-12");
    expect(dates).toHaveLength(5);
  });

  it("starts on a Monday (UTCDay === 1)", () => {
    const first = isoWeekDates("2026-06-12")[0]!;
    expect(new Date(`${first}T00:00:00.000Z`).getUTCDay()).toBe(1);
  });

  it("spans a year boundary correctly", () => {
    const dates = isoWeekDates("2027-01-01"); // Friday → week starts 2026-12-28
    expect(dates[0]).toBe("2026-12-28");
    expect(dates).toContain("2027-01-01");
  });

  it("returns a single day for a Monday", () => {
    expect(isoWeekDates("2026-06-08")).toEqual(["2026-06-08"]);
  });
});

describe("monthDates", () => {
  it("returns 1st..date inclusive within the month", () => {
    const dates = monthDates("2026-06-12");
    expect(dates[0]).toBe("2026-06-01");
    expect(dates[dates.length - 1]).toBe("2026-06-12");
    expect(dates).toHaveLength(12);
  });

  it("returns a single day for the 1st", () => {
    expect(monthDates("2026-06-01")).toEqual(["2026-06-01"]);
  });

  it("does not bleed into an adjacent month", () => {
    expect(monthDates("2026-07-03")).toEqual(["2026-07-01", "2026-07-02", "2026-07-03"]);
  });
});

describe("BudgetLedgerStore", () => {
  let dir: string;
  let store: BudgetLedgerStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "budget-ledger-"));
    store = new BudgetLedgerStore(dir);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("counts only the matching project on a given day", async () => {
    const now = new Date("2026-06-12T08:00:00.000Z");
    await store.record(
      { at: now.toISOString(), projectId: "alpha", runRef: "r1", kind: "agent" },
      now,
    );
    await store.record(
      { at: now.toISOString(), projectId: "alpha", runRef: "r2", kind: "agent" },
      now,
    );
    await store.record(
      { at: now.toISOString(), projectId: "beta", runRef: "r3", kind: "agent" },
      now,
    );
    expect(await store.countDaily("alpha", now)).toBe(2);
    expect(await store.countDaily("beta", now)).toBe(1);
    expect(await store.countDaily("gamma", now)).toBe(0);
  });

  it("a record from another day does not count toward today", async () => {
    const yesterday = new Date("2026-06-11T08:00:00.000Z");
    const today = new Date("2026-06-12T08:00:00.000Z");
    await store.record(
      { at: yesterday.toISOString(), projectId: "alpha", runRef: "r1", kind: "agent" },
      yesterday,
    );
    expect(await store.countDaily("alpha", today)).toBe(0);
  });

  it("weekly count spans the ISO week", async () => {
    const mon = new Date("2026-06-08T08:00:00.000Z");
    const fri = new Date("2026-06-12T08:00:00.000Z");
    await store.record(
      { at: mon.toISOString(), projectId: "alpha", runRef: "r1", kind: "agent" },
      mon,
    );
    await store.record(
      { at: fri.toISOString(), projectId: "alpha", runRef: "r2", kind: "agent" },
      fri,
    );
    expect(await store.countWeekly("alpha", fri)).toBe(2);
  });

  it("monthly count spans the calendar month, excluding the prior month", async () => {
    const may = new Date("2026-05-31T08:00:00.000Z");
    const jun1 = new Date("2026-06-01T08:00:00.000Z");
    const jun12 = new Date("2026-06-12T08:00:00.000Z");
    await store.record(
      { at: may.toISOString(), projectId: "alpha", runRef: "r0", kind: "agent" },
      may,
    );
    await store.record(
      { at: jun1.toISOString(), projectId: "alpha", runRef: "r1", kind: "agent" },
      jun1,
    );
    await store.record(
      { at: jun12.toISOString(), projectId: "alpha", runRef: "r2", kind: "agent" },
      jun12,
    );
    expect(await store.countMonthly("alpha", jun12)).toBe(2); // May run excluded
  });

  it("a missing day file reads as zero (fresh install)", async () => {
    expect(await store.countDaily("alpha", new Date("2026-06-12T08:00:00.000Z"))).toBe(0);
  });

  it("skips a torn/garbage line, counting the rest", async () => {
    const now = new Date("2026-06-12T08:00:00.000Z");
    await store.record(
      { at: now.toISOString(), projectId: "alpha", runRef: "r1", kind: "agent" },
      now,
    );
    const file = path.join(dir, `${pragueDate(now)}.jsonl`);
    await fs.appendFile(file, "{ this is not json\n", "utf8");
    await store.record(
      { at: now.toISOString(), projectId: "alpha", runRef: "r2", kind: "agent" },
      now,
    );
    expect(await store.countDaily("alpha", now)).toBe(2);
  });

  it("throws LedgerUnreadableError when the dir is a file (fail-closed signal)", async () => {
    const filePath = path.join(dir, "not-a-dir");
    await fs.writeFile(filePath, "x");
    const broken = new BudgetLedgerStore(filePath);
    await expect(
      broken.countDaily("alpha", new Date("2026-06-12T08:00:00.000Z")),
    ).rejects.toThrow();
  });
});

describe("BudgetLedgerStore — cost lines (Phase 12)", () => {
  let dir: string;
  let store: BudgetLedgerStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "budget-ledger-cost-"));
    store = new BudgetLedgerStore(dir);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("a mixed file counts only dispatch lines but sums only cost lines", async () => {
    const now = new Date("2026-06-12T08:00:00.000Z");
    await store.record(
      { at: now.toISOString(), projectId: "alpha", runRef: "r1", kind: "agent" },
      now,
    );
    await store.record(
      { at: now.toISOString(), projectId: "alpha", runRef: "r2", kind: "agent" },
      now,
    );
    await store.recordCost(
      { at: now.toISOString(), projectId: "alpha", runRef: "r1", kind: "agent", costUsd: 0.5 },
      now,
    );
    await store.recordCost(
      { at: now.toISOString(), projectId: "alpha", runRef: "r2", kind: "agent", costUsd: 1.25 },
      now,
    );

    // Run count is unaffected by the cost lines sharing the same file.
    expect(await store.countDaily("alpha", now)).toBe(2);
    // Cost sum only reads the cost lines, and reports the denominator for the average.
    expect(await store.sumCostDaily("alpha", now)).toEqual({ sum: 1.75, count: 2 });
  });

  it("sumCostForTasks sums only the given tasks' cost lines across the days since", async () => {
    const day1 = new Date("2026-06-11T08:00:00.000Z");
    const day2 = new Date("2026-06-12T08:00:00.000Z");
    const line = (taskId: string, costUsd: number) => ({
      at: day1.toISOString(),
      projectId: "alpha",
      taskId,
      runRef: `r-${taskId}`,
      kind: "agent",
      costUsd,
    });
    await store.recordCost(line("t1", 0.5), day1);
    await store.recordCost(line("t2", 1), day2);
    await store.recordCost(line("other", 9), day2);
    await store.record({ at: day2.toISOString(), taskId: "t1", runRef: "r", kind: "agent" }, day2);
    expect(await store.sumCostForTasks(["t1", "t2"], day1, day2)).toBe(1.5);
    expect(await store.sumCostForTasks(["t1", "t2"], day2, day2)).toBe(1);
    expect(await store.sumCostForTasks([], day1, day2)).toBe(0);
  });

  it("sums to zero with a zero denominator when no cost line exists yet", async () => {
    const now = new Date("2026-06-12T08:00:00.000Z");
    await store.record(
      { at: now.toISOString(), projectId: "alpha", runRef: "r1", kind: "agent" },
      now,
    );
    expect(await store.sumCostDaily("alpha", now)).toEqual({ sum: 0, count: 0 });
  });

  it("does not count another project's cost line", async () => {
    const now = new Date("2026-06-12T08:00:00.000Z");
    await store.recordCost(
      { at: now.toISOString(), projectId: "beta", runRef: "r1", kind: "agent", costUsd: 9 },
      now,
    );
    expect(await store.sumCostDaily("alpha", now)).toEqual({ sum: 0, count: 0 });
  });

  it("weekly cost sum spans the ISO week", async () => {
    const mon = new Date("2026-06-08T08:00:00.000Z");
    const fri = new Date("2026-06-12T08:00:00.000Z");
    await store.recordCost(
      { at: mon.toISOString(), projectId: "alpha", runRef: "r1", kind: "agent", costUsd: 1 },
      mon,
    );
    await store.recordCost(
      { at: fri.toISOString(), projectId: "alpha", runRef: "r2", kind: "agent", costUsd: 2 },
      fri,
    );
    expect(await store.sumCostWeekly("alpha", fri)).toEqual({ sum: 3, count: 2 });
  });

  it("monthly cost sum excludes the prior month", async () => {
    const may = new Date("2026-05-31T08:00:00.000Z");
    const jun12 = new Date("2026-06-12T08:00:00.000Z");
    await store.recordCost(
      { at: may.toISOString(), projectId: "alpha", runRef: "r0", kind: "agent", costUsd: 10 },
      may,
    );
    await store.recordCost(
      { at: jun12.toISOString(), projectId: "alpha", runRef: "r1", kind: "agent", costUsd: 2 },
      jun12,
    );
    expect(await store.sumCostMonthly("alpha", jun12)).toEqual({ sum: 2, count: 1 });
  });

  it("fails closed: an unreadable ledger dir throws on a cost sum too", async () => {
    const filePath = path.join(dir, "not-a-dir");
    await fs.writeFile(filePath, "x");
    const broken = new BudgetLedgerStore(filePath);
    await expect(
      broken.sumCostDaily("alpha", new Date("2026-06-12T08:00:00.000Z")),
    ).rejects.toThrow();
  });

  it("a continued run adds only what it spent since its last line, in every window", async () => {
    const mon = new Date("2026-06-08T08:00:00.000Z");
    const tue = new Date("2026-06-09T08:00:00.000Z");
    const line = (runRef: string, costUsd: number) => ({
      at: mon.toISOString(),
      projectId: "alpha",
      taskId: "t1",
      runRef,
      kind: "agent",
      costUsd,
    });
    await store.recordCost(line("r1", 1), mon);
    await store.recordCost(line("r1", 3), mon);
    await store.recordCost(line("r1", 7), tue);
    await store.recordCost(line("r2", 2), tue);
    expect(await store.sumCostDaily("alpha", mon)).toEqual({ sum: 3, count: 1 });
    // The part spent on Monday stays in Monday's window.
    expect(await store.sumCostDaily("alpha", tue)).toEqual({ sum: 6, count: 2 });
    expect(await store.sumCostWeekly("alpha", tue)).toEqual({ sum: 9, count: 2 });
    expect(await store.sumCostForTasks(["t1"], mon, tue)).toBe(9);
    expect(await store.sumCostForTasks(["t1"], tue, tue)).toBe(6);
  });

  it("a run whose cost counter started over counts the new line in full", async () => {
    const now = new Date("2026-06-12T08:00:00.000Z");
    const line = { at: now.toISOString(), projectId: "alpha", runRef: "r1", kind: "agent" };
    await store.recordCost({ ...line, costUsd: 5 }, now);
    await store.recordCost({ ...line, costUsd: 2 }, now);
    expect((await store.sumCostDaily("alpha", now)).sum).toBe(7);
  });

  it("ticketSpendUsd counts a continued run once (the largest line per run)", async () => {
    const day1 = new Date("2026-06-11T08:00:00.000Z");
    const day2 = new Date("2026-06-12T08:00:00.000Z");
    const line = (taskId: string, runRef: string, costUsd: number) => ({
      at: day1.toISOString(),
      taskId,
      runRef,
      kind: "agent",
      costUsd,
    });
    await store.recordCost(line("t1", "r1", 1), day1);
    await store.recordCost(line("t1", "r1", 1.5), day1);
    await store.recordCost(line("t1", "r2", 2), day2);
    await store.recordCost(line("t9", "r9", 7), day2);
    expect(await store.ticketSpendUsd(["t1"], day1, day2)).toBe(3.5);
  });

  it("ticketSpendUsd fails closed on an unreadable ledger", async () => {
    const filePath = path.join(dir, "not-a-dir");
    await fs.writeFile(filePath, "x");
    const now = new Date("2026-06-12T08:00:00.000Z");
    await expect(new BudgetLedgerStore(filePath).ticketSpendUsd(["t1"], now, now)).rejects.toThrow(
      LedgerUnreadableError,
    );
  });
});
