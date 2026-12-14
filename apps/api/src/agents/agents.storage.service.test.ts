import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import matter from "gray-matter";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AgentConflictError,
  AgentNotFoundError,
  CorruptAgentFileError,
  InvalidAgentIdError,
} from "./agents.errors";
import { AgentsStorageService } from "./agents.storage.service";

const sampleInput = {
  id: "code-reviewer",
  description: "Reviews pull requests",
  instructions: "Be thorough and kind.",
};

const fileFor = (dir: string, id: string) => path.join(dir, `${id}.md`);

describe("AgentsStorageService", () => {
  let dir: string;
  let service: AgentsStorageService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "agents-test-"));
    service = new AgentsStorageService(dir);
    await service.onModuleInit();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  describe("create", () => {
    it("writes a .md file with frontmatter + instructions body", async () => {
      const agent = await service.create(sampleInput);

      expect(agent).toEqual({
        id: "code-reviewer",
        // `name` defaults to the id and is mirrored into the frontmatter.
        name: "code-reviewer",
        description: "Reviews pull requests",
        instructions: "Be thorough and kind.",
      });

      const raw = await fs.readFile(fileFor(dir, "code-reviewer"), "utf8");
      const parsed = matter(raw);
      // id is the file name and is mirrored into the frontmatter `name`.
      expect(parsed.data.name).toBe("code-reviewer");
      expect(parsed.data.description).toBe("Reviews pull requests");
      expect(parsed.content.trim()).toBe("Be thorough and kind.");
    });

    it("rejects creating an agent with an existing id (conflict)", async () => {
      await service.create(sampleInput);
      await expect(service.create(sampleInput)).rejects.toBeInstanceOf(AgentConflictError);
    });

    it("omits description from frontmatter when not provided", async () => {
      const agent = await service.create({
        id: "minimal",
        instructions: "Do the minimum.",
      });
      expect(agent.description).toBeUndefined();

      const parsed = matter(await fs.readFile(fileFor(dir, "minimal"), "utf8"));
      expect(parsed.data).not.toHaveProperty("description");
    });

    it("round-trips the structured dashboard config through the frontmatter", async () => {
      const input = {
        id: "stylist",
        name: "Stylist",
        description: "Edits Czech copy",
        glyph: "feather",
        model: "opus" as const,
        thinking: "high" as const,
        tools: ["read", "write"],
        plugins: ["/plugins/pinned"],
        category: "writing",
        instructions: "Polish the prose.",
      };
      const created = await service.create(input);
      expect(created).toEqual(input);
      // persisted and parsed back identically
      expect(await service.get("stylist")).toEqual(input);
    });

    it("round-trips the avatar field", async () => {
      const created = await service.create({
        id: "with-avatar",
        avatar: "/avatars/architect.png",
        instructions: "Design the system.",
      });
      expect(created.avatar).toBe("/avatars/architect.png");
      const read = await service.get("with-avatar");
      expect(read.avatar).toBe("/avatars/architect.png");
    });

    it("externalizes an uploaded data-URI avatar to an asset file (Phase 73)", async () => {
      const dataUri = "data:image/png;base64,aGVsbG8gd29ybGQ="; // "hello world"
      const created = await service.create({
        ...sampleInput,
        id: "with-uploaded-avatar",
        avatar: dataUri,
      });
      // The caller-facing entity keeps the full data URI...
      expect(created.avatar).toBe(dataUri);

      // ...but the on-disk frontmatter stores only a bare asset reference, never
      // the data URI — the core acceptance criterion for this phase.
      const raw = await fs.readFile(fileFor(dir, "with-uploaded-avatar"), "utf8");
      expect(raw).not.toContain("data:image");
      const parsed = matter(raw);
      expect(parsed.data.avatar).toBe("assets/with-uploaded-avatar.png");

      const assetBytes = await fs.readFile(path.join(dir, "assets", "with-uploaded-avatar.png"));
      expect(assetBytes.toString("utf8")).toBe("hello world");

      // get() inlines the asset back to the same data URI.
      const read = await service.get("with-uploaded-avatar");
      expect(read.avatar).toBe(dataUri);
    });

    it("stores a bundled /avatars/*.png avatar verbatim, writing no asset file", async () => {
      await service.create({
        ...sampleInput,
        id: "bundled-avatar",
        avatar: "/avatars/architect.png",
      });
      const parsed = matter(await fs.readFile(fileFor(dir, "bundled-avatar"), "utf8"));
      expect(parsed.data.avatar).toBe("/avatars/architect.png");
      await expect(fs.access(path.join(dir, "assets", "bundled-avatar.png"))).rejects.toBeTruthy();
    });

    it("drops a single out-of-range field instead of discarding the agent", async () => {
      // A hand-edited file with a bogus model must not vanish from the catalog.
      await fs.writeFile(
        fileFor(dir, "typo"),
        matter.stringify("Do the work.\n", {
          name: "typo",
          model: "gpt-9",
          thinking: "medium",
        }),
        "utf8",
      );
      const agent = await service.get("typo");
      expect(agent.id).toBe("typo");
      expect(agent.model).toBeUndefined();
      expect(agent.thinking).toBe("medium");
    });
  });

  describe("legacy fields", () => {
    it("reads a legacy `department: d` as `departments: [d]`", async () => {
      await fs.writeFile(
        fileFor(dir, "old"),
        matter.stringify("Do the work.\n", { name: "old", department: "sec" }),
        "utf8",
      );
      expect((await service.get("old")).departments).toEqual(["sec"]);
    });

    it("prepends a legacy `department` to `departments`, deduped", async () => {
      await fs.writeFile(
        fileFor(dir, "both"),
        matter.stringify("Do the work.\n", {
          name: "both",
          department: "sec",
          departments: ["dev", "sec"],
        }),
        "utf8",
      );
      expect((await service.get("both")).departments).toEqual(["sec", "dev"]);
    });

    it("an update writes `departments` only, so the legacy key never comes back", async () => {
      await fs.writeFile(
        fileFor(dir, "old"),
        matter.stringify("Do the work.\n", { name: "old", department: "sec" }),
        "utf8",
      );
      await service.update("old", { departments: ["dev"] });
      expect((await service.get("old")).departments).toEqual(["dev"]);
      expect(matter(await fs.readFile(fileFor(dir, "old"), "utf8")).data).not.toHaveProperty(
        "department",
      );
    });
  });

  describe("removed gate keys (agents carry no rules)", () => {
    it("loads a file with gates / requires_approval / gateRuleIds, ignoring them, and drops them on the next write", async () => {
      await fs.writeFile(
        fileFor(dir, "old"),
        matter.stringify("Do the work.\n", {
          name: "old",
          gates: [{ match: [{ type: "action", action: "deploy" }], decision: "deny" }],
          requires_approval: true,
          gateRuleIds: ["gr_x"],
        }),
        "utf8",
      );
      const agent = await service.get("old");
      expect(agent).toMatchObject({ id: "old", instructions: "Do the work." });
      for (const key of ["gates", "requires_approval", "gateRuleIds"])
        expect(agent).not.toHaveProperty(key);
      // A malformed legacy `gates` must not brick the agent either.
      await fs.writeFile(
        fileFor(dir, "bad"),
        matter.stringify("Do the work.\n", { name: "bad", gates: [{ nonsense: 1 }] }),
        "utf8",
      );
      expect((await service.get("bad")).id).toBe("bad");
      await service.update("old", { description: "d" });
      const data = matter(await fs.readFile(fileFor(dir, "old"), "utf8")).data;
      for (const key of ["gates", "requires_approval", "gateRuleIds"])
        expect(data).not.toHaveProperty(key);
    });
  });

  describe("get", () => {
    it("reads back a stored agent", async () => {
      const created = await service.create(sampleInput);
      expect(await service.get(created.id)).toEqual(created);
    });

    it("derives the id from the file name, not the frontmatter", async () => {
      // Frontmatter name disagrees with the file name; file name wins.
      await fs.writeFile(
        fileFor(dir, "real-id"),
        matter.stringify("Body here.\n", { name: "spoofed", description: "d" }),
        "utf8",
      );
      const agent = await service.get("real-id");
      expect(agent.id).toBe("real-id");
      expect(agent.instructions).toBe("Body here.");
    });

    it("throws not-found for a missing agent", async () => {
      await expect(service.get("nope")).rejects.toBeInstanceOf(AgentNotFoundError);
    });

    it("throws (does not crash) on invalid YAML frontmatter", async () => {
      await fs.writeFile(fileFor(dir, "broken"), "---\nname: [unclosed\n---\nbody", "utf8");
      await expect(service.get("broken")).rejects.toBeInstanceOf(CorruptAgentFileError);
    });

    it("throws (does not crash) when the instructions body is empty", async () => {
      await fs.writeFile(
        fileFor(dir, "empty"),
        matter.stringify("   \n", { name: "empty" }),
        "utf8",
      );
      await expect(service.get("empty")).rejects.toBeInstanceOf(CorruptAgentFileError);
    });
  });

  describe("list", () => {
    it("returns all valid agents sorted by id", async () => {
      await service.create({ ...sampleInput, id: "b" });
      await service.create({ ...sampleInput, id: "a" });

      const ids = (await service.list()).map((a) => a.id);
      expect(ids).toEqual(["a", "b"]);
    });

    it("skips corrupt files instead of failing", async () => {
      await service.create({ ...sampleInput, id: "good" });
      await fs.writeFile(fileFor(dir, "bad"), "---\nname: [oops\n---\n", "utf8");

      const ids = (await service.list()).map((a) => a.id);
      expect(ids).toEqual(["good"]);
    });

    it("ignores non-markdown files", async () => {
      await service.create({ ...sampleInput, id: "good" });
      await fs.writeFile(path.join(dir, "notes.txt"), "ignore me", "utf8");

      const ids = (await service.list()).map((a) => a.id);
      expect(ids).toEqual(["good"]);
    });
  });

  describe("update", () => {
    it("merges provided fields and leaves the id intact", async () => {
      const created = await service.create(sampleInput);

      const updated = await service.update(created.id, {
        instructions: "Be rigorous.",
      });

      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe(created.description);
      expect(updated.instructions).toBe("Be rigorous.");

      // persisted, not just returned
      expect((await service.get(created.id)).instructions).toBe("Be rigorous.");
    });

    it("throws not-found when updating a missing agent", async () => {
      await expect(service.update("ghost", { instructions: "x" })).rejects.toBeInstanceOf(
        AgentNotFoundError,
      );
    });

    it("clears the avatar when patched with avatar: null", async () => {
      const created = await service.create({
        ...sampleInput,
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
        ...sampleInput,
        id: "avatar-preserve",
        avatar: "/avatars/x.png",
      });

      // Deliberately no `avatar` key at all — mirrors what the wire produces when
      // the client sends `{ avatar: undefined }` (JSON.stringify drops the key).
      // A literal `avatar: undefined` in a JS object literal is NOT equivalent:
      // it creates an own property that DOES override on spread.
      const updated = await service.update(created.id, { instructions: "unrelated change" });
      expect(updated.avatar).toBe("/avatars/x.png");
      expect((await service.get(created.id)).avatar).toBe("/avatars/x.png");
    });

    it("removes the asset file when an uploaded avatar is cleared (Phase 73)", async () => {
      const dataUri = "data:image/png;base64,aGVsbG8gd29ybGQ=";
      const created = await service.create({
        ...sampleInput,
        id: "avatar-asset-clear",
        avatar: dataUri,
      });
      expect(created.avatar).toBe(dataUri);
      const assetFile = path.join(dir, "assets", "avatar-asset-clear.png");
      await expect(fs.access(assetFile)).resolves.toBeUndefined();

      const updated = await service.update(created.id, { avatar: null });
      expect(updated.avatar).toBeUndefined();
      await expect(fs.access(assetFile)).rejects.toBeTruthy();
    });

    it("removes the stale asset file when an uploaded avatar is replaced with a bundled one", async () => {
      const dataUri = "data:image/png;base64,aGVsbG8gd29ybGQ=";
      const created = await service.create({
        ...sampleInput,
        id: "avatar-asset-swap",
        avatar: dataUri,
      });
      const assetFile = path.join(dir, "assets", "avatar-asset-swap.png");
      await expect(fs.access(assetFile)).resolves.toBeUndefined();

      const updated = await service.update(created.id, { avatar: "/avatars/x.png" });
      expect(updated.avatar).toBe("/avatars/x.png");
      await expect(fs.access(assetFile)).rejects.toBeTruthy();
    });
  });

  describe("delete", () => {
    it("removes the file", async () => {
      const created = await service.create(sampleInput);
      await service.delete(created.id);

      await expect(fs.access(fileFor(dir, "code-reviewer"))).rejects.toBeTruthy();
      await expect(service.get(created.id)).rejects.toBeInstanceOf(AgentNotFoundError);
    });

    it("throws not-found when deleting a missing agent", async () => {
      await expect(service.delete("ghost")).rejects.toBeInstanceOf(AgentNotFoundError);
    });

    it("removes the avatar asset file along with the agent (Phase 73)", async () => {
      const created = await service.create({
        ...sampleInput,
        id: "avatar-asset-delete",
        avatar: "data:image/png;base64,aGVsbG8gd29ybGQ=",
      });
      expect(created.id).toBe("avatar-asset-delete");
      const assetFile = path.join(dir, "assets", "avatar-asset-delete.png");
      await expect(fs.access(assetFile)).resolves.toBeUndefined();

      await service.delete(created.id);
      await expect(fs.access(assetFile)).rejects.toBeTruthy();
    });
  });

  describe("inline-avatar sweep (Phase 73 migration)", () => {
    it("externalizes a pre-existing inline data: avatar found in raw frontmatter on startup", async () => {
      const dataUri = "data:image/png;base64,aGVsbG8gd29ybGQ=";
      // Written directly to disk, bypassing the service, mirroring an entity
      // persisted before avatar externalization existed.
      await fs.writeFile(
        fileFor(dir, "legacy-inline"),
        matter.stringify("Legacy body.\n", { name: "legacy-inline", avatar: dataUri }),
        "utf8",
      );

      // A fresh service instance over the same directory simulates a server
      // restart, which is when the sweep runs.
      const restarted = new AgentsStorageService(dir);
      await restarted.onModuleInit();

      const raw = await fs.readFile(fileFor(dir, "legacy-inline"), "utf8");
      expect(raw).not.toContain("data:image");
      const parsed = matter(raw);
      expect(parsed.data.avatar).toBe("assets/legacy-inline.png");

      const agent = await restarted.get("legacy-inline");
      expect(agent.avatar).toBe(dataUri);
    });

    it("leaves a bundled /avatars/*.png avatar byte-for-byte untouched on startup", async () => {
      const original = matter.stringify("Bundled body.\n", {
        name: "bundled-sweep",
        avatar: "/avatars/architect.png",
      });
      await fs.writeFile(fileFor(dir, "bundled-sweep"), original, "utf8");

      const restarted = new AgentsStorageService(dir);
      await restarted.onModuleInit();

      const raw = await fs.readFile(fileFor(dir, "bundled-sweep"), "utf8");
      expect(raw).toBe(original);
    });
  });

  describe("hot reload (Fáze 2c fixation — Zjištění 2)", () => {
    it("lists an agent .md written directly to disk, outside the API, without any restart", async () => {
      // AgentsStorageService is a plain read-through store (no cache, no fs.watch) —
      // list()/get() read the directory on every call. This fixates that behaviour so
      // a later phase's "hot-reload an approved proposal" doesn't regress it silently.
      await fs.writeFile(
        fileFor(dir, "external"),
        matter.stringify("Written outside the service.\n", {
          name: "external",
          description: "Dropped straight onto disk",
        }),
        "utf8",
      );
      const ids = (await service.list()).map((a) => a.id);
      expect(ids).toContain("external");
      const agent = await service.get("external");
      expect(agent.description).toBe("Dropped straight onto disk");
      expect(agent.instructions).toBe("Written outside the service.");
    });

    it("picks up an on-disk EDIT of an already-listed agent without restart", async () => {
      await service.create(sampleInput);
      await fs.writeFile(
        fileFor(dir, sampleInput.id),
        matter.stringify("Edited on disk, not via the service.\n", {
          name: sampleInput.id,
          description: "Updated externally",
        }),
        "utf8",
      );
      const agent = await service.get(sampleInput.id);
      expect(agent.description).toBe("Updated externally");
      expect(agent.instructions).toBe("Edited on disk, not via the service.");
    });
  });

  describe("status (Phase 4c — Agent Factory)", () => {
    it("round-trips status: proposed through the frontmatter", async () => {
      const created = await service.create({ ...sampleInput, id: "candidate", status: "proposed" });
      expect(created.status).toBe("proposed");
      expect(await service.get("candidate")).toEqual(created);

      const parsed = matter(await fs.readFile(fileFor(dir, "candidate"), "utf8"));
      expect(parsed.data.status).toBe("proposed");
    });

    it("omits status from the frontmatter when absent (backwards compatible)", async () => {
      const created = await service.create(sampleInput);
      expect(created.status).toBeUndefined();
      const parsed = matter(await fs.readFile(fileFor(dir, "code-reviewer"), "utf8"));
      expect(parsed.data).not.toHaveProperty("status");
    });

    it("drops a bogus status value instead of discarding the agent", async () => {
      await fs.writeFile(
        fileFor(dir, "bogus-status"),
        matter.stringify("Do the work.\n", { name: "bogus-status", status: "in-review" }),
        "utf8",
      );
      const agent = await service.get("bogus-status");
      expect(agent.id).toBe("bogus-status");
      expect(agent.status).toBeUndefined();
    });

    describe("listActive", () => {
      it("excludes proposed agents but keeps agents with no status (active by default)", async () => {
        await service.create({ ...sampleInput, id: "active-implicit" });
        await service.create({ ...sampleInput, id: "active-explicit", status: "active" });
        await service.create({ ...sampleInput, id: "candidate", status: "proposed" });

        const activeIds = (await service.listActive()).map((a) => a.id);
        expect(activeIds).toEqual(["active-explicit", "active-implicit"]);

        // `list()` stays unfiltered — the UI can still show the proposed candidate.
        const allIds = (await service.list()).map((a) => a.id);
        expect(allIds).toContain("candidate");
      });
    });
  });

  describe("path traversal protection", () => {
    const evilIds = ["../../evil", "foo/bar", "..", "a/../b", "/etc/passwd", ".", ""];

    it("refuses unsafe ids on create and writes nothing outside the data dir", async () => {
      for (const id of evilIds) {
        await expect(service.create({ id, instructions: "i" })).rejects.toBeInstanceOf(
          InvalidAgentIdError,
        );
      }
      const parent = path.dirname(dir);
      const siblings = await fs.readdir(parent);
      expect(siblings).toContain(path.basename(dir));
      expect(siblings).not.toContain("evil");
      expect(siblings).not.toContain("evil.md");
    });

    it("refuses unsafe ids on get/update/delete", async () => {
      for (const id of evilIds) {
        await expect(service.get(id)).rejects.toBeInstanceOf(InvalidAgentIdError);
        await expect(service.update(id, { instructions: "x" })).rejects.toBeInstanceOf(
          InvalidAgentIdError,
        );
        await expect(service.delete(id)).rejects.toBeInstanceOf(InvalidAgentIdError);
      }
    });

    it("does not read a real file that lives outside the data dir via traversal", async () => {
      const secret = path.join(path.dirname(dir), "secret.md");
      await fs.writeFile(secret, matter.stringify("secret body\n", { name: "secret" }), "utf8");
      try {
        await expect(service.get("../secret")).rejects.toBeInstanceOf(InvalidAgentIdError);
      } finally {
        await fs.rm(secret, { force: true });
      }
    });
  });
});
