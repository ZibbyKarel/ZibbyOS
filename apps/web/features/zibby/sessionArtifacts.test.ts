import { describe, expect, it } from "vitest";
import type { ChatMessage, ChatToolEvent } from "@zibby/contracts";
import { isBrowserToolEvent, sessionArtifacts, sessionSubagents } from "./sessionArtifacts";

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
      { key: "c1", label: "research", status: "ok" },
      { key: "c2", label: "Task", status: "started" },
    ]);
  });
});
