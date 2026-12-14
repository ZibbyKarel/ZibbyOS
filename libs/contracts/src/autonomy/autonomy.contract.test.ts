import { describe, expect, it } from "vitest";
import { AutonomyStateSchema, SetAutonomyInputSchema, autonomyContract } from "../index";

describe("autonomyContract", () => {
  it("exposes GET and PUT /api/autopilot", () => {
    expect(autonomyContract.getAutonomy.path).toBe("/api/autopilot");
    expect(autonomyContract.setAutonomy.method).toBe("PUT");
  });

  it("accepts paused and a level tree, rejects the old level and unknown keys", () => {
    expect(SetAutonomyInputSchema.safeParse({ paused: true }).success).toBe(true);
    expect(SetAutonomyInputSchema.safeParse({}).success).toBe(true);
    expect(SetAutonomyInputSchema.safeParse({ paused: "yes" }).success).toBe(false);
    expect(SetAutonomyInputSchema.safeParse({ level: "full" }).success).toBe(false);
    expect(SetAutonomyInputSchema.safeParse({ paused: false, by: "operator" }).success).toBe(false);
    expect(AutonomyStateSchema.safeParse({ paused: false, sneaky: 1 }).success).toBe(false);
  });
});
