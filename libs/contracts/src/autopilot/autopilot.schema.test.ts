import { describe, expect, it } from "vitest";
import {
  AUTOMATION_KEYS,
  AutomationLevelsSchema,
  type AutopilotAutomation,
  AutopilotLocationSchema,
  AutopilotStateSchema,
  AutopilotStatusSchema,
  NO_AUTOMATION,
  SetAutopilotInputSchema,
  migrateGlobalRowAutopilotState,
  migrateLegacyAutopilotState,
  resolveAutopilotAutomation,
  resolveAutopilotCells,
  resolveAutopilotLevels,
} from "../index";

const tree: AutopilotAutomation = {
  companies: { shoptet: { autoImplement: "auto", autoReview: "auto" } },
  teams: { devrel: { autoReview: "manual", autoAddressComments: "semi" } },
  projects: {},
};

describe("the table has no default row", () => {
  it("a place without a cell is manual, whatever the mode", () => {
    for (const mode of ["manual", "semi", "auto"] as const) {
      expect(resolveAutopilotLevels({ mode, automation: tree }, {})).toEqual(NO_AUTOMATION);
      expect(resolveAutopilotLevels({ mode, automation: tree }, { teamId: "gone" })).toEqual(
        NO_AUTOMATION,
      );
    }
  });

  it("rejects a global row in the table and unknown keys", () => {
    expect(
      SetAutopilotInputSchema.safeParse({ automation: { global: NO_AUTOMATION } }).success,
    ).toBe(false);
  });

  it("without a tree, cells and levels are a fresh all-manual object", () => {
    const a = resolveAutopilotLevels({}, {});
    expect(a).toEqual(NO_AUTOMATION);
    expect(a).not.toBe(NO_AUTOMATION);
    expect(resolveAutopilotCells({}, {})).toEqual(NO_AUTOMATION);
  });
});

describe("effective level = the lower of the mode and the cell", () => {
  const automation: AutopilotAutomation = {
    companies: { co: { autoReview: "auto", autoImplement: "semi", autoFixCi: "manual" } },
    teams: {},
    projects: {},
  };
  const at = { companyId: "co" };

  it("mode auto: the cell applies as stored", () => {
    expect(resolveAutopilotLevels({ mode: "auto", automation }, at)).toMatchObject({
      autoReview: "auto",
      autoImplement: "semi",
      autoFixCi: "manual",
    });
  });

  it("mode semi caps auto cells at semi, never raises", () => {
    expect(resolveAutopilotLevels({ mode: "semi", automation }, at)).toMatchObject({
      autoReview: "semi",
      autoImplement: "semi",
      autoFixCi: "manual",
    });
  });

  it("mode manual (or absent) is the master off, but the cells stay readable", () => {
    expect(resolveAutopilotLevels({ mode: "manual", automation }, at)).toEqual(NO_AUTOMATION);
    expect(resolveAutopilotLevels({ automation }, at)).toEqual(NO_AUTOMATION);
    expect(resolveAutopilotCells({ automation }, at).autoReview).toBe("auto");
  });

  it("an unset place stays manual even in auto mode", () => {
    expect(resolveAutopilotLevels({ mode: "auto", automation }, { companyId: "other" })).toEqual(
      NO_AUTOMATION,
    );
  });

  it("goals cells follow the same rule (no exception to the master switch)", () => {
    const goals: AutopilotAutomation = {
      companies: { co: { autoDecideGoals: "semi" } },
      teams: { devrel: { autoDecideGoals: "auto" } },
      projects: { p: { autoDecideGoals: "auto" } },
    };
    const place = { companyId: "co", teamId: "devrel", projectId: "p" };
    expect(resolveAutopilotLevels({ mode: "manual", automation: goals }, place)).toEqual(
      NO_AUTOMATION,
    );
    expect(resolveAutopilotLevels({ mode: "auto", automation: goals }, place).autoDecideGoals).toBe(
      "auto",
    );
    expect(
      resolveAutopilotLevels({ mode: "auto", automation: goals }, { companyId: "co" })
        .autoDecideGoals,
    ).toBe("semi");
  });
});

