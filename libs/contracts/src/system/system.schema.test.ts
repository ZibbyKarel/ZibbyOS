import { describe, expect, it } from "vitest";
import { BridgeWidgetSchema, SystemConfigSchema, UiSettingsSchema } from "./system.schema";

const base = { id: "w1", x: 0, y: 0, w: 4, h: 6 };

describe("BridgeWidgetSchema size", () => {
  it("accepts 1x1 and very tall widgets of every type", () => {
    for (const type of ["notes", "automationRuns", "runs", "pins"] as const) {
      expect(BridgeWidgetSchema.safeParse({ ...base, type, w: 1, h: 1 }).success).toBe(true);
      expect(BridgeWidgetSchema.safeParse({ ...base, type, h: 40 }).success).toBe(true);
    }
  });
});

describe("BridgeWidgetSchema scope", () => {
  it("accepts a proposals widget", () => {
    expect(BridgeWidgetSchema.safeParse({ ...base, type: "proposals" }).success).toBe(true);
  });

  it("accepts an automationRuns widget (todo-11)", () => {
    expect(BridgeWidgetSchema.safeParse({ ...base, type: "automationRuns" }).success).toBe(true);
  });

  it("accepts a mentions widget", () => {
    expect(BridgeWidgetSchema.safeParse({ ...base, type: "mentions" }).success).toBe(true);
  });

  it("accepts a budgets widget", () => {
    expect(BridgeWidgetSchema.safeParse({ ...base, type: "budgets" }).success).toBe(true);
  });

  it("accepts a teamKb widget scoped to a team", () => {
    const w = BridgeWidgetSchema.parse({ ...base, type: "teamKb", scope: { teamId: "devrel" } });
    expect(w.scope).toEqual({ teamId: "devrel" });
  });

  it("accepts a goals widget scoped to goals", () => {
    const w = BridgeWidgetSchema.parse({ ...base, type: "goals", scope: { goalIds: ["g1"] } });
    expect(w.scope).toEqual({ goalIds: ["g1"] });
    expect(BridgeWidgetSchema.safeParse({ ...base, type: "goals" }).success).toBe(true);
  });

  it("accepts an automations widget scoped to automations", () => {
    const w = BridgeWidgetSchema.parse({
      ...base,
      type: "automations",
      scope: { automationIds: ["a1"] },
    });
    expect(w.scope).toEqual({ automationIds: ["a1"] });
    expect(BridgeWidgetSchema.safeParse({ ...base, type: "automations" }).success).toBe(true);
  });

  it("accepts an old widget without scope", () => {
    expect(BridgeWidgetSchema.parse({ ...base, type: "todo" }).scope).toBeUndefined();
  });

  it("rejects an unknown key in scope", () => {
    expect(
      BridgeWidgetSchema.safeParse({ ...base, type: "teamKb", scope: { teamId: "a", x: 1 } })
        .success,
    ).toBe(false);
  });
});

describe("BridgeWidgetSchema title and filters", () => {
  it("accepts a trimmed title and migrates legacy prFilters to filters", () => {
    const w = BridgeWidgetSchema.parse({
      ...base,
      type: "prs",
      title: "  Mine  ",
      prFilters: { review: ["waiting"], ci: [], mine: true, teams: ["devrel"] },
    });
    expect(w.title).toBe("Mine");
    expect(w.filters?.review).toEqual(["waiting"]);
    expect(w).not.toHaveProperty("prFilters");
  });

  it("accepts company and team filters; filters win over a stale prFilters", () => {
    const w = BridgeWidgetSchema.parse({
      ...base,
      type: "issues",
      filters: { companies: ["shoptet"], teams: ["devrel"] },
      prFilters: { owner: "mine" },
    });
    expect(w.filters).toEqual({ companies: ["shoptet"], teams: ["devrel"] });
    expect(w).not.toHaveProperty("prFilters");
  });

  it("rejects an empty or over-long title", () => {
    expect(BridgeWidgetSchema.safeParse({ ...base, type: "prs", title: "  " }).success).toBe(false);
    expect(
      BridgeWidgetSchema.safeParse({ ...base, type: "prs", title: "x".repeat(61) }).success,
    ).toBe(false);
  });

  it("parses the legacy mine flag and the owner enum, rejects other owners", () => {
    const parse = (prFilters: unknown) =>
      BridgeWidgetSchema.safeParse({ ...base, type: "prs", prFilters }).success;
    expect(parse({ mine: true })).toBe(true);
    expect(parse({ owner: "others" })).toBe(true);
    expect(parse({ owner: "mine" })).toBe(true);
    expect(parse({ owner: "x" })).toBe(false);
  });

  it("rejects an unknown filter value or key", () => {
    expect(
      BridgeWidgetSchema.safeParse({ ...base, type: "prs", prFilters: { review: ["nope"] } })
        .success,
    ).toBe(false);
    expect(
      BridgeWidgetSchema.safeParse({ ...base, type: "prs", prFilters: { extra: 1 } }).success,
    ).toBe(false);
  });
});

