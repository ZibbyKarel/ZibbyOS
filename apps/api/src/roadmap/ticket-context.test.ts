import { describe, expect, it } from "vitest";
import { buildRunSummary } from "../workflows/run-summary";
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

  it("cuts the middle of a long summary, so its start and its handoff survive, and says so", () => {
    const text = buildTicketContext(
      [run({ summary: `HEAD${"x".repeat(3000)}MIDDLE${"x".repeat(3000)}\n${handoff}` })],
      [],
    )!;
    expect(text).toContain("its middle is cut out");
    expect(text).toContain("HEAD");
    expect(text).toContain("[truncated]");
    expect(text).toContain("**How verified:** tests");
    expect(text).not.toContain("MIDDLE");
    expect(text).not.toContain("Handoff incomplete");
    expect(text.length).toBeLessThan(5000);
  });

  const summaryFacts = {
    workflow: "delivery",
    status: "failed",
    project: "p1",
    durationMs: 1,
    costUsd: 0,
    commitsAhead: 0,
    expectsPr: true,
    prUrl: null,
    needsDecision: false,
    failedReason: "koder: the build broke",
    stages: [{ phase: "koder", status: "error" }],
    lastHandoff: "p".repeat(6000),
  };

  it("keeps the facts of a failed run with a long last output", () => {
    const summary = buildRunSummary(summaryFacts, null);
    const text = buildTicketContext([run({ summary })], [])!;
    expect(text).toContain("koder: the build broke");
    expect(text).toContain("| koder | error |");
    expect(text).toContain("No run summary was written");
  });

  it("keeps the handoff labels of a long successful run", () => {
    const summary = buildRunSummary(
      { ...summaryFacts, status: "done", failedReason: null },
      `${"p".repeat(6000)}\n\n${handoff}`,
    );
    const text = buildTicketContext([run({ outcome: "done", summary })], [])!;
    expect(text).toContain("**Done:** x");
    expect(text).toContain("**How verified:** tests");
  });

  it("says when no summary was left and names missing handoff labels", () => {
    expect(buildTicketContext([run({ summary: null })], [])).toContain("No summary was left");
    expect(buildTicketContext([run({ summary: "**Done:** x" })], [])).toContain(
      "Handoff incomplete, missing: Decided, Open, How verified",
    );
  });
});
