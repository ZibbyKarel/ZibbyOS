import type { WorkflowPhase } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { workflowPinsChanged } from "./engine-pins";

const phase = (over: Partial<WorkflowPhase> = {}): WorkflowPhase => ({
  id: "a",
  type: "agent",
  ...over,
});
const parallel = (engine?: "opencode"): WorkflowPhase => ({
  id: "p",
  type: "parallel",
  branches: [{ id: "b", type: "agent", ...(engine ? { engine } : {}) }],
});

describe("workflowPinsChanged", () => {
  it("unchanged pins are not a change", () => {
    const pinned = [phase({ engine: "opencode", engineModel: "m" })];
    expect(workflowPinsChanged(pinned, pinned)).toBe(false);
  });

  it("a new pin is a change", () => {
    expect(workflowPinsChanged([phase()], [phase({ engine: "opencode" })])).toBe(true);
  });

  it("dropping a pin is a change", () => {
    expect(workflowPinsChanged([phase({ engine: "opencode" })], [phase()])).toBe(true);
  });

  it("a branch pin change is a change", () => {
    expect(workflowPinsChanged([parallel()], [parallel("opencode")])).toBe(true);
    expect(workflowPinsChanged([parallel("opencode")], [parallel("opencode")])).toBe(false);
  });

  it("a new unpinned phase is not a change", () => {
    expect(workflowPinsChanged([phase()], [phase(), phase({ id: "b" })])).toBe(false);
  });
});
