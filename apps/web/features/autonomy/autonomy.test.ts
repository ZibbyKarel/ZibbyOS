import { type Company, type Project, type Team } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import {
  EMPTY_AUTOMATION,
  PILL_ORB,
  buildScopes,
  deriveTopbarOrbState,
  exceptionsOf,
  pillKey,
  pillTone,
} from "./autonomy";

const companies = [{ id: "acme", name: "Acme" }] as Company[];
const teams = [
  { id: "web", name: "Web", companyId: "acme" },
  { id: "lone", name: "Lone" },
] as Team[];
const projects = [
  { id: "shop", name: "Shop", companyId: "acme" },
  { id: "free", name: "Free" },
  { id: "ghost", name: "Ghost", companyId: "gone" },
] as Project[];
const scopes = buildScopes(companies, teams, projects);
const [, web, shop] = scopes;
if (!web || !shop) throw new Error("scopes");

describe("autonomy tree helpers", () => {
  it("has no default row: companies and orphans hang off the implicit all-manual root", () => {
    expect(scopes.map((s) => [s.node, s.parent])).toEqual([
      ["company:acme", null],
      ["team:web", "company:acme"],
      ["project:shop", "company:acme"],
      ["team:lone", null],
      ["project:free", null],
      ["project:ghost", null],
    ]);
    expect(Object.keys(EMPTY_AUTOMATION).sort()).toEqual(["companies", "projects", "teams"]);
  });

  it("exceptionsOf lists the companies/teams that override something", () => {
    const a = { ...EMPTY_AUTOMATION, teams: { web: { autoReview: "semi" as const } } };
    expect(exceptionsOf(a, scopes)).toEqual([web]);
  });

  it("exceptionsOf lists a project that overrides something", () => {
    const a = { ...EMPTY_AUTOMATION, projects: { shop: { autoReview: "semi" as const } } };
    expect(exceptionsOf(a, scopes)).toEqual([shop]);
  });
});

describe("PILL_ORB", () => {
  it("off duty sleeps on a grey pill; on duty speaks on an amber one", () => {
    expect(pillKey(true)).toBe("paused");
    expect(pillKey(false)).toBe("on");
    expect(PILL_ORB.paused).toBe("sleep");
    expect(PILL_ORB.on).toBe("speak");
    expect(pillTone("paused")).toBe("paused");
    expect(pillTone("on")).toBe("auto");
  });
});

describe("deriveTopbarOrbState", () => {
  const running = [{ status: "running" }];
  const idle = [{ status: "waiting" }, { status: "done" }];
  it.each([
    [running, true, "needs", "waiting"],
    [idle, true, "needs", "waiting"],
    [running, false, "work", "working"],
    [idle, false, "think", null],
    [[], false, "think", null],
  ] as const)("sessions %j waiting=%s -> %s", (sessions, waitingOnOperator, orb, labelKey) => {
    expect(deriveTopbarOrbState({ sessions, waitingOnOperator, modeOrb: "think" })).toEqual({
      orb,
      labelKey,
    });
  });
});
