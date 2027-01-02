import { type Dirent, constants, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  access,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { type RecipesSyncResult, isValidRecipesRemote } from "@zibby/contracts";
import { SECRET_RULES } from "../security/secret-rules";
import {
  DEFAULT_RECIPES_DIR,
  configuredRecipesPath,
  dataDir,
  readRecipesConfig,
  resolveDataRoot,
} from "../shared/data-dir";
import { ensureDir, safeJson, writeFileAtomic } from "../shared/file-storage";
import { GIT_NETWORK_TIMEOUT_MS, GIT_TIMEOUT_MS, exec, isGitRepo } from "../shared/git-exec";
import { isPrimaryInstance } from "../shared/instance-role";
import { checkRecipes } from "./check-recipes";

interface SyncLog {
  warn(msg: string): void;
  log(msg: string): void;
}

/** Explicit options = the caller (tests) takes responsibility; none = the guarded app run. */
export interface SyncOptions {
  /** Configured `origin` URL, applied before the fetch. */
  remote?: string | undefined;
  clone?: RecipesCloneTarget | undefined;
  /** A changed file younger than this is still being edited. */
  pendingMs?: number;
  check?: (root: string) => { problems: string[] };
  /** Where the outcome is persisted for the status endpoint. */
  stateFile?: string;
}

/** What the status endpoint remembers about the last run. */
export interface RecipesSyncRecord {
  root: string;
  at: string;
  result: RecipesSyncResult;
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
const PENDING_MS = 60_000;
const PUSH_ATTEMPTS = 3;
const DIFF_MAX_BUFFER = 32 * 1024 * 1024;
const BUMP_SUBJECT = "zibby: bump recipes version";
const VERSION_FILES = [".claude-plugin/plugin.json", ".claude-plugin/marketplace.json"] as const;
/**
 * Never committed, whatever `.gitignore` says. `.in_use` / `.orphaned_at` are Claude Code's
 * plugin-cache markers, written into the checkout through the dev link.
 */
const EXCLUDED = new Set(["worktrees", ".DS_Store", "__pycache__", ".in_use", ".orphaned_at"]);
const PUSH_SECRET_RULES = [
  ...SECRET_RULES,
  { name: "anthropic-key", pattern: /sk-ant-[0-9A-Za-z_-]{20,}/ },
  { name: "github-fine-grained-pat", pattern: /github_pat_[0-9A-Za-z_]{40,}/ },
  { name: "private-key", pattern: /-----BEGIN (ENCRYPTED )?PRIVATE KEY-----/ },
];

export const DEFAULT_RECIPES_REPO = "git@github.com:ZibbyKarel/zibby-recipes.git";

export const recipesSyncStateFile = (): string => dataDir("recipes-sync.json");

/* ---------------------------------------------------------------- clone --- */

export interface RecipesCloneTarget {
  repo: string;
  link: string;
  home: string;
  /** The operator-configured checkout: clone right there, never touch the link. */
  dir?: string;
}

/** Any file (not just empty folders) under `dir`; a missing dir has none. */
function hasAnyFile(dir: string): boolean {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    return true; // unreadable or not a directory: never clone over it
  }
  return entries.some((e) => !e.isDirectory() || hasAnyFile(path.join(dir, e.name)));
}

/**
 * Clone target when there is no checkout: the configured path (when it holds no file), else
 * the real default layout. Undefined for any isolated/overridden root.
 */
export function recipesCloneTarget(root: string): RecipesCloneTarget | undefined {
  const e = process.env;
  if (e.ZIBBY_DATA_DIR || e.VITEST) return undefined;
  const remote = readRecipesConfig().recipesRemote;
  // A hand-edited config must never reach `git clone` (`ext::` runs commands).
  if (remote && !isValidRecipesRemote(remote)) return undefined;
  const repo = remote || e.ZIBBY_RECIPES_REPO || DEFAULT_RECIPES_REPO;
  const base = { repo, link: DEFAULT_RECIPES_DIR, home: os.homedir() };
  const configured = configuredRecipesPath();
  if (configured)
    return root === configured && !hasAnyFile(root) ? { ...base, dir: configured } : undefined;
  if (e.ZIBBY_RECIPES_DIR || root !== resolveDataRoot()) return undefined;
  return base;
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
    let target = t.dir ?? fallback;
    let makeLink = false;
    // Stores may have created empty folders under a configured path after a failed clone.
    if (t.dir && !hasAnyFile(t.dir)) await rm(t.dir, { recursive: true, force: true });
    if (!t.dir)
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
    } else if (!t.dir && (await realpath(t.link).catch(() => "")) !== (await realpath(target))) {
      reason += `; ${hint(target)}`;
    }
    const after = await git(target, ["rev-parse", "--short", "HEAD"]).catch(() => undefined);
    return { status: "cloned", ...(after ? { after } : {}), reason };
  } catch (error) {
    return { status: "failed", reason: errText(error) };
  }
}

