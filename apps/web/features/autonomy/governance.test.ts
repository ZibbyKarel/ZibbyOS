import {
  AUTONOMY_ACTION_IDS,
  type AutonomyActions,
  type Company,
  NO_ACTION_OVERRIDES,
  type Project,
  type Team,
  resolveActionLevel,
} from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { EMPTY_AUTOMATION } from "./autonomy";
import {
  type GovNode,
  buildGovernanceTree,
  chainOf,
  effectiveAction,
  effectiveCapability,
  matchIds,
  overrideCount,
  setAction,
  setCapability,
} from "./governance";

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

describe("effectiveAction", () => {
  const actions: AutonomyActions = {
    ...NO_ACTION_OVERRIDES,
    defaults: { push: "auto", merge: "manual", payment: "auto" },
    companies: { shoptet: { push: "manual", deploy: "auto" }, acme: { delete: "auto" } },
    teams: { devrel: { push: "semi", merge: "semi", delete: "manual" } },
    projects: { cms4: { merge: "auto" }, cross: { deploy: "manual" } },
  };
  const places: Record<string, { companyId?: string; teamId?: string; projectId?: string }> = {
    root: {},
    "company:shoptet": { companyId: "shoptet" },
    "team:devrel": { companyId: "shoptet", teamId: "devrel" },
    "project:cms4": { companyId: "shoptet", teamId: "devrel", projectId: "cms4" },
    "project:site": { companyId: "shoptet", projectId: "site" },
    // acme's project on shoptet's team: the engine still applies the team
    "project:cross": { companyId: "acme", teamId: "devrel", projectId: "cross" },
    // company only through the team
    "project:via-team": { companyId: "shoptet", teamId: "devrel", projectId: "via-team" },
  };

  it("equals resolveActionLevel at every node for every action", () => {
    for (const [nodeId, at] of Object.entries(places)) {
      const chain = chainOf(tree, nodeId);
      for (const id of AUTONOMY_ACTION_IDS) {
        expect([nodeId, id, effectiveAction(actions, chain, id).level]).toEqual([
          nodeId,
          id,
          resolveActionLevel(actions, id, at),
        ]);
      }
    }
  });

  it("names the source: a node, the root or the built-in default", () => {
    const chain = chainOf(tree, "project:cms4");
    expect(effectiveAction(actions, chain, "push").from).toBe("team:devrel");
    expect(effectiveAction(actions, chain, "deploy").from).toBe("company:shoptet");
    expect(effectiveAction(actions, chain, "merge").from).toBe("project:cms4");
    expect(effectiveAction(actions, chain, "email").from).toBe("builtin");
    expect(effectiveAction(actions, chainOf(tree, "project:site"), "merge").from).toBe("root");
    expect(effectiveAction(actions, chainOf(tree, "project:cross"), "delete").from).toBe(
      "team:devrel",
    );
  });

  it("caps a locked action at its ceiling", () => {
    expect(effectiveAction(actions, chainOf(tree, "root"), "payment").level).toBe("semi");
  });
});

describe("effectiveCapability", () => {
  const automation = {
    companies: { shoptet: { autoReview: "semi" as const } },
    teams: { devrel: { autoReview: "auto" as const, autoFixCi: "auto" as const } },
    projects: {},
  };
  it("a team inherits its company; a project resolves through its team", () => {
    expect(effectiveCapability(automation, chainOf(tree, "team:devrel"), "autoReview")).toEqual({
      level: "auto",
      from: "team:devrel",
    });
    expect(effectiveCapability(automation, chainOf(tree, "project:cms4"), "autoReview")).toEqual({
      level: "auto",
      from: "team:devrel",
    });
    expect(effectiveCapability(automation, chainOf(tree, "project:cms4"), "autoFixCi")).toEqual({
      level: "auto",
      from: "team:devrel",
    });
  });
});

describe("setAction / setCapability", () => {
  const project = find("project:cms4") as GovNode;
  const root = find("root") as GovNode;
  it("sets and clears a node's action, dropping an empty node", () => {
    const set = setAction(NO_ACTION_OVERRIDES, project, "merge", "auto");
    expect(set.projects).toEqual({ cms4: { merge: "auto" } });
    expect(setAction(set, project, "merge", undefined).projects).toEqual({});
  });
  it("on the root a value equal to the built-in default is cleared", () => {
    const set = setAction(NO_ACTION_OVERRIDES, root, "push", "auto");
    expect(set.defaults).toEqual({ push: "auto" });
    expect(setAction(set, root, "push", "semi").defaults).toEqual({});
  });
  it("writes capabilities into the node's bucket; the root has none", () => {
    const team = find("team:devrel") as GovNode;
    expect(setCapability(EMPTY_AUTOMATION, team, "autoFixCi", "semi").teams).toEqual({
      devrel: { autoFixCi: "semi" },
    });
    expect(setCapability(EMPTY_AUTOMATION, root, "autoFixCi", "semi")).toBe(EMPTY_AUTOMATION);
  });
});
