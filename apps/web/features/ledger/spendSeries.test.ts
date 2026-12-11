import type { TaskRun } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { ledgerRows, spendBreakdownToday, spendByDay } from "./spendSeries";

const NOW = new Date("2026-12-11T12:00:00Z");

function run(over: Partial<TaskRun>): TaskRun {
  return {
    runId: "r",
    kind: "agent",
    owner: "coder",
    status: "done",
    pct: 100,
    title: "",
    prompt: "",
    project: "",
    startedAt: "2026-12-11T08:00:00Z",
    logBase: "agents",
    ...over,
  } as TaskRun;
}

describe("spendByDay", () => {
  it("buckets spend per UTC day, oldest first, with empty days at zero", () => {
    const series = spendByDay(
      [
        run({ costUsd: 1, startedAt: "2026-12-11T01:00:00Z" }),
        run({ costUsd: 2.5, startedAt: "2026-12-11T23:00:00Z" }),
        run({ costUsd: 4, startedAt: "2026-12-09T10:00:00Z" }),
        run({ costUsd: 9, startedAt: "2026-11-01T10:00:00Z" }),
        run({ startedAt: "2026-12-10T10:00:00Z" }),
      ],
      3,
      NOW,
    );
    expect(series).toEqual([
      { day: "2026-12-09", spendUsd: 4 },
      { day: "2026-12-10", spendUsd: 0 },
      { day: "2026-12-11", spendUsd: 3.5 },
    ]);
  });
});

describe("spendBreakdownToday", () => {
  const runs = [
    run({ costUsd: 1, engine: "opencode", projectId: "p_web" }),
    run({ costUsd: 3, projectId: "p_api" }),
    run({ costUsd: 2, engine: "opencode", projectId: "p_api" }),
    run({ costUsd: 5, startedAt: "2026-12-10T08:00:00Z" }),
    run({ costUsd: 0, engine: "opencode" }),
    run({ costUsd: 4, engine: "opencode" }),
  ];

  it("groups today's spend by engine (absent = claude), largest first", () => {
    expect(spendBreakdownToday(runs, "engine", NOW)).toEqual([
      { name: "opencode", spendUsd: 7 },
      { name: "claude", spendUsd: 3 },
    ]);
  });

  it("groups today's spend by project, leaving out runs without one", () => {
    expect(spendBreakdownToday(runs, "project", NOW)).toEqual([
      { name: "p_api", spendUsd: 5 },
      { name: "p_web", spendUsd: 1 },
    ]);
  });
});

describe("ledgerRows", () => {
  it("keeps only runs that cost something, newest first, capped", () => {
    const rows = ledgerRows(
      [
        run({ runId: "a", costUsd: 1, startedAt: "2026-12-10T08:00:00Z" }),
        run({ runId: "b", costUsd: 0 }),
        run({ runId: "c", costUsd: 2, startedAt: "2026-12-11T09:00:00Z" }),
        run({ runId: "d", costUsd: 3, startedAt: "2026-12-09T09:00:00Z" }),
      ],
      2,
    );
    expect(rows.map((r) => r.runId)).toEqual(["c", "a"]);
  });
});
