import { afterEach, describe, expect, it, vi } from "vitest";
import { describeLeavingLocal } from "./leaveLocal";
import { fetchBusyRunCount } from "./updater/activeRuns";

describe("leaving the local instance", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("counts a running download as active work for the switch dialog", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).endsWith("/api/downloads/active")
          ? Response.json({ active: 1 })
          : Response.json([]),
      ),
    );
    const busy = await fetchBusyRunCount("http://api", "tok");
    expect(busy).toBe(1);
    expect(describeLeavingLocal(busy).message).toBe("1 run or download active");
  });

  it("words the unknown and plural cases", () => {
    expect(describeLeavingLocal(null).message).toBe("Runs or downloads may be active");
    expect(describeLeavingLocal(3).message).toBe("3 runs or downloads active");
    expect(describeLeavingLocal(3).detail).toMatch(/downloads/);
  });
});
