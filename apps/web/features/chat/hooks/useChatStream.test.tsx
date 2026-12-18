import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installEventSourceMock } from "../../../test/eventSourceMock";

// `API_URL` is a module-eval const off `process.env.NEXT_PUBLIC_API_URL`, which
// isn't reliably populated in the test process; mock the base so the hook resolves
// a real stream URL instead of short-circuiting as inert.
vi.mock("../../../state/api", () => ({ API_URL: "http://localhost:3333" }));

import { useChatStream } from "./useChatStream";

describe("useChatStream", () => {
  let mock: ReturnType<typeof installEventSourceMock>;

  beforeEach(() => {
    mock = installEventSourceMock();
  });
  afterEach(() => {
    mock.restore();
  });

  it("is inert with a null conversationId (opens no stream)", () => {
    const { result } = renderHook(() => useChatStream(null));
    expect(mock.instances()).toHaveLength(0);
    expect(result.current.streaming).toBe(false);
    expect(result.current.text).toBe("");
  });

  it("resolves the stream URL against API_URL and the conversation id", () => {
    renderHook(() => useChatStream("c1"));
    expect(mock.instances()).toHaveLength(1);
    expect(mock.last().url).toContain("/api/chat/stream?conversationId=c1");
    expect(mock.last().withCredentials).toBe(true);
  });

  it("accumulates deltas into the in-progress assistant text", () => {
    const { result } = renderHook(() => useChatStream("c1"));
    act(() => {
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "delta", text: "Ahoj" });
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "delta", text: " světe" });
    });
    expect(result.current.turnId).toBe("t1");
    expect(result.current.text).toBe("Ahoj světe");
    expect(result.current.streaming).toBe(true);
  });

  it("collects tool dispatch announcements for the current turn", () => {
    const { result } = renderHook(() => useChatStream("c1"));
    act(() => {
      mock.last().emit({
        conversationId: "c1",
        turnId: "t1",
        type: "tool",
        tool: {
          name: "create_task",
          status: "ok",
          summary: "Spustil jsem úkol.",
          href: "/activity/runs",
        },
      });
    });
    expect(result.current.toolEvents).toHaveLength(1);
    expect(result.current.toolEvents[0]).toMatchObject({
      name: "create_task",
      href: "/activity/runs",
    });
  });

  it("replaces a buffered tool event by callId (started→ok collapses to one entry)", () => {
    const { result } = renderHook(() => useChatStream("c1"));
    act(() => {
      mock.last().emit({
        conversationId: "c1",
        turnId: "t1",
        type: "tool",
        tool: {
          name: "create_task",
          status: "started",
          callId: "toolu_1",
          summary: "Spouštím úkol…",
        },
      });
      mock.last().emit({
        conversationId: "c1",
        turnId: "t1",
        type: "tool",
        tool: {
          name: "create_task",
          status: "ok",
          callId: "toolu_1",
          summary: "Spustil jsem úkol — workflow Delivery.",
          href: "/activity/runs/delivery_1",
          runRef: "delivery_1",
          taskId: "task-9",
        },
      });
    });

    expect(result.current.toolEvents).toHaveLength(1);
    expect(result.current.toolEvents[0]).toMatchObject({
      status: "ok",
      callId: "toolu_1",
      href: "/activity/runs/delivery_1",
    });
  });

  it("appends tool events without a matching callId instead of replacing", () => {
    const { result } = renderHook(() => useChatStream("c1"));
    act(() => {
      mock.last().emit({
        conversationId: "c1",
        turnId: "t1",
        type: "tool",
        tool: { name: "recall_memory", status: "ok" },
      });
      mock.last().emit({
        conversationId: "c1",
        turnId: "t1",
        type: "tool",
        tool: { name: "create_task", status: "started", callId: "toolu_2" },
      });
      // A different callId does not match the pending "started" entry — appended.
      mock.last().emit({
        conversationId: "c1",
        turnId: "t1",
        type: "tool",
        tool: { name: "create_task", status: "ok", callId: "toolu_3" },
      });
    });

    expect(result.current.toolEvents).toHaveLength(3);
    expect(result.current.toolEvents.map((e) => e.status)).toEqual(["ok", "started", "ok"]);
  });

  it("hands the finished turn to onComplete (done.text authoritative) and resets the buffer", () => {
    const onComplete = vi.fn();
    const { result } = renderHook(() => useChatStream("c1", { onComplete }));
    act(() => {
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "delta", text: "partial" });
      mock.last().emit({
        conversationId: "c1",
        turnId: "t1",
        type: "tool",
        tool: { name: "create_task", status: "ok" },
      });
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "done", text: "final answer" });
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith({
      turnId: "t1",
      text: "final answer",
      toolEvents: [{ name: "create_task", status: "ok" }],
    });
    // Live buffer resets so the streaming bubble vanishes as the caller commits.
    expect(result.current.streaming).toBe(false);
    expect(result.current.text).toBe("");
  });

  it("passes the done frame's context usage on with the finished turn", () => {
    const onComplete = vi.fn();
    renderHook(() => useChatStream("c1", { onComplete }));
    const usage = { contextTokens: 128000, contextWindow: 200000 };
    act(() => {
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "done", text: "a", usage });
    });
    expect(onComplete).toHaveBeenCalledWith({ turnId: "t1", text: "a", toolEvents: [], usage });
  });

  it("hands a terminal error to onError and stops streaming", () => {
    const onError = vi.fn();
    const { result } = renderHook(() => useChatStream("c1", { onError }));
    act(() => {
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "delta", text: "x" });
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "error", message: "boom" });
    });
    expect(onError).toHaveBeenCalledWith("boom", undefined);
    expect(result.current.streaming).toBe(false);
  });

  it("hands a limit error's kind and reset time to onError", () => {
    const onError = vi.fn();
    renderHook(() => useChatStream("c1", { onError }));
    act(() => {
      mock.last().emit({
        conversationId: "c1",
        turnId: "t1",
        type: "error",
        message: "usage limit",
        errorKind: "limit",
        resetsAt: "2026-12-18T15:00:00.000Z",
      });
    });
    expect(onError).toHaveBeenCalledWith("usage limit", {
      errorKind: "limit",
      resetsAt: "2026-12-18T15:00:00.000Z",
    });
  });

  it("resets the buffer when a new turn begins", () => {
    const { result } = renderHook(() => useChatStream("c1"));
    act(() => {
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "delta", text: "first" });
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "done", text: "first" });
      mock.last().emit({ conversationId: "c1", turnId: "t2", type: "delta", text: "second" });
    });
    expect(result.current.turnId).toBe("t2");
    expect(result.current.text).toBe("second");
    expect(result.current.streaming).toBe(true);
  });

  it("closes the EventSource on unmount", () => {
    const { unmount } = renderHook(() => useChatStream("c1"));
    const source = mock.last();
    expect(source.closed).toBe(false);
    unmount();
    expect(source.closed).toBe(true);
  });
});

