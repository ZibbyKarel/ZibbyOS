import { describe, expect, it } from "vitest";
import type { ChatMessage, ChatToolEvent } from "@zibby/contracts";
import { sessionArtifacts } from "./sessionArtifacts";

const msg = (...toolEvents: Partial<ChatToolEvent>[]): ChatMessage =>
  ({ role: "assistant", text: "", toolEvents }) as unknown as ChatMessage;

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

  it("is empty for a thread without artifacts", () => {
    expect(sessionArtifacts([msg({ name: "x" })])).toEqual([]);
  });
});
