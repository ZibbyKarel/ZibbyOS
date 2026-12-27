import { describe, expect, it } from "vitest";
import { type RetryBriefFacts, buildRetryBrief } from "./retry-brief";

const facts: RetryBriefFacts = {
  phaseId: "review",
  attempt: 1,
  verdict: "gap",
  artifact: "/r/05_review/review.md",
  log: "/r/05_review.failure.log",
  usualInput: "/r/01_architekt/plan.md",
  originalRequest: "/r/context/input.md",
  earlier: [],
};

describe("buildRetryBrief", () => {
  it("lists what was rejected, the usual input and the request, with the log only if needed", () => {
    const text = buildRetryBrief(facts);
    expect(text.split("\n")[0]).toBe('Phase "review" failed (attempt 1), verdict: gap.');
    expect(text).toContain('1. What was rejected: "/r/05_review/review.md"');
    expect(text).toContain('2. Your usual input: "/r/01_architekt/plan.md"');
    expect(text).toContain('3. The original request: "/r/context/input.md"');
    expect(text).toContain(
      'Full log of the failed phase, only if needed: "/r/05_review.failure.log"',
    );
    expect(text).not.toContain("Earlier rejections");
  });

  it("makes the log item 1 when the stage crashed without an artifact", () => {
    const text = buildRetryBrief({ ...facts, verdict: undefined, artifact: null });
    expect(text.split("\n")[0]).toBe('Phase "review" failed (attempt 1).');
    expect(text).toContain('1. The log of the failed phase: "/r/05_review.failure.log"');
    expect(text).not.toContain("only if needed");
  });

  it("makes both the artifact and the log must-read after an error", () => {
    const text = buildRetryBrief({ ...facts, verdict: undefined });
    expect(text).toContain('1. What was rejected: "/r/05_review/review.md"');
    expect(text).toContain('2. The log of the failed phase: "/r/05_review.failure.log"');
    expect(text).not.toContain("only if needed");
  });

  it("lists earlier rejections and never names one file twice", () => {
    const text = buildRetryBrief({
      ...facts,
      usualInput: facts.originalRequest,
      earlier: ["/r/03_review/review.md"],
    });
    expect(text).toContain(
      'Earlier rejections in this run - do not bring these problems back:\n\n- "/r/03_review/review.md"',
    );
    expect(text.split('"/r/context/input.md"')).toHaveLength(2);
  });
});
