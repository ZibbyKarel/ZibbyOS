import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { placementFor, tierOfPath } from "./vault-layout";

describe("placementFor", () => {
  const cases: Array<[Parameters<typeof placementFor>, string]> = [
    [["memory", "NORTH-STAR", {}], ""],
    [["daily", "2026-12-10", {}], path.join("raw", "daily")],
    [["daily", "briefing-2026-12-10", {}], path.join("raw", "daily")],
    [["knowledge", "x", { raw: true }], path.join("raw", "inbox")],
    [["knowledge", "slack-2026-12-10", {}], path.join("raw", "slack")],
    [["knowledge", "slack-index", {}], path.join("wiki", "meta")],
    [["knowledge", "distilled-run-1", {}], path.join("raw", "runs")],
    [["knowledge", "goal-abc-plan", {}], path.join("raw", "runs")],
    [["knowledge", "generated-foo", {}], path.join("raw", "runs")],
    [["knowledge", "generated-artifacts", {}], path.join("wiki", "meta")],
    [["knowledge", "coloring-book-latest", {}], path.join("raw", "runs")],
    [["knowledge", "audit-x", { type: "report" }], path.join("raw", "reports")],
    [["knowledge", "code-audit-report", {}], path.join("raw", "reports")],
    [["knowledge", "spending-audit", {}], path.join("raw", "reports")],
    [["knowledge", "makerworld-published", {}], path.join("raw", "reports")],
    [["knowledge", "printables-published", {}], path.join("raw", "reports")],
    [["knowledge", "department-dev-moc", {}], path.join("wiki", "departments")],
    [["knowledge", "shoptet-review-pack-a", {}], path.join("wiki", "review-packs")],
    [["knowledge", "shoptet-review-packs", {}], path.join("wiki", "review-packs")],
    [["knowledge", "acme-pack", { type: "review-pack" }], path.join("wiki", "review-packs")],
    [["knowledge", "self-knowledge", {}], path.join("wiki", "meta")],
    [["knowledge", "vault-log", {}], path.join("wiki", "meta")],
    [["knowledge", "automation-gaps", {}], path.join("wiki", "meta")],
    [["knowledge", "source-ledger", {}], path.join("wiki", "meta")],
    [["knowledge", "anything-else", {}], path.join("wiki", "topics")],
  ];
  it.each(cases)("%j -> %s", (args, expected) => {
    expect(placementFor(...args)).toBe(expected);
  });
});

describe("tierOfPath", () => {
  const p = (...s: string[]) => path.join(...s);
  it("maps the new layout", () => {
    expect(tierOfPath("INDEX.md", {})).toBe("memory");
    expect(tierOfPath(p("projects", "a", "a.md"), {})).toBe("memory");
    expect(tierOfPath(p("raw", "daily", "d.md"), {})).toBe("daily");
    expect(tierOfPath(p("raw", "inbox", "n.md"), {})).toBe("knowledge");
    expect(tierOfPath(p("raw", "inbox", "n.md"), { tier: "daily" })).toBe("daily");
    expect(tierOfPath(p("raw", "slack", "s.md"), {})).toBe("knowledge");
    expect(tierOfPath(p("wiki", "topics", "t.md"), {})).toBe("knowledge");
  });
  it("keeps legacy paths working", () => {
    expect(tierOfPath(p("daily", "d.md"), {})).toBe("daily");
    expect(tierOfPath(p("knowledge", "k.md"), {})).toBe("knowledge");
    expect(tierOfPath(p("knowledge", "review-packs", "k.md"), {})).toBe("knowledge");
    expect(tierOfPath(p("_raw", "r.md"), { tier: "daily" })).toBe("daily");
    expect(tierOfPath(p("_raw", "r.md"), {})).toBe("knowledge");
  });
});
