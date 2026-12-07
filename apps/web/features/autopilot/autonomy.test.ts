import { type Company, NO_AUTOMATION, type Project, type Team } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import {
  type AutonomyScope,
  EMPTY_AUTOMATION,
  PILL_ORB,
  buildScopes,
  deriveTopbarOrbState,
  effectiveByNode,
  exceptionsOf,
  inColumn,
  inheritAll,
  manualKeys,
  pillTone,
  setLevel,
  toggledLevel,
  visibleScopes,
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
const [acme, web, shop, lone, free] = scopes;
if (!acme || !web || !shop || !lone || !free) throw new Error("scopes");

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
    for (const l of Object.values(effectiveByNode(EMPTY_AUTOMATION, scopes)))
      expect(l).toEqual(NO_AUTOMATION);
  });

  it("the two columns add up: Automat implies Poloautomat", () => {
    expect(["manual", "semi", "auto"].map((l) => inColumn(l as never, "semi"))).toEqual([
      false,
      true,
      true,
    ]);
    expect(["manual", "semi", "auto"].map((l) => inColumn(l as never, "auto"))).toEqual([
      false,
      false,
      true,
    ]);
    // Poloautomat off takes Automat with it, Automat on brings Poloautomat along
    expect(toggledLevel("auto", "semi")).toBe("manual");
    expect(toggledLevel("semi", "semi")).toBe("manual");
    expect(toggledLevel("manual", "semi")).toBe("semi");
    expect(toggledLevel("manual", "auto")).toBe("auto");
    expect(toggledLevel("auto", "auto")).toBe("semi");
  });

  it("setLevel writes an override and a level equal to the parent removes it", () => {
    const on = setLevel(EMPTY_AUTOMATION, acme, NO_AUTOMATION, "autoReview", "auto");
    expect(on.companies).toEqual({ acme: { autoReview: "auto" } });
    const eff = effectiveByNode(on, scopes);
    expect(eff["team:web"]?.autoReview).toBe("auto");
    expect(eff["team:lone"]?.autoReview).toBe("manual");
    const down = setLevel(on, web, eff["company:acme"] ?? NO_AUTOMATION, "autoReview", "semi");
    expect(down.teams).toEqual({ web: { autoReview: "semi" } });
    const back = setLevel(down, web, eff["company:acme"] ?? NO_AUTOMATION, "autoReview", "auto");
    expect(back.teams).toEqual({});
  });

  it("inheritAll drops a row's overrides", () => {
    const a = { ...EMPTY_AUTOMATION, companies: { acme: { autoReview: "auto" as const } } };
    expect(inheritAll(a, acme).companies).toEqual({});
  });

  it("exceptionsOf lists the companies/teams that override something", () => {
    const a = { ...EMPTY_AUTOMATION, teams: { web: { autoReview: "semi" as const } } };
    expect(exceptionsOf(a, scopes)).toEqual([web]);
  });

  it("a project writes projects.<id>, inherits its company (not a team), and inheritAll clears it", () => {
    const base = setLevel(EMPTY_AUTOMATION, acme, NO_AUTOMATION, "autoReview", "auto");
    const eff = effectiveByNode(base, scopes);
    expect(eff["project:shop"]?.autoReview).toBe("auto");
    const on = setLevel(base, shop, eff["company:acme"] ?? NO_AUTOMATION, "autoFixCi", "semi");
    expect(on.projects).toEqual({ shop: { autoFixCi: "semi" } });
    expect(on.teams).toEqual({});
    expect(inheritAll(on, shop).projects).toEqual({});
  });

  it("exceptionsOf lists a project that overrides something", () => {
    const a = { ...EMPTY_AUTOMATION, projects: { shop: { autoReview: "semi" as const } } };
    expect(exceptionsOf(a, scopes)).toEqual([shop]);
  });

  it("manualKeys lists what resolves to manual", () => {
    expect(manualKeys({ ...NO_AUTOMATION, autoReview: "semi", autoFixCi: "auto" })).toEqual([
      "autoAddressComments",
      "autoImplement",
      "autoCommunicate",
      "autoDecideGoals",
    ]);
  });
});

describe("PILL_ORB", () => {
  it("pause and manual sleep (greyed pill); semi and auto stay lit", () => {
    expect(PILL_ORB.paused).toBe("sleep");
    expect(PILL_ORB.manual).toBe("sleep");
    expect(pillTone("manual")).toBe("paused");
    expect(pillTone("semi")).toBe("run");
  });
});

describe("visibleScopes", () => {
  const sc = (node: string, parent: string | null): AutonomyScope => ({
    node,
    kind: node.startsWith("company") ? "company" : "team",
    id: node,
    label: node,
    parent,
  });
  // company:a > team:b > team:c > team:d
  const chain = [
    sc("company:a", null),
    sc("team:b", "company:a"),
    sc("team:c", "team:b"),
    sc("team:d", "team:c"),
  ];
  const lv = (autoReview: "manual" | "semi" | "auto") => ({ ...NO_AUTOMATION, autoReview });
  const nodes = (rows: ReturnType<typeof visibleScopes>) => rows.map((r) => r.scope.node);

  it("collapsed: only companies; rows equal to their parent are hidden", () => {
    const eff = Object.fromEntries(chain.map((s) => [s.node, lv("semi")]));
    expect(nodes(visibleScopes(chain, eff, {}))).toEqual(["company:a"]);
  });

  it("a differing row stays visible under collapsed ancestors, with its path", () => {
    const eff = {
      "company:a": lv("semi"),
      "team:b": lv("semi"),
      "team:c": lv("semi"),
      "team:d": lv("auto"),
    };
    const rows = visibleScopes(chain, eff, {});
    expect(nodes(rows)).toEqual(["company:a", "team:d"]);
    const d = rows[1];
    expect(d?.viaDiff).toBe(true);
    expect(d?.path.map((p) => p.node)).toEqual(["company:a", "team:b", "team:c"]);
  });

  it("a row that equals its parent but has a differing child hides itself, shows the child", () => {
    const eff = {
      "company:a": lv("semi"),
      "team:b": lv("semi"),
      "team:c": lv("auto"),
      "team:d": lv("auto"), // equals c, hidden
    };
    expect(nodes(visibleScopes(chain, eff, {}))).toEqual(["company:a", "team:c"]);
  });

  it("expanding shows everything; a differing row under open ancestors is not viaDiff", () => {
    const eff = {
      "company:a": lv("semi"),
      "team:b": lv("semi"),
      "team:c": lv("auto"),
      "team:d": lv("auto"),
    };
    const open = { "company:a": true, "team:b": true, "team:c": true };
    const rows = visibleScopes(chain, eff, open);
    expect(nodes(rows)).toEqual(chain.map((s) => s.node));
    expect(rows.every((r) => !r.viaDiff)).toBe(true);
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
