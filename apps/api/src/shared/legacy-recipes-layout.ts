import * as fs from "node:fs";
import * as path from "node:path";
import { DEFAULT_RECIPES_DIR, LEGACY_RECIPES_DIR } from "./data-dir";

/** ZibbyOS-only kinds that used to sit at the recipes root (now under `zibbyos/`). */
const MOVED_KINDS = [
  "workflows",
  "automations",
  "commands",
  "companies",
  "connected-services",
  "departments",
  "hooks",
  "mcp-servers",
  "teams",
];

function hasEntries(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/**
 * Detects the pre-split recipes layout under `root`: a ZibbyOS-only kind folder with content
 * at the root while `zibbyos/<kind>` is empty, or flat `skills/<id>.md` files. Read-only —
 * never creates anything. Returns the offending paths (empty = fine).
 */
export function findLegacyRecipes(root: string): string[] {
  const found = MOVED_KINDS.filter(
    (k) => hasEntries(path.join(root, k)) && !hasEntries(path.join(root, "zibbyos", k)),
  ).map((k) => path.join(root, k));
  try {
    const flat = fs
      .readdirSync(path.join(root, "skills"), { withFileTypes: true })
      .some((e) => e.isFile() && e.name.endsWith(".md") && !e.name.startsWith("_"));
    if (flat) found.push(path.join(root, "skills", "*.md"));
  } catch {
    // no skills dir
  }
  return found;
}

/** Boot check: logs a loud ERROR when the recipes root still has the legacy flat layout. */
export function warnLegacyRecipesLayout(root: string, error: (msg: string) => void): boolean {
  const legacy = findLegacyRecipes(root);
  if (legacy.length === 0) return false;
  error(
    `Recipes root ${root} still has the OLD flat layout (${legacy.join(", ")}); ZibbyOS reads ` +
      `<root>/agents, <root>/skills/<id>/SKILL.md and <root>/zibbyos/<kind>, so catalog, companies ` +
      `and automations will appear empty. Fix: clone ZibbyKarel/zibby-recipes and symlink it at ~/Documents/AI/ZibbyOS/recipes ` +
      `(or set ZIBBY_RECIPES_DIR).`,
  );
  return true;
}

/** Boot check: warns when recipes are read from the legacy location because the default link is missing/dangling. */
export function warnRecipesLinkFallback(
  root: string,
  warn: (msg: string) => void,
  defaultDir: string = DEFAULT_RECIPES_DIR,
  legacyDir: string = LEGACY_RECIPES_DIR,
): boolean {
  if (process.env.ZIBBY_RECIPES_DIR || root !== legacyDir) return false;
  let state = "does not exist";
  try {
    fs.lstatSync(defaultDir);
    state = "exists but is not a directory";
    state = `is a broken symlink (→ ${fs.readlinkSync(defaultDir)})`;
  } catch {
    // keep the last state reached
  }
  warn(
    `~/Documents/AI/ZibbyOS/recipes ${state}; reading recipes from the legacy ~/AI/ZibbyOS/recipes ` +
      `instead. Fix with a relative link that works on every Mac: ` +
      `ln -sfn ../../../Workspace/zibby-recipes ~/Documents/AI/ZibbyOS/recipes`,
  );
  return true;
}
