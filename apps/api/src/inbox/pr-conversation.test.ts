import { describe, expect, it } from "vitest";
import { awaitingConversationComments } from "./pr-conversation";

const c = (login: string, createdAt: string, extra: object = {}) => ({
  author: { login, __typename: "User" },
  createdAt,
  ...extra,
});

describe("awaitingConversationComments", () => {
  it("without an own comment every other human comment counts", () => {
    expect(
      awaitingConversationComments("me", [c("a", "2026-01-01"), c("b", "2026-01-02")]),
    ).toHaveLength(2);
  });
  it("my later comment resets the earlier ones (case-insensitive)", () => {
    const list = [c("a", "2026-01-01"), c("ME", "2026-01-02"), c("a", "2026-01-03")];
    expect(awaitingConversationComments("me", list)).toEqual([list[2]]);
  });
  it("skips bots and minimized comments", () => {
    const list = [
      c("ci", "2026-01-01", { author: { login: "ci", __typename: "Bot" } }),
      c("a", "2026-01-02", { isMinimized: true }),
    ];
    expect(awaitingConversationComments("me", list)).toEqual([]);
  });
});