describe("useChatStream — resume snapshot", () => {
  let mock: ReturnType<typeof installEventSourceMock>;
  beforeEach(() => {
    mock = installEventSourceMock();
  });
  afterEach(() => {
    mock.restore();
  });

  const snapshot = (over: Record<string, unknown> = {}) => ({
    conversationId: "c1",
    turnId: "t1",
    type: "snapshot",
    text: "Hotovo část",
    toolEvents: [{ name: "recall_memory", status: "ok", summary: "x" }],
    startedAt: "2026-12-05T10:00:00.000Z",
    ...over,
  });

  it("seeds the live turn from a snapshot frame and keeps appending deltas", () => {
    const onComplete = vi.fn();
    const { result } = renderHook(() => useChatStream("c1", { onComplete }));
    act(() => {
      mock.last().emit(snapshot());
    });
    expect(result.current).toMatchObject({ turnId: "t1", text: "Hotovo část", streaming: true });
    expect(result.current.toolEvents).toHaveLength(1);
    act(() => {
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "delta", text: " a" });
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "delta", text: " dál" });
    });
    expect(result.current.text).toBe("Hotovo část a dál");
    act(() => {
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "done", text: "" });
    });
    expect(onComplete).toHaveBeenCalledWith({
      turnId: "t1",
      text: "Hotovo část a dál",
      toolEvents: [expect.objectContaining({ name: "recall_memory" })],
    });
    expect(result.current.streaming).toBe(false);
  });

  it("a snapshot for another turn resets the buffer", () => {
    const { result } = renderHook(() => useChatStream("c1"));
    act(() => {
      mock.last().emit({ conversationId: "c1", turnId: "t0", type: "delta", text: "stará" });
      mock.last().emit(snapshot({ turnId: "t2", text: "nová", toolEvents: [] }));
    });
    expect(result.current).toMatchObject({ turnId: "t2", text: "nová", toolEvents: [] });
  });

  it("a repeated snapshot (reconnect) replaces rather than duplicates the text", () => {
    const { result } = renderHook(() => useChatStream("c1"));
    act(() => {
      mock.last().emit(snapshot({ text: "ab" }));
      mock.last().emit(snapshot({ text: "abc" }));
    });
    expect(result.current.text).toBe("abc");
  });

  it("ignores frames of another conversation and starts clean after the id changes", () => {
    const { result, rerender } = renderHook(({ id }) => useChatStream(id), {
      initialProps: { id: "c1" },
    });
    act(() => {
      mock.last().emit(snapshot());
    });
    expect(result.current.text).toBe("Hotovo část");
    act(() => {
      mock.last().emit({ conversationId: "other", turnId: "t9", type: "delta", text: "cizí" });
    });
    expect(result.current.text).toBe("Hotovo část");
    rerender({ id: "c2" });
    expect(result.current.text).toBe("");
    act(() => {
      mock.last().emit({ conversationId: "c2", turnId: "t1", type: "delta", text: "B" });
    });
    // The buffer of c1's turn "t1" must not leak into c2's turn with the same id.
    expect(result.current.text).toBe("B");
  });
});

