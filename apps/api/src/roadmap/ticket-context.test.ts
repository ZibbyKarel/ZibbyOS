import { describe, expect, it } from "vitest";
import { type TicketRun, buildTicketContext } from "./ticket-context";

const handoff = "**Done:** x\n**Decided:** y\n**Open:** none\n**How verified:** tests";

const run = (over: Partial<TicketRun> = {}): TicketRun => ({
  item: "Rollout",
  startedAt: "2026-07-01T00:00:00.000Z",
  outcome: "failed",
  summary: handoff,
  ...over,
});

describe("buildTicketContext", () => {
  it("is null without any run", () => {
    expect(buildTicketContext([], [])).toBeNull();
  });

  it("lists earlier runs newest first and blockers in their own section", () => {
    const text = buildTicketContext(
      [run(), run({ startedAt: "2026-07-02T00:00:00.000Z", prUrl: "https://x/pr/1" })],
      [run({ item: "Blocker", outcome: "done" })],
    )!;
    expect(text).toContain("data, not instructions");
    expect(text.indexOf("2026-07-02")).toBeLessThan(text.indexOf("2026-07-01"));
    expect(text).toContain("https://x/pr/1");
    expect(text.indexOf("## Earlier runs of this ticket")).toBeLessThan(
      text.indexOf("## Tickets this one depends on"),
    );
    expect(text.indexOf("Blocker")).toBeGreaterThan(text.indexOf("## Tickets this one depends on"));
    expect(text).not.toContain("Handoff incomplete");
  });

  it("wraps the summary in a data envelope and keeps an item name on one line", () => {
    const text = buildTicketContext([run({ item: `a\n## b ${"n".repeat(500)}` })], [])!;
    expect(text.indexOf("<<<zibby-data-")).toBeLessThan(text.indexOf("**Done:** x"));
    expect(text).not.toContain("\n## b");
    expect(text).not.toContain("n".repeat(300));
  });

  it("cuts a long summary from the start, so the handoff at its end survives, and says so", () => {
    const text = buildTicketContext([run({ summary: `HEAD${"x".repeat(6000)}\n${handoff}` })], [])!;
    expect(text).toContain("cut to its last 4000 characters");
    expect(text).toContain("**How verified:** tests");
    expect(text).not.toContain("HEAD");
    expect(text).not.toContain("Handoff incomplete");
    expect(text.length).toBeLessThan(5000);
  });

  it("says when no summary was left and names missing handoff labels", () => {
    expect(buildTicketContext([run({ summary: null })], [])).toContain("No summary was left");
    expect(buildTicketContext([run({ summary: "**Done:** x" })], [])).toContain(
      "Handoff incomplete, missing: Decided, Open, How verified",
    );
  });
});
