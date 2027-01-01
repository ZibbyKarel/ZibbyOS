import { describe, expect, it, vi } from "vitest";
import { checkRemovedEnv } from "./removed-env";

describe("checkRemovedEnv", () => {
  it("says nothing when no old variable is set", () => {
    const warn = vi.fn();
    checkRemovedEnv({ ZIBBY_DATA_DIR: "/d", TEST_AGENT_RUNNER_MODE: "demo", TASKS_DIR: "" }, warn);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns once, with names and new names but no values", () => {
    const warn = vi.fn();
    checkRemovedEnv(
      {
        TASKS_DIR: "/secret/tasks",
        CHANNEL_FAKE_TEST_FAIL: "secret-flag",
        AGENT_RUNNER_MODE: "claude",
      },
      warn,
    );
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain("TASKS_DIR");
    expect(message).toContain("CHANNEL_FAKE_TEST_FAIL (now TEST_CHANNEL_FAKE_FAIL)");
    expect(message).toContain("AGENT_RUNNER_MODE (now TEST_AGENT_RUNNER_MODE)");
    expect(message).not.toContain("secret");
  });

  it("refuses to start on AGENT_RUNNER_MODE=demo and names the new switch", () => {
    const warn = vi.fn();
    expect(() => checkRemovedEnv({ AGENT_RUNNER_MODE: "demo" }, warn)).toThrow(
      /TEST_AGENT_RUNNER_MODE=demo/,
    );
    expect(warn).not.toHaveBeenCalled();
  });
});
