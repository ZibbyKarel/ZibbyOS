import { describe, expect, it } from "vitest";
import { buildRunSummary } from "../workflows/run-summary";
import {
  blockedReasonOf,
  buildAgentRunSummary,
  lastAgentText,
  summaryBody,
  summaryLine,
} from "./agent-run-summary";

const BLOCKED_LOG = [
  "▶ claude-opus",
  "● Bash$ ssh host",
  "  ⎿ permission denied",
  "     second line of output",
  "Chybí heslo k certifikátu.",
  "Až bude, pokračuju.",
  "",
  "ZIBBY_STATUS: blocked chybí heslo",
  "✖ blocked: chybí heslo",
  "⛨ gate shell ssh host → allowed",
  "─── done in 3.0s",
].join("\n");

describe("lastAgentText", () => {
  it("keeps the final message and drops status / gate / footer lines", () => {
    expect(lastAgentText(BLOCKED_LOG)).toBe("Chybí heslo k certifikátu.\nAž bude, pokračuju.");
  });
  it("is empty when the log ends in a tool call", () => {
    expect(lastAgentText("text\n● Bash$ ls\n  ⎿ out")).toBe("");
  });
});

describe("lastAgentText with indented blocks", () => {
  it("keeps 5-space code lines of the final message; gate block before it is a boundary", () => {
    const log = [
      "● Bash$ ls",
      "  ⎿ a",
      "     b",
      "⛨ gate shell ls → allowed",
      "⛨ gate shell pwd → allowed",
      "Final report:",
      "     indented code",
      "     more code",
      "After code.",
      "─── done in 1.0s",
    ].join("\n");
    expect(lastAgentText(log)).toBe(
      "Final report:\n     indented code\n     more code\nAfter code.",
    );
  });
});

describe("placeholder body", () => {
  it("is reported as empty so sinks fall back", () => {
    const md = buildAgentRunSummary({ agentId: "a", status: "done" }, null, "");
    expect(md).toContain("_No run summary was written._");
    expect(summaryBody(md)).toBe("");
    expect(summaryLine(md, 200)).toBe("");
  });
});

describe("buildAgentRunSummary", () => {
  it("uses the agent's prose and omits outcome for a clean done run", () => {
    const md = buildAgentRunSummary({ agentId: "a", status: "done" }, "I did X.", "log");
    expect(md).not.toContain("outcome:");
    expect(summaryBody(md)).toBe("I did X.");
  });
  it("blocked run without prose: needs-decision, reason, final message (not the gate line)", () => {
    expect(blockedReasonOf(BLOCKED_LOG)).toBe("chybí heslo");
    const md = buildAgentRunSummary({ agentId: "a", status: "error" }, null, BLOCKED_LOG);
    expect(md).toContain("outcome: needs-decision");
    expect(summaryBody(md)).toContain("**Blocked:** chybí heslo");
    expect(summaryBody(md)).toContain("Chybí heslo k certifikátu.");
    expect(summaryLine(md, 200)).toBe("Blocked: chybí heslo");
    expect(md).not.toContain("⛨");
  });
  it("error and interrupted runs are failed", () => {
    expect(buildAgentRunSummary({ agentId: "a", status: "error" }, null, "x")).toContain(
      "outcome: failed",
    );
    expect(buildAgentRunSummary({ agentId: "a", status: "interrupted" }, null, "")).toContain(
      "**Interrupted:**",
    );
  });
  it("caps untrusted prose", () => {
    const md = buildAgentRunSummary({ agentId: "a", status: "done" }, "x".repeat(20_000), "");
    expect(md.length).toBeLessThan(9_000);
  });
});

describe("summaryLine", () => {
  it("keeps identifiers with underscores intact", () => {
    const md = buildAgentRunSummary(
      { agentId: "a", status: "done" },
      "Edited `task_output.service.ts`, needs __AUTH_SECRET__ and AUTH_SECRET",
      "",
    );
    expect(summaryLine(md, 200)).toBe(
      "Edited task_output.service.ts, needs AUTH_SECRET and AUTH_SECRET",
    );
  });
  it("takes the first meaningful line, stripped and capped", () => {
    const md = buildAgentRunSummary({ agentId: "a", status: "done" }, "- **Done** it\nmore", "");
    expect(summaryLine(md, 200)).toBe("Done it");
    expect(summaryLine(md, 3)).toBe("Do…");
  });
});

