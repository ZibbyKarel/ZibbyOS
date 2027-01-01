import { describe, expect, it } from "vitest";
import { branchChildWorkflow, branchTarget } from "./branchLabel";

describe("branchTarget", () => {
  const names = new Map([["kdp-publish", "KDP publish"]]);

  it("names a workflow branch by its child workflow (name, else id)", () => {
    expect(branchTarget({ id: "kdp", workflow: "kdp-publish" }, "tool", names)).toBe("KDP publish");
    expect(branchTarget({ id: "mw", workflow: "mw-publish" }, "tool", names)).toBe("mw-publish");
    expect(branchChildWorkflow({ id: "mw", workflow: "mw-publish" })).toBe("mw-publish");
  });

  it("names an inline agent branch by its agent and a tool branch by the tool label", () => {
    const rev = { id: "rev", type: "agent" as const, agent: "reviewer" };
    expect(branchTarget(rev, "tool")).toBe("reviewer");
    expect(branchTarget({ id: "lint", type: "tool" as const, commands: ["x"] }, "nástroj")).toBe(
      "nástroj",
    );
    expect(branchChildWorkflow(rev)).toBeUndefined();
  });
});
