import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SystemConfigSchema } from "@zibby/contracts";
import { SystemConfigStore } from "./system-config.store";

describe("SystemConfigStore", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "system-config-"));
    file = path.join(dir, "system-config.json");
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("reads schema defaults when the file is missing", () => {
    const store = new SystemConfigStore(file);
    expect(store.current()).toMatchObject({
      taskTickMs: 30_000,
      channelTickMs: 30_000,
      automationTickMs: 0,
      limitResumeTickMs: 60_000,
      limitResumeMax: 3,
      goalAutoResume: false,
    });
  });

  it("reads a persisted file synchronously at construction", async () => {
    await fs.writeFile(file, JSON.stringify({ taskTickMs: 0, goalAutoResume: true }));
    const store = new SystemConfigStore(file);
    expect(store.current().taskTickMs).toBe(0);
    expect(store.current().goalAutoResume).toBe(true);
    // Unspecified keys fall back to schema defaults.
    expect(store.current().limitResumeMax).toBe(3);
    expect(store.current().dockDoneTasksLimit).toBe(20);
    expect(store.current().aiEngine).toBe("opencode"); // A31
    expect(store.current().modelFamily).toBe("claude");
    expect(store.current().opencodeModel).toBe("claude-agent/sonnet");
  });

  it("migrates the interim maxWorkingAgents key into maxConcurrentRuns", async () => {
    await fs.writeFile(file, JSON.stringify({ taskTickMs: 5, maxWorkingAgents: 7 }));
    const store = new SystemConfigStore(file);
    expect(store.current().maxConcurrentRuns).toBe(7);
    expect(store.current().taskTickMs).toBe(5);
  });

  it("drops the retired goalVerifyTimeoutMs key instead of failing the strict parse", async () => {
    await fs.writeFile(file, JSON.stringify({ taskTickMs: 5, goalVerifyTimeoutMs: 600_000 }));
    const store = new SystemConfigStore(file);
    expect(store.current().taskTickMs).toBe(5);
    expect(store.current()).not.toHaveProperty("goalVerifyTimeoutMs");
  });

  it("a non-numeric maxWorkingAgents is dropped and takes the default", async () => {
    await fs.writeFile(file, JSON.stringify({ maxWorkingAgents: null, taskTickMs: 5 }));
    const store = new SystemConfigStore(file);
    expect(store.current().maxConcurrentRuns).toBe(3);
    expect(store.current().taskTickMs).toBe(5);
  });

  it("falls back to defaults on a garbage file", async () => {
    await fs.writeFile(file, "{ not json");
    const store = new SystemConfigStore(file);
    expect(store.current().taskTickMs).toBe(30_000);
  });

  it("write persists atomically, updates the in-memory copy and notifies subscribers", async () => {
    const store = new SystemConfigStore(file);
    const seen = vi.fn();
    const unsubscribe = store.onChange(seen);

    const next = { ...store.current(), taskTickMs: 5_000, goalAutoResume: true };
    await store.write(next);

    expect(store.current().taskTickMs).toBe(5_000);
    expect(store.current().goalAutoResume).toBe(true);
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ taskTickMs: 5_000 }));

    // A fresh store reads the same persisted value.
    expect(new SystemConfigStore(file).current().taskTickMs).toBe(5_000);

    unsubscribe();
    await store.write({ ...store.current(), taskTickMs: 9_000 });
    expect(seen).toHaveBeenCalledTimes(1); // not called after unsubscribe
  });

  describe("ui settings", () => {
    const widget = { id: "w1", type: "prs", x: 4, y: 3, w: 4, h: 18 } as const;

    it("{} parses to full defaults including ui", () => {
      expect(SystemConfigSchema.parse({}).ui).toEqual({
        density: "airy",
        bridge: {
          layout: null,
          preset: "DEFAULT",
          saved: {},
          favorites: [],
          arranged: null,
          removed: [],
          collapsed: {},
          epicClosed: {},
          designRev: 1,
          sheetWidths: {},
        },
      });
    });

    it("a stored ui round-trips through the store", async () => {
      const ui = SystemConfigSchema.parse({}).ui;
      const stored = {
        ...ui,
        density: "compact" as const,
        bridge: { ...ui.bridge, layout: [widget], preset: "CUSTOM", saved: { A: [widget] } },
      };
      const store = new SystemConfigStore(file);
      await store.write({ ...store.current(), ui: stored });
      expect(new SystemConfigStore(file).current().ui).toEqual(stored);
    });

    it("rejects an unknown widget type and out-of-range x/w", () => {
      const parse = (w: object) =>
        SystemConfigSchema.safeParse({ ui: { bridge: { layout: [{ ...widget, ...w }] } } });
      expect(parse({}).success).toBe(true);
      expect(parse({ type: "incidents" }).success).toBe(false);
      expect(parse({ x: 12 }).success).toBe(false);
      expect(parse({ x: -1 }).success).toBe(false);
      expect(parse({ w: 0 }).success).toBe(false);
      expect(parse({ w: 1, h: 1 }).success).toBe(true);
      expect(parse({ w: 13 }).success).toBe(false);
    });
  });
});
