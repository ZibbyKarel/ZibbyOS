import type { RoadmapItem, TaskRunStatus } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { boardColumn } from "./board-column";
import type { PhaseRole } from "./phase-role";

interface Row {
  row: number;
  item: Partial<RoadmapItem>;
  runStatus?: TaskRunStatus;
  role?: PhaseRole;
  routingPending?: boolean;
  expected: ReturnType<typeof boardColumn>;
}

const needsRun = { column: "needs-you", needsYou: "run" } as const;

const requested = (change: "done" | "wont-do" | "duplicate") => ({
  change,
  reason: "r",
  runId: "run-1",
  taskId: "task-1",
  at: "2026-07-28T00:00:00.000Z",
});

// The spec's table, in its order.
const ROWS: Row[] = [
  {
    row: 1,
    item: { lifecycle: "triage" },
    expected: { column: "needs-you", needsYou: "triage" },
  },
  { row: 2, item: { lifecycle: "archived" }, expected: null },
  { row: 3, item: { lifecycle: "done" }, expected: { column: "done" } },
  { row: 3, item: { lifecycle: "archived", resolution: "wont-do" }, expected: { column: "done" } },
  ...(["wont-do", "duplicate"] as const).map((change) => ({
    row: 4,
    item: { lifecycle: "failed" as const, requestedChange: requested(change) },
    expected: { column: "needs-you", needsYou: "close-request" } as const,
  })),
  {
    row: 5,
    item: { lifecycle: "failed", requestedChange: requested("done") },
    expected: { column: "needs-you", needsYou: "failed" },
  },
  {
    row: 11,
    item: { lifecycle: "running", requestedChange: requested("wont-do") },
    expected: { column: "in-progress" },
  },
  {
    row: 5,
    item: { lifecycle: "failed" },
    expected: { column: "needs-you", needsYou: "failed" },
  },
  { row: 6, item: { lifecycle: "awaiting-merge" }, expected: { column: "awaiting-merge" } },
  {
    row: 7,
    item: { lifecycle: "enqueued" },
    routingPending: true,
    expected: { column: "needs-you", needsYou: "routing" },
  },
  ...(["awaiting-approval", "parked", "paused", "held", "error", "interrupted"] as const).map(
    (runStatus) => ({
      row: 8,
      item: { lifecycle: "running" as const },
      runStatus,
      role: "review" as const,
      expected: needsRun,
    }),
  ),
  {
    row: 9,
    item: { lifecycle: "running" },
    runStatus: "running",
    role: "testing",
    expected: { column: "testing" },
  },
  {
    row: 10,
    item: { lifecycle: "running" },
    runStatus: "running",
    role: "review",
    expected: { column: "review" },
  },
  { row: 11, item: { lifecycle: "running" }, expected: { column: "in-progress" } },
  { row: 11, item: { lifecycle: "external" }, expected: { column: "in-progress" } },
  { row: 12, item: { lifecycle: "todo" }, expected: { column: "todo" } },
  { row: 12, item: { lifecycle: "enqueued" }, expected: { column: "todo" } },
];

describe("boardColumn", () => {
  it.each(ROWS)("row $row: $item.lifecycle", (row) => {
    expect(
      boardColumn({
        item: row.item as RoadmapItem,
        runStatus: row.runStatus,
        role: row.role ?? "work",
        routingPending: row.routingPending ?? false,
      }),
    ).toEqual(row.expected);
  });
});
