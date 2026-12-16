import { describe, expect, it } from "vitest";
import {
  AUTOMATION_KEYS,
  AutomationLevelsSchema,
  type AutonomyAutomation,
  AutonomyLocationSchema,
  AutonomyStateSchema,
  AutonomyStatusSchema,
  NO_AUTOMATION,
  SetAutonomyInputSchema,
  migrateGlobalRowAutonomyState,
  migrateLegacyAutonomyState,
  migrateModeAutonomyState,
  resolveAutonomyAutomation,
  resolveAutonomyCells,
  resolveAutonomyLevels,
} from "../index";

const tree: AutonomyAutomation = {
  companies: { shoptet: { autoImplement: "auto", autoReview: "auto" } },
  teams: { devrel: { autoReview: "manual", autoAddressComments: "semi" } },
  projects: {},
};

describe("the table has no default row", () => {
  it("a place without a cell is manual", () => {
    expect(resolveAutonomyLevels({ automation: tree }, {})).toEqual(NO_AUTOMATION);
    expect(resolveAutonomyLevels({ automation: tree }, { teamId: "gone" })).toEqual(NO_AUTOMATION);
    expect(resolveAutonomyCells({}, {})).toEqual(NO_AUTOMATION);
  });
});

describe("effective level = the table cell", () => {
  const automation: AutonomyAutomation = {
    companies: { co: { autoReview: "auto", autoImplement: "semi", autoFixCi: "manual" } },
    teams: {},
    projects: {},
  };
  const at = { companyId: "co" };

  it("the cell applies as stored, nothing caps it", () => {
    expect(resolveAutonomyLevels({ automation }, at)).toMatchObject({
      autoReview: "auto",
      autoImplement: "semi",
      autoFixCi: "manual",
    });
    expect(resolveAutonomyLevels({ automation }, at)).toEqual(
      resolveAutonomyCells({ automation }, at),
    );
  });

  it("an unset place stays manual", () => {
    expect(resolveAutonomyLevels({ automation }, { companyId: "other" })).toEqual(NO_AUTOMATION);
  });

  it("goals cells follow the same rule", () => {
    const goals: AutonomyAutomation = {
      companies: { co: { autoDecideGoals: "semi" } },
      teams: { devrel: { autoDecideGoals: "auto" } },
      projects: { p: { autoDecideGoals: "auto" } },
    };
    const place = { companyId: "co", teamId: "devrel", projectId: "p" };
    expect(resolveAutonomyLevels({ automation: goals }, place).autoDecideGoals).toBe("auto");
    expect(resolveAutonomyLevels({ automation: goals }, { companyId: "co" }).autoDecideGoals).toBe(
      "semi",
    );
  });
});

describe("resolveAutonomyAutomation", () => {
  const cells = {
    autoImplement: "semi",
    autoReview: "auto",
    autoAddressComments: "semi",
    autoCommunicate: "auto",
    autoFixCi: "manual",
    autoDecideGoals: "manual",
  } as const;
  const automation: AutonomyAutomation = { companies: { co: cells }, teams: {}, projects: {} };

  it("is not-manual per effective level: semi and auto both start work", () => {
    expect(resolveAutonomyAutomation({ paused: false, automation }, { companyId: "co" })).toEqual({
      autoImplement: true,
      autoReview: true,
      autoAddressComments: true,
      autoCommunicate: true,
      autoFixCi: false,
      autoDecideGoals: false,
      initiative: false,
    });
  });

  it("is all false while paused or when there is no tree", () => {
    const at = { companyId: "co" };
    const none = (v: object) => Object.values(v).some(Boolean);
    expect(none(resolveAutonomyAutomation({ paused: true, automation }, at))).toBe(false);
    expect(none(resolveAutonomyAutomation({ paused: false }, at))).toBe(false);
    // The pause does not touch the levels themselves.
    expect(resolveAutonomyLevels({ automation }, at).autoReview).toBe("auto");
  });

  it("applies project > team > company", () => {
    const s = {
      paused: false,
      automation: {
        companies: { shoptet: { autoReview: "auto" as const, autoFixCi: "semi" as const } },
        teams: { devrel: { autoReview: "semi" as const, autoFixCi: "auto" as const } },
        projects: { eshop: { autoReview: "manual" as const } },
      },
    };
    const at = { companyId: "shoptet", teamId: "devrel", projectId: "eshop" };
    expect(resolveAutonomyLevels(s, at)).toMatchObject({
      autoReview: "manual",
      autoFixCi: "auto",
    });
    expect(resolveAutonomyLevels(s, { companyId: "shoptet", projectId: "eshop" }).autoFixCi).toBe(
      "semi",
    );
    expect(resolveAutonomyLevels(s, { projectId: "other" })).toEqual(NO_AUTOMATION);
  });

  it("a project manual beats a team auto at every place of a PR", () => {
    const places = ["devrel", "frontend"].map((teamId) => ({
      companyId: "shoptet",
      teamId,
      projectId: "eshop",
    }));
    const s = {
      paused: false,
      automation: {
        companies: {},
        teams: {
          devrel: { autoReview: "auto" as const },
          frontend: { autoReview: "auto" as const },
        },
        projects: { eshop: { autoReview: "manual" as const } },
      },
    };
    expect(places.some((at) => resolveAutonomyAutomation(s, at).autoReview)).toBe(false);
  });
});