/* ----------------------------------------------------------------- sync --- */

// Shared across roots: production only ever syncs one root.
let inFlight: Promise<RecipesSyncResult> | undefined;

const syncListeners = new Set<() => void>();

/** Called after every finished sync run; returns the unsubscribe. */
export function onRecipesSync(listener: () => void): () => void {
  syncListeners.add(listener);
  return () => syncListeners.delete(listener);
}

/**
 * Two-way sync of the recipes checkout with `origin/main`: commit checked local changes,
 * rebase, bump the plugin version, push. Never throws, forces, hard-resets or stashes, and
 * never loses an uncommitted change. Concurrent calls share one run.
 */
export function syncRecipes(
  root: string,
  log?: SyncLog,
  options?: SyncOptions,
): Promise<RecipesSyncResult> {
  inFlight ??= run(root, log, options).finally(() => {
    inFlight = undefined;
    for (const listener of syncListeners) listener();
  });
  return inFlight;
}

/** Options of the app's own runs; a skip reason when this process must not touch the repo. */
async function appOptions(root: string): Promise<SyncOptions | string> {
  if (process.env.ZIBBY_DATA_DIR || process.env.VITEST) return "isolated data root";
  if (!isPrimaryInstance()) return "secondary instance, the primary syncs";
  return {
    remote: readRecipesConfig().recipesRemote,
    stateFile: recipesSyncStateFile(),
    clone: recipesCloneTarget(root),
  };
}

async function run(root: string, log?: SyncLog, options?: SyncOptions): Promise<RecipesSyncResult> {
  let result: RecipesSyncResult;
  let opts: SyncOptions = {};
  try {
    const resolved = options ?? (await appOptions(root));
    if (typeof resolved === "string") {
      result = { status: "skipped", reason: resolved };
    } else {
      opts = resolved;
      result = opts.clone ? await runClone(opts.clone, log) : await attempt(root, opts);
    }
  } catch (error) {
    result = { status: "failed", reason: errText(error) };
  }
  const msg = `Recipes sync ${result.status}: ${result.reason ?? ""} (${root})`;
  if (["skipped", "failed", "blocked", "conflict"].includes(result.status)) {
    log?.warn([msg, ...(result.problems ?? [])].join("\n  "));
  } else if (result.status === "updated" || result.status === "pushed") {
    log?.log(`Recipes sync ${result.status} ${result.before}..${result.after} (${root})`);
  }
  if (opts.stateFile) {
    const record: RecipesSyncRecord = { root, at: new Date().toISOString(), result };
    try {
      await ensureDir(path.dirname(opts.stateFile));
      await writeFileAtomic(opts.stateFile, `${JSON.stringify(record, null, 2)}\n`);
    } catch (error) {
      log?.warn(`Recipes sync state not saved: ${errText(error)}`);
    }
  }
  return result;
}

export async function readSyncRecord(file: string): Promise<RecipesSyncRecord | undefined> {
  const raw = await readFile(file, "utf8").catch(() => undefined);
  const record = raw === undefined ? undefined : (safeJson(raw) as RecipesSyncRecord | undefined);
  return record?.root && record.result ? record : undefined;
}

/** Repo hooks are disabled: this runs unattended in a checkout agents can write to. */
const HARDENED = [
  "core.hooksPath=/dev/null",
  "commit.gpgsign=false",
  // Never stash the operator's work behind their back.
  "rebase.autoStash=false",
  "merge.autoStash=false",
].flatMap((setting) => ["-c", setting]);

export const recipesGit = (root: string, args: string[], network = false) =>
  exec("git", [...HARDENED, "--literal-pathspecs", ...args], {
    cwd: root,
    timeout: network ? GIT_NETWORK_TIMEOUT_MS : GIT_TIMEOUT_MS,
    maxBuffer: DIFF_MAX_BUFFER,
    ...(network ? { env: NET_ENV } : {}),
  }).then((r) => r.stdout.replace(/\n$/, ""));
