import { describe, expect, it } from "vitest";
import { authorRunId, buildBoard, columnOf } from "./board";
import { record } from "./test-records";

const NOW = Date.parse("2027-01-02T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

describe("columnOf", () => {
  it.each([
    ["working", "open", "working"],
    ["working", "resolved", "done"],
    ["question", "open", "waiting"],
    ["need", "open", "waiting"],
    ["question", "answered", "done"],
    ["need", "expired", "done"],
    ["finding", "open", "findings"],
    ["finding", "promoted", "done"],
    ["insight", "open", "findings"],
    ["insight", "expired", "done"],
  ] as const)("%s %s goes to %s", (type, status, column) => {
    expect(columnOf(record({ id: "a", type, status }))).toBe(column);
  });

  it("gives an answer no card of its own", () => {
    expect(columnOf(record({ id: "r", threadId: "q", type: "answer" }))).toBeNull();
  });
});

describe("buildBoard", () => {
  it("limits history by the window but keeps open asks and running work", () => {
    const board = buildBoard(
      [
        record({ id: "q", type: "question", createdAt: ago(50) }),
        record({ id: "w", type: "working", createdAt: ago(2) }),
        record({ id: "old", createdAt: ago(2) }),
        record({ id: "new", createdAt: ago(0.5) }),
      ],
      "1h",
      NOW,
    );
    expect(board.columns.waiting).toHaveLength(1);
    expect(board.columns.working).toHaveLength(1);
    expect(board.columns.findings.map((r) => r.id)).toEqual(["new"]);
    expect(board.older).toBe(1);
  });

  it("counts an answer as activity of its thread", () => {
    const board = buildBoard(
      [
        record({ id: "q", type: "question", status: "answered", createdAt: ago(30) }),
        record({ id: "r", threadId: "q", type: "answer", createdAt: ago(0.5) }),
      ],
      "1h",
      NOW,
    );
    expect(board.columns.done.map((r) => r.id)).toEqual(["q"]);
    expect(board.older).toBe(0);
  });
});

describe("authorRunId", () => {
  const runs = [{ runId: "wf-1" }, { runId: "builder_100_42" }, { runId: "builder_1000_7" }];

  it("matches a workflow run exactly and an agent run by prefix", () => {
    expect(authorRunId({ runId: "wf-1" }, runs)).toBe("wf-1");
    expect(authorRunId({ runId: "builder_100" }, runs)).toBe("builder_100_42");
  });

  it("falls back to the task, else nothing", () => {
    expect(authorRunId({ runId: "gone_1", taskId: "t1" }, runs)).toBe("t1");
    expect(authorRunId({ runId: "gone_1" }, runs)).toBeUndefined();
  });
});