describe("cell defaults", () => {
  it("autoDecideGoals, autoFixCi and initiative default to manual for trees written without them", () => {
    const legacy: Record<string, string> = { ...NO_AUTOMATION };
    delete legacy.autoDecideGoals;
    delete legacy.autoFixCi;
    delete legacy.initiative;
    const parsed = AutomationLevelsSchema.parse(legacy);
    expect(parsed.autoDecideGoals).toBe("manual");
    expect(parsed.autoFixCi).toBe("manual");
    expect(parsed.initiative).toBe("manual");
    expect(AUTOMATION_KEYS).toContain("initiative");
    expect(Object.keys(NO_AUTOMATION)).toEqual([...AUTOMATION_KEYS]);
  });

  it("rejects unknown level cells and unknown keys", () => {
    expect(AutomationLevelsSchema.safeParse({ ...NO_AUTOMATION, sneaky: "auto" }).success).toBe(
      false,
    );
    expect(AutomationLevelsSchema.safeParse({ ...NO_AUTOMATION, autoReview: true }).success).toBe(
      false,
    );
  });
});

describe("autonomy state + input schemas", () => {
  it("parses a new state, defaulting the maps to empty", () => {
    expect(AutonomyStateSchema.parse({ paused: false })).toEqual({ paused: false });
    const parsed = AutonomyStateSchema.parse({ paused: true, automation: {} });
    expect(parsed).not.toHaveProperty("mode");
    expect(parsed.automation).toEqual({ companies: {}, teams: {}, projects: {} });
  });

  it("the input and status no longer carry a mode", () => {
    expect(SetAutonomyInputSchema.safeParse({ mode: "auto" }).success).toBe(false);
    expect(SetAutonomyInputSchema.safeParse({}).success).toBe(true);
    expect(AutonomyStatusSchema.safeParse({ paused: false, pendingApprovals: 0 }).success).toBe(
      true,
    );
  });

  it("an old file without projects parses with an empty map, and stamps without projectId stay valid", () => {
    const parsed = AutonomyStateSchema.parse({
      paused: false,
      automation: { companies: {}, teams: {} },
    });
    expect(parsed.automation?.projects).toEqual({});
    expect(AutonomyLocationSchema.parse({ companyId: "c", teamId: "t" })).toEqual({
      companyId: "c",
      teamId: "t",
    });
    expect(AutonomyLocationSchema.safeParse({ projectId: "" }).success).toBe(false);
  });
});

