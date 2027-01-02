import { describe, expect, it } from "vitest";
import { RoadmapPlanInputSchema } from "./roadmap-plan.schema";

const task = (key: string) => ({ key, name: key });
const epic = (key: string, n: number) => ({
  key,
  projectId: "acme",
  name: key,
  tasks: Array.from({ length: n }, (_, i) => task(`${key}-${i}`)),
});

describe("RoadmapPlanInputSchema", () => {
  it("defaults description and dependsOn", () => {
    const plan = RoadmapPlanInputSchema.parse({ direction: "d", epics: [epic("e", 1)] });
    expect(plan.epics[0]?.tasks[0]).toMatchObject({ description: "", dependsOn: [] });
  });

  it("refuses more than 60 tasks in total", () => {
    const epics = ["a", "b", "c", "d"].map((k) => epic(k, 15));
    expect(RoadmapPlanInputSchema.safeParse({ direction: "d", epics }).success).toBe(true);
    expect(
      RoadmapPlanInputSchema.safeParse({ direction: "d", epics: [...epics, epic("x", 1)] }).success,
    ).toBe(false);
  });

  it("refuses a key with spaces", () => {
    const bad = { direction: "d", epics: [{ ...epic("e", 1), key: "my epic" }] };
    expect(RoadmapPlanInputSchema.safeParse(bad).success).toBe(false);
  });
});
