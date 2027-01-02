import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectConflictError, ProjectSystemError } from "./projects.errors";
import { ProjectsStorageService } from "./projects.storage.service";

describe("system (recipes) project", () => {
  let tmp: string;
  let root: string;
  let storage: ProjectsStorageService;
  const manifest = async () => fs.readFile(path.join(tmp, "_projects.json"), "utf8");

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "sysproj-"));
    root = path.join(tmp, "recipes");
    await fs.mkdir(root);
    storage = new ProjectsStorageService(tmp, () => ({
      root,
      remote: "git@github.com:acme/recipes.git",
    }));
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("is derived, never written, and refuses edits and delete", async () => {
    await storage.create({ id: "alpha", name: "alpha" });
    expect((await storage.list()).map((p) => p.id)).toEqual(["alpha", "zibby-recipes"]);
    expect(await storage.get("zibby-recipes")).toMatchObject({
      path: root,
      system: { kind: "recipes", derived: true },
    });
    expect(await manifest()).not.toContain("zibby-recipes");
    await expect(storage.update("zibby-recipes", { desc: "x" })).rejects.toThrow(
      ProjectSystemError,
    );
    await expect(storage.delete("zibby-recipes")).rejects.toThrow(ProjectSystemError);
    await expect(storage.create({ id: "zibby-recipes", name: "x" })).rejects.toThrow(
      ProjectConflictError,
    );
  });

  it("marks the operator's project of the same directory instead of duplicating it", async () => {
    const link = path.join(tmp, "link");
    await fs.symlink(root, link);
    await storage.create({ id: "mine", name: "mine", path: link });
    expect(await storage.list()).toMatchObject([
      { id: "mine", path: link, system: { derived: false } },
    ]);
    await expect(storage.update("mine", { path: "/elsewhere" })).rejects.toThrow(
      ProjectSystemError,
    );
    await expect(storage.update("mine", { gitRemote: "git@github.com:a/b.git" })).rejects.toThrow(
      ProjectSystemError,
    );
    await expect(storage.delete("mine")).rejects.toThrow(ProjectSystemError);
    expect((await storage.update("mine", { desc: "x", path: link })).desc).toBe("x");
    expect(await manifest()).not.toContain("system");
  });

  it("matches a path-less project by its remote", async () => {
    await storage.create({
      id: "by-remote",
      name: "r",
      gitRemote: "https://github.com/acme/recipes",
    });
    expect((await storage.list()).map((p) => p.id)).toEqual(["by-remote"]);
  });
});
