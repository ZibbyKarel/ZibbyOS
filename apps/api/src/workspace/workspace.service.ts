import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Injectable, Optional } from "@nestjs/common";
import type { DiffFile, ReceiptOrigin, TaskRunChanges, Workspace } from "@zibby/contracts";
import {
  GIT_NETWORK_TIMEOUT_MS,
  GIT_TIMEOUT_MS,
  exec,
  isGitRepo as isGitRepoAt,
} from "../shared/git-exec";
import { BrokerRefusedError, BrokerService } from "../broker/broker.service";
import { parsePrUrl } from "../git-host/git-host-url";
import { capUnifiedDiff } from "../shared/cap-unified-diff";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";

/** Hard cap on a sanitized branch slug, leaving room under git's ref-name limits. */
const SLUG_MAX = 60;
/** Longer cap for a Jira title slug — the issue title is the readable part of the name. */
const JIRA_SLUG_MAX = 90;

/** Raised when worktree creation fails on a *git* project — the run must not silently
 * touch the operator's main checkout, so the caller surfaces this rather than falling
 * back to direct-checkout (which is reserved for non-git projects). */
export class WorkspaceSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceSetupError";
  }
}

/**
 * Sanitize a free-form slug source (workflow id / agent id / task title) into the
 * trailing segment of a `zibby/<runId>-<slug>` branch name: lowercase, only
 * `[a-z0-9-]`, collapsed dash runs, trimmed, capped. Empty input → `run` so the
 * branch is always well-formed. A pure exported helper (unit-tested directly).
 */
export function sanitizeBranchSlug(input: string, max = SLUG_MAX): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
  return slug || "run";
}

/**
 * Jira-style branch name from a task text: `<KEY>-<slug of the title after the key>`
 * (e.g. `CZ3TDR1-856-portal-account-settings-page`). The title ends at the first
 * newline or URL. `null` when the text carries no issue key — the caller then keeps
 * the `zibby/<runId>-<slug>` name. Pure, unit-tested directly.
 */
