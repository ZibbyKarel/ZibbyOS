import { describe, expect, it } from "vitest";
import { detectLimit } from "./detect-limit";

describe("detectLimit", () => {
  it("extracts the reset epoch from Claude Code's limit message", () => {
    const out = detectLimit("Claude usage limit reached | 1780833600");
    expect(out.hit).toBe(true);
    expect(out.resetsAt).toBe(1_780_833_600_000); // seconds → ms
  });

  it("matches the 'Claude AI usage limit reached' variant", () => {
    expect(detectLimit("Claude AI usage limit reached").hit).toBe(true);
  });

  it("flags the limit message without a reset as a hit with null resetsAt", () => {
    const out = detectLimit("Claude usage limit reached. Try again later.");
    expect(out.hit).toBe(true);
    expect(out.resetsAt).toBeNull();
  });

  it("matches the window message opencode's claude-agent provider prints", () => {
    const out = detectLimit(
      "You've hit your 5-hour limit · resets 6:10pm (Europe/Prague) Resets at 2026-11-27T17:10:00.000Z.",
    );
    expect(out).toEqual({ hit: true, resetsAt: Date.parse("2026-11-27T17:10:00.000Z") });
    expect(detectLimit("You've hit your weekly limit · resets Mon")).toEqual({
      hit: true,
      resetsAt: null,
    });
  });

  it("ignores generic rate-limit / 429 text (agents read such code)", () => {
    expect(detectLimit("Error: rate limited, slow down").hit).toBe(false);
    expect(detectLimit("case ErrorCode.RateLimitedError: // surface a 429").hit).toBe(false);
    expect(detectLimit("server returned HTTP 429").hit).toBe(false);
  });

  it("does not flag ordinary output", () => {
    expect(detectLimit("PROGRESS 42\nstill working...")).toEqual({ hit: false, resetsAt: null });
  });

  it("does not treat an unrelated number like 4291 as a 429", () => {
    expect(detectLimit("processed 4291 rows").hit).toBe(false);
  });

  // The runner now scans one output line at a time (tailFile), so every pattern, reset
  // included, must live on a single line.
  it("matches every limit form from one line of a stream, reset epoch included", () => {
    const lines = [
      '{"type":"result","is_error":true,"result":"Claude usage limit reached | 1780833600"}',
      "You've hit your 5-hour limit · resets 6pm Resets at 2026-11-27T17:10:00.000Z.",
      "Claude AI usage limit reached",
    ];
    expect(lines.map((l) => detectLimit(l).hit)).toEqual([true, true, true]);
    expect(detectLimit(lines[0] ?? "").resetsAt).toBe(1_780_833_600_000);
    expect(detectLimit(lines[1] ?? "").resetsAt).toBe(Date.parse("2026-11-27T17:10:00.000Z"));
  });

  it("does not stitch a hit together across lines (a reset on the next line is not read)", () => {
    expect(
      detectLimit("You've hit your weekly limit\nResets at 2026-11-27T17:10:00.000Z."),
    ).toEqual({
      hit: true,
      resetsAt: null,
    });
  });
});
