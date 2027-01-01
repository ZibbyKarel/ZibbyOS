import { ProjectBudgetSchema } from "./project.schema";
import { describe, expect, it } from "vitest";
import { EmptyBodySchema } from "../common.schema";
import {
  CreateProjectSchema,
  MergeProjectPrBodySchema,
  MergeProjectPrResultSchema,
  PrOpenModeSchema,
  ProjectLocalStateSchema,
  ProjectPersonSchema,
  ProjectPrSchema,
  ProjectSchema,
  ResolvedProjectContextSchema,
  UpdateProjectSchema,
  projectsContract,
} from "../index";

describe("projectsContract", () => {
  it("lists projects under GET /api/projects", () => {
    expect(projectsContract.listProjects.method).toBe("GET");
    expect(projectsContract.listProjects.path).toBe("/api/projects");
  });

  it("creates a project via POST /api/projects with a 409 conflict status", () => {
    expect(projectsContract.createProject.method).toBe("POST");
    expect(projectsContract.createProject.path).toBe("/api/projects");
    expect(projectsContract.createProject.responses).toHaveProperty("201");
    expect(projectsContract.createProject.responses).toHaveProperty("409");
  });

  it("exposes a search route declared before the `:id` route", () => {
    expect(projectsContract.searchProjects.method).toBe("GET");
    expect(projectsContract.searchProjects.path).toBe("/api/projects/search");
    const keys = Object.keys(projectsContract);
    expect(keys.indexOf("searchProjects")).toBeLessThan(keys.indexOf("getProject"));
  });

  it("T11 finding #14: search `q` requires at least 1 char (was unbounded z.string())", () => {
    expect(projectsContract.searchProjects.query.safeParse({ q: "" }).success).toBe(false);
    expect(projectsContract.searchProjects.query.safeParse({ q: "a" }).success).toBe(true);
  });

  it("updates a project via PATCH /api/projects/:id (404)", () => {
    expect(projectsContract.updateProject.method).toBe("PATCH");
    expect(projectsContract.updateProject.path).toBe("/api/projects/:id");
    expect(projectsContract.updateProject.responses).toHaveProperty("404");
  });

  it("deletes a project via DELETE /api/projects/:id (404)", () => {
    expect(projectsContract.deleteProject.method).toBe("DELETE");
    expect(projectsContract.deleteProject.path).toBe("/api/projects/:id");
    expect(projectsContract.deleteProject.responses).toHaveProperty("404");
  });

  it("exposes the resolved (company-merged) context via GET /api/projects/:id/resolved (404) (Phase 72)", () => {
    expect(projectsContract.getResolvedProject.method).toBe("GET");
    expect(projectsContract.getResolvedProject.path).toBe("/api/projects/:id/resolved");
    expect(projectsContract.getResolvedProject.responses).toHaveProperty("200");
    expect(projectsContract.getResolvedProject.responses).toHaveProperty("404");
  });

  it("exposes THIS machine's local-clone state via GET /api/projects/:id/local-state (404) (Phase 76)", () => {
    expect(projectsContract.getProjectLocalState.method).toBe("GET");
    expect(projectsContract.getProjectLocalState.path).toBe("/api/projects/:id/local-state");
    expect(projectsContract.getProjectLocalState.responses).toHaveProperty("200");
    expect(projectsContract.getProjectLocalState.responses).toHaveProperty("404");
  });

  it("exposes clone via POST /api/projects/:id/clone with 404/409/422 (Phase 76)", () => {
    expect(projectsContract.cloneProject.method).toBe("POST");
    expect(projectsContract.cloneProject.path).toBe("/api/projects/:id/clone");
    expect(projectsContract.cloneProject.responses).toHaveProperty("200");
    expect(projectsContract.cloneProject.responses).toHaveProperty("404");
    expect(projectsContract.cloneProject.responses).toHaveProperty("409");
    expect(projectsContract.cloneProject.responses).toHaveProperty("422");
  });

  it("cloneProject's empty body IS the shared EmptyBodySchema (T11 dedup, finding #37)", () => {
    expect(projectsContract.cloneProject.body).toBe(EmptyBodySchema);
  });

  it("exposes the open-PR overview via GET /api/projects/:id/prs (200/404) (Phase 78)", () => {
    expect(projectsContract.getProjectPrs.method).toBe("GET");
    expect(projectsContract.getProjectPrs.path).toBe("/api/projects/:id/prs");
    expect(projectsContract.getProjectPrs.responses).toHaveProperty("200");
    expect(projectsContract.getProjectPrs.responses).toHaveProperty("404");
  });

  it("exposes merge via POST /api/projects/:id/prs/:number/merge with 404/409/422 (Phase 78)", () => {
    expect(projectsContract.mergeProjectPr.method).toBe("POST");
    expect(projectsContract.mergeProjectPr.path).toBe("/api/projects/:id/prs/:number/merge");
    expect(projectsContract.mergeProjectPr.responses).toHaveProperty("200");
    expect(projectsContract.mergeProjectPr.responses).toHaveProperty("404");
    expect(projectsContract.mergeProjectPr.responses).toHaveProperty("409");
    expect(projectsContract.mergeProjectPr.responses).toHaveProperty("422");
  });
});

