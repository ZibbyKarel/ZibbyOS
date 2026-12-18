/**
 * Pure parser for the `claude` CLI `--output-format stream-json
 * --include-partial-messages` event stream. Maps one raw JSONL line to zero or
 * more normalized chat events. Kept side-effect-free so it is unit-tested against
 * the real CLI shapes without spawning a process (the engine just feeds it lines).
 *
 * Event shapes (CLI 2.1.186), confirmed by spike:
 *  - {"type":"system","subtype":"init","session_id":"…"}                → session
 *  - {"type":"stream_event","event":{"type":"content_block_delta",
 *       "delta":{"type":"text_delta","text":"…"}}}                      → delta
 *    (thinking blocks emit thinking_delta/signature_delta, tool blocks
 *     input_json_delta — filtering on text_delta yields only visible text)
 *  - {"type":"assistant","message":{"content":[{"type":"tool_use",…}]}} → tool
 *  - {"type":"assistant","message":{"model":"…","usage":{input_tokens,
 *       cache_read_input_tokens,cache_creation_input_tokens,…}},
 *       "parent_tool_use_id":null}                                      → usage
 *    (top-level only: subagent lines carry a non-null parent_tool_use_id; the
 *     last one of a turn is the session's context fill)
 *  - {"type":"result","result":"…","is_error":false,
 *       "modelUsage":{"<model>":{"contextWindow":N}}}                   → done
 *  - {"type":"result","is_error":true}                                  → error
 *  - {"type":"system","subtype":"compact_boundary",…}  (`/compact`)     → compact
 *  - {"type":"user","message":{"content":[{"type":"tool_result",
 *       "tool_use_id":"…","is_error":…}]},"parent_tool_use_id":null}   → tool_result
 *  - {"type":"system","subtype":"task_started","tool_use_id":"…",
 *       "is_backgrounded":true}                                         → subagent_background
 *  - {"type":"system","subtype":"task_notification","tool_use_id":"…",
 *       "status":"completed"}                                           → subagent_finished
 *    (a backgrounded Agent's tool_result arrives at launch; the notification is its end)
 *
 * Subagent lines (CLI 2.1.351, captured): any line with a string `parent_tool_use_id`
 * (= the spawning Agent/Task call's id) belongs to that subagent and yields ONLY subagent
 * events, never a top-level delta/tool/usage. The CLI streams no partial deltas for a
 * subagent: its text arrives as whole `assistant` text blocks, its tool calls as
 * `assistant` tool_use blocks and their results as `user` tool_result blocks.
 */

import type { ChatSubagentEntry } from "@zibby/contracts";

export type ChatStreamEvent =
  | { type: "session"; sessionId: string }
  /** `block`: a whole text part (opencode), joined to earlier text with a blank line. */
  | { type: "delta"; text: string; block?: boolean }
  /** `failed`: the call was blocked or errored (opencode reports tool calls finished). */
  | { type: "tool"; name: string; input: unknown; id: string; failed?: boolean }
  /** Prompt size (input + cache read + cache creation) of one top-level model call. */
  | { type: "usage"; contextTokens: number; model?: string }
  /** `contextWindows`: per-model window from the result's `modelUsage` (claude only). */
  | { type: "done"; text: string; contextWindows?: Record<string, number> }
  | { type: "error"; message: string }
  /** The CLI compacted the session's context (`/compact` or auto-compaction). */
  | { type: "compact" }
  /** A top-level tool call finished (claude `tool_result`, keyed by the tool_use id). */
  | { type: "tool_result"; id: string; failed: boolean }
  /** A subagent's text block or tool call; `toolId` = the tool_use id of a tool entry. */
  | { type: "subagent"; parentCallId: string; entry: ChatSubagentEntry; toolId?: string }
  /** A spawned subagent runs in the background: its tool_result only means "launched". */
  | { type: "subagent_background"; id: string }
  /** A background task ended (`failed` unless its status is `completed`). */
  | { type: "subagent_finished"; id: string; failed: boolean }
  /** A subagent's tool call finished (the entry's name is resolved from `toolId` downstream). */
  | { type: "subagent_result"; parentCallId: string; toolId: string; failed: boolean };

/** Input keys that name what a tool call does, in preference order (subagent tool summaries). */
const SUMMARY_KEYS = ["description", "command", "file_path", "pattern", "url", "query"];
const SUMMARY_MAX = 200;