describe("ui.bridge.sheetWidths", () => {
  it("defaults to {} so an older config still parses", () => {
    expect(UiSettingsSchema.parse({}).bridge.sheetWidths).toEqual({});
  });

  it("accepts multiples of 5 within 15-95", () => {
    const ui = UiSettingsSchema.parse({ bridge: { sheetWidths: { pr: 60, run: 95 } } });
    expect(ui.bridge.sheetWidths).toEqual({ pr: 60, run: 95 });
  });

  it.each([12, 10, 100, 62.5, "wide"])(
    "a hand-edited %s falls back to {} without failing ui",
    (w) => {
      const parsed = UiSettingsSchema.safeParse({
        density: "compact",
        bridge: { sheetWidths: { pr: w } },
      });
      expect(parsed.success).toBe(true);
      expect(parsed.data?.bridge.sheetWidths).toEqual({});
      expect(parsed.data?.density).toBe("compact");
    },
  );
});

describe("removed widget types in saved layouts (todo-16)", () => {
  const tasks = { ...base, id: "tasks", type: "tasks" };
  const runs = { ...base, id: "runs", type: "runs" };

  it("drops a removed `tasks` widget from the layout and saved layouts, keeping the rest", () => {
    const ui = UiSettingsSchema.parse({
      bridge: { layout: [tasks, runs], saved: { Reviews: [runs, tasks] } },
    });
    expect(ui.bridge.layout?.map((w) => w.type)).toEqual(["runs"]);
    expect(ui.bridge.saved["Reviews"]?.map((w) => w.type)).toEqual(["runs"]);
  });

  it("a whole system config with a stale `tasks` widget still parses", () => {
    const parsed = SystemConfigSchema.safeParse({ ui: { bridge: { layout: [tasks] } } });
    expect(parsed.success).toBe(true);
  });

  it("still rejects a single `tasks` widget", () => {
    expect(BridgeWidgetSchema.safeParse(tasks).success).toBe(false);
  });
});

describe("UiSettingsSchema density", () => {
  it("defaults to airy and coerces the retired `open` level to airy", () => {
    expect(UiSettingsSchema.parse({}).density).toBe("airy");
    expect(UiSettingsSchema.parse({ density: "open" }).density).toBe("airy");
    expect(UiSettingsSchema.parse({ density: "compact" }).density).toBe("compact");
    expect(UiSettingsSchema.safeParse({ density: "huge" }).success).toBe(false);
  });
});

describe("SystemConfigSchema custom personas (todo-23)", () => {
  it("parses an old config unchanged (built-in persona, no customs)", () => {
    const c = SystemConfigSchema.parse({ chatPersona: "formal" });
    expect(c.chatPersona).toBe("formal");
    expect(c.customPersonas).toBeUndefined();
  });

  it("accepts custom personas and a custom id as the active persona", () => {
    const customPersonas = [{ id: "custom-abc", name: "Pirát", prompt: "Mluv jako pirát." }];
    const c = SystemConfigSchema.parse({ chatPersona: "custom-abc", customPersonas });
    expect(c.chatPersona).toBe("custom-abc");
    expect(c.customPersonas).toEqual(customPersonas);
  });

  const persona = (over: object = {}) => ({ id: "custom-abc", name: "P", prompt: "x", ...over });
  const ok = (customPersonas: unknown[]) =>
    SystemConfigSchema.safeParse({ customPersonas }).success;

  it("rejects a custom id that collides with a built-in persona", () => {
    expect(ok([persona({ id: "jarvis" })])).toBe(false);
    expect(ok([persona({ id: "formal" })])).toBe(false);
  });

  it("rejects duplicate custom ids", () => {
    expect(ok([persona(), persona({ name: "Q" })])).toBe(false);
    expect(ok([persona(), persona({ id: "custom-def" })])).toBe(true);
  });

  it("rejects a whitespace-only name or prompt", () => {
    expect(ok([persona({ prompt: "   " })])).toBe(false);
    expect(ok([persona({ name: " " })])).toBe(false);
  });

  it("caps customs at 20 and the prompt at 4000 characters", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => persona({ id: `custom-${i}` }));
    expect(ok(many(20))).toBe(true);
    expect(ok(many(21))).toBe(false);
    expect(ok([persona({ prompt: "x".repeat(4000) })])).toBe(true);
    expect(ok([persona({ prompt: "x".repeat(4001) })])).toBe(false);
  });

  it("caps chatPersona at 80 characters", () => {
    expect(SystemConfigSchema.safeParse({ chatPersona: "x".repeat(81) }).success).toBe(false);
  });

  it("rejects a custom persona with an empty name", () => {
    const customPersonas = [{ id: "custom-abc", name: "", prompt: "x" }];
    expect(SystemConfigSchema.safeParse({ customPersonas }).success).toBe(false);
  });
});

describe("SystemConfigSchema.pendingAiEngine", () => {
  it("accepts an engine, defaults to undefined, rejects unknown", () => {
    expect(SystemConfigSchema.parse({ pendingAiEngine: "claude" }).pendingAiEngine).toBe("claude");
    expect(SystemConfigSchema.parse({}).pendingAiEngine).toBeUndefined();
    expect(SystemConfigSchema.safeParse({ pendingAiEngine: "gpt" }).success).toBe(false);
  });
});

describe("SystemConfigSchema stuck-run knobs", () => {
  it("defaults to 30 minutes and 2 restarts", () => {
    expect(SystemConfigSchema.parse({})).toMatchObject({
      stuckRunMinutes: 30,
      stuckRunMaxRestarts: 2,
      stuckRunTickMs: 60_000,
    });
  });
});