describe("global-row migration (table with a default row -> mode -> pause/clamp)", () => {
  const row = (level: "manual" | "semi" | "auto") =>
    Object.fromEntries(AUTOMATION_KEYS.map((k) => [k, level]));

  it("the live file: a uniform semi row clamps every auto cell to semi, nothing is raised", () => {
    const live = {
      paused: false,
      since: "2026-11-30T12:25:32.279Z",
      by: "operator",
      automation: {
        global: {
          autoReview: "semi",
          autoAddressComments: "semi",
          autoImplement: "semi",
          autoCommunicate: "semi",
          autoFixCi: "semi",
          autoDecideGoals: "semi",
        },
        companies: { shoptet: { autoImplement: "manual", autoCommunicate: "manual" } },
        teams: {
          devrel: {
            autoReview: "semi",
            autoAddressComments: "auto",
            autoCommunicate: "manual",
            autoFixCi: "auto",
          },
        },
        projects: {
          publishing: {
            autoReview: "auto",
            autoAddressComments: "auto",
            autoCommunicate: "auto",
            autoFixCi: "auto",
            autoDecideGoals: "auto",
          },
        },
      },
    };
    const parsed = AutonomyStateSchema.parse(live);
    expect(parsed).not.toHaveProperty("mode");
    expect(parsed.paused).toBe(false);
    expect(parsed.since).toBe("2026-11-30T12:25:32.279Z");
    expect(parsed.by).toBe("operator");
    expect(parsed.automation).not.toHaveProperty("global");
    expect(parsed.automation).toEqual({
      companies: live.automation.companies,
      teams: {
        devrel: {
          autoReview: "semi",
          autoAddressComments: "semi",
          autoCommunicate: "manual",
          autoFixCi: "semi",
        },
      },
      projects: {
        publishing: {
          autoReview: "semi",
          autoAddressComments: "semi",
          autoCommunicate: "semi",
          autoFixCi: "semi",
          autoDecideGoals: "semi",
        },
      },
    });
  });

  it("a uniform auto row keeps the cells; a manual row pauses, cells untouched", () => {
    const cells = { companies: { co: { autoReview: "auto" } }, teams: {}, projects: {} };
    const auto = AutonomyStateSchema.parse({
      paused: false,
      automation: { global: row("auto"), ...cells },
    });
    expect(auto.paused).toBe(false);
    expect(auto.automation).toEqual(cells);
    const manual = AutonomyStateSchema.parse({
      paused: false,
      automation: { global: row("manual"), ...cells },
    });
    expect(manual.paused).toBe(true);
    expect(manual.automation).toEqual(cells);
  });

  it("a mixed row becomes its lowest level, so nothing gains autonomy", () => {
    const mixed = { ...row("auto"), autoFixCi: "semi", autoDecideGoals: "manual" };
    expect(
      migrateGlobalRowAutonomyState({ paused: false, automation: { global: mixed } }),
    ).toMatchObject({
      mode: "manual",
    });
    const semiAuto = { ...row("auto"), autoFixCi: "semi" };
    expect(
      migrateGlobalRowAutonomyState({ paused: false, automation: { global: semiAuto } }),
    ).toMatchObject({
      mode: "semi",
    });
    // Through the whole chain: the lowest-level row clamps an auto cell, never raises a semi one.
    const parsed = AutonomyStateSchema.parse({
      paused: false,
      automation: {
        global: semiAuto,
        companies: { co: { autoReview: "auto", autoImplement: "semi" } },
      },
    });
    expect(parsed.paused).toBe(false);
    expect(parsed.automation?.companies.co).toEqual({ autoReview: "semi", autoImplement: "semi" });
  });

  it("an existing mode wins; the row is only dropped", () => {
    const parsed = AutonomyStateSchema.parse({
      paused: false,
      mode: "auto",
      automation: { global: row("manual"), companies: {}, teams: {} },
    });
    expect(parsed.paused).toBe(false);
    expect(parsed).not.toHaveProperty("mode");
    expect(parsed.automation).not.toHaveProperty("global");
  });

  it("leaves a state without a global row (and non-objects) untouched", () => {
    const fresh = { paused: true, automation: { companies: {} } };
    expect(migrateGlobalRowAutonomyState(fresh)).toBe(fresh);
    expect(migrateGlobalRowAutonomyState("garbage")).toBe("garbage");
  });
});