const git = recipesGit;

const count = async (root: string, range: string) =>
  Number(await git(root, ["rev-list", "--count", range]).catch(() => "0"));

const exists = (file: string) =>
  access(file, constants.F_OK).then(
    () => true,
    () => false,
  );

/** A rebase, merge or cherry-pick somebody left unfinished, or unmerged files. */
export async function gitInProgress(root: string): Promise<boolean> {
  for (const name of ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD"]) {
    const p = await git(root, ["rev-parse", "--git-path", name]);
    if (await exists(path.resolve(root, p))) return true;
  }
  return (await git(root, ["ls-files", "--unmerged"])) !== "";
}

export interface RecipesChange {
  path: string;
  /** Has something in the working tree that is not in the index yet. */
  unstaged: boolean;
}

/** Uncommitted paths including untracked ones, minus {@link EXCLUDED}. */
export async function recipesChanges(root: string): Promise<RecipesChange[]> {
  const out = await git(root, ["status", "--porcelain", "-z", "--untracked-files=all"]);
  const parts = out.split("\0");
  const changes: RecipesChange[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] ?? "";
    if (entry.length < 4) continue;
    const [x, y] = [entry[0], entry[1]];
    changes.push({ path: entry.slice(3), unstaged: y !== " " });
    // A rename/copy is followed by its source path, which has to be committed too.
    if (x === "R" || x === "C") changes.push({ path: parts[++i] ?? "", unstaged: false });
  }
  return changes.filter((c) => c.path && !c.path.split("/").some((s) => EXCLUDED.has(s)));
}

/** Newest change time of `rel`; a deleted file shows in its nearest existing folder. */
async function changedAt(root: string, rel: string): Promise<number> {
  for (let p = path.join(root, rel); p.length >= root.length; p = path.dirname(p)) {
    const info = await lstat(p).catch(() => undefined);
    if (info) return info.mtimeMs;
  }
  return 0;
}

/** `file (rule)` for every added line of a unified diff that looks like a secret. */
function secretHits(diff: string): string[] {
  const hits = new Set<string>();
  let file = "?";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) file = line.slice(4).replace(/^b\//, "");
    else if (line.startsWith("+"))
      for (const rule of PUSH_SECRET_RULES)
        if (rule.pattern.test(line)) hits.add(`${file}: possible secret (${rule.name})`);
  }
  return [...hits];
}

const DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--no-textconv", "--text", "--unified=0"];

const blocked = (problems: string[], reason: string): RecipesSyncResult => ({
  status: "blocked",
  reason,
  problems,
});

function checkProblems(root: string, o: SyncOptions): string[] {
  try {
    return (o.check ?? ((r: string) => checkRecipes(r, dataDirExternalSkills())))(root).problems;
  } catch (error) {
    return [`recipes check failed to run: ${errText(error)}`];
  }
}

function dataDirExternalSkills(): string | undefined {
  try {
    return dataDir("external-skills.json");
  } catch {
    return undefined;
  }
}

/** Identity flags only for what git has none of. */
async function identity(root: string): Promise<string[]> {
  const flags: string[] = [];
  for (const [key, value] of [
    ["user.name", "ZibbyOS"],
    ["user.email", "zibbyos@localhost"],
  ] as const) {
    const set = await git(root, ["config", "--get", key]).catch(() => "");
    if (!set) flags.push("-c", `${key}=${value}`);
  }
  return flags;
}

/** Commit exactly `changes`. Returns secret findings instead of committing them. */
async function commitChanges(root: string, changes: RecipesChange[]): Promise<string[]> {
  const paths = changes.map((c) => c.path);
  const toAdd = changes.filter((c) => c.unstaged).map((c) => c.path);
  if (toAdd.length) await git(root, ["add", "-A", "--", ...toAdd]);
  const hits = secretHits(await git(root, ["diff", "--cached", ...DIFF_FLAGS, "--", ...paths]));
  if (hits.length) {
    await git(root, ["reset", "-q", "--", ...paths]).catch(() => "");
    return hits;
  }
  // Nothing staged (e.g. only a mode git ignores): nothing to commit.
  if ((await git(root, ["diff", "--cached", "--name-only", "--", ...paths])) === "") return [];
  const subject = `zibby: sync recipes (${paths.length} file${paths.length === 1 ? "" : "s"})`;
  await git(root, [
    ...(await identity(root)),
    "commit",
    "-q",
    "-m",
    subject,
    "-m",
    paths.slice(0, 50).join("\n"),
    "--",
    ...paths,
  ]);
  return [];
}