/** A short human label for a tool call's input (e.g. the Bash `description`), if any. */
export function toolInputSummary(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  for (const key of SUMMARY_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, SUMMARY_MAX);
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseChatStreamLine(line: string): ChatStreamEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];

  const type = parsed["type"];

  const parentCallId = parsed["parent_tool_use_id"];
  if (typeof parentCallId === "string" && parentCallId) {
    return parseSubagentLine(parsed, parentCallId);
  }

  if (type === "system" && parsed["subtype"] === "init") {
    const sessionId = parsed["session_id"];
    return typeof sessionId === "string" ? [{ type: "session", sessionId }] : [];
  }

  const toolUseId = parsed["tool_use_id"];
  if (type === "system" && typeof toolUseId === "string" && toolUseId) {
    if (parsed["subtype"] === "task_started" && parsed["is_backgrounded"] === true) {
      return [{ type: "subagent_background", id: toolUseId }];
    }
    if (parsed["subtype"] === "task_notification") {
      // ponytail: only "completed" was observed; any other status is treated as a failure.
      return [
        { type: "subagent_finished", id: toolUseId, failed: parsed["status"] !== "completed" },
      ];
    }
  }

  if (type === "system" && parsed["subtype"] === "compact_boundary") {
    return [{ type: "compact" }];
  }

  if (type === "stream_event") {
    const event = parsed["event"];
    if (!isRecord(event) || event["type"] !== "content_block_delta") return [];
    const delta = event["delta"];
    if (!isRecord(delta) || delta["type"] !== "text_delta") return [];
    const text = delta["text"];
    return typeof text === "string" && text.length > 0 ? [{ type: "delta", text }] : [];
  }

  if (type === "assistant") {
    const message = parsed["message"];
    if (!isRecord(message)) return [];
    const content = message["content"];
    if (!Array.isArray(content)) return [];
    const tools: ChatStreamEvent[] = [];
    const usage = message["usage"];
    if (isRecord(usage)) {
      const n = (k: string): number => (typeof usage[k] === "number" ? (usage[k] as number) : 0);
      tools.push({
        type: "usage",
        contextTokens:
          n("input_tokens") + n("cache_read_input_tokens") + n("cache_creation_input_tokens"),
        ...(typeof message["model"] === "string" ? { model: message["model"] } : {}),
      });
    }
    for (const block of content) {
      if (isRecord(block) && block["type"] === "tool_use" && typeof block["name"] === "string") {
        const id = typeof block["id"] === "string" ? block["id"] : "";
        tools.push({ type: "tool", name: block["name"], input: block["input"] ?? null, id });
      }
    }
    return tools;
  }

  if (type === "user") {
    return toolResults(parsed).map(({ id, failed }) => ({ type: "tool_result", id, failed }));
  }

  if (type === "result") {
    const result = typeof parsed["result"] === "string" ? (parsed["result"] as string) : "";
    if (parsed["is_error"] === true) {
      return [{ type: "error", message: result || "claude chat turn failed" }];
    }
    const contextWindows: Record<string, number> = {};
    const modelUsage = parsed["modelUsage"];
    if (isRecord(modelUsage)) {
      for (const [model, entry] of Object.entries(modelUsage)) {
        const w = isRecord(entry) ? entry["contextWindow"] : undefined;
        if (typeof w === "number" && w > 0) contextWindows[model] = w;
      }
    }
    return [
      {
        type: "done",
        text: result,
        ...(Object.keys(contextWindows).length > 0 ? { contextWindows } : {}),
      },
    ];
  }

  return [];
}

/** `tool_result` blocks of a `user` line (only those carrying a tool_use id). */
function toolResults(parsed: Record<string, unknown>): { id: string; failed: boolean }[] {
  const message = parsed["message"];
  const content = isRecord(message) ? message["content"] : undefined;
  if (!Array.isArray(content)) return [];
  const results: { id: string; failed: boolean }[] = [];
  for (const block of content) {
    if (!isRecord(block) || block["type"] !== "tool_result") continue;
    const id = block["tool_use_id"];
    if (typeof id === "string" && id) results.push({ id, failed: block["is_error"] === true });
  }
  return results;
}

/** One line of a subagent's stream → its log entries (usage and partial deltas are dropped). */
function parseSubagentLine(
  parsed: Record<string, unknown>,
  parentCallId: string,
): ChatStreamEvent[] {
  const type = parsed["type"];
  if (type === "user") {
    return toolResults(parsed).map(({ id, failed }) => ({
      type: "subagent_result",
      parentCallId,
      toolId: id,
      failed,
    }));
  }
  if (type !== "assistant") return [];
  const message = parsed["message"];
  const content = isRecord(message) ? message["content"] : undefined;
  if (!Array.isArray(content)) return [];
  const events: ChatStreamEvent[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block["type"] === "text" && typeof block["text"] === "string" && block["text"]) {
      events.push({ type: "subagent", parentCallId, entry: { kind: "text", text: block["text"] } });
    } else if (block["type"] === "tool_use" && typeof block["name"] === "string") {
      const summary = toolInputSummary(block["input"]);
      events.push({
        type: "subagent",
        parentCallId,
        entry: {
          kind: "tool",
          name: block["name"],
          status: "started",
          ...(summary ? { summary } : {}),
        },
        ...(typeof block["id"] === "string" ? { toolId: block["id"] } : {}),
      });
    }
  }
  return events;
}
