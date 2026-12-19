import { describe, expect, it } from "vitest";
import type { ChatTurnEvent } from "./chat-events.service";
import { ChatTurnPipeline } from "./chat-turn-pipeline";
import { type ChatStreamEvent, parseChatStreamLine } from "./chat-stream-parser";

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
      subagentLogs: [],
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
      subagentLogs: [],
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
  describe("subagents (todo-8)", () => {
    const agentUse = (id: string, parent: string | null, description: string): string =>
      line({
        type: "assistant",
        parent_tool_use_id: parent,
        message: {
          content: [{ type: "tool_use", id, name: "Agent", input: { description, prompt: "p" } }],
        },
      });
    const subUse = (parent: string, id: string, name: string): string =>
      line({
        type: "assistant",
        parent_tool_use_id: parent,
        message: { content: [{ type: "tool_use", id, name, input: { command: "ls" } }] },
      });
    const result = (parent: string | null, id: string, isError = false): string =>
      line({
        type: "user",
        parent_tool_use_id: parent,
        message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError }] },
      });
    const subText = (parent: string, text: string): string =>
      line({
        type: "assistant",
        parent_tool_use_id: parent,
        message: { content: [{ type: "text", text }] },
      });

    it("logs a subagent's steps per call id, emits them, and keeps them out of toolEvents", () => {
      const { events, pipeline } = make();
      for (const l of [
        agentUse("A", null, "say hi"),
        subUse("A", "b1", "Bash"),
        result("A", "b1"),
        subUse("A", "b2", "Read"),
        result("A", "b2", true),
        subText("A", "one"),
        subText("A", "two"),
        result(null, "A"),
      ])
        pipeline.feedLine(l);

      const entries = [
        { kind: "tool", name: "Bash", status: "started", summary: "ls" },
        { kind: "tool", name: "Bash", status: "ok" },
        { kind: "tool", name: "Read", status: "started", summary: "ls" },
        { kind: "tool", name: "Read", status: "error" },
        { kind: "text", text: "one\n\ntwo" },
      ];
      expect(pipeline.result().subagentLogs).toEqual([{ callId: "A", entries }]);
      // the Agent call itself is the only top-level tool event: started, then ok on its result
      expect(pipeline.result().toolEvents).toEqual([
        { name: "Agent", status: "ok", callId: "A", summary: "say hi" },
      ]);
      expect(
        events.filter((e) => e.type === "tool").map((e) => e.type === "tool" && e.tool),
      ).toEqual([
        { name: "Agent", status: "started", callId: "A", summary: "say hi" },
        { name: "Agent", status: "ok", callId: "A", summary: "say hi" },
      ]);
      const sse = events.filter((e) => e.type === "subagent");
      expect(sse).toHaveLength(6); // two text blocks → two events, merged only in the log
      expect(sse[0]).toEqual({
        conversationId: "c1",
        turnId: "t1",
        type: "subagent",
        parentCallId: "A",
        entry: entries[0],
      });
      expect(pipeline.snapshot().subagentLogs).toEqual([{ callId: "A", entries }]);
    });

    it("a nested subagent: its spawn is an entry of the parent's log AND a top-level Agent event", () => {
      const { pipeline } = make();
      for (const l of [
        agentUse("A", null, "outer"),
        agentUse("B", "A", "inner"),
        subText("B", "nested"),
        result("A", "B", true),
      ])
        pipeline.feedLine(l);
      expect(pipeline.result().subagentLogs).toEqual([
        {
          callId: "A",
          entries: [
            { kind: "tool", name: "Agent", status: "started", summary: "inner" },
            { kind: "tool", name: "Agent", status: "error" },
          ],
        },
        { callId: "B", entries: [{ kind: "text", text: "nested" }] },
      ]);
      expect(pipeline.result().toolEvents).toEqual([
        { name: "Agent", status: "started", callId: "A", summary: "outer" },
        { name: "Agent", status: "error", callId: "B", summary: "inner" },
      ]);
    });

    it("a top-level tool_result of a non-subagent tool changes nothing", () => {
      const { events, pipeline } = make();
      pipeline.feedLine(STREAM[3] ?? "");
      pipeline.feedLine(result(null, "tu1"));
      expect(events).toHaveLength(1);
      expect(pipeline.result().toolEvents).toEqual([{ name: "recall_memory", status: "ok" }]);
      expect(pipeline.result().subagentLogs).toEqual([]);
    });
    it("a backgrounded Agent stays started past its launch result until its task notification", () => {
      // Trimmed from a real CLI 2.1.351 capture (task_started → launch tool_result → notification).
      const id = "toolu_01XBMdCFNtgVPQNj8fSuLTjH";
      const { pipeline } = make();
      const status = (): string | undefined => pipeline.result().toolEvents[0]?.status;
      pipeline.feedLine(agentUse(id, null, "say hi"));
      pipeline.feedLine(
        '{"type":"system","subtype":"task_started","task_id":"aa874ea8a406fa069","tool_use_id":"toolu_01XBMdCFNtgVPQNj8fSuLTjH","description":"say hi","subagent_type":"general-purpose","is_backgrounded":true,"spawn_depth":1,"task_type":"local_agent"}',
      );
      pipeline.feedLine(
        '{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_01XBMdCFNtgVPQNj8fSuLTjH","type":"tool_result","content":[{"type":"text","text":"Async agent launched successfully."}]}]},"parent_tool_use_id":null}',
      );
      expect(status()).toBe("started");
      pipeline.feedLine(
        '{"type":"system","subtype":"task_notification","task_id":"aa874ea8a406fa069","tool_use_id":"toolu_01XBMdCFNtgVPQNj8fSuLTjH","status":"completed","summary":"done"}',
      );
      expect(status()).toBe("ok");
      const failed = make();
      failed.pipeline.feedLine(agentUse("X", null, "x"));
      failed.pipeline.feedLine(
        line({ type: "system", subtype: "task_started", tool_use_id: "X", is_backgrounded: true }),
      );
      failed.pipeline.feedLine(
        line({ type: "system", subtype: "task_notification", tool_use_id: "X", status: "failed" }),
      );
      expect(failed.pipeline.result().toolEvents[0]?.status).toBe("error");
    });
    it("closeSubagents appends a result entry for every step still open inside a subagent log", () => {
      for (const [failed, status] of [
        [false, "ok"],
        [true, "error"],
      ] as const) {
        const { events, pipeline } = make();
        pipeline.feedLine(agentUse("A", null, "a"));
        pipeline.feedLine(subUse("A", "b1", "Bash"));
        pipeline.feedLine(subUse("A", "b2", "Read"));
        pipeline.feedLine(result("A", "b1"));
        pipeline.closeSubagents(failed);
        expect(pipeline.result().subagentLogs[0]?.entries.slice(-2)).toEqual([
          { kind: "tool", name: "Bash", status: "ok" },
          { kind: "tool", name: "Read", status },
        ]);
        expect(events.filter((e) => e.type === "subagent").at(-1)).toMatchObject({
          parentCallId: "A",
          entry: { kind: "tool", name: "Read", status },
        });
        // already resolved: a second close appends nothing
        const before = pipeline.result().subagentLogs[0]?.entries.length;
        pipeline.closeSubagents(failed);
        expect(pipeline.result().subagentLogs[0]?.entries.length).toBe(before);
      }
    });

    it("closeSubagents resolves still-started calls: ok when clean, error when failed", () => {
      const clean = make();
      clean.pipeline.feedLine(agentUse("A", null, "a"));
      clean.pipeline.feedLine(agentUse("B", null, "b"));
      clean.pipeline.feedLine(result(null, "B", true));
      expect(clean.pipeline.closeSubagents(false).map((e) => e.status)).toEqual(["ok", "error"]);
      const failed = make();
      failed.pipeline.feedLine(agentUse("A", null, "a"));
      expect(failed.pipeline.closeSubagents(true)).toEqual([
        { name: "Agent", status: "error", callId: "A", summary: "a" },
      ]);
      expect(failed.events.at(-1)).toMatchObject({ type: "tool", tool: { status: "error" } });
    });
  });
});

