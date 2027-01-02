import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ModuleRef } from "@nestjs/core";
import { afterEach, describe, expect, it } from "vitest";
import { GLOBAL_BRIEF, GroundingService, RECALL_BRIEF, TEAM_KB_BRIEF } from "./grounding.service";
import { reviewRulesIdFor } from "./review-rules-note";
import { ownsNorthStar } from "./run-wall";
import { VaultService, ownerProjectOf } from "./vault.service";

/**
 * `createNote` drops most ids into `wiki/topics/`. The notes ZIBBY and the operator keep
 * elsewhere are moved to their real place, because the wall goes by the file.
 */
async function place(root: string): Promise<void> {
  const files = await fs.readdir(root, { recursive: true });
  for (const from of files.filter((f) => f.endsWith(".md"))) {
    const name = path.basename(from);
    const to = /-review-rules\.md$/.test(name)
      ? `projects/${name}`
      : name === "review-rules.md"
        ? name
        : from;
    if (to === from) continue;
    await fs.mkdir(path.dirname(path.join(root, to)), { recursive: true });
    await fs.rename(path.join(root, from), path.join(root, to));
  }
}

/** Build a service over a fresh temp vault seeded by `seed`. */
async function makeVault(
  seed: (vault: VaultService) => Promise<void>,
): Promise<{ dir: string; grounding: GroundingService }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "grounding-"));
  const vault = new VaultService(dir);
  await vault.onModuleInit();
  await seed(vault);
  await place(dir);
  vault.invalidate();
  return { dir, grounding: new GroundingService(vault) };
}

describe("ownsNorthStar", () => {
  const star = (p: string, frontmatter: Record<string, unknown> = {}) => ({ path: p, frontmatter });

  it("goes by project: when set, whatever the folder", () => {
    const note = star(path.join("projects", "other", "NORTH-STAR.md"), { project: "acme" });
    expect(ownsNorthStar(note, "acme", undefined)).toBe(true);
    expect(ownsNorthStar(note, "other", "other")).toBe(false);
  });

  it("otherwise by the projects/<folder>/ it sits in, matched to the id or the title", () => {
    const note = star(path.join("projects", "ZibbyOS", "NORTH-STAR.md"));
    expect(ownsNorthStar(note, "ZibbyOS", undefined)).toBe(true);
    expect(ownsNorthStar(note, "zibby-os", "ZibbyOS")).toBe(true);
    expect(ownsNorthStar(note, "acme", "ACME")).toBe(false);
  });

  it("matches nobody outside projects/", () => {
    expect(ownsNorthStar(star("NORTH-STAR.md"), "acme", "ACME")).toBe(false);
    expect(ownsNorthStar(star(path.join("projects", "NORTH-STAR.md")), "acme", undefined)).toBe(
      false,
    );
  });
});

describe("ownerProjectOf", () => {
  it("reads an explicit project tag", () => {
    expect(ownerProjectOf({ project: "alpha" })).toBe("alpha");
  });
  it("falls back to a type:project profile's id", () => {
    expect(ownerProjectOf({ type: "project", id: "beta" })).toBe("beta");
  });
  it("is undefined for a global note", () => {
    expect(ownerProjectOf({ title: "Knowledge" })).toBeUndefined();
    expect(ownerProjectOf({ project: "" })).toBeUndefined();
  });
});

describe("GroundingService — the brief", () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
    dir = null;
  });

  const seedMemory = async (vault: VaultService): Promise<void> => {
    await vault.createNote({
      id: "NORTH-STAR",
      tier: "memory",
      title: "North Star",
      body: "MISSION",
      frontmatter: { project: "acme" },
    });
    await vault.createNote({
      id: "billing-moc",
      tier: "knowledge",
      title: "Billing",
      body: "INVOICES",
      frontmatter: { domain: "work" },
    });
    await vault.createNote({
      id: "acme",
      tier: "knowledge",
      title: "ACME",
      body: "PROJECT-NOTE",
      frontmatter: { project: "acme" },
    });
  };

  it("puts no memory into a run: no North Star, project note or index", async () => {
    const made = await makeVault(seedMemory);
    dir = made.dir;
    const block = await made.grounding.compose({ projectId: "acme", recall: true });
    expect(block).toBe(
      `## Grounding (mozek)\n\n### ZIBBY\n${GLOBAL_BRIEF}\n${RECALL_BRIEF}\nThis run's project id: \`acme\`.`,
    );
  });

  it("names recall_memory only when the run has it", async () => {
    const made = await makeVault(seedMemory);
    dir = made.dir;
    const without = await made.grounding.compose({ projectId: "acme" });
    expect(without).not.toContain("recall_memory");
    expect(without).not.toContain("mozek:");
    const noProject = await made.grounding.compose({ recall: true });
    expect(noProject).toContain("recall_memory");
    expect(noProject).not.toContain("project id");
  });

  it("names the team KB tools only for a work run with the tools and a linked base", async () => {
    const dirName = await fs.mkdtemp(path.join(os.tmpdir(), "grounding-"));
    dir = dirName;
    const ref = (source: unknown) =>
      ({
        get: () => ({ gitlabLinkFor: async () => null, knowledgeBaseFor: async () => source }),
      }) as unknown as ModuleRef;
    const compose = (source: unknown, input: Parameters<GroundingService["compose"]>[0]) =>
      new GroundingService(new VaultService(dirName), ref(source)).compose(input);
    const linked = { path: "/kb" };
    const run = { projectId: "acme", teamKb: true };
    expect(await compose(linked, run)).toContain(TEAM_KB_BRIEF);
    expect(await compose(null, run)).not.toContain(TEAM_KB_BRIEF);
    expect(await compose(linked, { ...run, teamKb: false })).not.toContain(TEAM_KB_BRIEF);
    expect(await compose(linked, { ...run, domain: "personal" })).not.toContain(TEAM_KB_BRIEF);
    expect(await compose(linked, { teamKb: true })).not.toContain(TEAM_KB_BRIEF);
  });

  it("never throws on an unreadable vault: the brief alone", async () => {
    const out = await new GroundingService(new VaultService("/nonexistent/vault")).compose({});
    expect(out).toBe(`## Grounding (mozek)\n\n### ZIBBY\n${GLOBAL_BRIEF}`);
  });
});

