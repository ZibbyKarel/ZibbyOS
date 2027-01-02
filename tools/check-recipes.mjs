#!/usr/bin/env node
/**
 * CLI over apps/api/src/recipes-sync/check-recipes.ts:
 *
 *   node tools/check-recipes.mjs [recipesDir]      (pnpm check:recipes [recipesDir])
 *
 * recipesDir defaults to $ZIBBY_RECIPES_DIR, then ~/Documents/AI/ZibbyOS/recipes (legacy
 * fallback ~/AI/ZibbyOS/recipes). Runs under plain node: the TypeScript is loaded through
 * the ts-node already installed for apps/api (transpile-only). Exit 1 on problems.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apiRequire = createRequire(path.join(repo, "apps/api/package.json"));
process.env.TS_NODE_PROJECT = path.join(repo, "apps/api/tsconfig.json");
apiRequire("ts-node").register({ transpileOnly: true });
const { checkRecipes } = apiRequire("./src/recipes-sync/check-recipes.ts");

const defaultRecipes = path.join(homedir(), "Documents", "AI", "ZibbyOS", "recipes");
const legacyRecipes = path.join(homedir(), "AI", "ZibbyOS", "recipes");
const root = path.resolve(
  process.argv[2] ??
    process.env.ZIBBY_RECIPES_DIR ??
    (existsSync(defaultRecipes) ? defaultRecipes : legacyRecipes),
);

if (!existsSync(root)) {
  console.error(`recipes dir not found: ${root}`);
  process.exit(1);
}

const { problems, warnings, summary } = checkRecipes(root);
console.log(`recipes: ${root}\n${summary}`);
if (warnings.length)
  console.warn(`\n${warnings.length} warning(s):\n` + warnings.map((w) => `  - ${w}`).join("\n"));
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n` + problems.map((p) => `  - ${p}`).join("\n"));
  process.exit(1);
}
console.log("OK: no problems");