describe("ChatTurnPipeline subagent tool events", () => {
  const feed = (opencode: boolean, event: ChatStreamEvent) => {
    const events: ChatTurnEvent[] = [];
    const pipeline = new ChatTurnPipeline({
      conversationId: "c1",
      turnId: "t1",
      emit: (e) => events.push(e),
      parseLine: () => [event],
      opencode,
    });
    pipeline.feedLine("x");
    return { events, pipeline };
  };
  const input = {
    agent: "explore",
    description: "List files",
    prompt: "…",
    model: "anthropic/sonnet",
  };
  const finished = {
    name: "subagent",
    callId: "prt_1",
    summary: "List files",
    agent: "explore",
    model: "anthropic/sonnet",
  };

  it("opencode subagent call becomes a finished subagent event with description, agent and model", () => {
    const { events, pipeline } = feed(true, { type: "tool", name: "subagent", id: "prt_1", input });
    const tool = { ...finished, status: "ok" };
    expect(pipeline.result().toolEvents).toEqual([tool]);
    expect(events).toEqual([{ conversationId: "c1", turnId: "t1", type: "tool", tool }]);
  });

  it("a failed opencode subagent call keeps its description", () => {
    const { pipeline } = feed(true, {
      type: "tool",
      name: "subagent",
      id: "prt_1",
      input,
      failed: true,
    });
    expect(pipeline.result().toolEvents).toEqual([{ ...finished, status: "error" }]);
  });

  it("claude Agent call carries subagent_type and model", () => {
    const { pipeline } = feed(false, {
      type: "tool",
      name: "Agent",
      id: "t1",
      input: { description: "research", subagent_type: "Explore", model: "sonnet" },
    });
    expect(pipeline.result().toolEvents).toEqual([
      {
        name: "Agent",
        status: "started",
        callId: "t1",
        summary: "research",
        agent: "Explore",
        model: "sonnet",
      },
    ]);
  });
});
