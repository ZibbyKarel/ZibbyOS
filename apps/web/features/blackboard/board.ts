import type { BlackboardRecordView } from "@zibby/contracts";

export const BOARD_COLUMNS = ["working", "waiting", "findings", "done"] as const;
export type AgentBoardColumn = (typeof BOARD_COLUMNS)[number];

export const BOARD_WINDOWS = ["1h", "24h", "7d"] as const;
export type BoardWindow = (typeof BOARD_WINDOWS)[number];
export const DEFAULT_WINDOW: BoardWindow = "7d";

const HOUR_MS = 3_600_000;
const WINDOW_MS: Record<BoardWindow, number> = {
  "1h": HOUR_MS,
  "24h": 24 * HOUR_MS,
  "7d": 7 * 24 * HOUR_MS,
};

export const isBoardWindow = (value: string): value is BoardWindow =>
  (BOARD_WINDOWS as readonly string[]).includes(value);

/**
 * The column of a record; `null` for an answer, which lives in its thread.
 * Anything closed (answered, resolved, expired, promoted) ends in `done`.
 */
export function columnOf(record: BlackboardRecordView): AgentBoardColumn | null {
  if (record.id !== record.threadId) return null;
  const { type, status } = record;
  if (status === "resolved" || status === "expired" || status === "promoted") return "done";
  if (type === "working") return "working";
  if (type === "question" || type === "need") return status === "open" ? "waiting" : "done";
  return "findings";
}

export interface AgentBoardView {
  columns: Record<AgentBoardColumn, BlackboardRecordView[]>;
  shown: number;
  /** Cards left out because they are older than the window. */
  older: number;
}

/**
 * Sorts records into columns, latest activity first. The window limits findings and closed
 * records by their latest record or answer; running work and open asks are current state and
 * always stay.
 */
export function buildBoard(
  records: readonly BlackboardRecordView[],
  window: BoardWindow,
  now: number,
): AgentBoardView {
  const activity = new Map<string, number>();
  for (const r of records) {
    const at = Date.parse(r.createdAt);
    if (at > (activity.get(r.threadId) ?? 0)) activity.set(r.threadId, at);
  }
  const columns: AgentBoardView["columns"] = { working: [], waiting: [], findings: [], done: [] };
  let shown = 0;
  let older = 0;
  const lastOf = (r: BlackboardRecordView) => activity.get(r.id) ?? 0;
  for (const record of [...records].sort((a, b) => lastOf(b) - lastOf(a))) {
    const column = columnOf(record);
    if (!column) continue;
    const current = column === "working" || column === "waiting";
    if (!current && lastOf(record) < now - WINDOW_MS[window]) {
      older += 1;
      continue;
    }
    columns[column].push(record);
    shown += 1;
  }
  return { columns, shown, older };
}

export const threadHref = (id: string) => `/dashboard/board/thread/${encodeURIComponent(id)}`;

/**
 * The feed row of a record's author. A workflow run id matches exactly; an agent run id on a
 * record lacks the process suffix. The task id is the last resort (its latest run).
 */
export function authorRunId(
  author: { runId: string; taskId?: string },
  runs: readonly { runId: string }[],
): string | undefined {
  const run = runs.find((r) => r.runId === author.runId || r.runId.startsWith(`${author.runId}_`));
  return run?.runId ?? author.taskId;
}