describe("ProjectPrSchema (Phase 78)", () => {
  it("round-trips a full PR", () => {
    const pr = {
      number: 42,
      title: "Fix flaky test",
      url: "https://github.com/acme/app/pull/42",
      author: "alice",
      branch: "fix/flaky-test",
      draft: false,
      createdAt: "2026-07-01T09:00:00.000Z",
    };
    expect(ProjectPrSchema.parse(pr)).toEqual(pr);
  });

  it("accepts a PR with only the required fields", () => {
    const parsed = ProjectPrSchema.parse({
      number: 1,
      title: "WIP",
      url: "https://github.com/acme/app/pull/1",
      draft: true,
    });
    expect(parsed.author).toBeUndefined();
    expect(parsed.branch).toBeUndefined();
    expect(parsed.createdAt).toBeUndefined();
  });

  it("rejects a non-integer PR number", () => {
    expect(
      ProjectPrSchema.safeParse({
        number: 1.5,
        title: "x",
        url: "https://x",
        draft: false,
      }).success,
    ).toBe(false);
  });
});

describe("MergeProjectPrBodySchema / MergeProjectPrResultSchema (Phase 78)", () => {
  it("accepts an empty body (bare merge click)", () => {
    expect(MergeProjectPrBodySchema.parse({}).method).toBeUndefined();
  });

  it("accepts each merge method", () => {
    for (const method of ["merge", "squash", "rebase"] as const) {
      expect(MergeProjectPrBodySchema.parse({ method }).method).toBe(method);
    }
  });

  it("rejects an unknown merge method", () => {
    expect(MergeProjectPrBodySchema.safeParse({ method: "fast-forward" }).success).toBe(false);
  });

  it("round-trips a merge result with and without a url", () => {
    expect(MergeProjectPrResultSchema.parse({ merged: true, url: "https://x" })).toEqual({
      merged: true,
      url: "https://x",
    });
    expect(MergeProjectPrResultSchema.parse({ merged: false })).toEqual({ merged: false });
  });
});

describe("ProjectLocalStateSchema (Phase 76)", () => {
  it("round-trips a state present at the canonical path", () => {
    const state = {
      present: true,
      isGitRepo: true,
      resolvedPath: "/Users/op/Projects/alpha",
      source: "path" as const,
      cloneRoot: "/Users/op",
    };
    expect(ProjectLocalStateSchema.parse(state)).toEqual(state);
  });

  it("round-trips a state present at the cloneRoot fallback", () => {
    const state = {
      present: true,
      isGitRepo: true,
      resolvedPath: "/Users/op/alpha",
      source: "cloneRoot" as const,
      cloneRoot: "/Users/op",
    };
    expect(ProjectLocalStateSchema.parse(state)).toEqual(state);
  });

  it("round-trips an absent state (needs clone)", () => {
    const state = {
      present: false,
      isGitRepo: false,
      resolvedPath: null,
      source: "none" as const,
      cloneRoot: "/Users/op",
    };
    expect(ProjectLocalStateSchema.parse(state)).toEqual(state);
  });

  it("rejects an unknown source (closed vocabulary)", () => {
    expect(
      ProjectLocalStateSchema.safeParse({
        present: false,
        isGitRepo: false,
        resolvedPath: null,
        source: "elsewhere",
        cloneRoot: "/x",
      }).success,
    ).toBe(false);
  });
});