describe("planner run (plain text + <goal-plan> block, no tools)", () => {
  const PLAN_LOG = [
    "Ověření selhalo, zkouším znovu.",
    "",
    "<goal-plan>",
    '{"plan":"## Plán\n1. Nasadit","reasoning":"krok selhal"}',
    "</goal-plan>",
  ].join("\n");
  it("keeps the plan block in the summary body", () => {
    const body = summaryBody(
      buildAgentRunSummary({ agentId: "goal-planner", status: "done" }, null, PLAN_LOG),
    );
    expect(body).toContain("<goal-plan>");
    expect(body).toContain("Nasadit");
  });
  it("an empty done log stays the unwritten placeholder", () => {
    expect(
      summaryBody(buildAgentRunSummary({ agentId: "goal-planner", status: "done" }, null, "")),
    ).toBe("");
  });
});

describe("summaryLine skips the echo of the ask", () => {
  const agent = (prose: string) =>
    buildAgentRunSummary({ agentId: "a", status: "done" }, prose, "");
  it("skips labelled ask lines", () => {
    expect(summaryLine(agent("Asked: fix the login\nFixed the login bug."), 200)).toBe(
      "Fixed the login bug.",
    );
    expect(summaryLine(agent("**Zadání:** oprav login\nOpraveno."), 200)).toBe("Opraveno.");
  });
  it("skips lines echoing the task text", () => {
    const task = "Fix the login redirect loop";
    expect(summaryLine(agent("Fix the login redirect loop.\nRemoved the loop."), 200, task)).toBe(
      "Removed the loop.",
    );
  });
  it("falls back to the first line when everything is skipped", () => {
    expect(summaryLine(agent("Asked: x"), 200, "x")).toBe("Asked: x");
  });
  it("Blocked lead still wins", () => {
    const md = buildAgentRunSummary({ agentId: "a", status: "error" }, null, BLOCKED_LOG);
    expect(summaryLine(md, 200, "chybí heslo")).toBe("Blocked: chybí heslo");
  });
});

describe("summaryLine on a workflow run summary", () => {
  const facts = {
    status: "done" as const,
    workflow: "w",
    project: null,
    prUrl: null,
    expectsPr: false,
    needsDecision: false,
    failedReason: null,
    commitsAhead: null,
    durationMs: 1,
    costUsd: 0,
    stages: [{ phase: "a", status: "done" }],
  };
  it("reads the Summary section, not the blockquote or facts table", () => {
    const md = buildRunSummary({ ...facts, lastHandoff: null }, "Shipped the report.\n\nMore.");
    expect(summaryLine(md, 200)).toBe("Shipped the report.");
  });
  it("the placeholder-only body is empty", () => {
    expect(summaryBody(buildRunSummary({ ...facts, lastHandoff: null }, null))).toBe("");
  });
  it("skips the 'last handoff below' placeholder", () => {
    const md = buildRunSummary({ ...facts, lastHandoff: "Handoff result text." }, null);
    expect(summaryLine(md, 200)).toBe("Handoff result text.");
  });
  it("Failed lead comes first", () => {
    const md = buildRunSummary(
      { ...facts, status: "failed", failedReason: "boom", lastHandoff: "Handoff." },
      null,
    );
    expect(summaryLine(md, 200)).toBe("Failed: boom");
  });
});

describe("summary with a handoff block", () => {
  const md = buildAgentRunSummary(
    { agentId: "a", status: "done" },
    "Fixed the login bug.\n\n**Done:**\n- commit abc\n**Decided:**\n- none\n**Open:**\n- none\n**How verified:**\n- tests",
    "",
  );
  it("takes the one-line outcome from the prose and keeps the labels in the body", () => {
    expect(summaryLine(md, 200)).toBe("Fixed the login bug.");
    for (const label of ["Done", "Decided", "Open", "How verified"]) {
      expect(summaryBody(md)).toContain(`**${label}:**`);
    }
  });
});

describe("long agent prose (Task 3 review)", () => {
  it("is cut in the middle, keeping the first line and the handoff", () => {
    const md = buildAgentRunSummary(
      { agentId: "a", status: "done" },
      `FIRST LINE\n${"p".repeat(9000)}\n**How verified:** tests`,
      "",
    );
    expect(summaryLine(md, 200)).toContain("FIRST LINE");
    expect(md).toContain("**How verified:** tests");
  });
});
