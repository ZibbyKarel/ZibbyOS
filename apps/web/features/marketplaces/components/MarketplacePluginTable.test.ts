import { describe, expect, it } from "vitest";
import { hasUpdate } from "./MarketplacePluginTable";

describe("hasUpdate", () => {
  it("is true only when both versions are known and differ", () => {
    expect(hasUpdate({ version: "1.2.0", installedVersion: "1.1.0" })).toBe(true);
    expect(hasUpdate({ version: "1.2.0", installedVersion: "1.2.0" })).toBe(false);
    expect(hasUpdate({ version: "1.2.0" })).toBe(false);
    expect(hasUpdate({ installedVersion: "1.1.0" })).toBe(false);
    expect(hasUpdate({})).toBe(false);
  });
});
