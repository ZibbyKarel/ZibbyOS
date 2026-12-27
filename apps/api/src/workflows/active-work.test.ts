import { describe, expect, it } from "vitest";
import { OVERLAP_HEADING, buildActiveWork, oneLine, overlaps } from "./active-work";

describe("active work overview (#19)", () => {
  it("is null with no other work", () => {
    expect(buildActiveWork(["a.ts"], [])).toBeNull();
  });

  it("cuts a long file list with a count", () => {
    const files = Array.from({ length: 53 }, (_, i) => `f${i}.ts`);
    const text = buildActiveWork([], [{ title: "Big", files }]);
    expect(text).toContain("- f49.ts");
    expect(text).not.toContain("- f50.ts");
    expect(text).toContain("+3 more");
  });

  it("lists only shared files under the overlap heading, and no heading without them", () => {
    const others = [{ title: "Other", branch: "zibby/o", files: ["a.ts", "b.ts"] }];
    expect(overlaps(["a.ts", "c.ts"], others)).toEqual([{ title: "Other", files: ["a.ts"] }]);
    const section = buildActiveWork(["a.ts"], others)?.split(OVERLAP_HEADING)[1];
    expect(section).toContain("a.ts");
    expect(section).not.toContain("b.ts");
    expect(buildActiveWork(["c.ts"], others)).not.toContain(OVERLAP_HEADING);
  });

  it("encloses what other runs named in data envelopes, outside the overlap heading", () => {
    const text = buildActiveWork(["a.ts"], [{ title: "Other", files: ["a.ts"] }])!;
    // Two envelopes, each opened and closed by its boundary.
    expect(text.match(/^<<<zibby-data-/gm)).toHaveLength(4);
    expect(text.split("\n")).toContain(OVERLAP_HEADING);
  });

  it("keeps outside text to one capped line, so it cannot fake the heading", () => {
    expect(oneLine(`a\n${OVERLAP_HEADING}\u2028b`)).toBe(`a ${OVERLAP_HEADING} b`);
    expect(oneLine("x".repeat(300))).toHaveLength(200);
    const text = buildActiveWork([], [{ title: `t\n${OVERLAP_HEADING}`, files: [] }]);
    expect(text?.split("\n")).not.toContain(OVERLAP_HEADING);
  });
});
