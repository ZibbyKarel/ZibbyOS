import { writeFileSync } from "node:fs";
import path from "node:path";
import { type SystemConfig, SystemConfigSchema } from "@zibby/contracts";
import type { SystemConfigListener, SystemConfigStore } from "./system-config.store";

/**
 * Test defaults for the runtime system config: every heartbeat OFF (suites drive
 * `tick()` directly). The fake channel adapter is no longer a config knob — it is
 * selected by the `TEST_CHANNEL_FAKE_DIR` env that the global `vitest.setup.ts` seeds. The
 * setup also seeds these defaults into a file so every booted `AppModule` reads them;
 * unit tests use {@link fakeSystemConfigStore}.
 */
export const TEST_SYSTEM_CONFIG: SystemConfig = SystemConfigSchema.parse({
  taskTickMs: 0,
  channelTickMs: 0,
  monitorTickMs: 0,
  projectHealthTickMs: 0,
  automationTickMs: 0,
  limitResumeTickMs: 0,
  // Effectively unlimited in tests, deliberately UNLIKE the production default of 3:
  // a suite that isn't ABOUT run slots must not have its dispatches silently
  // queued. A test about run slots opts in with
  // `fakeSystemConfigStore({ maxConcurrentRuns: N })`.
  maxConcurrentRuns: 1000,
  // 125h: off by default, same posture as every other tick — a suite drives
  // `RoadmapTickService.tick()` directly.
  roadmapTickMs: 0,
  goalEngineTickMs: 0,
  // opencode became the production default; suites that aren't ABOUT the engine keep the
  // native CLI (their fake `claude` binary), and opt in with `{ aiEngine: "opencode" }`.
  aiEngine: "claude",
});

/**
 * An in-memory {@link SystemConfigStore} for unit tests — no file IO. `write()` updates
 * the in-memory config and fires `onChange` subscribers, so a test can exercise the
 * schedulers' live re-arm. Pass a partial to override the test defaults.
 */
export function fakeSystemConfigStore(partial: Partial<SystemConfig> = {}): SystemConfigStore {
  let config = SystemConfigSchema.parse({ ...TEST_SYSTEM_CONFIG, ...partial });
  const listeners = new Set<SystemConfigListener>();
  const store: Pick<SystemConfigStore, "current" | "read" | "write" | "onChange"> = {
    current: () => config,
    read: async () => config,
    write: async (next) => {
      config = SystemConfigSchema.parse(next);
      for (const listener of listeners) listener(config);
      return config;
    },
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return store as SystemConfigStore;
}

/**
 * Seed the file-backed system config an e2e suite's `AppModule` will read at boot.
 * Writes the test defaults merged with `partial` to `system-config.json` in the test
 * data root. Call BEFORE booting the app — the store loads the file
 * synchronously at construction.
 */
export function writeSystemConfig(partial: Partial<SystemConfig> = {}): void {
  const root = process.env.ZIBBY_DATA_DIR;
  if (!root) throw new Error("ZIBBY_DATA_DIR is not set (vitest.setup sets it)");
  const file = path.join(root, "system-config.json");
  const config = SystemConfigSchema.parse({ ...TEST_SYSTEM_CONFIG, ...partial });
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
}
