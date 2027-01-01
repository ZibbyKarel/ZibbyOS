import type { RoadmapItem } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { inFlightCount, reviewPassTaskIds, ticketLimitVerdict } from "./ticket-limits";

const base = { inFlight: 0, attempts: 0, spendUsd: 0 };

describe("ticketLimitVerdict", () => {
  it("is ok without a budget or with an empty one", () => {
    const busy = { inFlight: 9, attempts: 9, spendUsd: 9 };
    expect(ticketLimitVerdict({ ...busy, budget: undefined })).toEqual({ ok: true });
    expect(ticketLimitVerdict({ ...busy, budget: {} })).toEqual({ ok: true });
  });

  it("holds at each cap", () => {
    expect(
      ticketLimitVerdict({ ...base, attempts: 3, budget: { ticketMaxAttempts: 3 } }),
    ).toMatchObject({ ok: false, reason: "attempts", used: 3, cap: 3 });
    expect(
      ticketLimitVerdict({ ...base, spendUsd: 5, budget: { ticketCostCapUsd: 5 } }),
    ).toMatchObject({ ok: false, reason: "cost" });
    expect(ticketLimitVerdict({ ...base, inFlight: 2, budget: { wipLimit: 2 } })).toMatchObject({
      ok: false,
      reason: "wip",
    });
  });

  it("reports attempts before wip when both hit", () => {
    const budget = { wipLimit: 1, ticketMaxAttempts: 1 };
    expect(ticketLimitVerdict({ ...base, inFlight: 1, attempts: 1, budget })).toMatchObject({
      reason: "attempts",
    });
  });
});

describe("inFlightCount", () => {
  it("skips an awaiting-merge ticket without a PR number", () => {
    const of = (lifecycle: RoadmapItem["lifecycle"], prNumber?: number) =>
      ({ lifecycle, runs: [{ prNumber }] }) as RoadmapItem;
    expect(
      inFlightCount([
        of("running"),
        of("awaiting-merge", 4),
        of("awaiting-merge"),
        of("enqueued"),
        of("done", 1),
      ]),
    ).toBe(2);
  });

  it("does not count goal-owned tickets", () => {
    const of = (lifecycle: RoadmapItem["lifecycle"], goalId?: string) =>
      ({ lifecycle, goalId, runs: [{ prNumber: 1 }] }) as RoadmapItem;
    expect(inFlightCount([of("running", "g"), of("awaiting-merge", "g"), of("running")])).toBe(1);
  });
});

describe("reviewPassTaskIds", () => {
  it("lists only this ticket's review passes", () => {
    const tasks = [
      { id: "impl", projectId: "acme", roadmapItemId: "i1" },
      { id: "pass", projectId: "acme", roadmapItemId: "i1", reworkOfTaskId: "impl" },
      { id: "other", projectId: "acme", roadmapItemId: "i2", reworkOfTaskId: "x" },
      { id: "elsewhere", projectId: "b", roadmapItemId: "i1", reworkOfTaskId: "x" },
    ];
    expect(reviewPassTaskIds(tasks as never, "acme", "i1")).toEqual(["pass"]);
  });
});