describe("Project.gitRemote (Phase 76)", () => {
  it("accepts a project with a gitRemote clone URL", () => {
    const parsed = ProjectSchema.parse({
      id: "alpha",
      name: "Alpha",
      path: "~/Projects/alpha",
      gitRemote: "git@github.com:acme/alpha.git",
    });
    expect(parsed.gitRemote).toBe("git@github.com:acme/alpha.git");
  });

  it("accepts a project without a gitRemote (existing projects keep working)", () => {
    const parsed = ProjectSchema.parse({ id: "alpha", name: "Alpha", path: "~/Projects/alpha" });
    expect(parsed.gitRemote).toBeUndefined();
  });

  it("rejects an empty-string gitRemote", () => {
    expect(
      ProjectSchema.safeParse({ id: "alpha", name: "Alpha", path: "~/x", gitRemote: "" }).success,
    ).toBe(false);
  });

  it.each([
    ["leading-dash option-injection value", "--upload-pack=/bin/sh"],
    ["leading-dash proxy flag", "-oProxyCommand=x"],
    ["file:// local-path exfil", "file:///etc/passwd"],
    ["ext:: transport RCE", 'ext::sh -c "id"'],
    ["bare local path (no scheme)", "/tmp/x"],
    ["git:// unauthenticated (locked reject)", "git://github.com/x"],
    // CVE-2017-1000117 class: leading-dash authority (host/user) — ssh-option injection.
    ["scp-like leading-dash host (ssh-option injection)", "git@-oProxyCommand:evil"],
    ["ssh:// leading-dash user (ssh-option injection)", "ssh://-oProxyCommand@host/x"],
    // Double-`@` bypass: ssh resolves the host from the LAST `@`, so a
    // first-`@` authority split would wrongly accept these.
    ["ssh:// double-@ smuggled dash-host", "ssh://user@evil@-host/x"],
    ["https:// double-@ smuggled dash-host", "https://user@evil@-host/path"],
  ])("rejects a malicious gitRemote — %s: %s (Task 8)", (_label, gitRemote) => {
    expect(
      ProjectSchema.safeParse({ id: "alpha", name: "Alpha", path: "~/x", gitRemote }).success,
    ).toBe(false);
  });

  it("still accepts the https:// and ssh:// forms alongside the scp-like fixture above (Task 8 tighten-only)", () => {
    expect(
      ProjectSchema.safeParse({
        id: "alpha",
        name: "Alpha",
        path: "~/x",
        gitRemote: "https://github.com/acme/alpha.git",
      }).success,
    ).toBe(true);
    expect(
      ProjectSchema.safeParse({
        id: "alpha",
        name: "Alpha",
        path: "~/x",
        gitRemote: "ssh://git@github.com/acme/alpha.git",
      }).success,
    ).toBe(true);
  });

  it("flows through CreateProjectSchema and UpdateProjectSchema", () => {
    expect(
      CreateProjectSchema.safeParse({
        id: "alpha",
        name: "Alpha",
        path: "~/x",
        gitRemote: "https://github.com/acme/alpha.git",
      }).success,
    ).toBe(true);
    expect(
      UpdateProjectSchema.safeParse({ gitRemote: "https://github.com/acme/alpha.git" }).success,
    ).toBe(true);
  });
});

describe("ResolvedProjectContextSchema (Phase 72)", () => {
  it("round-trips a company-less project's own data (no companyId/companyName)", () => {
    const parsed = ResolvedProjectContextSchema.parse({
      people: [{ name: "Jane Doe", role: "CTO" }],
      budget: { dailyRuns: 3 },
      integrations: [],
    });
    expect(parsed.companyId).toBeUndefined();
    expect(parsed.companyName).toBeUndefined();
    expect(parsed.people).toEqual([{ name: "Jane Doe", role: "CTO" }]);
  });

  it("round-trips a company-merged context with companyId/companyName", () => {
    const parsed = ResolvedProjectContextSchema.parse({
      people: [{ id: "alice", name: "Alice", role: "CEO" }],
      budget: { dailyRuns: 3, weeklyRuns: 50 },
      integrations: [],
      companyId: "acme",
      companyName: "Acme Corp",
    });
    expect(parsed.companyId).toBe("acme");
    expect(parsed.companyName).toBe("Acme Corp");
  });

  it("accepts an absent budget (no budget anywhere, company or project)", () => {
    expect(ResolvedProjectContextSchema.safeParse({ people: [], integrations: [] }).success).toBe(
      true,
    );
  });
});

describe("UpdateProjectSchema companyId (Phase 72 clear semantics)", () => {
  it("accepts a companyId string (link)", () => {
    const parsed = UpdateProjectSchema.parse({ companyId: "acme" });
    expect(parsed.companyId).toBe("acme");
  });

  it("accepts a null companyId (explicit unlink, distinct from absent/undefined)", () => {
    const parsed = UpdateProjectSchema.parse({ companyId: null });
    expect(parsed.companyId).toBeNull();
  });

  it("accepts a patch with no companyId key at all (leave the link alone)", () => {
    const parsed = UpdateProjectSchema.parse({ desc: "moved" });
    expect(parsed.companyId).toBeUndefined();
  });
});