describe("review rules grounding", () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
    dir = null;
  });

  // Seed, using this file's existing helper for writing a note into the temp vault:
  //   review-rules              (global, no project owner)
  //   acme-review-rules         (frontmatter project: acme — Task 6's reviewRulesIdFor("acme"))
  const seedRules = async (vault: VaultService): Promise<void> => {
    await vault.createNote({
      id: "review-rules",
      tier: "memory",
      title: "Naučená review pravidla",
      body: "Tato pravidla vznikla z opakovaných review komentářů a operátor je schválil.",
    });
    await vault.createNote({
      id: reviewRulesIdFor("acme"),
      tier: "knowledge",
      title: "Naučená review pravidla — acme",
      body: "Primitivy ber z libs/design-system.",
      frontmatter: { project: "acme" },
    });
  };

  // The global note's title ("Naučená review pravidla") is a strict PREFIX of
  // the project note's title ("Naučená review pravidla — acme"), so asserting
  // on the title alone can't tell which note actually landed — the project
  // note's presence alone would satisfy it. Assert on the global note's BODY
  // text instead, which appears in no other note.
  const GLOBAL_RULES_BODY =
    "Tato pravidla vznikla z opakovaných review komentářů a operátor je schválil.";

  it("grounds the global and project rules notes for a project run", async () => {
    const made = await makeVault(seedRules);
    dir = made.dir;
    const block = await made.grounding.compose({ projectId: "acme" });
    expect(block).toContain(GLOBAL_RULES_BODY);
    expect(block).toContain("Primitivy ber z libs/design-system.");
  });

  it("never grounds another project's rules note", async () => {
    const made = await makeVault(seedRules);
    dir = made.dir;
    const block = await made.grounding.compose({ projectId: "other" });
    expect(block).not.toContain("Primitivy ber z libs/design-system.");
  });

  it("omits the global rules note from a personal run", async () => {
    const made = await makeVault(seedRules);
    dir = made.dir;
    const block = await made.grounding.compose({ domain: "personal" });
    expect(block).not.toContain(GLOBAL_RULES_BODY);
  });
});

describe("GroundingService git host note", () => {
  const gitlab = { kind: "gitlab", host: "gitlab.example.com", repo: "group/sub/project" };
  async function compose(link: unknown, input: { projectId?: string; domain?: "personal" }) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "grounding-"));
    const vault = new VaultService(dir);
    await vault.onModuleInit();
    const ref = { get: () => ({ gitlabLinkFor: async () => link }) } as unknown as ModuleRef;
    const withRef = await new GroundingService(vault, ref).compose(input);
    const without = await new GroundingService(vault).compose(input);
    return { withRef, without };
  }

  it("adds the glab note for a GitLab project", async () => {
    const { withRef } = await compose(gitlab, { projectId: "p1" });
    expect(withRef).toContain("gitlab.example.com (group/sub/project)");
    expect(withRef).toContain("glab mr view 1 -R gitlab.example.com/group/sub/project");
    expect(withRef).toContain("merging stays with the operator");
  });

  it("leaves the prompt byte-identical for GitHub / no remote, no project, personal", async () => {
    for (const [link, input] of [
      [null, { projectId: "p1" }],
      [gitlab, {}],
      [gitlab, { projectId: "p1", domain: "personal" as const }],
    ] as const) {
      const { withRef, without } = await compose(link, input);
      expect(withRef).toBe(without);
    }
  });

  it("survives a full-budget block (appended after truncation)", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "grounding-"));
    const vault = new VaultService(dir);
    await vault.onModuleInit();
    const big = "x".repeat(2500);
    for (const rel of ["projects/p1-review-rules.md"]) {
      await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
      await fs.writeFile(path.join(dir, rel), `---\ntitle: ${rel}\n---\n${big}`);
    }
    await fs.writeFile(path.join(dir, "review-rules.md"), `---\ntitle: Rules\n---\n${big}`);
    const ref = { get: () => ({ gitlabLinkFor: async () => gitlab }) } as unknown as ModuleRef;
    const out = await new GroundingService(vault, ref).compose({ projectId: "p1" });
    expect(out).toContain("…(truncated)");
    expect(out).toContain("## Git host (GitLab)");
  });

  it("is fail-open when the link lookup throws", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "grounding-"));
    const vault = new VaultService(dir);
    await vault.onModuleInit();
    const ref = {
      get: () => ({
        gitlabLinkFor: async () => {
          throw new Error("boom");
        },
      }),
    } as unknown as ModuleRef;
    const withRef = await new GroundingService(vault, ref).compose({ projectId: "p1" });
    const without = await new GroundingService(vault).compose({ projectId: "p1" });
    expect(withRef).toBe(without);
  });
});