/** Anything the Claude Code plugin or ZibbyOS reads; docs-only changes need no new version. */
const isShipped = (file: string) =>
  !/^(docs|tests|\.github)\//.test(file) && !/^([^/]+\.md|LICENSE|\.gitignore)$/.test(file);

const versionOf = (text: string) => /"version"\s*:\s*"(\d+)\.(\d+)\.(\d+)"/.exec(text);

/**
 * Patch-bump both plugin manifests in one own commit when shipped files are about to be
 * pushed and nobody bumped the version already. Returns whether a commit was made.
 */
async function bumpVersion(root: string): Promise<boolean> {
  const files = (await git(root, ["diff", "--name-only", "-z", "origin/main", "HEAD"]))
    .split("\0")
    .filter(Boolean);
  if (!files.some(isShipped)) return false;
  const texts: { file: string; text: string; match: RegExpExecArray }[] = [];
  for (const file of VERSION_FILES) {
    const text = await readFile(path.join(root, file), "utf8").catch(() => undefined);
    const match = text === undefined ? null : versionOf(text);
    if (text !== undefined && match) texts.push({ file, text, match });
  }
  if (!texts.length) return false;
  const remote = await git(root, ["show", `origin/main:${VERSION_FILES[0]}`]).catch(() => "");
  const head = await git(root, ["show", `HEAD:${VERSION_FILES[0]}`]).catch(() => "");
  if (versionOf(remote)?.[0] !== versionOf(head)?.[0]) return false;
  const dirty = await git(root, ["status", "--porcelain", "--", ...VERSION_FILES]);
  if (dirty) throw new Error("the plugin manifests have uncommitted changes");
  const [major, minor, patch] = texts
    .map((t) => [Number(t.match[1]), Number(t.match[2]), Number(t.match[3])] as const)
    .sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])[0] ?? [0, 0, 0];
  const next = `${major}.${minor}.${patch + 1}`;
  for (const t of texts)
    await writeFile(
      path.join(root, t.file),
      t.text.replace(t.match[0], t.match[0].replace(/\d+\.\d+\.\d+/, next)),
    );
  const paths = texts.map((t) => t.file);
  await git(root, [
    ...(await identity(root)),
    "commit",
    "-q",
    "-m",
    `${BUMP_SUBJECT} to ${next}`,
    "--",
    ...paths,
  ]);
  return true;
}

/** Drop an unpushed bump commit; `--keep` never discards uncommitted work. */
async function dropBump(root: string): Promise<void> {
  const subject = await git(root, ["log", "-1", "--format=%s"]);
  if (subject.startsWith(BUMP_SUBJECT) && (await count(root, "origin/main..HEAD")) > 0)
    await git(root, ["reset", "-q", "--keep", "HEAD~1"]);
}

/** Replay local commits on `origin/main`, or fast-forward when there are none. */
async function integrate(root: string): Promise<RecipesSyncResult | undefined> {
  if ((await count(root, "HEAD..origin/main")) === 0) return undefined;
  if ((await count(root, "origin/main..HEAD")) === 0) {
    try {
      await git(root, ["merge", "--ff-only", "origin/main"]);
      return undefined;
    } catch (error) {
      return { status: "failed", reason: errText(error) };
    }
  }
  try {
    await git(root, [...(await identity(root)), "rebase", "origin/main"]);
    return undefined;
  } catch (error) {
    if (!(await gitInProgress(root))) return { status: "failed", reason: errText(error) };
    await git(root, ["rebase", "--abort"]);
    return {
      status: "conflict",
      reason: `local commits conflict with origin/main; resolve with git pull --rebase. ${errText(error)}`,
    };
  }
}

async function applyRemote(root: string, remote: string | undefined): Promise<string | undefined> {
  const current = await git(root, ["remote", "get-url", "origin"]).catch(() => undefined);
  if (!remote) return current === undefined ? "no origin remote" : undefined;
  if (!isValidRecipesRemote(remote)) return "the configured remote is not an allowed git URL";
  // `config --get` is the stored URL; `get-url` would apply the operator's insteadOf rewrites.
  const stored = await git(root, ["config", "--get", "remote.origin.url"]).catch(() => undefined);
  if (current === undefined) await git(root, ["remote", "add", "origin", remote]);
  else if (stored !== remote) await git(root, ["remote", "set-url", "origin", remote]);
  return undefined;
}

