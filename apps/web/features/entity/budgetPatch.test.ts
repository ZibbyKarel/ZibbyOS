import { describe, expect, it } from "vitest";
import { withCap } from "./budgetPatch";

type B = { dailyRuns?: number; monthlyCostCapUsd?: number };

describe("withCap", () => {
  const budget: B = { dailyRuns: 3, monthlyCostCapUsd: 40 };

  it("keeps the sibling caps", () => {
    expect(withCap(budget, "dailyRuns", "5", "int")).toEqual({
      dailyRuns: 5,
      monthlyCostCapUsd: 40,
    });
  });

  it("a blank value deletes the key", () => {
    expect(withCap(budget, "dailyRuns", "  ", "int")).toEqual({ monthlyCostCapUsd: 40 });
  });

  it("rejects zero, garbage and negatives", () => {
    for (const raw of ["0", "abc", "-1"]) {
      expect(withCap(budget, "dailyRuns", raw, "int")).toBeNull();
      expect(withCap(budget, "monthlyCostCapUsd", raw, "usd")).toBeNull();
    }
  });

  it("a usd cap keeps decimals", () => {
    expect(withCap<B>(undefined, "monthlyCostCapUsd", "12.5", "usd")).toEqual({
      monthlyCostCapUsd: 12.5,
    });
  });
});
