import { describe, expect, it } from "vitest";
import { formatElapsed } from "./elapsed";

const since = "2026-12-05T10:00:00.000Z";
const at = (ms: number) => new Date(Date.parse(since) + ms);

describe("formatElapsed", () => {
  it("formats zero and seconds", () => {
    expect(formatElapsed(since, at(0))).toBe("0:00");
    expect(formatElapsed(since, at(59_000))).toBe("0:59");
  });
  it("formats minutes with zero-padded seconds", () => {
    expect(formatElapsed(since, at(65_000))).toBe("1:05");
  });
  it("switches to h:mm:ss past an hour", () => {
    expect(formatElapsed(since, at(3_600_000))).toBe("1:00:00");
    expect(formatElapsed(since, at(3_600_000 + 61_000))).toBe("1:01:01");
  });
  it("clamps negative skew to 0:00", () => {
    expect(formatElapsed(since, at(-5_000))).toBe("0:00");
  });
  it("returns 0:00 for an unparseable timestamp", () => {
    expect(formatElapsed("nope", at(0))).toBe("0:00");
  });
});
