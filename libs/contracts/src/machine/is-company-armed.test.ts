import { describe, expect, it } from "vitest";
import { isGoalScopeArmed } from "../goals/goal.schema";
import { isCompanyArmed } from "./machine.schema";

describe("isCompanyArmed", () => {
  it("arms everything when companies is missing or empty", () => {
    expect(isCompanyArmed("acme", undefined)).toBe(true);
    expect(isCompanyArmed("acme", {})).toBe(true);
    expect(isCompanyArmed("acme", { companies: [] })).toBe(true);
  });
  it("always arms work with no company", () => {
    expect(isCompanyArmed(undefined, { companies: ["a"] })).toBe(true);
    expect(isCompanyArmed(null, { companies: ["a"] })).toBe(true);
  });
  it("arms only listed companies otherwise", () => {
    expect(isCompanyArmed("a", { companies: ["a", "b"] })).toBe(true);
    expect(isCompanyArmed("c", { companies: ["a", "b"] })).toBe(false);
  });
});

describe("isGoalScopeArmed", () => {
  const projects = [
    { id: "p1", companyId: "a" },
    { id: "p2", companyId: "b" },
  ];
  const machine = { companies: ["a"] };
  it("follows the company for a company scope", () => {
    expect(isGoalScopeArmed({ kind: "company", companyId: "a" }, projects, machine)).toBe(true);
    expect(isGoalScopeArmed({ kind: "company", companyId: "b" }, projects, machine)).toBe(false);
  });
  it("needs every project's company for a project scope; none/all are not company-owned", () => {
    expect(isGoalScopeArmed({ kind: "projects", projectIds: ["p1"] }, projects, machine)).toBe(
      true,
    );
    expect(
      isGoalScopeArmed({ kind: "projects", projectIds: ["p1", "p2"] }, projects, machine),
    ).toBe(false);
    expect(isGoalScopeArmed({ kind: "none" }, projects, machine)).toBe(true);
    expect(isGoalScopeArmed({ kind: "all" }, projects, machine)).toBe(true);
  });
});
