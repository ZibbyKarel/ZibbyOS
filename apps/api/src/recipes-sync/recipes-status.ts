import { realpath } from "node:fs/promises";
import path from "node:path";
import type { RecipesRepoState, RecipesStatus } from "@zibby/contracts";
import { expandHome, readRecipesConfig } from "../shared/data-dir";
import { isGitRepo } from "../shared/git-exec";
import {
  type RecipesSyncRecord,
  gitInProgress,
  readSyncRecord,
  recipesChanges,
  recipesGit,
} from "./recipes-sync";

const FILES_MAX = 100;

/** Local view of the checkout at `root`, merged with the last run's outcome. No network. */
export async function recipesStatus(
  root: string,
  stateFile: string,
  configFile?: string,
): Promise<RecipesStatus> {
  const record: RecipesSyncRecord | undefined = await readSyncRecord(stateFile);
  const last = record?.root === root ? record.result : undefined;
  const configured = readRecipesConfig(configFile).recipesPath;
  const base: RecipesStatus = {
    state: "not-configured",
    path: root,
    restartRequired: !!configured && path.resolve(expandHome(configured)) !== root,
    remote: null,
    branch: null,
    head: null,
    uncommitted: 0,
    files: [],
    unpushed: 0,
    behind: 0,
    problems: [],
    lastSyncAt: record?.root === root ? record.at : null,
    error: null,
  };
  const git = (args: string[]) => recipesGit(root, args);
  const opt = (args: string[]) => git(args).catch(() => null);
  try {
    if (!(await isGitRepo(root))) return { ...base, error: "not a git checkout" };
    const top = await git(["rev-parse", "--show-toplevel"]);
    if ((await realpath(top)) !== (await realpath(root)))
      return { ...base, error: "not the root of its own git repository" };
    const remote = await opt(["config", "--get", "remote.origin.url"]);
    const branch = await opt(["rev-parse", "--abbrev-ref", "HEAD"]);
    const files = (await recipesChanges(root)).map((c) => c.path);
    const count = async (range: string) => Number((await opt(["rev-list", "--count", range])) ?? 0);
    const status: RecipesStatus = {
      ...base,
      remote: remote?.replace(/(\w+:\/\/)[^/@\s]+:[^/@\s]*@/, "$1") ?? null,
      branch,
      head: await opt(["rev-parse", "--short", "HEAD"]),
      uncommitted: files.length,
      files: files.slice(0, FILES_MAX),
      unpushed: await count("origin/main..HEAD"),
      behind: await count("HEAD..origin/main"),
    };
    const pendingWork = status.uncommitted > 0 || status.unpushed > 0;
    let state: RecipesRepoState = "clean";
    if (await gitInProgress(root)) state = "conflict";
    else if (!remote) state = "not-configured";
    else if (branch !== "main") state = "error";
    else if (last?.status === "conflict" && status.unpushed > 0 && status.behind > 0)
      state = "conflict";
    else if (last?.status === "blocked" && pendingWork) state = "blocked";
    else if (last?.status === "failed") state = "error";
    else if (status.uncommitted) state = last?.status === "pending" ? "pending" : "dirty";
    else if (status.unpushed) state = "unpushed";
    else if (status.behind) state = "behind";
    return {
      ...status,
      state,
      problems: state === "blocked" ? (last?.problems ?? []) : [],
      error:
        state === "error" && branch !== "main"
          ? `on branch ${branch}, not main`
          : state === "error" || state === "conflict"
            ? (last?.reason ?? null)
            : null,
    };
  } catch (error) {
    return { ...base, state: "error", error: String(error).slice(0, 400) };
  }
}
