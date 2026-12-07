import { type Company, NO_ACTION_OVERRIDES, type Project, type Team } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { EMPTY_AUTOMATION } from "./autonomy";
import { type GovNode, buildGovernanceTree, chainOf, matchIds, overrideCount } from "./governance";

const companies = [
  { id: "shoptet", name: "Shoptet" },
  { id: "acme", name: "Acme" },
] as Company[];
const teams = [
  { id: "devrel", name: "DevRel", companyId: "shoptet" },
  { id: "loner", name: "Loner" },
] as Team[];
const projects = [
  { id: "cms4", name: "cms4", companyId: "shoptet", teamId: "devrel" },
  { id: "site", name: "Site", companyId: "shoptet" },
  { id: "cross", name: "Cross", companyId: "acme", teamId: "devrel" },
  { id: "via-team", name: "Via team", teamId: "devrel" },
  { id: "stray", name: "Stray" },
] as Project[];

const tree = buildGovernanceTree(companies, teams, projects);
const ids = (nodes: GovNode[] | undefined) => (nodes ?? []).map((n) => n.id);
const find = (id: string) => {
  const walk = (ns: GovNode[]): GovNode | undefined => {
    for (const n of ns) {
      if (n.id === id) return n;
      const hit = walk(n.children ?? []);
      if (hit) return hit;
    }
  };
  return walk(tree);
};

describe("buildGovernanceTree", () => {
  it("roots everything at Výchozí: companies, then orphan teams and projects", () => {
    expect(ids(tree)).toEqual(["root"]);
    expect(ids(tree[0]?.children)).toEqual([
      "company:shoptet",
      "company:acme",
      "team:loner",
      "project:stray",
    ]);
  });

  it("nests a project under its team in the same company, else under the company", () => {
    expect(ids(find("company:shoptet")?.children)).toEqual(["team:devrel", "project:site"]);
    // cms4 and a project whose company only comes through its team (like the engine's actionAt)
    expect(ids(find("team:devrel")?.children)).toEqual(["project:cms4", "project:via-team"]);
    // devrel belongs to shoptet, so acme's project stays directly under acme
    expect(ids(find("company:acme")?.children)).toEqual(["project:cross"]);
  });

  it("a node without children is a leaf (no empty children array)", () => {
    expect(find("project:site")?.children).toBeUndefined();
    expect(find("team:loner")?.children).toBeUndefined();
  });
});

describe("chainOf", () => {
  it("is the path from the root to the node", () => {
    expect(ids(chainOf(tree, "project:cms4"))).toEqual([
      "root",
      "company:shoptet",
      "team:devrel",
      "project:cms4",
    ]);
    expect(chainOf(tree, "nope")).toEqual([]);
  });
});

describe("matchIds", () => {
  it("matches labels case-insensitively and includes the ancestors", () => {
    expect([...matchIds(tree, "CMS")].sort()).toEqual(
      ["company:shoptet", "project:cms4", "root", "team:devrel"].sort(),
    );
  });

  it("includes the descendants of a matched branch", () => {
    const m = matchIds(tree, "shoptet");
    expect(["team:devrel", "project:cms4", "project:site"].every((id) => m.has(id))).toBe(true);
    expect(m.has("company:acme")).toBe(false);
  });

  it("ignores diacritics", () => {
    const t = buildGovernanceTree([{ id: "c", name: "Účetnictví" } as Company], [], []);
    expect(matchIds(t, "ucet").has("company:c")).toBe(true);
  });
});

describe("overrideCount", () => {
  const actions = {
    ...NO_ACTION_OVERRIDES,
    defaults: { push: "auto" as const },
    companies: { shoptet: { merge: "semi" as const, deploy: "auto" as const } },
    projects: { cms4: { merge: "auto" as const } },
  };
  const automation = {
    ...EMPTY_AUTOMATION,
    companies: { shoptet: { autoReview: "auto" as const } },
  };

  it("counts the node's own action and capability keys", () => {
    const at = (id: string) => overrideCount(find(id) as GovNode, actions, automation);
    expect(at("root")).toBe(1);
    expect(at("company:shoptet")).toBe(3);
    expect(at("team:devrel")).toBe(0);
    expect(at("project:cms4")).toBe(1);
  });
});