async function attempt(root: string, o: SyncOptions): Promise<RecipesSyncResult> {
  const skip = (reason: string): RecipesSyncResult => ({ status: "skipped", reason });
  if (!(await isGitRepo(root))) return skip("not a git checkout");
  // `rev-parse` walks up: a folder nested in some OTHER repo must never be synced.
  const top = await git(root, ["rev-parse", "--show-toplevel"]);
  if ((await realpath(top)) !== (await realpath(root)))
    return skip("not the root of its own git repository");
  if (await gitInProgress(root))
    return { status: "conflict", reason: "a rebase or merge is unfinished; resolve it by hand" };
  const branch = await git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== "main") return skip(`on branch ${branch}, not main`);
  const noRemote = await applyRemote(root, o.remote);
  if (noRemote) return skip(noRemote);

  const head = () => git(root, ["rev-parse", "--short", "HEAD"]);
  const before = await head();
  let fetchError: string | undefined;
  const fetch = () => git(root, ["fetch", "origin", "main"], true);
  await fetch().catch((error) => {
    fetchError = errText(error);
  });
  // A crash between the bump and the push leaves the bump behind: it would only conflict.
  await dropBump(root).catch(() => undefined);

  const changes = await recipesChanges(root);
  const minAge = o.pendingMs ?? PENDING_MS;
  let held: RecipesSyncResult | undefined;
  if (changes.length) {
    const times = await Promise.all(changes.map((c) => changedAt(root, c.path)));
    if (minAge > 0 && times.some((t) => Date.now() - t < minAge)) {
      held = { status: "pending", reason: "files are still being edited" };
    } else {
      const problems = checkProblems(root, o);
      if (problems.length) held = blocked(problems, "check:recipes found problems");
      else {
        const hits = await commitChanges(root, changes);
        if (hits.length) held = blocked(hits, "the changes look like they contain a secret");
      }
    }
  }
  if (fetchError) return held ?? { status: "failed", reason: fetchError, before };

  if (held) {
    // A fast-forward git accepts cannot touch the uncommitted files.
    if ((await count(root, "origin/main..HEAD")) === 0)
      await git(root, ["merge", "--ff-only", "origin/main"]).catch(() => undefined);
    const behind = await count(root, "HEAD..origin/main");
    return {
      ...held,
      reason: behind ? `${held.reason}; ${behind} commit(s) behind origin` : held.reason,
      before,
      after: await head(),
    };
  }

  for (let i = 0; i < PUSH_ATTEMPTS; i++) {
    const stop = await integrate(root);
    if (stop) return { ...stop, before };
    if ((await count(root, "origin/main..HEAD")) === 0) {
      const after = await head();
      return { status: before === after ? "up-to-date" : "updated", before, after };
    }
    const problems = checkProblems(root, o);
    if (problems.length) return { ...blocked(problems, "check:recipes found problems"), before };
    // Every unpushed commit, not just the net diff: history is what gets published.
    const hits = secretHits(
      await git(root, ["log", "-p", "--format=", ...DIFF_FLAGS, "origin/main..HEAD"]),
    );
    if (hits.length)
      return { ...blocked(hits, "an unpushed commit looks like it contains a secret"), before };
    const bumped = await bumpVersion(root);
    try {
      await git(root, ["push", "origin", "HEAD:main"], true);
      return { status: "pushed", before, after: await head() };
    } catch (error) {
      if (bumped) await dropBump(root);
      const reason = errText(error);
      if (!/non-fast-forward|fetch first|rejected|cannot lock ref/i.test(reason))
        return { status: "failed", reason, before };
      await fetch();
    }
  }
  return { status: "failed", reason: "push kept being rejected; will retry later", before };
}

function errText(error: unknown): string {
  const stderr = (error as { stderr?: unknown }).stderr;
  const raw = typeof stderr === "string" && stderr.trim() ? stderr : String(error);
  // A remote URL with credentials (set by hand in .git/config) must not reach logs or the UI.
  return raw
    .replace(/(\w+:\/\/)[^/@\s]+@/g, "$1")
    .trim()
    .slice(0, STDERR_MAX);
}
