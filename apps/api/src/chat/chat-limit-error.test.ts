import { describe, expect, it } from "vitest";
import { ChatEventsService, type ChatTurnEvent } from "./chat-events.service";
import { classifyChatError } from "./chat-limit-error";

describe("classifyChatError", () => {
  it.each([
    "You have hit your usage limit",
    "API Error: Rate Limit exceeded",
    "rate_limit_error",
    "5-hour limit reached ∙ resets 3pm",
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

  it("returns null for any other error", () => {
    expect(classifyChatError("boom")).toBeNull();
  });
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

  it("leaves a plain error untouched", () => {
    const [event] = collect({ conversationId: "c", turnId: "t", type: "error", message: "boom" });
    expect(event).toEqual({ conversationId: "c", turnId: "t", type: "error", message: "boom" });
  });
});
