import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LEGACY_RECIPES_DIR } from "./data-dir";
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
  it("is quiet unless the root is the legacy dir", () => {
    const warn = vi.fn();
    expect(warnRecipesLinkFallback("/some/other", warn)).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns with the fix command when the legacy dir is used", () => {
    const warn = vi.fn();
    expect(warnRecipesLinkFallback(LEGACY_RECIPES_DIR, warn)).toBe(true);
    expect(warn.mock.calls[0]?.[0]).toContain(
      "ln -sfn ../../../Workspace/zibby-recipes ~/Documents/AI/ZibbyOS/recipes",
    );
  });
});
