import { describe, expect, it } from "vitest";
import { deriveSessionStatus, toSessionState } from "./chat-session-state";

describe("deriveSessionStatus", () => {
  it.each([
    [
      "running wins over everything",
      { lastTurnId: "t1", lastOutcome: "error" as const },
      true,
      "running",
    ],
    ["never ran", {}, false, "done"],
    ["ok and unseen", { lastTurnId: "t1", lastOutcome: "done" as const }, false, "waiting"],
    [
      "ok and seen",
      { lastTurnId: "t1", lastOutcome: "done" as const, lastSeenTurnId: "t1" },
      false,
      "done",
    ],
    ["error unseen", { lastTurnId: "t1", lastOutcome: "error" as const }, false, "error"],
    [
      "error seen stays error",
      { lastTurnId: "t1", lastOutcome: "error" as const, lastSeenTurnId: "t1" },
      false,
      "error",
    ],
    ["stopped unseen", { lastTurnId: "t1", lastOutcome: "stopped" as const }, false, "error"],
    [
      "stopped seen stays error",
      { lastTurnId: "t1", lastOutcome: "stopped" as const, lastSeenTurnId: "t1" },
      false,
      "error",
    ],
    ["turn started but no outcome (process lost)", { lastTurnId: "t1" }, false, "error"],
  ])("%s", (_name, meta, running, expected) => {
    expect(deriveSessionStatus(meta, running)).toBe(expected);
  });
});

describe("toSessionState", () => {
  it("reports queue size, hold and runningSince only while running", () => {
    const meta = {
      conversationId: "c",
      lastTurnId: "t1",
      lastOutcome: "error" as const,
      runningSince: "2026-12-05T10:00:00.000Z",
      queue: [{}, {}],
      queueHeld: true,
    };
    expect(toSessionState(meta, false)).toEqual({
      conversationId: "c",
      status: "error",
      queuedCount: 2,
      queueHeld: true,
      lastOutcome: "error",
    });
    expect(toSessionState(meta, true)).toMatchObject({
      status: "running",
      runningSince: "2026-12-05T10:00:00.000Z",
    });
  });
});