export function jiraBranchName(text: string | undefined): string | null {
  const match = text?.match(/\b([A-Z][A-Z0-9]+-\d+)\b([^\n]*)/);
  if (!match?.[1]) return null;
  const title = (match[2] ?? "").split(/\s*\(?https?:\/\//)[0] ?? "";
  const slug = sanitizeBranchSlug(title, JIRA_SLUG_MAX);
  return slug === "run" && !/[a-z0-9]/i.test(title) ? match[1] : `${match[1]}-${slug}`;
}

/**
 * Owns the per-run git worktree (Phase 3.1). A project-targeted run works on its
 * own branch in a worktree under the run dir — never the operator's main checkout —
 * so koder's commits are visible to review/verify and the PR is cut from an
 * isolated branch. Pure `git` over the shared bounded-`execFile` wrapper
 * (`../shared/git-exec`) with explicit `cwd`, no new deps; the branch is never
 * deleted (it may carry the PR — Law: no irreversible deletes), only the
 * worktree is pruned on run delete.
 */
@Injectable()
export class WorkspaceService {
  private readonly log?: ScopedLogger;

  constructor(
    private readonly broker: BrokerService,
    @Optional() logger?: LoggerService,
  ) {
    this.log = logger?.child(WorkspaceService.name);
  }

  /** Is `dir` inside a git work tree? A cheap `rev-parse` probe (no network).
   * Delegates to the shared {@link isGitRepoAt} (Task 8 dedup); the import is
   * aliased so this method doesn't shadow its own free-function delegate
   * (same pattern as `SelfService.isGitRepo`). */
  async isGitRepo(dir: string): Promise<boolean> {
    return isGitRepoAt(dir);
  }

  /** Does local branch `branch` exist in the repo `dir` belongs to (any of its worktrees)? */
  async branchExists(projectPath: string, branch: string): Promise<boolean> {
    return exec("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
      cwd: projectPath,
      timeout: GIT_TIMEOUT_MS,
    }).then(
      () => true,
      () => false,
    );
  }

  /**
   * Cut a fresh worktree + branch from the project's origin. `dir` must not exist
   * (git creates it). Phase 76: BEFORE cutting, fetches `origin` (the only network
   * git call this method makes) and cuts from `origin/<default-branch>` rather than
   * local HEAD, so a run always starts from what's actually on the remote — not a
   * stale or locally-diverged checkout. Offline (fetch fails) degrades gracefully
   * to local HEAD (logged, never thrown) so an offline machine still runs. Returns
   * the record persisted on the run aggregate. Throws {@link WorkspaceSetupError}
   * on any OTHER git failure (the caller fails the run). Never `checkout`s or
   * `reset`s the operator's main working tree — `git worktree add` is isolated by
   * construction, and every call here is a read (`rev-parse`, `symbolic-ref`,
   * `fetch`) except the `worktree add` itself.
   */
  async createWorktree(opts: {
    projectPath: string;
    runId: string;
    slug: string;
    dir: string;
    /** Task text; a Jira key in it names the branch `<KEY>-<title-slug>` (no `zibby/` prefix). */
    taskText?: string;
    /**
     * A handed-over task (todo-8): cut the new branch from this existing LOCAL branch
     * so the original work is continued. Missing → logged, cut from origin as usual.
     */
    baseBranch?: string;
    /**
     * The project's `baseBranch`: cut from the freshly fetched `origin/<it>` instead of the
     * remote default. Missing on the remote → warned, falls back to the default.
     */
    projectBaseBranch?: string;
  }): Promise<Workspace> {
    const jira = jiraBranchName(opts.taskText);
    let branch = jira ?? `zibby/${opts.runId}-${sanitizeBranchSlug(opts.slug)}`;
    try {
      // A re-run of the same issue finds its branch taken — suffix the run id, never reuse it.
      if (jira && (await this.branchExists(opts.projectPath, branch))) {
        branch = `${jira}-${opts.runId}`;
      }
      const base =
        (opts.baseBranch && (await this.resolveBranchBase(opts.projectPath, opts.baseBranch))) ||
        (await this.resolveWorktreeBase(opts.projectPath, opts.projectBaseBranch));
      await exec("git", ["worktree", "add", "-b", branch, opts.dir, base.ref], {
        cwd: opts.projectPath,
        // The checkout of a large monorepo (cms4: ~65k files) takes well over the
        // 10s local-git bound — the network bound is the finite upper limit here.
        timeout: GIT_NETWORK_TIMEOUT_MS,
      });
      this.log?.info("worktree created", {
        projectPath: opts.projectPath,
        branch,
        dir: opts.dir,
        base: base.ref,
      });
      return { branch, path: opts.dir, baseRef: base.sha };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new WorkspaceSetupError(
        `Failed to create worktree for branch "${branch}" in "${opts.projectPath}": ${message}`,
      );
    }
  }

  /** `refs/heads/<branch>` and its sha, or null (logged) when it doesn't resolve. */
  private async resolveBranchBase(
    projectPath: string,
    branch: string,
  ): Promise<{ ref: string; sha: string } | null> {
    const ref = `refs/heads/${branch}`;
    return exec("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      cwd: projectPath,
      timeout: GIT_TIMEOUT_MS,
    }).then(
      (r) => ({ ref, sha: r.stdout.trim() }),
      () => {
        this.log?.warn("base branch does not resolve; cutting from origin instead", {
          projectPath,
          branch,
        });
        return null;
      },
    );
  }

  /**
   * The ref (and its resolved sha) to cut a worktree from: `origin/<default>` when
   * `git fetch origin` succeeds, else local `HEAD` (offline fallback — logged as a
   * warning, never thrown, so a project with no remote configured, or a genuinely
   * offline machine, still gets a working run). This is the ONLY network git call
   * `createWorktree` makes; every other call here is local and read-only.
   */
  private async resolveWorktreeBase(
    projectPath: string,
    projectBaseBranch?: string,
  ): Promise<{ ref: string; sha: string }> {
    const fetched = await exec("git", ["fetch", "origin"], {
      cwd: projectPath,
      timeout: GIT_NETWORK_TIMEOUT_MS,
    }).then(
      () => true,
      (error: unknown) => {
        this.log?.warn("git fetch origin failed; falling back to local HEAD (offline?)", {
          projectPath,
          err: error instanceof Error ? error.message : String(error),
        });
        return false;
      },
    );
    if (!fetched) {
      const head = await exec("git", ["rev-parse", "HEAD"], {
        cwd: projectPath,
        timeout: GIT_TIMEOUT_MS,
      });
      return { ref: "HEAD", sha: head.stdout.trim() };
    }
    let ref = `origin/${await this.originDefaultBranch(projectPath)}`;
    if (projectBaseBranch) {
      const wanted = `origin/${projectBaseBranch}`;
      const exists = await exec("git", ["rev-parse", "--verify", "--quiet", `${wanted}^{commit}`], {
        cwd: projectPath,
        timeout: GIT_TIMEOUT_MS,
      }).then(
        () => true,
        () => false,
      );
      if (exists) ref = wanted;
      else {
        this.log?.warn("project base branch not on origin; cutting from the default branch", {
          projectPath,
          baseBranch: projectBaseBranch,
        });
      }
    }
    const sha = await exec("git", ["rev-parse", ref], {
      cwd: projectPath,
      timeout: GIT_TIMEOUT_MS,
    });
    return { ref, sha: sha.stdout.trim() };
  }

  /**
   * The remote's default branch name (no `origin/` prefix). Three-step fallback:
   * (1) `symbolic-ref` on the cached `refs/remotes/origin/HEAD` — cheap, local,
   * set by `clone` and by `fetch` with a remote that advertises HEAD; (2) parse
   * `git remote show origin`'s "HEAD branch:" line — a second network round-trip,
   * only reached when (1) has nothing cached; (3) `"main"` as the final fallback.
   */
  private async originDefaultBranch(projectPath: string): Promise<string> {
    const symbolic = await exec(
      "git",
      ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
      { cwd: projectPath, timeout: GIT_TIMEOUT_MS },
    )
      .then((r) => r.stdout.trim().replace(/^origin\//, ""))
      .catch(() => "");
    if (symbolic) return symbolic;

    const shown = await exec("git", ["remote", "show", "origin"], {
      cwd: projectPath,
      timeout: GIT_NETWORK_TIMEOUT_MS,
    })
      .then((r) => r.stdout)
      .catch(() => "");
    const match = /HEAD branch:\s*(\S+)/.exec(shown);
    if (match?.[1] && match[1] !== "(unknown)") return match[1];

    return "main";
  }

  /**
   * The one guard every push in this service runs first: only a work branch is ever pushed
   * (opening a PR from it is the sanctioned push). Refuses an empty name (detached HEAD), a
   * name git would not accept as a branch (a refspec like `a:main`, a leading dash), `main`,
   * `master`, the project's `baseBranch` and the remote's default branch.
   */
  private async assertWorkBranch(cwd: string, branch: string, baseBranch?: string): Promise<void> {
    if (!branch) throw new Error("detached HEAD; no branch to push");
    const valid =
      !branch.startsWith("-") &&
      (await exec("git", ["check-ref-format", "--branch", branch], {
        cwd,
        timeout: GIT_TIMEOUT_MS,
      }).then(
        (r) => r.stdout.trim() === branch,
        () => false,
      ));
    if (!valid) throw new Error(`invalid branch name "${branch}"; refusing to push`);
    const shared = new Set(["main", "master", await this.originDefaultBranch(cwd)]);
    if (baseBranch) shared.add(baseBranch);
    if (shared.has(branch)) {
      throw new Error(
        `refusing to push the default branch "${branch}" (only a work branch is pushed)`,
      );
    }
  }

  /**
   * Phase 76 — clone `remote` into `dir` (bounded network timeout). Used by
   * `ProjectLocalService.clone` so all git invocations live in this one service;
   * never touches `project.path`/the registry — the caller decides where `dir`
   * lands (a machine-local `cloneRoot`). Throws {@link WorkspaceSetupError} on
   * failure (caller maps it onto the HTTP response).
   *
   * Task 8 — argv/transport hardening, unconditional and defense-in-depth on
   * top of `ProjectLocalService.clone()`'s upstream `validateRemote()` gate:
   * `-c protocol.ext.allow=never` defeats git's `ext::` arbitrary-command
   * transport at the config level regardless of what reaches this call, and
   * `--` (end-of-options) defeats leading-dash argv/option injection even if
   * a bad value somehow got this far. Deliberately does NOT add
   * `-c protocol.file.allow=never` — git's local/file transport also governs
   * a bare local-path clone, which the `WorkspaceService.clone (Phase 76)`
   * test below relies on cloning directly (no scheme, no `validateRemote()`
   * in front of it at that layer); `file://` rejection is handled entirely by
   * `validateRemote()` upstream, which every production call path goes
   * through before this method is ever invoked.
   */
  async clone(remote: string, dir: string): Promise<void> {
    try {
      await exec("git", ["-c", "protocol.ext.allow=never", "clone", "--", remote, dir], {
        timeout: GIT_NETWORK_TIMEOUT_MS,
      });
      this.log?.info("cloned repository", { remote, dir });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new WorkspaceSetupError(`Failed to clone "${remote}" into "${dir}": ${message}`);
    }
  }

  /**
   * Remove a run's worktree and prune its `.git/worktrees/*` metadata. Tolerant:
   * an already-removed worktree dir (e.g. the sandbox rm ran first) still has its
   * metadata cleared by the `prune` fallback. NEVER deletes the branch — it may
   * carry the PR; pruning branches is the operator's call.
   */
  async removeWorktree(opts: { projectPath: string; worktreePath: string }): Promise<void> {
    await exec("git", ["worktree", "remove", "--force", opts.worktreePath], {
      cwd: opts.projectPath,
      timeout: GIT_TIMEOUT_MS,
    }).catch((error) => {
      this.log?.debug("worktree remove failed; pruning metadata", {
        worktreePath: opts.worktreePath,
        err: error instanceof Error ? error.message : String(error),
      });
    });
    await exec("git", ["worktree", "prune"], {
      cwd: opts.projectPath,
      timeout: GIT_TIMEOUT_MS,
    }).catch(() => {});
  }

  /**
   * Phase 9.3 — commit a checkpoint on the run's branch after a phase landed green.
   * `git add -A && git commit` IN THE WORKTREE ONLY: refuses (logs + null) unless
   * `worktreePath` carries a `.git` worktree marker, so it can never fall back to the
   * operator's main checkout and commit their dirty tree (a Law-1 violation in spirit).
   * A clean tree → null (nothing to checkpoint). Tolerant of a deleted worktree / any
   * git failure (logs + null) so it never crashes the driver. NEVER pushes — the
   * push/PR gate (3.2/3.3) is untouched. Returns the short sha on success.
   */
  async checkpoint(opts: {
    worktreePath: string;
    phaseId: string;
    summary: string;
  }): Promise<{ sha: string } | null> {
    // A git worktree has a `.git` marker (a file pointing at the main repo). Its
    // absence means this is not a worktree → refuse rather than risk the main checkout.
    const marker = await fs.stat(path.join(opts.worktreePath, ".git")).catch(() => null);
    if (!marker) {
      this.log?.debug("checkpoint skipped — not a worktree", { worktreePath: opts.worktreePath });
      return null;
    }
    try {
      const status = await exec("git", ["status", "--porcelain"], {
        cwd: opts.worktreePath,
        timeout: GIT_TIMEOUT_MS,
      });
      if (!status.stdout.trim()) return null; // clean tree — nothing to checkpoint
      await exec("git", ["add", "-A"], { cwd: opts.worktreePath, timeout: GIT_TIMEOUT_MS });
      const message = `zibby-checkpoint(${opts.phaseId}): ${opts.summary}`;
      // -c identity so the commit works on a worktree with no configured user.
      await exec(
        "git",
        ["-c", "user.email=zibby@local", "-c", "user.name=ZIBBY", "commit", "-m", message],
        { cwd: opts.worktreePath, timeout: GIT_TIMEOUT_MS },
      );
      const head = await exec("git", ["rev-parse", "--short", "HEAD"], {
        cwd: opts.worktreePath,
        timeout: GIT_TIMEOUT_MS,
      });
      const sha = head.stdout.trim();
      this.log?.info("checkpoint committed", {
        worktreePath: opts.worktreePath,
        phaseId: opts.phaseId,
        sha,
      });
      return { sha };
    } catch (error) {
      this.log?.warn("checkpoint failed (soft)", {
        worktreePath: opts.worktreePath,
        phaseId: opts.phaseId,
        err: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * True when the worktree has staged / unstaged / untracked changes, false when clean,
   * null when unknown (not a worktree, git error). Never treats "unknown" as clean.
   */
  async hasUncommittedChanges(worktreePath: string): Promise<boolean | null> {
    const marker = await fs.stat(path.join(worktreePath, ".git")).catch(() => null);
    if (!marker) return null;
    return exec("git", ["status", "--porcelain"], { cwd: worktreePath, timeout: GIT_TIMEOUT_MS })
      .then((r) => r.stdout.trim().length > 0)
      .catch(() => null);
  }

  /**
   * Commit everything pending in the run's worktree (`git add -A && git commit`) under
   * `message`. Worktree-only (refuses without a `.git` marker), never pushes. Clean tree
   * or any git failure → null (logged); returns the short sha on success.
   */
  async commitPending(opts: {
    worktreePath: string;
    message: string;
  }): Promise<{ sha: string } | null> {
    if ((await this.hasUncommittedChanges(opts.worktreePath)) !== true) return null;
    try {
      await exec("git", ["add", "-A"], { cwd: opts.worktreePath, timeout: GIT_TIMEOUT_MS });
      await exec(
        "git",
        ["-c", "user.email=zibby@local", "-c", "user.name=ZIBBY", "commit", "-m", opts.message],
        { cwd: opts.worktreePath, timeout: GIT_TIMEOUT_MS },
      );
      const head = await exec("git", ["rev-parse", "--short", "HEAD"], {
        cwd: opts.worktreePath,
        timeout: GIT_TIMEOUT_MS,
      });
      return { sha: head.stdout.trim() };
    } catch (error) {
      this.log?.warn("commit of pending changes failed (soft)", {
        worktreePath: opts.worktreePath,
        err: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** `git rev-list --count <baseRef>..HEAD`; null when git fails (unknown, never 0). */
  async commitsAhead(opts: { worktreePath: string; baseRef: string }): Promise<number | null> {
    return exec("git", ["rev-list", "--count", `${opts.baseRef}..HEAD`], {
      cwd: opts.worktreePath,
      timeout: GIT_TIMEOUT_MS,
    })
      .then((r) => {
        const n = Number.parseInt(r.stdout.trim(), 10);
        return Number.isNaN(n) ? null : n;
      })
      .catch(() => null);
  }

  /**
   * Phase 9.3 — `git log --oneline <baseRef>..HEAD` on the run branch: the commits
   * (koder's incremental work + the zibby-checkpoints) made since the branch was cut.
   * Feeds the resume-context block a resumed/retried phase is prefixed with. Best-effort
   * (a missing/cleaned worktree → "").
   */
  async commitLog(opts: { worktreePath: string; baseRef: string }): Promise<string> {
    return exec("git", ["log", "--oneline", `${opts.baseRef}..HEAD`], {
      cwd: opts.worktreePath,
      timeout: GIT_TIMEOUT_MS,
    })
      .then((r) => r.stdout.trim())
      .catch(() => "");
  }

  /**
   * Open the run's PR: `git push -u origin <branch>` then `gh pr create`, run in
   * `cwd`. This is the one sanctioned autonomous push (Tier-2, act-then-report) the
   * deleted `pr-autor` agent used to perform — now a system step a `pr` output runs:
   * called when the output is delivered, or when a legacy parked gate
   * (`workflow-output` / `task-output`) is approved. The operator's gate is the review
   * and merge of the opened PR. The title/body come from the PR draft.
   *
   * `branch` may be passed explicitly — a task-output gate captures it at terminal and
   * pushes from the REPO dir, because a worktree's commits live in the shared object
   * store and the branch ref outlives `git worktree remove` (commit ≠ push). When
   * omitted (the workflow path, `cwd` is the live worktree) it is derived from
   * `cwd`'s current branch. Returns the PR url on success, null on any failure (a
   * failed open surfaces as a soft error, not a crash — the branch work is committed
   * and safe).
   *
   * `draft` (NS2 F0b) — the project's `prOpenMode` setting, threaded through as
   * `gh pr create --draft` when true. Purely cosmetic on the PR's review state;
   * it never gates the open itself (still immediate, Tier-2) and never touches
   * the merge gate.
   */
  async openPr(opts: {
    cwd: string;
    branch?: string;
    title: string;
    /** PR body source: a file (`--body-file`, the workflow path) or an inline string. */
    bodyFile?: string;
    body?: string;
    draft?: boolean;
    /** The project's `baseBranch`: the PR/MR target (`--base` / `--target-branch`); absent → remote default. */
    baseBranch?: string;
    /** The project's GitLab link: open a merge request with `glab mr create` instead of `gh pr create`. */
    gitlab?: { host: string; repo: string };
    /** What the push came from (task / run), for the broker receipt. */
    origin?: ReceiptOrigin;
  }): Promise<{ url: string } | null> {
    const marker = await fs.stat(path.join(opts.cwd, ".git")).catch(() => null);
    if (!marker) {
      this.log?.warn("openPr skipped — not a git dir", { cwd: opts.cwd });
      return null;
    }
    try {
      const branch =
        opts.branch ??
        (
          await exec("git", ["branch", "--show-current"], {
            cwd: opts.cwd,
            timeout: GIT_TIMEOUT_MS,
          })
        ).stdout.trim();
      await this.assertWorkBranch(opts.cwd, branch, opts.baseBranch);
      return await this.broker.perform(
        {
          verb: "pr.open",
          target: `origin ${branch}`,
          summary: `push ${branch} and open a PR: ${opts.title}`,
          actor: "zibby",
          ...(opts.origin ? { origin: opts.origin } : {}),
          undo: `Close the PR and delete the remote branch ${branch}.`,
        },
        () => this.pushAndOpen(opts, branch),
        (result) => ({ target: result.url }),
      );
    } catch (error) {
      if (error instanceof BrokerRefusedError) {
        this.log?.warn("openPr refused by the broker — nothing pushed", {
          cwd: opts.cwd,
          err: error.message,
        });
        return null;
      }
      this.log?.warn("openPr failed (soft)", {
        cwd: opts.cwd,
        err: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** The effect of {@link openPr}: push the branch, then open the PR/MR. Runs inside the broker. */
  private async pushAndOpen(
    opts: Parameters<WorkspaceService["openPr"]>[0],
    branch: string,
  ): Promise<{ url: string }> {
    await exec("git", ["push", "-u", "origin", branch], {
      cwd: opts.cwd,
      timeout: GIT_TIMEOUT_MS,
    });
    if (opts.gitlab) return await this.openMr(opts, opts.gitlab, branch);
    const bodyArgs =
      opts.bodyFile !== undefined ? ["--body-file", opts.bodyFile] : ["--body", opts.body ?? ""];
    const created = await exec(
      "gh",
      [
        "pr",
        "create",
        ...(opts.draft ? ["--draft"] : []),
        ...(opts.baseBranch ? ["--base", opts.baseBranch] : []),
        "--title",
        opts.title,
        ...bodyArgs,
        "--head",
        branch,
      ],
      { cwd: opts.cwd, timeout: GIT_TIMEOUT_MS },
    );
    const url = created.stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
    this.log?.info("PR opened", { cwd: opts.cwd, branch, url });
    return { url };
  }

  /**
   * GitLab twin of the `gh pr create` step: `glab mr create` in the worktree. Title and body go
   * through argv (never a shell); no auto-merge / remove-source-branch / squash flags. `--target-branch`
   * is passed only when the project has a `baseBranch`; otherwise GitLab picks the project's default branch. Throws (caught by `openPr` → soft null) when stdout has no MR URL.
   */
  private async openMr(
    opts: {
      cwd: string;
      title: string;
      bodyFile?: string;
      body?: string;
      draft?: boolean;
      baseBranch?: string;
    },
    gitlab: { host: string; repo: string },
    branch: string,
  ): Promise<{ url: string }> {
    const description =
      opts.bodyFile !== undefined ? await fs.readFile(opts.bodyFile, "utf8") : (opts.body ?? "");
    const created = await exec(
      "glab",
      [
        "mr",
        "create",
        "--title",
        opts.title,
        "--description",
        description,
        "--source-branch",
        branch,
        "--yes",
        ...(opts.draft ? ["--draft"] : []),
        ...(opts.baseBranch ? ["--target-branch", opts.baseBranch] : []),
        "-R",
        `${gitlab.host}/${gitlab.repo}`,
      ],
      { cwd: opts.cwd, timeout: GIT_TIMEOUT_MS },
    );
    const url = created.stdout.split(/\s+/).find((token) => parsePrUrl(token)?.kind === "gitlab");
    if (!url) throw new Error("glab mr create printed no merge request URL");
    this.log?.info("MR opened", { cwd: opts.cwd, branch, url });
    return { url };
  }

  /**
   * todo-11 — force-push a rebased PR head from a run's worktree. Every guard lives
   * here, not in the agent prompt: `head`/`base` must be valid, non-option-like branch
   * names and `expectedSha` a full sha; refuses `head` equal to `base` or to the remote
   * default branch, a rebase still in progress, dirty tracked files, a HEAD that is not
   * on top of the freshly fetched `origin/<base>`, and a HEAD that did not preserve the
   * PR's commits. Preservation compares the clicked head's commits
   * (`merge-base(expectedSha, origin/<base>)..expectedSha`) with the new ones
   * (`origin/<base>..HEAD`), merge commits excluded (`--no-merges`: a rebase drops a
   * "merge base into feature" commit). Unapproved, counts must match and every old
   * `patch-id` must survive; with `allowRewrittenCommits` (approved after conflicts
   * were resolved, on the spot (todo-17) or by the operator) HEAD only needs at least
   * one own commit beyond `origin/<base>`. With `rebasedSha` (the HEAD ZIBBY verified at approval time) the
   * worktree HEAD must still equal it, and exactly that sha is pushed. The lease pins
   * the remote branch to `expectedSha`, so a push made since the click is never
   * overwritten. With `dropBelow` (stacked PR) the old range is `dropBelow..expectedSha`. Returns the pushed sha; throws an Error with the reason.
   */
  async pushRebased(opts: {
    cwd: string;
    head: string;
    base: string;
    expectedSha: string;
    allowRewrittenCommits?: boolean;
    rebasedSha?: string;
    /** Stacked PR: the already-merged parent's head. Its commits (`..dropBelow`) were dropped on purpose (`rebase --onto`), so the preservation check starts above it. */
    dropBelow?: string;
    origin?: ReceiptOrigin;
  }): Promise<string> {
    const {
      cwd,
      head,
      base,
      expectedSha,
      allowRewrittenCommits = false,
      rebasedSha,
      dropBelow,
    } = opts;
    const git = async (args: string[], timeout = GIT_TIMEOUT_MS): Promise<string> =>
      (await exec("git", args, { cwd, timeout, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
    const ok = (args: string[]) =>
      git(args).then(
        () => true,
        () => false,
      );
    for (const [label, name] of [
      ["head", head],
      ["base", base],
    ] as const) {
      if (name.startsWith("-") || !(await ok(["check-ref-format", "--branch", name]))) {
        throw new Error(`invalid ${label} branch name "${name}"`);
      }
    }
    if (!/^[0-9a-f]{40}$/.test(expectedSha)) {
      throw new Error(`expectedSha is not a full 40-char sha: "${expectedSha}"`);
    }
    if (rebasedSha !== undefined && !/^[0-9a-f]{40}$/.test(rebasedSha)) {
      throw new Error(`rebasedSha is not a full 40-char sha: "${rebasedSha}"`);
    }
    if (dropBelow !== undefined && !/^[0-9a-f]{40}$/.test(dropBelow)) {
      throw new Error(`dropBelow is not a full 40-char sha: "${dropBelow}"`);
    }
    if (head === base) throw new Error(`refusing to push the base branch "${base}"`);
    await this.assertWorkBranch(cwd, head, base);
    for (const dir of ["rebase-merge", "rebase-apply"]) {
      const marker = path.resolve(cwd, await git(["rev-parse", "--git-path", dir]));
      if (
        await fs.stat(marker).then(
          () => true,
          () => false,
        )
      ) {
        throw new Error("a rebase is still in progress in the worktree");
      }
    }
    if (await git(["status", "--porcelain", "--untracked-files=no"])) {
      throw new Error("uncommitted changes in the worktree");
    }
    if (rebasedSha !== undefined) {
      const current = await git(["rev-parse", "HEAD"]);
      if (current !== rebasedSha) {
        throw new Error(
          `worktree HEAD ${current.slice(0, 9)} is not the approved rebased head ${rebasedSha.slice(0, 9)}`,
        );
      }
    }
    await git(
      ["fetch", "origin", `+refs/heads/${base}:refs/remotes/origin/${base}`],
      GIT_NETWORK_TIMEOUT_MS,
    );
    if (!(await ok(["merge-base", "--is-ancestor", `origin/${base}`, "HEAD"]))) {
      throw new Error(`HEAD is not on top of origin/${base}; rebase again`);
    }
    const hasClicked = () => ok(["cat-file", "-e", `${expectedSha}^{commit}`]);
    if (!(await hasClicked())) {
      await git(["fetch", "origin", expectedSha], GIT_NETWORK_TIMEOUT_MS).catch(() => undefined);
      if (!(await hasClicked())) {
        await git(["fetch", "origin", `refs/heads/${head}`], GIT_NETWORK_TIMEOUT_MS).catch(
          () => undefined,
        );
      }
    }
    if (!(await hasClicked())) {
      throw new Error(`cannot find the clicked head ${expectedSha} to compare commits`);
    }
    const commits = async (range: string): Promise<string[]> =>
      (await git(["rev-list", "--reverse", "--no-merges", range])).split("\n").filter(Boolean);
    const mergeBase = dropBelow ?? (await git(["merge-base", expectedSha, `origin/${base}`]));
    const oldCommits = await commits(`${mergeBase}..${expectedSha}`);
    if (oldCommits.length === 0) {
      throw new Error(`the PR has no commits of its own beyond ${base}; nothing to rebase`);
    }
    const newCommits = await commits(`origin/${base}..HEAD`);
    if (allowRewrittenCommits) {
      // Operator-approved: conflict resolution may squash or split commits; only demand
      // that HEAD still carries own work on top of origin/<base> (checked above).
      if (newCommits.length === 0) {
        throw new Error(`HEAD has no commits of its own beyond origin/${base}; refusing to push`);
      }
    } else {
      if (oldCommits.length !== newCommits.length) {
        throw new Error(
          `rebase did not preserve the PR's commits: ${oldCommits.length} before, ${newCommits.length} after`,
        );
      }
      const patchId = async (sha: string): Promise<string> => {
        const diff = await git(["diff-tree", "-p", "--no-commit-id", "-m", "--root", sha]);
        return (await this.patchIdOf(diff, cwd)) || sha;
      };
      const kept = new Set(await Promise.all(newCommits.map(patchId)));
      const missing: string[] = [];
      for (const sha of oldCommits)
        if (!kept.has(await patchId(sha))) missing.push(sha.slice(0, 9));
      if (missing.length > 0) {
        throw new Error(
          `rebase did not preserve the PR's commits (changed or missing: ${missing.join(", ")})`,
        );
      }
    }
    const sha = rebasedSha ?? (await git(["rev-parse", "HEAD"]));
    await this.broker.perform(
      {
        verb: "git.push",
        target: `origin ${head}`,
        summary: `force-push the rebased ${head} (with lease)`,
        actor: "zibby",
        ...(opts.origin ? { origin: opts.origin } : {}),
        undo: `Previous remote head was ${expectedSha}; restore it with a force push only if you decide to.`,
      },
      () =>
        git(
          [
            "push",
            `--force-with-lease=refs/heads/${head}:${expectedSha}`,
            "origin",
            `${sha}:refs/heads/${head}`,
          ],
          GIT_NETWORK_TIMEOUT_MS,
        ),
    );
    this.log?.info("rebased branch force-pushed", { cwd, head, base, sha });
    return sha;
  }

  /**
   * PR inbox redesign — push commits an agent added on top of a PR head (address review
   * comments). Fast-forward only: the clicked head must be an ancestor of HEAD and the push is
   * a plain `git push` (no force, no `+` refspec), so a remote that moved meanwhile is rejected
   * by git itself. Refuses the default branch, a dirty worktree, an in-progress rebase/merge, a
   * push with no new commits and a HEAD other than the approved `sha`. Returns the pushed sha;
   * throws an Error with the reason.
   */
  async pushFastForward(opts: {
    cwd: string;
    head: string;
    expectedSha: string;
    sha: string;
    origin?: ReceiptOrigin;
  }): Promise<string> {
    const { cwd, head, expectedSha, sha } = opts;
    const git = async (args: string[], timeout = GIT_TIMEOUT_MS): Promise<string> =>
      (await exec("git", args, { cwd, timeout, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
    const ok = (args: string[]) =>
      git(args).then(
        () => true,
        () => false,
      );
    if (head.startsWith("-") || !(await ok(["check-ref-format", "--branch", head]))) {
      throw new Error(`invalid head branch name "${head}"`);
    }
    for (const [label, value] of [
      ["expectedSha", expectedSha],
      ["sha", sha],
    ] as const) {
      if (!/^[0-9a-f]{40}$/.test(value)) {
        throw new Error(`${label} is not a full 40-char sha: "${value}"`);
      }
    }
    await this.assertWorkBranch(cwd, head);
    for (const marker of ["rebase-merge", "rebase-apply", "MERGE_HEAD"]) {
      const file = path.resolve(cwd, await git(["rev-parse", "--git-path", marker]));
      if (
        await fs.stat(file).then(
          () => true,
          () => false,
        )
      ) {
        throw new Error("a rebase or merge is still in progress in the worktree");
      }
    }
    if (await git(["status", "--porcelain", "--untracked-files=no"])) {
      throw new Error("uncommitted changes in the worktree");
    }
    if (sha === expectedSha) throw new Error("no new commits on top of the PR head");
    const current = await git(["rev-parse", "HEAD"]);
    if (current !== sha) {
      throw new Error(
        `worktree HEAD ${current.slice(0, 9)} is not the approved head ${sha.slice(0, 9)}`,
      );
    }
    if (!(await ok(["merge-base", "--is-ancestor", expectedSha, sha]))) {
      throw new Error(
        `HEAD is not on top of the clicked head ${expectedSha.slice(0, 9)}; refusing to rewrite the PR`,
      );
    }
    await this.broker.perform(
      {
        verb: "git.push",
        target: `origin ${head}`,
        summary: `fast-forward ${head} with the new commits`,
        actor: "zibby",
        ...(opts.origin ? { origin: opts.origin } : {}),
        undo: `Previous remote head was ${expectedSha}; restore it with a force push only if you decide to.`,
      },
      () => git(["push", "origin", `${sha}:refs/heads/${head}`], GIT_NETWORK_TIMEOUT_MS),
    );
    this.log?.info("pr head fast-forwarded", { cwd, head, sha });
    return sha;
  }

  /** `git patch-id --stable` of a diff on stdin; "" for an empty diff. */
  private patchIdOf(diff: string, cwd: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        "git",
        ["patch-id", "--stable"],
        { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
        (err, stdout) => (err ? reject(err) : resolve(stdout.trim().split(" ")[0] ?? "")),
      );
      child.stdin?.on("error", reject); // early git exit -> EPIPE; reject via the normal path
      child.stdin?.end(diff);
    });
  }

  /**
   * todo-11 — what a pr-rebase worktree really holds, read by ZIBBY (not the agent's
   * report): HEAD's sha, `git log --oneline origin/<base>..HEAD` and
   * `git diff --stat <headSha> HEAD`. Throws when HEAD cannot be read; the log and stat
   * are best-effort ("" on a git failure).
   */
  async rebaseFacts(opts: {
    cwd: string;
    base: string;
    headSha: string;
  }): Promise<{ sha: string; log: string; stat: string }> {
    const git = (args: string[]) =>
      exec("git", args, { cwd: opts.cwd, timeout: GIT_TIMEOUT_MS }).then((r) => r.stdout.trim());
    const sha = await git(["rev-parse", "--verify", "HEAD^{commit}"]);
    const [log, stat] = await Promise.all([
      git(["log", "--oneline", `origin/${opts.base}..HEAD`, "--"]).catch(() => ""),
      git(["diff", "--stat", opts.headSha, "HEAD", "--"]).catch(() => ""),
    ]);
    return { sha, log, stat };
  }

  /**
   * A human-readable diff of the run's branch against its base HEAD — the commit
   * list plus the changed-files summary. Consumed by the PR gate (3.3) to assemble
   * the Tier-3 decision surface. Best-effort: a git failure yields an empty string.
   */
  async diffstat(opts: { worktreePath: string; baseRef: string }): Promise<string> {
    const commits = await exec("git", ["log", "--oneline", `${opts.baseRef}..HEAD`], {
      cwd: opts.worktreePath,
      timeout: GIT_TIMEOUT_MS,
    })
      .then((r) => r.stdout.trim())
      .catch(() => "");
    const stat = await exec("git", ["diff", "--stat", `${opts.baseRef}...HEAD`], {
      cwd: opts.worktreePath,
      timeout: GIT_TIMEOUT_MS,
    })
      .then((r) => r.stdout.trim())
      .catch(() => "");
    return [commits, stat].filter(Boolean).join("\n\n");
  }

  /**
   * #19: the branch of a worktree and the files it is changing right now — commits on no
   * remote and not in `baseRef`, uncommitted edits, untracked files. Read-only and bounded
   * (timeout, exec's output cap; `--no-optional-locks` leaves another run's index alone).
   * Null when the path is no repo; a failing list command just contributes nothing.
   */
  async liveChanges(opts: {
    worktreePath: string;
    baseRef?: string;
  }): Promise<{ branch: string; files: string[] } | null> {
    const git = (...args: string[]) =>
      exec("git", ["--no-optional-locks", "-c", "core.quotePath=false", ...args], {
        cwd: opts.worktreePath,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
      }).then((r) => r.stdout.trim());
    const branch = await git("rev-parse", "--abbrev-ref", "HEAD").catch(() => null);
    if (branch === null) return null;
    // With neither a base nor a remote ref, `log` would list the whole history.
    const bounded =
      opts.baseRef || (await git("for-each-ref", "--count=1", "refs/remotes").catch(() => ""));
    const base = opts.baseRef ? [opts.baseRef] : [];
    const lists = await Promise.all(
      [
        ...(bounded
          ? [["log", "--format=", "--name-only", "HEAD", "--not", "--remotes", ...base, "--"]]
          : []),
        ["diff", "--name-only", "HEAD", "--"],
        ["ls-files", "--others", "--exclude-standard"],
      ].map((args) => git(...args).catch(() => "")),
    );
    return { branch, files: [...new Set(lists.join("\n").split("\n").filter(Boolean))] };
  }

  /**
   * The branch-vs-base per-file rows of `git diff --numstat` (binary files show `-`/`-`:
   * kept as a row, counted 0/0). Best-effort: any git failure yields `[]`.
   */
  async numstat(opts: { worktreePath: string; baseRef: string }): Promise<DiffFile[]> {
    const out = await exec("git", ["diff", "--numstat", `${opts.baseRef}...HEAD`], {
      cwd: opts.worktreePath,
      timeout: GIT_TIMEOUT_MS,
    })
      .then((r) => r.stdout)
      .catch(() => "");
    const files: DiffFile[] = [];
    for (const line of out.split(/\r?\n/)) {
      const [add, del, ...rest] = line.split("\t");
      const filePath = rest.join("\t");
      if (!filePath || add === undefined || del === undefined) continue;
      const binary = add === "-" && del === "-";
      files.push({
        path: filePath,
        additions: binary ? 0 : Number.parseInt(add, 10) || 0,
        deletions: binary ? 0 : Number.parseInt(del, 10) || 0,
        ...(binary ? { binary: true } : {}),
      });
    }
    return files;
  }

  /**
   * The branch-vs-base line-change totals (the coloured `+X / −Y` of the run detail's
   * PR output surface) plus the per-file rows they were summed from.
   */
  async diffStats(opts: {
    worktreePath: string;
    baseRef: string;
  }): Promise<{ additions: number; deletions: number; files: DiffFile[] }> {
    const files = await this.numstat(opts);
    return {
      additions: files.reduce((sum, f) => sum + f.additions, 0),
      deletions: files.reduce((sum, f) => sum + f.deletions, 0),
      files,
    };
  }

  /**
   * The unified diff of what a run changed since `from`. A live worktree is diffed against
   * its working tree (so a running run's uncommitted edits show); a removed one falls back
   * to `from..branch` in the project repo. Any git failure (bad `from`, missing branch) or
   * no place to look yields null.
   */
  async runChanges(opts: {
    worktreePath?: string;
    repoPath?: string;
    branch?: string;
    from: string;
    /** The workspace's cut-point; the branch fallback only holds when `from` equals it. */
    baseRef?: string;
  }): Promise<TaskRunChanges | null> {
    const live = opts.worktreePath
      ? await fs.stat(opts.worktreePath).then(
          () => true,
          () => false,
        )
      : false;
    let cwd: string;
    let args: string[];
    if (live && opts.worktreePath) {
      cwd = opts.worktreePath;
      args = ["diff", "--no-color", opts.from, "--"];
    } else if (opts.repoPath && opts.branch && opts.from === opts.baseRef) {
      // A PR-gate `from` (a head sha) never lands on the run's branch, so `from..branch` would
      // be the PR reversed — only a fresh run (from === baseRef) can use this fallback.
      cwd = opts.repoPath;
      args = ["diff", "--no-color", opts.from, opts.branch, "--"];
    } else return null;
    try {
      const { stdout } = await exec("git", args, {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
      });
      return capUnifiedDiff(stdout);
    } catch {
      return null;
    }
  }
}
