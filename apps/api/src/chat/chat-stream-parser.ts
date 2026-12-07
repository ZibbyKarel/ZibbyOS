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
 */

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
  | { type: "compact" };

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

  if (type === "system" && parsed["subtype"] === "init") {
    const sessionId = parsed["session_id"];
    return typeof sessionId === "string" ? [{ type: "session", sessionId }] : [];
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
    if (isRecord(usage) && !parsed["parent_tool_use_id"]) {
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
