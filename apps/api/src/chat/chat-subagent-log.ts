import type { ChatSubagentEntry, ChatSubagentLog } from "@zibby/contracts";

/** Most entries one subagent log keeps; a runaway subagent cannot bloat the transcript. */
export const SUBAGENT_LOG_CAP = 2000;

/**
 * Append one entry to the log of the subagent spawned by `parentCallId` (created on first
 * sight, in arrival order). A text entry right after a text entry is merged into it (the CLI
 * sends whole blocks, so they are joined with a blank line). Past `cap` the oldest entries are
 * dropped and the log is marked `truncated`. Returns a new array; `logs` is not mutated.
 */
export function appendSubagentEntry(
  logs: ChatSubagentLog[],
  parentCallId: string,
  entry: ChatSubagentEntry,
  cap = SUBAGENT_LOG_CAP,
): ChatSubagentLog[] {
  const index = logs.findIndex((log) => log.callId === parentCallId);
  const current = logs[index] ?? { callId: parentCallId, entries: [] };
  const last = current.entries.at(-1);
  let entries: ChatSubagentEntry[];
  if (entry.kind === "text" && last?.kind === "text") {
    entries = [
      ...current.entries.slice(0, -1),
      { kind: "text", text: `${last.text}\n\n${entry.text}` },
    ];
  } else {
    entries = [...current.entries, entry];
  }
  let next: ChatSubagentLog = { ...current, entries };
  if (entries.length > cap) {
    next = { ...next, entries: entries.slice(entries.length - cap), truncated: true };
  }
  if (index === -1) return [...logs, next];
  const copy = logs.slice();
  copy[index] = next;
  return copy;
}
