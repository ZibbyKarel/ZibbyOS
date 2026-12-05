import { describe, expect, it } from "vitest";
import { latestMatchBetween, matchesCron } from "./cron";

// A fixed instant: 2026-06-04T07:30:00Z. In Europe/Prague (CEST, +02:00) that is
// Thursday 09:30. Used to assert field matching without re-deriving wall time.
const AT_0930_PRAGUE = new Date("2026-06-04T07:30:00Z");

describe("matchesCron", () => {
  it("matches the wildcard every minute", () => {
    expect(matchesCron("* * * * *", AT_0930_PRAGUE)).toBe(true);
  });

  it("matches a specific minute + hour in Europe/Prague", () => {
    expect(matchesCron("30 9 * * *", AT_0930_PRAGUE)).toBe(true);
    expect(matchesCron("31 9 * * *", AT_0930_PRAGUE)).toBe(false);
    expect(matchesCron("30 8 * * *", AT_0930_PRAGUE)).toBe(false);
  });

  it("supports ranges, lists and steps", () => {
    expect(matchesCron("30 8-10 * * *", AT_0930_PRAGUE)).toBe(true);
    expect(matchesCron("0,30 9 * * *", AT_0930_PRAGUE)).toBe(true);
    expect(matchesCron("*/15 * * * *", AT_0930_PRAGUE)).toBe(true); // 30 % 15 === 0
    expect(matchesCron("*/7 * * * *", AT_0930_PRAGUE)).toBe(false); // 30 % 7 !== 0
  });

  it("matches day-of-week (Thursday = 4)", () => {
    expect(matchesCron("30 9 * * 4", AT_0930_PRAGUE)).toBe(true);
    expect(matchesCron("30 9 * * 1", AT_0930_PRAGUE)).toBe(false);
  });

  it("rejects a malformed expression", () => {
    expect(matchesCron("not a cron", AT_0930_PRAGUE)).toBe(false);
    expect(matchesCron("* * *", AT_0930_PRAGUE)).toBe(false);
  });
});

describe("latestMatchBetween", () => {
  const t0 = new Date("2026-06-04T08:00:00Z");
  const plus = (base: Date, ms: number) => new Date(base.getTime() + ms);
  const MIN = 60_000;
  const HOUR = 60 * MIN;

  it("returns the latest matching minute in the window", () => {
    const got = latestMatchBetween("*/30 * * * *", t0, plus(t0, 2 * HOUR + 10 * MIN));
    expect(got?.toISOString()).toBe("2026-06-04T10:00:00.000Z");
  });

  it("is exclusive of `after` and inclusive of `upTo`", () => {
    expect(latestMatchBetween("0 * * * *", t0, plus(t0, 30 * MIN))).toBeNull();
    const got = latestMatchBetween("0 * * * *", t0, plus(t0, HOUR));
    expect(got?.toISOString()).toBe("2026-06-04T09:00:00.000Z");
  });

  it("returns null when nothing matches or the window is empty", () => {
    expect(latestMatchBetween("0 3 * * *", t0, plus(t0, 2 * HOUR))).toBeNull();
    expect(latestMatchBetween("* * * * *", t0, t0)).toBeNull();
    expect(latestMatchBetween("* * * * *", plus(t0, HOUR), t0)).toBeNull();
  });

  it("floors a mid-minute upTo to its whole minute", () => {
    const got = latestMatchBetween("* * * * *", t0, plus(t0, 5 * MIN + 40_000));
    expect(got?.toISOString()).toBe("2026-06-04T08:05:00.000Z");
  });

  it("honours Europe/Prague across the spring DST change", () => {
    // 2026-03-29: 02:00 CET jumps to 03:00 CEST. 03:30 Prague = 01:30Z that day.
    const after = new Date("2026-03-28T20:00:00Z");
    const upTo = new Date("2026-03-29T12:00:00Z");
    expect(latestMatchBetween("30 3 * * *", after, upTo)?.toISOString()).toBe(
      "2026-03-29T01:30:00.000Z",
    );
    expect(latestMatchBetween("30 3 * * *", after, upTo, { timeZone: "UTC" })?.toISOString()).toBe(
      "2026-03-29T03:30:00.000Z",
    );
  });

  it("clips a window longer than the lookback cap", () => {
    const upTo = new Date("2026-06-20T00:00:00Z");
    const after = new Date("2026-01-01T00:00:00Z");
    // Daily 03:00 Prague only matches inside the cap when the cap reaches it.
    expect(latestMatchBetween("0 3 * * *", after, upTo)?.toISOString()).toBe(
      "2026-06-19T01:00:00.000Z",
    );
    // A monthly slot 19 days back is outside the 7 day default cap...
    expect(latestMatchBetween("0 0 1 6 *", after, upTo)).toBeNull();
    // ...and reachable with a larger one.
    expect(
      latestMatchBetween("0 0 1 6 *", after, upTo, { maxLookbackMs: 30 * 24 * HOUR }),
    ).not.toBeNull();
  });
});
