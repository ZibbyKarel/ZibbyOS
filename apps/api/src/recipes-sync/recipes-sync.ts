import { realpath } from "node:fs/promises";
import type { RecipesSyncResult } from "@zibby/contracts";
import { GIT_NETWORK_TIMEOUT_MS, GIT_TIMEOUT_MS, exec, isGitRepo } from "../shared/git-exec";

interface SyncLog {
  warn(msg: string): void;
  log(msg: string): void;
}

const STDERR_MAX = 400;
// ProcessEnv (augmented with a required NODE_ENV) forces the spread; exec() merges the base env anyway.
const NET_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0" };

// Shared across roots: production only ever syncs one root.
let inFlight: Promise<RecipesSyncResult> | undefined;

/**
 * Fast-forward the recipes checkout from `origin/main`. Never throws, never merges,
 * rebases or touches local changes: anything unexpected is a `skipped`/`failed` result.
 * Concurrent calls share one run. Recipe stores read from disk per call, so a pull is
 * visible immediately.
 */
export function syncRecipes(root: string, log?: SyncLog): Promise<RecipesSyncResult> {
  inFlight ??= run(root, log).finally(() => {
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
