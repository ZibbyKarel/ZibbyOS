import { describe, expect, it } from "vitest";
import { processFingerprint, processLiveness } from "./process-liveness";

describe("processLiveness", () => {
  it("alive for this process with its real fingerprint", async () => {
    const fp = (await processFingerprint(process.pid)) ?? "";
    expect(fp).not.toBe("");
    expect(await processLiveness(process.pid, fp)).toBe("alive");
  });

  it("dead for a wrong fingerprint (pid reuse)", async () => {
    expect(await processLiveness(process.pid, "Thu Jan  1 00:00:00 1970")).toBe("dead");
  });

  it("dead for a pid that does not exist", async () => {
    expect(await processLiveness(2_000_000_001, "x")).toBe("dead");
  });

  it("unknown when ps itself failed", async () => {
    expect(await processLiveness(process.pid, "x", async () => undefined)).toBe("unknown");
  });

  it("alive on a live pid when no fingerprint was captured", async () => {
    expect(await processLiveness(process.pid, undefined)).toBe("alive");
    expect(await processLiveness(process.pid, "")).toBe("alive");
  });
});