describe("useChatStream — onWidget", () => {
  let mock: ReturnType<typeof installEventSourceMock>;
  beforeEach(() => {
    mock = installEventSourceMock();
  });
  afterEach(() => {
    mock.restore();
  });

  const widget = { kind: "web", url: "https://x.io" } as const;
  const tool = (over: Record<string, unknown>) => ({
    conversationId: "c1",
    turnId: "t1",
    type: "tool",
    tool: { name: "show_web", status: "ok", summary: "s", callId: "k1", ...over },
  });

  it("fires for a live tool frame carrying a widget", () => {
    const onWidget = vi.fn();
    renderHook(() => useChatStream("c1", { onWidget }));
    act(() => mock.last().emit(tool({ widget })));
    expect(onWidget).toHaveBeenCalledTimes(1);
    expect(onWidget).toHaveBeenCalledWith(widget);
  });

  it("started → ok pair (only ok has the widget) fires once; a repeat of the same callId does not", () => {
    const onWidget = vi.fn();
    renderHook(() => useChatStream("c1", { onWidget }));
    act(() => {
      mock.last().emit(tool({ status: "started" }));
      mock.last().emit(tool({ widget }));
      mock.last().emit(tool({ widget }));
    });
    expect(onWidget).toHaveBeenCalledTimes(1);
  });

  it("never fires for a snapshot, but a later new widget does", () => {
    const onWidget = vi.fn();
    renderHook(() => useChatStream("c1", { onWidget }));
    act(() =>
      mock.last().emit({
        conversationId: "c1",
        turnId: "t1",
        type: "snapshot",
        text: "",
        toolEvents: [{ name: "show_web", status: "ok", summary: "s", callId: "k1", widget }],
        startedAt: new Date().toISOString(),
      }),
    );
    expect(onWidget).not.toHaveBeenCalled();
    act(() => mock.last().emit(tool({ callId: "k2", widget })));
    expect(onWidget).toHaveBeenCalledTimes(1);
  });

  it("a snapshot-seeded callId replayed live does not fire again", () => {
    const onWidget = vi.fn();
    renderHook(() => useChatStream("c1", { onWidget }));
    act(() => {
      mock.last().emit({
        conversationId: "c1",
        turnId: "t1",
        type: "snapshot",
        text: "",
        toolEvents: [{ name: "show_web", status: "ok", summary: "s", callId: "k1", widget }],
        startedAt: new Date().toISOString(),
      });
      mock.last().emit(tool({ widget }));
    });
    expect(onWidget).not.toHaveBeenCalled();
  });
});

