import { describe, expect, it } from "vitest";
import {
  GOAL_CATALOG_LINE_MAX,
  type GoalCatalog,
  type GoalCatalogEntry,
  GoalCatalogService,
  buildGoalCatalogSection,
} from "./goal-catalog.service";

const e = (id: string, description = "", name = id): GoalCatalogEntry => ({
  id,
  name,
  description,
});
const many = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => e(`${prefix}${i}`, "d"));

describe("buildGoalCatalogSection", () => {
  it("lists every kind with id, name and description", () => {
    const text = buildGoalCatalogSection({
      agents: [e("coder", "Writes code", "Coder")],
      workflows: [e("delivery", "", "Delivery")],
      skills: [e("kdp")],
      loops: [e("nightly", "Retries")],
    });
    expect(text).toBe(
      [
        "- agent coder — Coder: Writes code",
        "- workflow delivery — Delivery",
        "- loop nightly: Retries",
        "- skill kdp",
      ].join("\n"),
    );
  });

  it("caps the entries and keeps a share for every kind", () => {
    const text = buildGoalCatalogSection(
      { agents: many("a", 200), workflows: many("w", 5), skills: many("s", 200), loops: [] },
      20,
    );
    const lines = text.split("\n");
    expect(lines.filter((l) => l.startsWith("- ")).length).toBe(20);
    expect(lines.filter((l) => l.startsWith("- workflow")).length).toBe(5);
    expect(lines.filter((l) => l.startsWith("- skill")).length).toBeGreaterThanOrEqual(5);
    expect(lines.at(-1)).toBe("(+385 more not listed)");
  });

  it("cuts a long line and says so for an empty catalog", () => {
    const long = buildGoalCatalogSection({
      agents: [e("a", "x".repeat(500))],
      workflows: [],
      skills: [],
      loops: [],
    });
    expect(long.length).toBe(GOAL_CATALOG_LINE_MAX);
    expect(buildGoalCatalogSection({ agents: [], workflows: [], skills: [], loops: [] })).toBe(
      "(the catalog is empty)",
    );
  });
});

describe("GoalCatalogService", () => {
  it("collapses whitespace, falls back to the id and survives a broken store", async () => {
    const svc = new GoalCatalogService(
      { listActive: async () => [{ id: "b", name: "B  x", description: "a\nb" }] } as never,
      {
        list: async () => {
          throw new Error("disk");
        },
      } as never,
      { list: async () => [{ id: "s", desc: "skill\tdesc" }] } as never,
      { list: async () => [] } as never,
    );
    const catalog: GoalCatalog = await svc.list();
    expect(catalog.agents).toEqual([{ id: "b", name: "B x", description: "a b" }]);
    expect(catalog.workflows).toEqual([]);
    expect(catalog.skills).toEqual([{ id: "s", name: "s", description: "skill desc" }]);
  });
});
