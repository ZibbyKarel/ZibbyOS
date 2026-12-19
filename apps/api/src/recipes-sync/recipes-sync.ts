import os from "node:os";
import path from "node:path";
import {
  lstat,
  mkdir,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
} from "node:fs/promises";
import type { RecipesSyncResult } from "@zibby/contracts";
import { DEFAULT_RECIPES_DIR, resolveDataRoot } from "../shared/data-dir";
import { GIT_NETWORK_TIMEOUT_MS, GIT_TIMEOUT_MS, exec, isGitRepo } from "../shared/git-exec";

interface SyncLog {
  warn(msg: string): void;
  log(msg: string): void;
}

const STDERR_MAX = 400;
// ProcessEnv (augmented with a required NODE_ENV) forces the spread; exec() merges the base env anyway.
const NET_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: "0",
  // Never prompt; trust github.com on first use (a brand-new Mac has no known_hosts entry).
  GIT_SSH_COMMAND:
    process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new",
};
const RECIPES_CLONE_TIMEOUT_MS = 120_000;

export const DEFAULT_RECIPES_REPO = "git@github.com:ZibbyKarel/zibby-recipes.git";

export interface RecipesCloneTarget {
  repo: string;
  link: string;
  home: string;
}

/** Clone target for the real default layout only; undefined for any isolated/overridden root. */
export function recipesCloneTarget(root: string): RecipesCloneTarget | undefined {
  const e = process.env;
  if (e.ZIBBY_RECIPES_DIR || e.ZIBBY_DATA_DIR || e.VITEST || root !== resolveDataRoot())
    return undefined;
  return {
    repo: e.ZIBBY_RECIPES_REPO || DEFAULT_RECIPES_REPO,
    link: DEFAULT_RECIPES_DIR,
    home: os.homedir(),
  };
}

// Shared across roots: production only ever syncs one root.
let inFlight: Promise<RecipesSyncResult> | undefined;

/**
 * Fast-forward the recipes checkout from `origin/main`. Never throws, never merges,
 * rebases or touches local changes: anything unexpected is a `skipped`/`failed` result.
 * Concurrent calls share one run. Recipe stores read from disk per call, so a pull is
 * visible immediately.
 */
export function syncRecipes(
  root: string,
  log?: SyncLog,
  clone: RecipesCloneTarget | undefined = recipesCloneTarget(root),
): Promise<RecipesSyncResult> {
  inFlight ??= (clone ? runClone(clone, log) : run(root, log)).finally(() => {
    inFlight = undefined;
  });
  return inFlight;
}

const git = (root: string, args: string[], network = false) =>
  exec("git", args, {
    cwd: root,
    timeout: network ? GIT_NETWORK_TIMEOUT_MS : GIT_TIMEOUT_MS,
    ...(network ? { env: NET_ENV } : {}),
  }).then((r) => r.stdout.trim());

function errText(error: unknown): string {
  const stderr = (error as { stderr?: unknown }).stderr;
  const raw = typeof stderr === "string" && stderr.trim() ? stderr : String(error);
  return raw.trim().slice(0, STDERR_MAX);
}

async function runClone(t: RecipesCloneTarget, log?: SyncLog): Promise<RecipesSyncResult> {
  const result = await cloneRecipes(t);
  if (result.status === "cloned") log?.log(`Recipes ${result.reason ?? "cloned"}`);
  else log?.warn(`Recipes clone ${result.status}: ${result.reason ?? ""} (${t.repo})`);
  return result;
}

/**
 * Clone the recipes repo on a machine that has no checkout. Never throws. Links
 * `link` to the clone only when it is missing; an existing file/dir/live link is
 * never replaced, and a failed clone never leaves a link or partial dir behind.
 */
