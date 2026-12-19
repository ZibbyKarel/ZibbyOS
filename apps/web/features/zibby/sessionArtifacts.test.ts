import { describe, expect, it } from "vitest";
import type { ChatMessage, ChatToolEvent } from "@zibby/contracts";
import {
  isBrowserToolEvent,
  sessionArtifacts,
  sessionSubagents,
  subagentLog,
  subagentSteps,
} from "./sessionArtifacts";

const msg = (...toolEvents: Partial<ChatToolEvent>[]): ChatMessage =>
  ({
    role: "assistant",
    text: "",
    toolEvents: toolEvents.map((e) => ({ name: "show_widget", ...e })),
  }) as unknown as ChatMessage;

describe("sessionArtifacts", () => {
  it("lists panel-openable widgets and dispatched runs in order, once each", () => {
    const list = sessionArtifacts([
      msg(
        { widget: { kind: "page", path: "/knowledge/brain" } },
        { widget: { kind: "canvas", id: "abc1234567", version: 1, title: "Plan" } },
        { widget: { kind: "prs" } },
      ),
      msg(
        { name: "create_task", runRef: "r1" },
        { widget: { kind: "run", runRef: "r1" } },
        { widget: { kind: "canvas", id: "abc1234567", version: 2, title: "Plan" } },
        { widget: { kind: "web", url: "https://x.test/a" } },
        { widget: { kind: "folder", path: "/u/proj" } },
      ),
    ]);
    expect(list.map((a) => a.key)).toEqual([
      "page:/knowledge/brain",
      "canvas:abc1234567",
      "run:r1",
      "web:https://x.test/a",
      "folder:/u/proj",
    ]);
    const folder = list[4];
    expect(folder?.kind === "folder" && folder.title).toBe("proj");
    const canvas = list[1];
    expect(canvas?.kind === "canvas" && canvas.open.version).toBe(2);
  });

  it("lists the live browser once, from any browser_* tool call", () => {
    const list = sessionArtifacts([
      msg({ name: "browser_navigate" }, { name: "browser_click" }),
      msg({ name: "browser_snapshot" }),
    ]);
    expect(list.map((a) => a.key)).toEqual(["browser"]);
    expect(isBrowserToolEvent({ name: "browser_navigate" })).toBe(true);
    expect(isBrowserToolEvent({ name: "create_task" })).toBe(false);
  });

  it("is empty for a thread without artifacts", () => {
    expect(sessionArtifacts([msg({ name: "x" })])).toEqual([]);
  });

  it("keeps the approval widget for the pinned card", () => {
    const widget = { kind: "approval", approvalId: "a1", title: "Push" } as const;
    const [a] = sessionArtifacts([msg({ widget })]);
    expect(a?.kind === "approval" && a.widget).toEqual(widget);
  });
});

describe("sessionSubagents", () => {
  it("lists Agent / Task calls once per call id, latest status wins, never create_task", () => {
    const list = sessionSubagents(
      [msg({ name: "Agent", callId: "c1", status: "started", summary: "research" })],
      [
        { name: "Agent", callId: "c1", status: "ok" },
        { name: "create_task", status: "ok" },
        { name: "Task", callId: "c2", status: "started" },
      ],
    );
    expect(list).toEqual([
      { key: "c1", callId: "c1", label: "research", status: "ok" },
      { key: "c2", callId: "c2", label: "Task", status: "started" },
    ]);
  });
  it("a call without callId (old transcript) gets a fallback key and no callId", () => {
    const [only] = sessionSubagents([msg({ name: "Agent", status: "ok" })]);
    expect(only).toEqual({ key: "Agent:0", label: "Agent", status: "ok" });
  });
  it("lists opencode subagent calls with agent · model meta and no openable callId", () => {
    const [only] = sessionSubagents([
      msg({
        name: "subagent",
        status: "ok",
        callId: "p1",
        summary: "List files",
        agent: "explore",
        model: "sonnet",
      }),
    ]);
    expect(only).toEqual({
      key: "p1",
      label: "List files",
      meta: "explore · sonnet",
      status: "ok",
    });
    expect(only?.callId).toBeUndefined();
  });
  it("a legacy bare subagent event is listed by tool name", () => {
    expect(sessionSubagents([msg({ name: "task", status: "ok" })])).toEqual([
      { key: "task:0", label: "task", status: "ok" },
    ]);
  });
});

describe("subagentLog", () => {
  const log = (callId: string, text: string) => ({
    callId,
    entries: [{ kind: "text" as const, text }],
  });
  it("prefers the live turn's log, then the persisted messages", () => {
    const messages = [{ ...msg(), subagentLogs: [log("a1", "old"), log("a2", "kept")] }];
    expect(subagentLog(messages, [log("a1", "live")], "a1")?.entries).toEqual([
      { kind: "text", text: "live" },
    ]);
    expect(subagentLog(messages, [], "a2")?.entries).toEqual([{ kind: "text", text: "kept" }]);
    expect(subagentLog(messages, [], "nope")).toBeUndefined();
  });
});

describe("subagentSteps", () => {
  it("folds a result entry into its started call, oldest open call of that name first", () => {
    expect(
      subagentSteps([
        { kind: "tool", name: "Bash", status: "started", summary: "a" },
        { kind: "tool", name: "Bash", status: "started", summary: "b" },
        { kind: "text", text: "hi" },
        { kind: "tool", name: "Bash", status: "ok" },
        { kind: "tool", name: "Read", status: "error" },
      ]),
    ).toEqual([
      { kind: "tool", name: "Bash", status: "ok", summary: "a" },
      { kind: "tool", name: "Bash", status: "started", summary: "b" },
      { kind: "text", text: "hi" },
      { kind: "tool", name: "Read", status: "error" },
    ]);
  });
});