describe("useChatStream — subagent logs", () => {
  let mock: ReturnType<typeof installEventSourceMock>;
  beforeEach(() => {
    mock = installEventSourceMock();
  });
  afterEach(() => {
    mock.restore();
  });

  const sub = (parentCallId: string, entry: Record<string, unknown>) => ({
    conversationId: "c1",
    turnId: "t1",
    type: "subagent",
    parentCallId,
    entry,
  });

  it("appends each subagent's entries to its own log, merging consecutive text", () => {
    const { result } = renderHook(() => useChatStream("c1"));
    act(() => {
      mock.last().emit(sub("a1", { kind: "tool", name: "Bash", status: "started", summary: "ls" }));
      mock.last().emit(sub("a1", { kind: "text", text: "one" }));
      mock.last().emit(sub("a1", { kind: "text", text: "two" }));
      mock.last().emit(sub("a2", { kind: "text", text: "other" }));
    });
    expect(result.current.subagentLogs).toEqual([
      {
        callId: "a1",
        entries: [
          { kind: "tool", name: "Bash", status: "started", summary: "ls" },
          { kind: "text", text: "one\n\ntwo" },
        ],
      },
      { callId: "a2", entries: [{ kind: "text", text: "other" }] },
    ]);
    expect(result.current.streaming).toBe(true);
  });

  it("seeds the logs from a resume snapshot (replacing, never duplicating)", () => {
    const { result } = renderHook(() => useChatStream("c1"));
    const snap = {
      conversationId: "c1",
      turnId: "t1",
      type: "snapshot",
      text: "",
      toolEvents: [],
      subagentLogs: [{ callId: "a1", entries: [{ kind: "text", text: "hi" }] }],
      startedAt: new Date().toISOString(),
    };
    act(() => {
      mock.last().emit(snap);
      mock.last().emit(snap);
      mock.last().emit(sub("a1", { kind: "tool", name: "Read", status: "ok" }));
    });
    expect(result.current.subagentLogs).toEqual([
      {
        callId: "a1",
        entries: [
          { kind: "text", text: "hi" },
          { kind: "tool", name: "Read", status: "ok" },
        ],
      },
    ]);
  });

  it("hands the logs to onComplete and resets them", () => {
    const onComplete = vi.fn();
    const { result } = renderHook(() => useChatStream("c1", { onComplete }));
    act(() => {
      mock.last().emit(sub("a1", { kind: "text", text: "done" }));
      mock.last().emit({ conversationId: "c1", turnId: "t1", type: "done", text: "ok" });
    });
    expect(onComplete).toHaveBeenCalledWith({
      turnId: "t1",
      text: "ok",
      toolEvents: [],
      subagentLogs: [{ callId: "a1", entries: [{ kind: "text", text: "done" }] }],
    });
    expect(result.current.subagentLogs).toEqual([]);
  });
});
