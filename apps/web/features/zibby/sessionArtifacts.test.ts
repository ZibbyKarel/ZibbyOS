import { describe, expect, it } from "vitest";
import type { ChatMessage, ChatToolEvent } from "@zibby/contracts";
import { isBrowserToolEvent, sessionArtifacts } from "./sessionArtifacts";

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
      ),
    ]);
    expect(list.map((a) => a.key)).toEqual([
      "page:/knowledge/brain",
      "canvas:abc1234567",
      "run:r1",
      "web:https://x.test/a",
    ]);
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
});
