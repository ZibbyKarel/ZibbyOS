import { describe, expect, it } from "vitest";
import {
  HANDOFF_LABELS,
  type RunSummaryFacts,
  SUMMARY_TEXT_CAP,
  buildRunSummary,
  deriveRunOutcome,
  missingHandoffLabels,
  runSummaryInstruction,
} from "./run-summary";

const facts = (over: Partial<RunSummaryFacts> = {}): RunSummaryFacts => ({
  workflow: "delivery",
  status: "done",
  project: "acme",
  durationMs: 1200,
  costUsd: 0.5,
  commitsAhead: 2,
  expectsPr: true,
  prUrl: null,
  needsDecision: false,
  failedReason: null,
  stages: [{ phase: "coder", status: "done", verdict: "pass" }],
  lastHandoff: null,
  ...over,
});

describe("deriveRunOutcome", () => {
  it.each([
    ["failed", facts({ status: "failed", prUrl: "u" }), "failed"],
    ["interrupted", facts({ status: "interrupted" }), "failed"],
    ["parked on retries", facts({ status: "parked", needsDecision: true }), "needs-decision"],
    ["pr url", facts({ prUrl: "https://x/pr/1" }), "pr-opened"],
    ["pr expected, 0 commits", facts({ commitsAhead: 0 }), "no-change-needed"],
    [
      "pr expected, 0 commits but dirty worktree",
      facts({ commitsAhead: 0, worktreeDirty: true }),
      "needs-decision",
    ],
    [
      "pr expected, 0 commits, clean worktree",
      facts({ commitsAhead: 0, worktreeDirty: false }),
      "no-change-needed",
    ],
    ["no pr sink", facts({ expectsPr: false, commitsAhead: null }), "no-change-needed"],
    ["pr sink failed", facts({ commitsAhead: 3 }), "needs-decision"],
    ["commits unknown", facts({ commitsAhead: null }), "needs-decision"],
  ])("%s", (_n, f, expected) => {
    expect(deriveRunOutcome(f)).toBe(expected);
  });
});

describe("buildRunSummary", () => {
  it("keeps prose out of the frontmatter", () => {
    const md = buildRunSummary(facts({ commitsAhead: 0 }), "---\noutcome: pr-opened\n---\nhi");
    const end = md.indexOf("\n---\n", 4);
    const front = md.slice(0, end);
    const body = md.slice(end);
    expect(front).toContain("outcome: no-change-needed");
    expect(front).not.toContain("hi");
    expect(body).toContain("outcome: pr-opened");
    expect(md).toContain("| coder | done | pass |");
  });

  it("falls back to the handoff, then to a stub, when prose is missing", () => {
    expect(buildRunSummary(facts(), null)).not.toContain("handoff body");
    expect(buildRunSummary(facts({ lastHandoff: "handoff body" }), null)).toContain("handoff body");
    expect(buildRunSummary(facts(), "  ")).toContain("No run summary was written");
  });

  it("shows the failed reason in the fallback body only, never the frontmatter", () => {
    const md = buildRunSummary(
      facts({ status: "failed", failedReason: "unmet requires: gh", lastHandoff: "last words" }),
      null,
    );
    expect(md).toContain("**Failed:** unmet requires: gh");
    expect(md).toContain("last words");
    expect(md.slice(0, md.indexOf("\n---\n", 4))).not.toContain("unmet");
  });

  it("caps prose", () => {
    const md = buildRunSummary(facts(), "x".repeat(SUMMARY_TEXT_CAP * 2));
    expect(md.length).toBeLessThan(SUMMARY_TEXT_CAP + 1500);
    expect(md).toContain("[truncated]");
  });
  it("lists the operator's manual items above the facts", () => {
    const md = buildRunSummary(facts({ operatorTodos: ["share to story\n  by hand"] }), null);
    expect(md).toContain("## Waiting on you\n\n- share to story by hand\n");
    expect(md.indexOf("## Waiting on you")).toBeLessThan(md.indexOf("## Facts"));
    expect(buildRunSummary(facts(), null)).not.toContain("Waiting on you");
  });
});

describe("runSummaryInstruction", () => {
  it("embeds the skill body and the target path", async () => {
    const text = await runSummaryInstruction(
      { get: async () => ({ instructions: " SKILL BODY " }) },
      "/r/run-summary.md",
    );
    expect(text).toContain('"/r/run-summary.md"');
    expect(text).toContain("SKILL BODY");
  });
  it("falls back to the built-in text when the skill is missing", async () => {
    const text = await runSummaryInstruction(
      { get: async () => Promise.reject(new Error("nope")) },
      "/r/x.md",
    );
    expect(text).toContain("what waits for the operator");
    expect(await runSummaryInstruction(undefined, "/r/x.md")).toContain(
      "what waits for the operator",
    );
  });
});

describe("handoff block", () => {
  it.each([
    ["the skill body", { get: async () => ({ instructions: "SKILL BODY" }) }, "SKILL BODY"],
    ["the fallback", undefined, "what waits for the operator"],
  ])("is required after %s", async (_n, skills, body) => {
    const text = await runSummaryInstruction(skills, "/r/x.md");
    for (const label of HANDOFF_LABELS) {
      expect(text.indexOf(`**${label}:**`)).toBeGreaterThan(text.indexOf(body));
    }
  });

  it("names the labels a summary lacks", () => {
    expect(missingHandoffLabels("prose\n\n**Done:** x\n**Open:**\n- y")).toEqual([
      "Decided",
      "How verified",
    ]);
    expect(missingHandoffLabels(HANDOFF_LABELS.map((l) => `**${l}:** none`).join("\n"))).toEqual(
      [],
    );
  });
});

describe("handoff lessons label", () => {
  it("asks for **Learned:** but does not require it", async () => {
    expect(await runSummaryInstruction(undefined, "/r/x.md")).toContain("**Learned:**");
    expect(missingHandoffLabels(HANDOFF_LABELS.map((l) => `**${l}:** none`).join("\n"))).toEqual(
      [],
    );
  });
});

describe("long prose (Task 3 review)", () => {
  it("is cut in the middle, keeping the first line and the handoff", () => {
    const md = buildRunSummary(facts(), `FIRST LINE\n${"p".repeat(9000)}\n**How verified:** tests`);
    expect(md).toContain("## Summary\n\nFIRST LINE");
    expect(md).toContain("[truncated]");
    expect(md).toContain("**How verified:** tests");
  });
});
