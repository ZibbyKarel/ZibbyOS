import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findLegacyRecipes,
  warnLegacyRecipesLayout,
  warnRecipesLinkFallback,
} from "./legacy-recipes-layout";

const roots: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-recipes-"));
  roots.push(d);
  return d;
}
afterEach(() => {
  for (const d of roots.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("legacy recipes layout", () => {
  it("flags old root-level kinds and flat skill files, and creates nothing", () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, "workflows"));
    fs.writeFileSync(path.join(root, "workflows", "a.workflow.md"), "x");
    fs.mkdirSync(path.join(root, "skills"));
    fs.writeFileSync(path.join(root, "skills", "tdd.md"), "x");
    const error = vi.fn();
    expect(warnLegacyRecipesLayout(root, error)).toBe(true);
    expect(error).toHaveBeenCalledOnce();
    expect(error.mock.calls[0]?.[0]).toContain(root);
    expect(error.mock.calls[0]?.[0]).toContain("zibby-recipes");
    expect(error.mock.calls[0]?.[0]).toContain("~/Documents/AI/ZibbyOS/recipes");
    expect(error.mock.calls[0]?.[0]).not.toContain("to ~/AI/ZibbyOS/recipes");
    expect(fs.existsSync(path.join(root, "zibbyos"))).toBe(false);
  });

  it("is quiet for the new layout and for an empty root", () => {
    const root = tmp();
    expect(findLegacyRecipes(root)).toEqual([]);
    fs.mkdirSync(path.join(root, "zibbyos", "workflows"), { recursive: true });
    fs.writeFileSync(path.join(root, "zibbyos", "workflows", "a.workflow.md"), "x");
    fs.mkdirSync(path.join(root, "skills", "tdd"), { recursive: true });
    fs.writeFileSync(path.join(root, "skills", "tdd", "SKILL.md"), "x");
    fs.writeFileSync(path.join(root, "skills", "_categories.json"), "{}");
    expect(findLegacyRecipes(root)).toEqual([]);
  });
});

describe("warnRecipesLinkFallback", () => {
  const HINT = "ln -sfn ../../../Workspace/zibby-recipes ~/Documents/AI/ZibbyOS/recipes";
  const saved = process.env.ZIBBY_RECIPES_DIR;
  afterEach(() => {
    if (saved === undefined) delete process.env.ZIBBY_RECIPES_DIR;
    else process.env.ZIBBY_RECIPES_DIR = saved;
  });

  it("is quiet unless the root is the legacy dir", () => {
    const warn = vi.fn();
    expect(warnRecipesLinkFallback("/some/other", warn, "/nope", "/legacy")).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("is quiet when ZIBBY_RECIPES_DIR is set (explicit choice)", () => {
    process.env.ZIBBY_RECIPES_DIR = "/x";
    const warn = vi.fn();
    expect(warnRecipesLinkFallback("/legacy", warn, "/nope", "/legacy")).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("says the default does not exist", () => {
    delete process.env.ZIBBY_RECIPES_DIR;
    const warn = vi.fn();
    expect(warnRecipesLinkFallback("/legacy", warn, path.join(tmp(), "missing"), "/legacy")).toBe(
      true,
    );
    expect(warn.mock.calls[0]?.[0]).toContain("does not exist");
    expect(warn.mock.calls[0]?.[0]).toContain(HINT);
  });

  it("names the target of a dangling symlink", () => {
    delete process.env.ZIBBY_RECIPES_DIR;
    const link = path.join(tmp(), "recipes");
    fs.symlinkSync("../gone/zibby-recipes", link);
    const warn = vi.fn();
    expect(warnRecipesLinkFallback("/legacy", warn, link, "/legacy")).toBe(true);
    expect(warn.mock.calls[0]?.[0]).toContain("broken symlink");
    expect(warn.mock.calls[0]?.[0]).toContain("../gone/zibby-recipes");
    expect(warn.mock.calls[0]?.[0]).toContain(HINT);
  });
});
