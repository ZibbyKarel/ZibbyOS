import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import matter from "gray-matter";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  InvalidWorkflowError,
  InvalidWorkflowIdError,
  WorkflowConflictError,
  WorkflowNotFoundError,
} from "./workflows.errors";
import { WorkflowsStorageService } from "./workflows.storage.service";

const phase = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: "agent" as const,
  agent: "writer",
  consumes: "in.md",
  produces: "out.md",
  model: "sonnet" as const,
  thinking: "medium" as const,
  ...extra,
});
/**
 * NS2 F9 — `complexity` is schema-DEFAULTED, so it is non-optional on a parsed
 * entity and every create body below states it. `"standard"` here is the same
 * rung the default would produce; the ladder round-trip has its own describe
 * block at the bottom of this file.
 */
const sample = {
  id: "release",
  phases: [phase("a"), phase("b")],
  instructions: "ship it",
  outputs: [],
  complexity: "standard" as const,
};
const fileFor = (dir: string, id: string) => path.join(dir, `${id}.workflow.md`);

describe("WorkflowsStorageService", () => {
  let dir: string;
  let service: WorkflowsStorageService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "workflows-test-"));
    service = new WorkflowsStorageService(dir);
    await service.onModuleInit();
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("writes a .workflow.md with phases in frontmatter + instructions body", async () => {
    const created = await service.create(sample);
    expect(created.phases.map((p) => p.id)).toEqual(["a", "b"]);
    const parsed = matter(await fs.readFile(fileFor(dir, "release"), "utf8"));
    expect(Array.isArray(parsed.data.phases)).toBe(true);
    expect(parsed.content.trim()).toBe("ship it");
  });

  it("round-trips a workflow through get()", async () => {
    await service.create(sample);
    const got = await service.get("release");
    expect(got.phases).toHaveLength(2);
    expect(got.instructions).toBe("ship it");
    expect(got.outputs).toEqual([]); // default when none declared
  });

  it("round-trips a phase's reviewPacks flag through the .workflow.md frontmatter", async () => {
    await service.create({ ...sample, id: "review", phases: [phase("a", { reviewPacks: true })] });
    const parsed = matter(await fs.readFile(fileFor(dir, "review"), "utf8"));
    expect((parsed.data.phases as Array<{ reviewPacks?: boolean }>)[0]?.reviewPacks).toBe(true);
    expect((await service.get("review")).phases[0]?.reviewPacks).toBe(true);
  });

  it("round-trips output sinks through the .workflow.md frontmatter", async () => {
    await service.create({
      ...sample,
      id: "delivery",
      outputs: [
        { type: "pr", from: "out.md" },
        { type: "file", from: "out.md", dest: "vault", to: "note-1" },
      ],
    });
    const parsed = matter(await fs.readFile(fileFor(dir, "delivery"), "utf8"));
    expect(Array.isArray(parsed.data.outputs)).toBe(true);
    const got = await service.get("delivery");
    expect(got.outputs).toEqual([
      { type: "pr", from: "out.md" },
      { type: "file", from: "out.md", dest: "vault", to: "note-1" },
    ]);
  });

  it("round-trips the avatar field", async () => {
    const created = await service.create({
      id: "with-avatar",
      name: "With Avatar",
      avatar: "/avatars/orchestrator.png",
      instructions: "body",
      phases: [
        {
          id: "p1",
          type: "agent",
          agent: "architect",
          model: "opus",
          thinking: "high",
          consumes: "a.md",
          produces: "b.md",
        },
      ],
      outputs: [],
      complexity: "standard",
    });
    expect(created.avatar).toBe("/avatars/orchestrator.png");
    const read = await service.get("with-avatar");
    expect(read.avatar).toBe("/avatars/orchestrator.png");
  });

  it("clears the avatar when patched with avatar: null", async () => {
    const created = await service.create({
      ...sample,
      id: "avatar-clear",
      avatar: "/avatars/x.png",
    });
    expect(created.avatar).toBe("/avatars/x.png");

    const updated = await service.update(created.id, { avatar: null });
    expect(updated.avatar).toBeUndefined();
    expect((await service.get(created.id)).avatar).toBeUndefined();
  });

  it("preserves the avatar when the patch omits the key entirely (JSON drops `avatar: undefined`)", async () => {
    const created = await service.create({
      ...sample,
      id: "avatar-preserve",
      avatar: "/avatars/x.png",
    });

    // Deliberately no `avatar` key at all — mirrors what the wire produces when the
    // client sends `{ avatar: undefined }` (JSON.stringify drops the key). A literal
    // `avatar: undefined` in a JS object literal is NOT equivalent: it creates an own
    // property that DOES override on spread.
    const updated = await service.update(created.id, { instructions: "unrelated change" });
    expect(updated.avatar).toBe("/avatars/x.png");
    expect((await service.get(created.id)).avatar).toBe("/avatars/x.png");
  });

  it("round-trips the department tag through frontmatter (Phase 81)", async () => {
    const created = await service.create({ ...sample, id: "owned", department: "dev" });
    expect(created.department).toBe("dev");

    const parsed = matter(await fs.readFile(fileFor(dir, "owned"), "utf8"));
    expect(parsed.data.department).toBe("dev");

    const read = await service.get("owned");
    expect(read.department).toBe("dev");
  });

  it("leaves an untagged workflow's department absent — no phantom field written", async () => {
    await service.create(sample);
    const parsed = matter(await fs.readFile(fileFor(dir, "release"), "utf8"));
    expect(parsed.data).not.toHaveProperty("department");

    const read = await service.get("release");
    expect(read.department).toBeUndefined();
  });

  it("TODO 13: round-trips requires through frontmatter, and an update never strips it", async () => {
    await service.create({ ...sample, id: "web-qa", requires: ["web"] });
    const parsed = matter(await fs.readFile(fileFor(dir, "web-qa"), "utf8"));
    expect(parsed.data.requires).toEqual(["web"]);
    expect((await service.get("web-qa")).requires).toEqual(["web"]);

    await service.update("web-qa", { desc: "edited" });
    expect((await service.get("web-qa")).requires).toEqual(["web"]);
  });

  it("TODO 9: round-trips the workflow and phase advisor, and an update never strips it", async () => {
    const advisor = { model: "opus" as const, thinking: "high" as const, maxCalls: 3 };
    await service.create({
      ...sample,
      id: "adv",
      advisor,
      phases: [phase("a"), { ...phase("b"), advisor: { from: "a" } }],
    });
    const parsed = matter(await fs.readFile(fileFor(dir, "adv"), "utf8"));
    expect(parsed.data.advisor).toEqual(advisor);
    await service.update("adv", { desc: "edited" });
    const read = await service.get("adv");
    expect(read.advisor).toEqual(advisor);
    expect(read.phases[1]?.advisor).toEqual({ from: "a" });
  });

  it("TODO 13: a workflow without requires writes no requires key", async () => {
    await service.create(sample);
    const parsed = matter(await fs.readFile(fileFor(dir, "release"), "utf8"));
    expect(parsed.data).not.toHaveProperty("requires");
    expect((await service.get("release")).requires).toBeUndefined();
  });

  describe("avatar asset externalization (Phase 73)", () => {
    const dataUri = "data:image/png;base64,aGVsbG8gd29ybGQ="; // "hello world"

    it("externalizes an uploaded data-URI avatar to an asset file, not inline in the .md", async () => {
      const created = await service.create({
        ...sample,
        id: "with-uploaded-avatar",
        avatar: dataUri,
      });
      expect(created.avatar).toBe(dataUri);

      const raw = await fs.readFile(fileFor(dir, "with-uploaded-avatar"), "utf8");
      expect(raw).not.toContain("data:image");
      const parsed = matter(raw);
      expect(parsed.data.avatar).toBe("assets/with-uploaded-avatar.png");

      const assetBytes = await fs.readFile(path.join(dir, "assets", "with-uploaded-avatar.png"));
      expect(assetBytes.toString("utf8")).toBe("hello world");

      const read = await service.get("with-uploaded-avatar");
      expect(read.avatar).toBe(dataUri);
    });

    it("stores a bundled /avatars/*.png avatar verbatim, writing no asset file", async () => {
      await service.create({
        ...sample,
        id: "bundled-avatar",
        avatar: "/avatars/orchestrator.png",
      });
      const parsed = matter(await fs.readFile(fileFor(dir, "bundled-avatar"), "utf8"));
      expect(parsed.data.avatar).toBe("/avatars/orchestrator.png");
      await expect(fs.access(path.join(dir, "assets", "bundled-avatar.png"))).rejects.toBeTruthy();
    });

    it("removes the asset file when an uploaded avatar is cleared", async () => {
      const created = await service.create({
        ...sample,
        id: "avatar-asset-clear",
        avatar: dataUri,
      });
      const assetFile = path.join(dir, "assets", "avatar-asset-clear.png");
      await expect(fs.access(assetFile)).resolves.toBeUndefined();

      const updated = await service.update(created.id, { avatar: null });
      expect(updated.avatar).toBeUndefined();
      await expect(fs.access(assetFile)).rejects.toBeTruthy();
    });

    it("removes the asset file on delete", async () => {
      const created = await service.create({
        ...sample,
        id: "avatar-asset-delete",
        avatar: dataUri,
      });
      const assetFile = path.join(dir, "assets", "avatar-asset-delete.png");
      await expect(fs.access(assetFile)).resolves.toBeUndefined();

      await service.delete(created.id);
      await expect(fs.access(assetFile)).rejects.toBeTruthy();
    });
  });

  describe("inline-avatar sweep (Phase 73 migration)", () => {
    it("externalizes a pre-existing inline data: avatar found in raw frontmatter on startup", async () => {
      const dataUri = "data:image/png;base64,aGVsbG8gd29ybGQ=";
      await fs.writeFile(
        fileFor(dir, "legacy-inline"),
        matter.stringify("Legacy body.\n", {
          name: "legacy-inline",
          phases: [phase("a")],
          avatar: dataUri,
        }),
        "utf8",
      );

      const restarted = new WorkflowsStorageService(dir);
      await restarted.onModuleInit();

      const raw = await fs.readFile(fileFor(dir, "legacy-inline"), "utf8");
      expect(raw).not.toContain("data:image");
      const parsed = matter(raw);
      expect(parsed.data.avatar).toBe("assets/legacy-inline.png");

      const workflow = await restarted.get("legacy-inline");
      expect(workflow.avatar).toBe(dataUri);
    });

    it("leaves a bundled /avatars/*.png avatar byte-for-byte untouched on startup", async () => {
      const original = matter.stringify("Bundled body.\n", {
        name: "bundled-sweep",
        phases: [phase("a")],
        avatar: "/avatars/orchestrator.png",
      });
      await fs.writeFile(fileFor(dir, "bundled-sweep"), original, "utf8");

      const restarted = new WorkflowsStorageService(dir);
      await restarted.onModuleInit();

      const raw = await fs.readFile(fileFor(dir, "bundled-sweep"), "utf8");
      expect(raw).toBe(original);
    });
  });

  it("rejects a duplicate id and a dangling loop target", async () => {
    await service.create(sample);
    await expect(service.create(sample)).rejects.toBeInstanceOf(WorkflowConflictError);
    await expect(
      service.create({
        id: "bad",
        phases: [
          phase("x", { loop: { to: "ghost", maxRetries: 1, escalate: false, then: "fail" } }),
        ],
        instructions: "y",
        outputs: [],
        complexity: "standard",
      }),
    ).rejects.toBeInstanceOf(InvalidWorkflowError);
  });

  it("404s on get/delete of a missing workflow", async () => {
    await expect(service.get("nope")).rejects.toBeInstanceOf(WorkflowNotFoundError);
    await expect(service.delete("nope")).rejects.toBeInstanceOf(WorkflowNotFoundError);
  });

  it("skips a structurally broken workflow file in list()", async () => {
    await service.create(sample);
    // No phases → fails schema (min 1) → skipped, not thrown.
    await fs.writeFile(
      fileFor(dir, "broken"),
      matter.stringify("\nbody\n", { name: "broken" }),
      "utf8",
    );
    const list = await service.list();
    expect(list.map((p) => p.id)).toEqual(["release"]);
  });

  it("reads a legacy phase `skill: X` as `skills: [X]`, prepended and deduped", async () => {
    await fs.writeFile(
      fileFor(dir, "legacy"),
      matter.stringify("\nbody\n", {
        name: "legacy",
        phases: [
          phase("a", { skill: "kdp-publishing" }),
          phase("b", { skill: "seo", skills: ["copywriter", "seo"] }),
          phase("c", { skills: ["seo"] }),
        ],
      }),
      "utf8",
    );
    const wf = await service.get("legacy");
    expect(wf.phases.map((p) => p.skills)).toEqual([
      ["kdp-publishing"],
      ["seo", "copywriter"],
      ["seo"],
    ]);
    expect(wf.phases[0]).not.toHaveProperty("skill");
    await service.update("legacy", { phases: [phase("a", { skills: ["seo"] })] });
    expect((await service.get("legacy")).phases[0]?.skills).toEqual(["seo"]);
    const onDisk = matter(await fs.readFile(fileFor(dir, "legacy"), "utf8")).data;
    expect((onDisk.phases as object[])[0]).not.toHaveProperty("skill");
  });

  it("rejects a workflow whose legacy `skill` is not a skill id instead of dropping it", async () => {
    await fs.writeFile(
      fileFor(dir, "bad-skill"),
      matter.stringify("\nbody\n", { name: "bad-skill", phases: [phase("a", { skill: 42 })] }),
      "utf8",
    );
    expect((await service.list()).map((w) => w.id)).not.toContain("bad-skill");
  });

  it("keeps a workflow whose frontmatter has a legacy bare-number budget", async () => {
    await service.create(sample);
    const file = fileFor(dir, "release");
    const parsed = matter(await fs.readFile(file, "utf8"));
    await fs.writeFile(file, matter.stringify(parsed.content, { ...parsed.data, budget: 25 }));
    const p = await service.get("release");
    expect(p.budget).toBeUndefined();
  });

  /**
   * NS2 F9 regression — the `complexity` rung must survive a full disk
   * round-trip. This caught a real bug: the field is schema-DEFAULTED, so a
   * missing copy in `fromFrontmatter` is completely silent — every workflow reads
   * back as `"standard"` regardless of what its file says, and the cheapest-first
   * ordering that `departmentCandidates` / `cheapestWorkflow` depend on collapses
   * to a constant instead of failing loudly. Same trap on the write side: because
   * the field is never `undefined` on a parsed entity, `toFrontmatter` must write
   * it UNCONDITIONALLY, or an `update()` silently strips the rung from disk.
   */
  describe("complexity ladder round-trip (NS2 F9)", () => {
    it("writes each rung to frontmatter and reads the same rung back", async () => {
      for (const complexity of ["light", "standard", "deep"] as const) {
        const id = `rung-${complexity}`;
        const created = await service.create({ ...sample, id, complexity });
        expect(created.complexity).toBe(complexity);

        // On disk, verbatim — not inferred from file order or phase count.
        const parsed = matter(await fs.readFile(fileFor(dir, id), "utf8"));
        expect(parsed.data.complexity).toBe(complexity);

        // And back through the parser, which is where a missing copy would hide.
        expect((await service.get(id)).complexity).toBe(complexity);
        expect((await service.list()).find((p) => p.id === id)?.complexity).toBe(complexity);
      }
    });

    it("an update() that never mentions complexity does not strip the rung", async () => {
      const created = await service.create({ ...sample, id: "keep-rung", complexity: "light" });
      expect(created.complexity).toBe("light");

      const updated = await service.update(created.id, { desc: "an unrelated change" });
      expect(updated.complexity).toBe("light");
      expect((await service.get(created.id)).complexity).toBe("light");
      const parsed = matter(await fs.readFile(fileFor(dir, "keep-rung"), "utf8"));
      expect(parsed.data.complexity).toBe("light");
    });

    it("an update() can move a workflow up and down the ladder", async () => {
      await service.create({ ...sample, id: "regrade", complexity: "light" });
      expect((await service.update("regrade", { complexity: "deep" })).complexity).toBe("deep");
      expect((await service.get("regrade")).complexity).toBe("deep");
      expect((await service.update("regrade", { complexity: "light" })).complexity).toBe("light");
      expect((await service.get("regrade")).complexity).toBe("light");
    });

    it("a pre-F9 file with no complexity in frontmatter reads as the default rung", async () => {
      await fs.writeFile(
        fileFor(dir, "pre-f9"),
        matter.stringify("Legacy body.\n", { name: "pre-f9", phases: [phase("a")] }),
        "utf8",
      );
      expect((await service.get("pre-f9")).complexity).toBe("standard");
    });

    it("an unparseable rung is rejected rather than silently defaulted", async () => {
      await fs.writeFile(
        fileFor(dir, "bad-rung"),
        matter.stringify("Body.\n", {
          name: "bad-rung",
          phases: [phase("a")],
          complexity: "gigantic",
        }),
        "utf8",
      );
      // Tolerant listing: an invalid file is SKIPPED, never fatal — and never
      // laundered into `"standard"`, which is what a permissive parse would do.
      expect((await service.list()).map((p) => p.id)).not.toContain("bad-rung");
    });
  });

  it("refuses unsafe ids (path traversal)", async () => {
    for (const id of ["../evil", "a/b", ".."]) {
      await expect(
        service.create({
          id,
          phases: [phase("a")],
          instructions: "i",
          outputs: [],
          complexity: "standard",
        }),
      ).rejects.toBeInstanceOf(InvalidWorkflowIdError);
    }
  });

  describe("synthetic inline-branch workflows", () => {
    const parallelParent = {
      id: "par",
      instructions: "fan out",
      outputs: [],
      complexity: "standard" as const,
      phases: [
        {
          id: "fan",
          type: "parallel" as const,
          consumes: "in.md",
          produces: "out.md",
          branches: [
            {
              id: "a",
              type: "agent" as const,
              agent: "writer",
              model: "sonnet" as const,
              thinking: "medium" as const,
            },
            { id: "t", type: "tool" as const, commands: ["echo hi"] },
          ],
        },
      ],
    };

    it("resolves a synthetic workflow from its parent", async () => {
      await service.create(parallelParent);
      const wf = await service.get("par.branch-0-0");
      expect(wf.id).toBe("par.branch-0-0");
      expect(wf.phases).toHaveLength(1);
      expect((await service.get("par.branch-0-1")).phases[0]?.type).toBe("tool");
    });

    it("rejects unknown branch index and missing parent", async () => {
      await service.create(parallelParent);
      await expect(service.get("par.branch-0-9")).rejects.toBeInstanceOf(WorkflowNotFoundError);
      await expect(service.get("gone.branch-0-0")).rejects.toBeInstanceOf(WorkflowNotFoundError);
    });

    it("returns a real file with a branch-like id as is", async () => {
      await service.create({ ...sample, id: "x.branch-0-0" });
      expect((await service.get("x.branch-0-0")).instructions).toBe("ship it");
    });

    it("never writes a synthetic id", async () => {
      await service.create(parallelParent);
      await expect(service.update("par.branch-0-0", { desc: "x" })).rejects.toBeInstanceOf(
        WorkflowNotFoundError,
      );
      await expect(fs.access(fileFor(dir, "par.branch-0-0"))).rejects.toThrow();
    });
  });
});