export async function cloneRecipes(t: RecipesCloneTarget): Promise<RecipesSyncResult> {
  const fallback = path.join(t.home, "Workspace", "zibby-recipes");
  const linkDir = path.dirname(t.link);
  const hint = (target: string) =>
    `link it: ln -sfn "${path.relative(linkDir, target)}" "${t.link}"`;
  try {
    let target = fallback;
    let makeLink = false;
    try {
      const l = await lstat(t.link);
      if (l.isSymbolicLink()) {
        const live = await stat(t.link).then(
          () => true,
          () => false,
        );
        if (!live) {
          const resolved = path.resolve(linkDir, await readlink(t.link));
          if (resolved.startsWith(t.home + path.sep)) target = resolved;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      makeLink = true;
    }
    const info = await stat(target).catch(() => undefined);
    if (info && !info.isDirectory())
      return {
        status: "failed",
        reason: `${target} exists and is not a directory; ${hint(target)}`,
      };
    const entries = info ? await readdir(target) : undefined;
    if (entries && entries.length > 0)
      return { status: "failed", reason: `${target} is not empty; ${hint(target)}` };
    const parent = path.dirname(target);
    await mkdir(parent, { recursive: true });
    const tmp = path.join(parent, `.${path.basename(target)}.cloning`);
    await rm(tmp, { recursive: true, force: true });
    try {
      await exec("git", ["clone", "--", t.repo, tmp], {
        cwd: parent,
        timeout: RECIPES_CLONE_TIMEOUT_MS,
        env: NET_ENV,
      });
    } catch (error) {
      await rm(tmp, { recursive: true, force: true });
      return { status: "failed", reason: errText(error) };
    }
    if (entries) await rmdir(target);
    await rename(tmp, target);
    let reason = `cloned into ${target}; restart ZibbyOS to load the recipes`;
    if (makeLink) {
      try {
        await mkdir(linkDir, { recursive: true });
        await symlink(path.relative(linkDir, target), t.link);
      } catch (error) {
        reason += `; ${errText(error)}; ${hint(target)}`;
      }
    } else if ((await realpath(t.link).catch(() => "")) !== (await realpath(target))) {
      reason += `; ${hint(target)}`;
    }
    const after = await git(target, ["rev-parse", "--short", "HEAD"]).catch(() => undefined);
    return { status: "cloned", ...(after ? { after } : {}), reason };
  } catch (error) {
    return { status: "failed", reason: errText(error) };
  }
}

async function run(root: string, log?: SyncLog): Promise<RecipesSyncResult> {
  const result = await attempt(root);
  const msg = `Recipes sync ${result.status}: ${result.reason ?? ""} (${root})`;
  if (result.status === "skipped" || result.status === "failed") log?.warn(msg);
  else if (result.status === "updated")
    log?.log(`Recipes sync updated ${result.before}..${result.after} (${root})`);
  return result;
}

async function attempt(root: string): Promise<RecipesSyncResult> {
  const skip = (reason: string): RecipesSyncResult => ({ status: "skipped", reason });
  try {
    if (!(await isGitRepo(root))) return skip("not a git checkout");
    // `rev-parse` walks up: a folder nested in some OTHER repo must never pull that repo.
    const top = await git(root, ["rev-parse", "--show-toplevel"]);
    if ((await realpath(top)) !== (await realpath(root)))
      return skip("not the root of its own git repository");
    const branch = await git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (branch !== "main") return skip(`on branch ${branch}, not main`);
    const dirty = (await git(root, ["status", "--porcelain", "--untracked-files=no"]))
      .split("\n")
      .filter(Boolean).length;
    if (dirty > 0) return skip(`${dirty} uncommitted change(s) in tracked files`);
    const before = await git(root, ["rev-parse", "--short", "HEAD"]);
    try {
      await git(root, ["fetch", "origin", "main"], true);
      await git(root, ["merge", "--ff-only", "FETCH_HEAD"]);
    } catch (error) {
      return { status: "failed", reason: errText(error), before };
    }
    const after = await git(root, ["rev-parse", "--short", "HEAD"]);
    return { status: before === after ? "up-to-date" : "updated", before, after };
  } catch (error) {
    return { status: "failed", reason: errText(error) };
  }
}