describe("legacy (level off|full) migration", () => {
  const legacyTree = (toggle: boolean) => ({
    global: {
      autoReview: toggle,
      autoAddressComments: false,
      autoImplement: toggle,
      autoCommunicate: false,
      autoFixCi: toggle,
    },
    companies: { shoptet: { autoReview: !toggle } },
    teams: {},
  });

  it("level full: true -> auto, false -> manual; the old row (lowest level) pauses", () => {
    const s = AutonomyStateSchema.parse({ level: "full", automation: legacyTree(true) });
    expect(s.automation).not.toHaveProperty("global");
    expect(s.automation?.companies).toEqual({ shoptet: { autoReview: "manual" } });
    // The row mixed auto and manual: lowest = manual, which pauses.
    expect(s.paused).toBe(true);
  });

  it("level full with an all-true row keeps auto; level off with an all-true row stays semi", () => {
    const allTrue = {
      autoReview: true,
      autoAddressComments: true,
      autoImplement: true,
      autoCommunicate: true,
      autoFixCi: true,
      autoDecideGoals: true,
    };
    const body = { global: allTrue, companies: { co: { autoReview: true } }, teams: {} };
    const full = AutonomyStateSchema.parse({ level: "full", automation: body });
    expect(full.paused).toBe(false);
    expect(full.automation?.companies).toEqual({ co: { autoReview: "auto" } });
    const off = AutonomyStateSchema.parse({ level: "off", automation: body });
    expect(off.paused).toBe(false);
    expect(off.automation?.companies).toEqual({ co: { autoReview: "semi" } });
  });

  it("takes autoCommunicate from the stored scope when the tree predates it", () => {
    const global: Record<string, unknown> = {
      autoReview: true,
      autoAddressComments: true,
      autoImplement: true,
      autoFixCi: true,
      autoDecideGoals: true,
    };
    const mk = (level: string) =>
      AutonomyStateSchema.parse({
        level,
        scope: { reviews: true, comments: true, communication: true },
        automation: { global, companies: {}, teams: {} },
      });
    // communication true joins an otherwise all-true row, so the row is uniform: nothing pauses.
    expect(mk("full").paused).toBe(false);
    expect(mk("off").paused).toBe(false);
  });

  it("keeps since/by, and a legacy state without a tree has no tree", () => {
    const s = AutonomyStateSchema.parse({
      level: "full",
      scope: { reviews: true, comments: true, communication: true },
      since: "2026-01-01T00:00:00.000Z",
      by: "operator",
    });
    expect(s).toEqual({
      paused: false,
      since: "2026-01-01T00:00:00.000Z",
      by: "operator",
    });
    expect(Object.values(resolveAutonomyAutomation(s, {})).some(Boolean)).toBe(false);
  });

  it("leaves new-shape and non-object input untouched", () => {
    const fresh = { paused: true };
    expect(migrateLegacyAutonomyState(fresh)).toBe(fresh);
    expect(migrateLegacyAutonomyState("garbage")).toBe("garbage");
  });
});

describe("mode migration (the old global cap -> pause/clamp, never raises)", () => {
  const live =
    '{"paused":false,"mode":"auto","since":"2026-12-16T12:40:46.773Z","by":"operator","automation":{"companies":{"zibby-corp":{"autoReview":"semi"}},"teams":{},"projects":{"publishing":{"autoReview":"auto","initiative":"semi"}}}}';
  const cells = {
    companies: { co: { autoReview: "auto", autoImplement: "semi" } },
    teams: { t: { autoFixCi: "auto" } },
    projects: { p: { initiative: "auto", autoReview: "manual" } },
  };

  it("the live file comes out identical minus mode", () => {
    const { mode, ...rest } = JSON.parse(live);
    expect(mode).toBe("auto");
    expect(AutonomyStateSchema.parse(JSON.parse(live))).toEqual(rest);
  });

  it("no mode key: unchanged", () => {
    const fresh = { paused: false, automation: cells };
    expect(migrateModeAutonomyState(fresh)).toBe(fresh);
    expect(migrateModeAutonomyState("garbage")).toBe("garbage");
  });

  it("auto: just drops the key", () => {
    const s = AutonomyStateSchema.parse({ paused: false, mode: "auto", automation: cells });
    expect(s.paused).toBe(false);
    expect(s).not.toHaveProperty("mode");
    expect(s.automation).toEqual(cells);
  });

  it("semi: clamps every auto cell to semi, leaves the rest, drops the key", () => {
    const s = AutonomyStateSchema.parse({ paused: false, mode: "semi", automation: cells });
    expect(s.paused).toBe(false);
    expect(s).not.toHaveProperty("mode");
    expect(s.automation).toEqual({
      companies: { co: { autoReview: "semi", autoImplement: "semi" } },
      teams: { t: { autoFixCi: "semi" } },
      projects: { p: { initiative: "semi", autoReview: "manual" } },
    });
  });

  it("manual or an unknown value: pauses, cells untouched, key dropped", () => {
    for (const mode of ["manual", "bogus"]) {
      const s = AutonomyStateSchema.parse({ paused: false, mode, automation: cells });
      expect(s.paused).toBe(true);
      expect(s).not.toHaveProperty("mode");
      expect(s.automation).toEqual(cells);
    }
  });
});
