import { existsSync, realpathSync } from "node:fs";
import * as path from "node:path";
import type { Project } from "@zibby/contracts";
import { normalizeRemote } from "../self/self-remote";
import { expandHome, readRecipesConfig, resolveRecipesRoot } from "../shared/data-dir";
import { DEFAULT_RECIPES_REPO } from "../recipes-sync/recipes-sync";

/** The recipes checkout as a project: where it is and what it is cloned from. */
export interface SystemProjectSource {
  root: string;
  remote: string;
}

export const DERIVED_PROJECT_ID = "zibby-recipes";

/** Undefined when the recipes root is no git checkout (isolated roots, a fresh machine). */
export function recipesProjectSource(): SystemProjectSource | undefined {
  const root = resolveRecipesRoot();
  if (!existsSync(path.join(root, ".git"))) return undefined;
  return { root, remote: readRecipesConfig().recipesRemote ?? DEFAULT_RECIPES_REPO };
}

const real = (p: string): string => {
  try {
    return realpathSync(expandHome(p));
  } catch {
    return path.resolve(expandHome(p));
  }
};

export const isSamePath = (a: string, b: string): boolean => real(a) === real(b);

/**
 * `registry` with the recipes checkout marked: the operator's project for the same
 * directory (or, without a `path`, the same remote) when there is one, otherwise a
 * derived entry that is never written to the registry. The derived entry has no
 * `gitRemote`, so no PR/CI polling picks it up.
 */
export function withSystemProject(
  registry: Project[],
  source: SystemProjectSource | undefined,
): Project[] {
  if (!source) return registry;
  const remote = normalizeRemote(source.remote);
  const own =
    registry.find((p) => p.path !== undefined && isSamePath(p.path, source.root)) ??
    registry.find(
      (p) =>
        p.path === undefined && remote !== undefined && normalizeRemote(p.gitRemote) === remote,
    );
  if (own) {
    return registry.map((p) =>
      p === own ? { ...p, system: { kind: "recipes", derived: false } } : p,
    );
  }
  let id = DERIVED_PROJECT_ID;
  while (registry.some((p) => p.id === id)) id = `${id}-system`;
  const derived: Project = {
    id,
    name: id,
    path: source.root,
    system: { kind: "recipes", derived: true },
  };
  return [...registry, derived].sort((a, b) => a.id.localeCompare(b.id));
}
