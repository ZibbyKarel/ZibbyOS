import { describe, expect, it } from "vitest";
import { ChatEventsService, type ChatTurnEvent } from "./chat-events.service";
import { classifyChatError } from "./chat-limit-error";

describe("classifyChatError", () => {
  it.each([
    "You have hit your usage limit",
    "API Error: Rate Limit exceeded",
    "rate_limit_error",
    "You've hit your 5-hour limit",
    "API Error: 429 Too Many Requests",
    "Claude AI usage limit reached",
  ])("classifies %j as a limit", (message) => {
    expect(classifyChatError(message)).toEqual({ kind: "limit" });
  });

  it("reads the reset time from the CLI's trailing |<unix seconds>", () => {
    expect(classifyChatError("Claude AI usage limit reached|1734567890")).toEqual({
      kind: "limit",
      resetsAt: "2024-12-19T00:24:50.000Z",
    });
  });

  it("reads the ISO reset of the CLI's window message", () => {
    expect(
      classifyChatError("You've hit your 5-hour limit · Resets at 2026-12-18T15:00:00.000Z"),
    ).toEqual({ kind: "limit", resetsAt: "2026-12-18T15:00:00.000Z" });
  });

  it("drops an out-of-range reset epoch instead of throwing", () => {
    expect(classifyChatError("Claude AI usage limit reached|99999999999999999")).toEqual({
      kind: "limit",
    });
  });

  it.each(["boom", "upstream failed (request id req_011429abcd)", "ratelimiter crashed"])(
    "returns null for %j",
    (message) => {
      expect(classifyChatError(message)).toBeNull();
    },
  );
});

describe("ChatEventsService — error events", () => {
  const collect = (event: ChatTurnEvent): ChatTurnEvent[] => {
    const service = new ChatEventsService();
    const seen: ChatTurnEvent[] = [];
    service.stream().subscribe((e) => seen.push(e));
    service.emit(event);
    return seen;
  };

  it("tags a limit error with its kind and reset time", () => {
    const [event] = collect({
      conversationId: "c",
      turnId: "t",
      type: "error",
      message: "Claude AI usage limit reached|1734567890",
    });
    expect(event).toMatchObject({
      type: "error",
      errorKind: "limit",
      resetsAt: "2024-12-19T00:24:50.000Z",
    });
  });

  it("does not throw on an out-of-range reset epoch", () => {
    const [event] = collect({
      conversationId: "c",
      turnId: "t",
      type: "error",
      message: "Claude AI usage limit reached|99999999999999999",
    });
    expect(event).toMatchObject({ errorKind: "limit" });
    expect(event).not.toHaveProperty("resetsAt");
  });

  it("leaves a plain error untouched", () => {
    const [event] = collect({ conversationId: "c", turnId: "t", type: "error", message: "boom" });
    expect(event).toEqual({ conversationId: "c", turnId: "t", type: "error", message: "boom" });
  });
});
