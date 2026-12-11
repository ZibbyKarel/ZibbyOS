import { describe, expect, it } from "vitest";
import { tokenExpiryTone } from "./TokenExpiryLabel";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const inDays = (d: number) => new Date(NOW + d * 86_400_000).toISOString();

describe("tokenExpiryTone", () => {
  it("is rose when expired, amber within 7 days, neutral otherwise", () => {
    expect(tokenExpiryTone(inDays(-1), NOW)).toBe("bad");
    expect(tokenExpiryTone(inDays(3), NOW)).toBe("warn");
    expect(tokenExpiryTone(inDays(7), NOW)).toBe("warn");
    expect(tokenExpiryTone(inDays(8), NOW)).toBeUndefined();
    expect(tokenExpiryTone(null, NOW)).toBeUndefined();
    expect(tokenExpiryTone(undefined, NOW)).toBeUndefined();
  });
});
