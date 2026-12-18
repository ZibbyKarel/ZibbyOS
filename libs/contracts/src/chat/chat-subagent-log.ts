import type { ChatSubagentEntry, ChatSubagentLog } from "./chat.schema";

/** Most entries one subagent log keeps; a runaway subagent cannot bloat the transcript. */
export const SUBAGENT_LOG_CAP = 2000;
/** Most characters one text entry keeps (the tail), so merging cannot sidestep the entry cap. */
export const SUBAGENT_TEXT_CAP = 64 * 1024;

/**
 * Append one entry to the log of the subagent spawned by `parentCallId` (created on first
 * sight, in arrival order). A text entry right after a text entry is merged into it (the CLI
 * sends whole blocks, so they are joined with a blank line). Past `cap` the oldest entries are
 * dropped and the log is marked `truncated`; a text entry longer than {@link SUBAGENT_TEXT_CAP}
 * keeps only its tail (also `truncated`). Returns a new array; `logs` is not mutated.
 * Shared: the API persists logs with it and the web mirrors the live SSE stream with it.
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
  let clipped = false;
  if (entry.kind === "text") {
    const merge = last?.kind === "text";
    let text = merge ? `${last.text}\n\n${entry.text}` : entry.text;
    if (text.length > SUBAGENT_TEXT_CAP) {
      text = text.slice(-SUBAGENT_TEXT_CAP);
      clipped = true;
    }
    entries = [...(merge ? current.entries.slice(0, -1) : current.entries), { kind: "text", text }];
  } else {
    entries = [...current.entries, entry];
  }
  let next: ChatSubagentLog = { ...current, entries, ...(clipped ? { truncated: true } : {}) };
  if (entries.length > cap) {
    next = { ...next, entries: entries.slice(entries.length - cap), truncated: true };
  }
  if (index === -1) return [...logs, next];
  const copy = logs.slice();
  copy[index] = next;
  return copy;
}
