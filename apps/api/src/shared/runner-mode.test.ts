import { describe, expect, it } from "vitest";
import { isDemoRunner } from "./runner-mode";

describe("isDemoRunner", () => {
  it("is demo only when TEST_AGENT_RUNNER_MODE says so", () => {
    expect(isDemoRunner({ TEST_AGENT_RUNNER_MODE: "demo" })).toBe(true);
    expect(isDemoRunner({})).toBe(false);
    expect(isDemoRunner({ TEST_AGENT_RUNNER_MODE: "claude" })).toBe(false);
  });

  it("ignores the old AGENT_RUNNER_MODE", () => {
    expect(isDemoRunner({ AGENT_RUNNER_MODE: "demo" })).toBe(false);
  });

  it("the vitest environment runs demo stages with a fake claude binary", () => {
    expect(isDemoRunner()).toBe(true);
    expect(process.env.CLAUDE_BIN).toMatch(/fake-claude\.mjs$/);
    expect((process.env.PATH ?? "").split(":")[0]).toMatch(/fixtures[/\\]no-claude$/);
  });
});