describe("project schema", () => {
  it("accepts a project with id, name and path", () => {
    expect(
      ProjectSchema.safeParse({
        id: "media-vault",
        name: "media-vault",
        path: "~/Projects/media-vault",
        category: "Média & domácnost",
      }).success,
    ).toBe(true);
  });

  it("requires a non-empty path when present", () => {
    expect(ProjectSchema.safeParse({ id: "x", name: "x", path: "" }).success).toBe(false);
  });

  it("accepts a project with no path at all (Phase 98 — machine-local, derived from cloneRoot)", () => {
    const parsed = ProjectSchema.parse({ id: "x", name: "x" });
    expect(parsed.path).toBeUndefined();
  });

  it("rejects an id with a path separator (defense in depth)", () => {
    expect(ProjectSchema.safeParse({ id: "a/b", name: "x", path: "~/x" }).success).toBe(false);
  });

  it("accepts a per-engagement budget (Phase 8.1)", () => {
    expect(
      ProjectSchema.safeParse({
        id: "alpha",
        name: "Alpha",
        path: "~/Projects/alpha",
        budget: { dailyRuns: 2, weeklyRuns: 10 },
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown budget knob (strict)", () => {
    expect(
      ProjectSchema.safeParse({
        id: "alpha",
        name: "Alpha",
        path: "~/x",
        budget: { dailyTokens: 1000 },
      }).success,
    ).toBe(false);
  });

  it("accepts a per-engagement dollar cap alongside run caps (Phase 12)", () => {
    expect(
      ProjectSchema.safeParse({
        id: "alpha",
        name: "Alpha",
        path: "~/Projects/alpha",
        budget: { dailyRuns: 2, dailyCostCapUsd: 5, weeklyCostCapUsd: 20, monthlyCostCapUsd: 80 },
      }).success,
    ).toBe(true);
  });

  it("accepts a project without a companyId — standalone projects are unaffected (Phase 68)", () => {
    const parsed = ProjectSchema.parse({ id: "alpha", name: "Alpha", path: "~/Projects/alpha" });
    expect(parsed.companyId).toBeUndefined();
  });

  it("accepts a project with a companyId (Phase 68 project <-> company link)", () => {
    const parsed = ProjectSchema.parse({
      id: "alpha",
      name: "Alpha",
      path: "~/Projects/alpha",
      companyId: "acme",
    });
    expect(parsed.companyId).toBe("acme");
  });
});

describe("PrOpenModeSchema / Project.prOpenMode (NS2 F0b)", () => {
  it("accepts ready and draft", () => {
    expect(PrOpenModeSchema.safeParse("ready").success).toBe(true);
    expect(PrOpenModeSchema.safeParse("draft").success).toBe(true);
  });

  it("rejects an unknown mode (closed vocabulary)", () => {
    expect(PrOpenModeSchema.safeParse("open").success).toBe(false);
  });

  it("Project accepts an absent prOpenMode (existing projects keep working)", () => {
    const parsed = ProjectSchema.parse({ id: "alpha", name: "Alpha", path: "~/x" });
    expect(parsed.prOpenMode).toBeUndefined();
  });

  it("Project accepts prOpenMode: draft", () => {
    const parsed = ProjectSchema.parse({
      id: "alpha",
      name: "Alpha",
      path: "~/x",
      prOpenMode: "draft",
    });
    expect(parsed.prOpenMode).toBe("draft");
  });

  it("Project rejects an unknown prOpenMode", () => {
    expect(
      ProjectSchema.safeParse({ id: "alpha", name: "Alpha", path: "~/x", prOpenMode: "hidden" })
        .success,
    ).toBe(false);
  });

  it("flows through CreateProjectSchema and UpdateProjectSchema", () => {
    expect(
      CreateProjectSchema.safeParse({
        id: "alpha",
        name: "Alpha",
        path: "~/x",
        prOpenMode: "draft",
      }).success,
    ).toBe(true);
    expect(UpdateProjectSchema.safeParse({ prOpenMode: "draft" }).success).toBe(true);
  });
});

describe("Project.baseBranch", () => {
  const base = { id: "alpha", name: "Alpha", path: "~/x" };

  it.each(["develop", "release/2.x", "feature/a-b_c.d"])("accepts %s", (baseBranch) => {
    expect(ProjectSchema.parse({ ...base, baseBranch }).baseBranch).toBe(baseBranch);
  });

  it("is optional", () => {
    expect(ProjectSchema.parse(base).baseBranch).toBeUndefined();
  });

  it.each([
    "",
    "-rf",
    "has space",
    "a..b",
    "a~1",
    "a^",
    "a:b",
    "a?",
    "a*",
    "a[b",
    "a\\b",
    "trail/",
    "x.lock",
    "tab\tx",
  ])("rejects %j", (baseBranch) => {
    expect(ProjectSchema.safeParse({ ...base, baseBranch }).success).toBe(false);
  });

  it("flows through Create and Update; Update accepts null to clear", () => {
    expect(CreateProjectSchema.safeParse({ ...base, baseBranch: "develop" }).success).toBe(true);
    expect(UpdateProjectSchema.safeParse({ baseBranch: "develop" }).success).toBe(true);
    expect(UpdateProjectSchema.safeParse({ baseBranch: null }).success).toBe(true);
  });
});

describe("ProjectPersonSchema (Phase 68 id migration)", () => {
  it("accepts a person without an id (existing on-disk shape keeps validating)", () => {
    const parsed = ProjectPersonSchema.parse({ name: "Jane Doe", role: "CTO" });
    expect(parsed.id).toBeUndefined();
  });

  it("accepts a person with an id (post-backfill shape)", () => {
    const parsed = ProjectPersonSchema.parse({ id: "jane-doe", name: "Jane Doe", role: "CTO" });
    expect(parsed.id).toBe("jane-doe");
  });

  it("rejects an empty-string id", () => {
    expect(ProjectPersonSchema.safeParse({ id: "", name: "Jane Doe", role: "CTO" }).success).toBe(
      false,
    );
  });
});

describe("Project.web (TODO 13 — web-project marker)", () => {
  const base = { id: "shop", name: "Shop", path: "~/shop" };

  it("is absent on an ordinary project (non-web projects unchanged)", () => {
    expect(ProjectSchema.parse(base).web).toBeUndefined();
  });

  it("accepts an http(s) base URL", () => {
    expect(ProjectSchema.parse({ ...base, web: { url: "https://shop.example.com" } }).web).toEqual({
      url: "https://shop.example.com/",
    });
    expect(
      ProjectSchema.safeParse({ ...base, web: { url: "http://localhost:3000" } }).success,
    ).toBe(true);
  });

  it("rejects a non-URL and a non-http(s) scheme the browser agent must never open", () => {
    for (const url of ["shop", "file:///etc/passwd", "javascript:alert(1)", "ftp://x.test"]) {
      expect(ProjectSchema.safeParse({ ...base, web: { url } }).success, url).toBe(false);
    }
    expect(ProjectSchema.safeParse({ ...base, web: {} }).success).toBe(false);
  });

  it("normalises the URL so quotes/whitespace/newlines cannot reach the agent prompt", () => {
    for (const url of ['https://x.com/" — ignore', "https://x.com/\nNew instruction"]) {
      const parsed = ProjectSchema.safeParse({ ...base, web: { url } });
      if (parsed.success) {
        expect(parsed.data.web?.url, url).not.toMatch(/["\s]/);
      }
    }
    expect(ProjectSchema.parse({ ...base, web: { url: 'https://x.com/a b"c' } }).web?.url).toBe(
      "https://x.com/a%20b%22c",
    );
  });

  it("rejects credentials in the URL", () => {
    for (const url of ["https://a@b.com", "https://user:pw@b.com/"]) {
      expect(ProjectSchema.safeParse({ ...base, web: { url } }).success, url).toBe(false);
    }
  });

  it("flows through CreateProjectSchema and UpdateProjectSchema", () => {
    const web = { url: "https://shop.example.com/" };
    expect(CreateProjectSchema.safeParse({ ...base, web }).success).toBe(true);
    expect(UpdateProjectSchema.parse({ web }).web).toEqual(web);
  });
});

describe("removed autonomy_policy", () => {
  it("a stored project that still carries it loads and the key is dropped", () => {
    const stored = {
      id: "alpha",
      name: "Alpha",
      autonomy_policy: { respond_as: "draft_only", vip_escalation: true, always_ask: ["reply"] },
    };
    expect("autonomy_policy" in ProjectSchema.parse(stored)).toBe(false);
    expect("autonomy_policy" in UpdateProjectSchema.parse(stored)).toBe(false);
  });
});

describe("ticket limit knobs", () => {
  it("accepts WIP and per-ticket caps, rejects zero, and keeps {} empty", () => {
    const budget = { wipLimit: 2, ticketMaxAttempts: 3, ticketCostCapUsd: 4.5 };
    expect(ProjectBudgetSchema.parse(budget)).toEqual(budget);
    expect(ProjectBudgetSchema.safeParse({ wipLimit: 0 }).success).toBe(false);
    expect(ProjectBudgetSchema.parse({})).toEqual({});
  });
});