describe("resolveAutopilotAutomation", () => {
  const cells = {
    autoImplement: "semi",
    autoReview: "auto",
    autoAddressComments: "semi",
    autoCommunicate: "auto",
    autoFixCi: "manual",
    autoDecideGoals: "manual",
  } as const;
  const automation: AutopilotAutomation = { companies: { co: cells }, teams: {}, projects: {} };

  it("is not-manual per effective level: semi and auto both start work", () => {
    expect(
      resolveAutopilotAutomation({ paused: false, mode: "auto", automation }, { companyId: "co" }),
    ).toEqual({
      autoImplement: true,
      autoReview: true,
      autoAddressComments: true,
      autoCommunicate: true,
      autoFixCi: false,
      autoDecideGoals: false,
      initiative: false,
    });
  });

  it("is all false while paused, the mode is manual, or there is no tree", () => {
    const at = { companyId: "co" };
    const none = (v: object) => Object.values(v).some(Boolean);
    expect(none(resolveAutopilotAutomation({ paused: true, mode: "auto", automation }, at))).toBe(
      false,
    );
    expect(
      none(resolveAutopilotAutomation({ paused: false, mode: "manual", automation }, at)),
    ).toBe(false);
    expect(none(resolveAutopilotAutomation({ paused: false, mode: "auto" }, at))).toBe(false);
    // The pause does not touch the levels themselves.
    expect(resolveAutopilotLevels({ mode: "auto", automation }, at).autoReview).toBe("auto");
  });

  it("applies project > team > company", () => {
    const s = {
      paused: false,
      mode: "auto" as const,
      automation: {
        companies: { shoptet: { autoReview: "auto" as const, autoFixCi: "semi" as const } },
        teams: { devrel: { autoReview: "semi" as const, autoFixCi: "auto" as const } },
        projects: { eshop: { autoReview: "manual" as const } },
      },
    };
    const at = { companyId: "shoptet", teamId: "devrel", projectId: "eshop" };
    expect(resolveAutopilotLevels(s, at)).toMatchObject({
      autoReview: "manual",
      autoFixCi: "auto",
    });
    expect(resolveAutopilotLevels(s, { companyId: "shoptet", projectId: "eshop" }).autoFixCi).toBe(
      "semi",
    );
    expect(resolveAutopilotLevels(s, { projectId: "other" })).toEqual(NO_AUTOMATION);
  });

  it("a project manual beats a team auto at every place of a PR", () => {
    const places = ["devrel", "frontend"].map((teamId) => ({
      companyId: "shoptet",
      teamId,
      projectId: "eshop",
    }));
    const s = {
      paused: false,
      mode: "auto" as const,
      automation: {
        companies: {},
        teams: {
          devrel: { autoReview: "auto" as const },
          frontend: { autoReview: "auto" as const },
        },
        projects: { eshop: { autoReview: "manual" as const } },
      },
    };
    expect(places.some((at) => resolveAutopilotAutomation(s, at).autoReview)).toBe(false);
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

describe("autopilot state + input schemas", () => {
  it("parses a new state, defaulting mode to manual and the maps to empty", () => {
    expect(AutopilotStateSchema.parse({ paused: false })).toEqual({
      paused: false,
      mode: "manual",
    });
    const parsed = AutopilotStateSchema.parse({ paused: true, mode: "semi", automation: {} });
    expect(parsed.mode).toBe("semi");
    expect(parsed.automation).toEqual({ companies: {}, teams: {}, projects: {} });
  });

  it("the input takes an optional mode, the status carries it", () => {
    expect(SetAutopilotInputSchema.safeParse({ mode: "auto" }).success).toBe(true);
    expect(SetAutopilotInputSchema.safeParse({ mode: "full" }).success).toBe(false);
    expect(SetAutopilotInputSchema.safeParse({}).success).toBe(true);
    expect(AutopilotStatusSchema.safeParse({ paused: false, pendingApprovals: 0 }).success).toBe(
      false,
    );
    expect(
      AutopilotStatusSchema.safeParse({ paused: false, mode: "semi", pendingApprovals: 0 }).success,
    ).toBe(true);
  });

  it("an old file without projects parses with an empty map, and stamps without projectId stay valid", () => {
    const parsed = AutopilotStateSchema.parse({
      paused: false,
      automation: { companies: {}, teams: {} },
    });
    expect(parsed.automation?.projects).toEqual({});
    expect(AutopilotLocationSchema.parse({ companyId: "c", teamId: "t" })).toEqual({
      companyId: "c",
      teamId: "t",
    });
    expect(AutopilotLocationSchema.safeParse({ projectId: "" }).success).toBe(false);
  });
});

describe("global-row migration (table with a default row -> mode)", () => {
  const row = (level: "manual" | "semi" | "auto") =>
    Object.fromEntries(AUTOMATION_KEYS.map((k) => [k, level]));

  it("the live file: a uniform semi row becomes mode semi, the three maps stay intact", () => {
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
    const parsed = AutopilotStateSchema.parse(live);
    expect(parsed.mode).toBe("semi");
    expect(parsed.paused).toBe(false);
    expect(parsed.since).toBe("2026-11-30T12:25:32.279Z");
    expect(parsed.by).toBe("operator");
    expect(parsed.automation).not.toHaveProperty("global");
    expect(parsed.automation).toEqual({
      companies: live.automation.companies,
      teams: live.automation.teams,
      projects: live.automation.projects,
    });
  });

  it("a uniform auto / manual row becomes that mode", () => {
    for (const level of ["auto", "manual"] as const) {
      const parsed = AutopilotStateSchema.parse({
        paused: false,
        automation: { global: row(level), companies: {}, teams: {} },
      });
      expect(parsed.mode).toBe(level);
    }
  });

  it("a mixed row becomes its lowest level, so nothing gains autonomy", () => {
    const mixed = { ...row("auto"), autoFixCi: "semi", autoDecideGoals: "manual" };
    expect(AutopilotStateSchema.parse({ paused: false, automation: { global: mixed } }).mode).toBe(
      "manual",
    );
    const semiAuto = { ...row("auto"), autoFixCi: "semi" };
    expect(
      AutopilotStateSchema.parse({ paused: false, automation: { global: semiAuto } }).mode,
    ).toBe("semi");
  });

  it("an existing mode wins; the row is only dropped", () => {
    const parsed = AutopilotStateSchema.parse({
      paused: false,
      mode: "auto",
      automation: { global: row("manual"), companies: {}, teams: {} },
    });
    expect(parsed.mode).toBe("auto");
    expect(parsed.automation).not.toHaveProperty("global");
  });

  it("leaves a state without a global row (and non-objects) untouched", () => {
    const fresh = { paused: true, automation: { companies: {} } };
    expect(migrateGlobalRowAutopilotState(fresh)).toBe(fresh);
    expect(migrateGlobalRowAutopilotState("garbage")).toBe("garbage");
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

  it("level full: true -> auto, false -> manual; the old row becomes the (lowest) mode", () => {
    const s = AutopilotStateSchema.parse({ level: "full", automation: legacyTree(true) });
    expect(s.paused).toBe(false);
    expect(s.automation).not.toHaveProperty("global");
    expect(s.automation?.companies).toEqual({ shoptet: { autoReview: "manual" } });
    // The row mixed auto and manual: lowest = manual.
    expect(s.mode).toBe("manual");
  });

  it("level full with an all-true row is mode auto; level off with an all-true row is mode semi", () => {
    const allTrue = {
      autoReview: true,
      autoAddressComments: true,
      autoImplement: true,
      autoCommunicate: true,
      autoFixCi: true,
      autoDecideGoals: true,
    };
    const body = { global: allTrue, companies: { co: { autoReview: true } }, teams: {} };
    const full = AutopilotStateSchema.parse({ level: "full", automation: body });
    expect(full.mode).toBe("auto");
    expect(full.automation?.companies).toEqual({ co: { autoReview: "auto" } });
    const off = AutopilotStateSchema.parse({ level: "off", automation: body });
    expect(off.mode).toBe("semi");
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
      AutopilotStateSchema.parse({
        level,
        scope: { reviews: true, comments: true, communication: true },
        automation: { global, companies: {}, teams: {} },
      });
    // communication true joins an otherwise all-true row, so the mode is uniform.
    expect(mk("full").mode).toBe("auto");
    expect(mk("off").mode).toBe("semi");
  });

  it("keeps since/by, and a legacy state without a tree has no tree and mode manual", () => {
    const s = AutopilotStateSchema.parse({
      level: "full",
      scope: { reviews: true, comments: true, communication: true },
      since: "2026-01-01T00:00:00.000Z",
      by: "operator",
    });
    expect(s).toEqual({
      paused: false,
      mode: "manual",
      since: "2026-01-01T00:00:00.000Z",
      by: "operator",
    });
    expect(Object.values(resolveAutopilotAutomation(s, {})).some(Boolean)).toBe(false);
  });

  it("leaves new-shape and non-object input untouched", () => {
    const fresh = { paused: true };
    expect(migrateLegacyAutopilotState(fresh)).toBe(fresh);
    expect(migrateLegacyAutopilotState("garbage")).toBe("garbage");
  });
});
