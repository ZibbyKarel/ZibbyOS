import { describe, expect, it } from "vitest";
import { parseChatStreamLine } from "./chat-stream-parser";

/**
 * Lines are the real CLI 2.1.186 shapes captured during the engine spike
 * (`--output-format stream-json --include-partial-messages`).
 */
describe("parseChatStreamLine", () => {
  it("captures the session id from the init event", () => {
    const line = JSON.stringify({ type: "system", subtype: "init", session_id: "sess-1" });
    expect(parseChatStreamLine(line)).toEqual([{ type: "session", sessionId: "sess-1" }]);
  });

  it("forwards visible text deltas", () => {
    const line = JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Ahoj" } },
    });
    expect(parseChatStreamLine(line)).toEqual([{ type: "delta", text: "Ahoj" }]);
  });

  it("ignores thinking (signature) deltas — only visible text streams", () => {
    const line = JSON.stringify({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "signature_delta", signature: "x" },
      },
    });
    expect(parseChatStreamLine(line)).toEqual([]);
  });

  it("ignores block start/stop framing", () => {
    const start = JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    });
    expect(parseChatStreamLine(start)).toEqual([]);
  });

  it("emits a tool event for each tool_use block in an assistant message, carrying its id", () => {
    const line = JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "už spouštím" },
          {
            type: "tool_use",
            id: "toolu_01Abc",
            name: "mcp__zibby__create_task",
            input: { text: "postav X" },
          },
        ],
      },
    });
    expect(parseChatStreamLine(line)).toEqual([
      {
        type: "tool",
        name: "mcp__zibby__create_task",
        input: { text: "postav X" },
        id: "toolu_01Abc",
      },
    ]);
  });

  it("falls back to an empty id when the tool_use block has none", () => {
    const line = JSON.stringify({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", name: "mcp__zibby__get_status", input: {} }],
      },
    });
    expect(parseChatStreamLine(line)).toEqual([
      { type: "tool", name: "mcp__zibby__get_status", input: {}, id: "" },
    ]);
  });

  it("does not double-emit assistant text (already streamed as deltas)", () => {
    const line = JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text: "celá odpověď" }] },
    });
    expect(parseChatStreamLine(line)).toEqual([]);
  });

  it("emits done with the final result text", () => {
    const line = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "hotovo",
    });
    expect(parseChatStreamLine(line)).toEqual([{ type: "done", text: "hotovo" }]);
  });

  it("emits error on a failed result", () => {
    const line = JSON.stringify({ type: "result", is_error: true, result: "Not logged in" });
    expect(parseChatStreamLine(line)).toEqual([{ type: "error", message: "Not logged in" }]);
  });

  it("tolerates blank and malformed lines", () => {
    expect(parseChatStreamLine("")).toEqual([]);
    expect(parseChatStreamLine("   ")).toEqual([]);
    expect(parseChatStreamLine("not json")).toEqual([]);
    expect(parseChatStreamLine("42")).toEqual([]);
  });

  it("maps the real compact_boundary line (CLI /compact) to a compact event", () => {
    // Captured with: claude -p "/compact" --resume <sid> --output-format stream-json --verbose
    const real =
      '{"type":"system","subtype":"compact_boundary","session_id":"3dfaf793-f0d4-403b-b753-2470eed64a29","uuid":"bebe5469-2703-4aac-b75f-d042b098c620","compact_metadata":{"trigger":"manual","pre_tokens":30512,"post_tokens":12000,"cumulative_dropped_tokens":18512,"duration_ms":6213},"logical_parent_uuid":"e626dbf8-dca3-4549-b215-f127d89e6e26","written_at":"2026-12-05T08:02:17.667Z"}';
    expect(parseChatStreamLine(real)).toEqual([{ type: "compact" }]);
  });

  it("emits context usage from a top-level assistant line, ignoring subagent lines", () => {
    const usage = {
      input_tokens: 2,
      cache_creation_input_tokens: 47625,
      cache_read_input_tokens: 0,
      output_tokens: 6,
    };
    const top = JSON.stringify({
      type: "assistant",
      message: { model: "claude-haiku-5-5", content: [], usage },
      parent_tool_use_id: null,
    });
    expect(parseChatStreamLine(top)).toEqual([
      { type: "usage", contextTokens: 47627, model: "claude-haiku-5-5" },
    ]);
    const sub = JSON.stringify({
      type: "assistant",
      message: { content: [], usage },
      parent_tool_use_id: "toolu_1",
    });
    expect(parseChatStreamLine(sub)).toEqual([]);
  });

  it("carries per-model context windows on the done event", () => {
    const line = JSON.stringify({
      type: "result",
      result: "ok",
      is_error: false,
      modelUsage: { "claude-haiku-5-5": { contextWindow: 1000000 }, other: {} },
    });
    expect(parseChatStreamLine(line)).toEqual([
      { type: "done", text: "ok", contextWindows: { "claude-haiku-5-5": 1000000 } },
    ]);
  });
});
