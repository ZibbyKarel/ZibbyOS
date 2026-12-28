import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import { phaseRole } from "./phase-role";

describe("phaseRole", () => {
  it.each([
    ["a gate with a test skill", { qualify: true, skills: ["test-automator"] }, "testing"],
    ["a test skill without a gate", { skills: ["test-automator"] }, "work"],
    ["a gate without a test skill", { qualify: true, skills: ["code-reviewer"] }, "review"],
    ["no phase", undefined, "work"],
  ])("%s → %s", (_label, phase, role) => {
    expect(phaseRole(phase)).toBe(role);
  });

  it("in the seeded delivery workflow only `review` is a review", async () => {
    const store = new WorkflowsStorageService(
      path.join(__dirname, "../../data-test/zibbyos/workflows"),
    );
    const delivery = await store.get("delivery");
    expect(delivery.phases.filter((p) => phaseRole(p) !== "work").map((p) => p.id)).toEqual([
      "review",
    ]);
    expect(phaseRole(delivery.phases.find((p) => p.id === "review"))).toBe("review");
  });

  it("follows the live delivery recipe's phases", () => {
    const phases = [
      { id: "architekt" },
      { id: "koder", skills: ["tdd-workflow"] },
      { id: "review", qualify: true, skills: ["code-reviewer"] },
      { id: "n-9", qualify: true, skills: ["test-automator"] },
      { id: "dokumentator" },
    ];
    expect(phases.map(phaseRole)).toEqual(["work", "work", "review", "testing", "work"]);
  });
});
