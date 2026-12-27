import { describe, expect, it } from "vitest";
import { SECTIONS, sectionForPath } from "./config";

describe("sectionForPath", () => {
  it.each([
    ["/dashboard", "dashboard"],
    ["/dashboard/inbox/issues/p/i", "dashboard"],
    ["/dashboard/board", "dashboard"],
    ["/work/goals", "work"],
    ["/work/goals/my-prs", "work"],
    ["/work/automations", "work"],
    ["/work/automations/memory-distill", "work"],
    ["/companies", "companies"],
    ["/teams/x", "companies"],
    ["/projects/x/roadmap", "companies"],
    ["/workforce/agents/e1", "workforce"],
    ["/workforce/departments/dev/team", "workforce"],
    ["/activity/channels", "activity"],
    ["/activity/approvals", "activity"],
    ["/governance/gates", "governance"],
    ["/governance/spend", "governance"],
    ["/system/registries", "workforce"],
    ["/system/registries/hooks/foo", "workforce"],
    ["/system/registries/skills/s1", "workforce"],
    ["/system/settings/general", "system"],
  ])("maps %s to %s", (path, section) => {
    expect(sectionForPath(path)).toBe(section);
  });

  it("falls back to dashboard and does not match partial segments", () => {
    expect(sectionForPath("/unknown")).toBe("dashboard");
    expect(sectionForPath("/teamsfoo")).toBe("dashboard");
  });
});

describe("SECTIONS sub-menus", () => {
  it("puts the board between the Bridge and the Inbox", () => {
    const dashboard = SECTIONS.find((s) => s.id === "dashboard");
    expect(dashboard?.tabs.map((t) => t.id)).toEqual(["map", "board", "overview"]);
  });

  it("groups AI and Settings sub-menus", () => {
    const ids = (id: string) => SECTIONS.find((s) => s.id === id)?.tabs.map((t) => t.id);
    expect(ids("workforce")).toEqual([
      "agents",
      "departments",
      "skills",
      "commands",
      "mcp",
      "hooks",
      "marketplaces",
    ]);
    expect(ids("system")).toEqual([
      "general",
      "access",
      "ai-engines",
      "runtime",
      "status",
      "inventory",
    ]);
    expect(SECTIONS.find((s) => s.id === "system")?.href).toBe("/system/settings/general");
    // todo-14: the Tasks list is gone (merged into Activity → Runs).
    expect(ids("work")).toEqual(["goals", "workflows", "automations", "downloads"]);
    expect(SECTIONS.find((s) => s.id === "work")?.href).toBe("/work/goals");
    // todo-19: Approvals moved from Governance to Activity.
    expect(ids("activity")).toEqual(["log", "runs", "approvals", "pull-requests", "channels"]);
    expect(ids("governance")).toEqual(["autonomy", "gates", "patterns", "budgets", "spend"]);
    expect(SECTIONS.find((s) => s.id === "governance")?.href).toBe("/governance/autonomy");
  });
});
