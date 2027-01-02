import { describe, expect, it, vi } from "vitest";
import { createSleepBlocker } from "./sleepBlocker";

function setup(counts: Array<number | Error>, maxUnknown = 3) {
  const queue = [...counts];
  const power = { start: vi.fn(() => 7), stop: vi.fn(), isStarted: vi.fn(() => true) };
  const blocker = createSleepBlocker({
    count: async () => {
      const next = queue.shift() ?? 0;
      if (next instanceof Error) throw next;
      return next;
    },
    power,
    maxUnknown,
  });
  return { power, blocker };
}

describe("createSleepBlocker", () => {
  it("prevents app suspension while a download is active and releases it afterwards", async () => {
    const { power, blocker } = setup([2, 1, 0, 0]);
    await blocker.check();
    expect(power.start).toHaveBeenCalledWith("prevent-app-suspension");
    await blocker.check();
    expect(power.start).toHaveBeenCalledTimes(1);
    await blocker.check();
    expect(power.stop).toHaveBeenCalledWith(7);
    await blocker.check();
    expect(power.stop).toHaveBeenCalledTimes(1);
  });

  it("keeps the current state when the count is unknown", async () => {
    const { power, blocker } = setup([1, new Error("down"), 0]);
    await blocker.check();
    await blocker.check();
    expect(power.stop).not.toHaveBeenCalled();
    await blocker.check();
    expect(power.stop).toHaveBeenCalledTimes(1);
  });

  it("releases after maxUnknown unknown counts in a row", async () => {
    const down = new Error("hung");
    const { power, blocker } = setup([1, down, down, down], 3);
    for (let i = 0; i < 3; i++) await blocker.check();
    expect(power.stop).not.toHaveBeenCalled();
    await blocker.check();
    expect(power.stop).toHaveBeenCalledWith(7);
  });

  it("a successful count resets the unknown streak", async () => {
    const down = new Error("flaky");
    const { power, blocker } = setup([1, down, down, 1, down, down], 3);
    for (let i = 0; i < 6; i++) await blocker.check();
    expect(power.stop).not.toHaveBeenCalled();
  });

  it("starts again once the count is known and positive", async () => {
    const down = new Error("hung");
    const { power, blocker } = setup([1, down, down, down, 2], 3);
    for (let i = 0; i < 5; i++) await blocker.check();
    expect(power.start).toHaveBeenCalledTimes(2);
  });

  it("releases on dispose", async () => {
    const { power, blocker } = setup([1]);
    await blocker.check();
    blocker.dispose();
    expect(power.stop).toHaveBeenCalledWith(7);
  });
});
