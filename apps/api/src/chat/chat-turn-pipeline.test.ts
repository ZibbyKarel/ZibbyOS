import { describe, expect, it } from "vitest";
import type { ChatTurnEvent } from "./chat-events.service";
import { ChatTurnPipeline } from "./chat-turn-pipeline";
import { parseChatStreamLine } from "./chat-stream-parser";

const line = (obj: unknown): string => JSON.stringify(obj);
const delta = (text: string): string =>
  line({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text } },
  });

const STREAM = [
  line({ type: "system", subtype: "init", session_id: "sess-1" }),
  delta("Ahoj "),
  delta("světe"),
  line({
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "tu1", name: "mcp__zibby__recall_memory" }] },
  }),
  line({
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "tu2", name: "mcp__zibby__create_task" }] },
  }),
  line({ type: "result", result: "Ahoj světe", is_error: false }),
];

function make() {
  const events: ChatTurnEvent[] = [];
  const pipeline = new ChatTurnPipeline({
    conversationId: "c1",
    turnId: "t1",
    emit: (e) => events.push(e),
    parseLine: parseChatStreamLine,
  });
  return { events, pipeline };
}

describe("ChatTurnPipeline", () => {
  it("turns a canned stream into the same events and result as the old runTurn", () => {
    const { events, pipeline } = make();
    for (const l of STREAM) pipeline.feedLine(l);
    expect(events).toEqual([
      { conversationId: "c1", turnId: "t1", type: "delta", text: "Ahoj " },
      { conversationId: "c1", turnId: "t1", type: "delta", text: "světe" },
      {
        conversationId: "c1",
        turnId: "t1",
        type: "tool",
        tool: { name: "recall_memory", status: "ok" },
      },
      {
        conversationId: "c1",
        turnId: "t1",
        type: "tool",
        tool: { name: "create_task", status: "started", callId: "tu2", summary: "Spouštím úkol…" },
      },
    ]);
    // a create_task that never got its result stays `started`
    expect(pipeline.result()).toEqual({
      text: "Ahoj světe",
      toolEvents: [
        { name: "recall_memory", status: "ok" },
        { name: "create_task", status: "started", callId: "tu2", summary: "Spouštím úkol…" },
      ],
      sessionId: "sess-1",
      error: null,
      sawResult: true,
      compacted: false,
    });
  });

  it("notes a compact boundary without emitting anything", () => {
    const { events, pipeline } = make();
    pipeline.feedLine(line({ type: "system", subtype: "compact_boundary", session_id: "s" }));
    expect(events).toEqual([]);
    expect(pipeline.result().compacted).toBe(true);
  });

  it("with emit disabled nothing is emitted but snapshot() still accumulates", () => {
    const { events, pipeline } = make();
    pipeline.setEmit(false);
    for (const l of STREAM.slice(0, 4)) pipeline.feedLine(l);
    expect(events).toEqual([]);
    expect(pipeline.snapshot()).toEqual({
      text: "Ahoj světe",
      toolEvents: [{ name: "recall_memory", status: "ok" }],
    });
    pipeline.setEmit(true);
    pipeline.feedLine(delta("!"));
    expect(events).toEqual([{ conversationId: "c1", turnId: "t1", type: "delta", text: "!" }]);
    expect(pipeline.result().sawResult).toBe(false);
  });

  it("merges a create_task result into its started event (same callId)", () => {
    const { events, pipeline } = make();
    pipeline.feedLine(STREAM[4] ?? "");
    pipeline.emitCreateTaskOk({
      target: { kind: "agent", agentId: "a1" },
      taskId: "task1",
      runRef: "r1",
    } as never);
    const last = events.at(-1);
    expect(last).toMatchObject({
      type: "tool",
      tool: { name: "create_task", status: "ok", callId: "tu2" },
    });
    expect(pipeline.result().toolEvents).toHaveLength(1);
  });

  it("records an error event and keeps live-streamed text out of double emission", () => {
    const { events, pipeline } = make();
    pipeline.markLiveStreamed();
    pipeline.feedLine(delta("x"));
    expect(events).toEqual([]);
    expect(pipeline.result().text).toBe("x");
    pipeline.feedLine(line({ type: "result", result: "boom", is_error: true }));
    expect(pipeline.result().error).toBe("boom");
  });
});
