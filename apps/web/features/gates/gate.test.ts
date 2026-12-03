import { describe, expect, it } from "vitest";
import { ruleGlyph, ruleLabel } from "./gate";

describe("ruleGlyph / ruleLabel", () => {
  it("maps the first match condition to a concern glyph", () => {
    expect(ruleGlyph([{ type: "action", action: "purchase" }])).toBe("dollar");
    expect(ruleGlyph([{ type: "action", action: "git.push", branch: "main" }])).toBe("branch");
    expect(ruleGlyph([{ type: "action", action: "pr.merge" }])).toBe("github");
    expect(ruleGlyph([{ type: "action", action: "delete" }])).toBe("file");
    expect(ruleGlyph([{ type: "threshold", metric: "purchase.amount", op: "gt", value: 1 }])).toBe(
      "dollar",
    );
    expect(ruleGlyph([{ type: "action", action: "something-new" }])).toBe("shield");
  });

  it("labels an unnamed rule with its matcher", () => {
    expect(ruleLabel({ match: [{ type: "action", action: "git.push", branch: "main" }] })).toBe(
      "git.push → main",
    );
    expect(ruleLabel({ name: "Push", match: [{ type: "tool", tool: "x" }] })).toBe("Push");
  });
});
