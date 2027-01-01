# Workspace (per-run git worktree)

`WorkspaceService` (`apps/api/src/workspace/workspace.service.ts`) owns the
per-run git worktree lifecycle: cutting an isolated branch/worktree for a
project-targeted run, checkpointing commits mid-run, and opening the PR once a
gate has approved it. It is pure `git`/`gh` invocation over `execFile`, no
external dependencies.

**No HTTP surface.** There is no `libs/contracts/src/workspace` and no
controller — `WorkspaceService` is internal-only, consumed directly by the
three runners and the task-output workflow (`grep -rn "WorkspaceService"
apps/api/src` turns up only those call sites, never a route).

## Pieces

| Piece   | File                                          | Role                                                                                      |
| ------- | --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Service | `apps/api/src/workspace/workspace.service.ts` | `WorkspaceService` — worktree create/remove, checkpoint commits, PR open, diff/commit log |
| Module  | `apps/api/src/workspace/workspace.module.ts`  | Leaf module (no DI deps of its own); imported by the agent, workflow, and loop runners    |

## Callers

- `apps/api/src/agents/agent-runner.service.ts` — cuts a worktree before an
  agent run starts against a git project.
- `apps/api/src/workflows/workflow-runner.service.ts` — cuts a worktree per
  workflow run; also drives `openPr` and `commitLog` for the `pr` output sink.
- `apps/api/src/loops/loop-runner.service.ts` — cuts the worktree the loop
  loop's maker/verifier cycle iterates in.
- `apps/api/src/tasks/task-output.service.ts` — calls `checkpoint`,
  `commitLog`, and `diffstat` when a task's `pr` output is assembled at
  terminal, and `openPr` when the task's `pr` output is delivered (Tier-2).

## Flow

1. **`isGitRepo(dir)`** — a cheap `git rev-parse --git-dir` probe. A runner
   only takes the worktree path when the target project is a git repo;
   otherwise it falls back to a direct checkout (non-git projects never get an
   isolated branch).
2. **`createWorktree({ projectPath, runId, slug, dir, taskText? })`** — cuts a fresh
   worktree at `dir` from, in this order: a hand-over `baseBranch` (`refs/heads/<b>`,
   todo-8) if it resolves; else, after `git fetch origin` (its only network call besides
   the `worktree add` timeout bound), `origin/<projectBaseBranch>` if it resolves; else
   `origin/<remote default branch>` (`originDefaultBranch`: `symbolic-ref origin/HEAD` →
   `git remote show origin` → fallback) — see [Project base branch](#project-base-branch).
   If the fetch fails (offline / no remote) it falls back to local `HEAD`, logs a warning
   and never throws. `baseRef` is the resolved sha of that ref; the operator's checkout is
   never checked out, reset or pulled. The branch is
   `zibby/<runId>-<slug>` (the slug is sanitized by the pure, unit-tested
   `sanitizeBranchSlug` helper: lowercase, `[a-z0-9-]` only, capped at 60
   chars, empty input becomes `run`). When `taskText` contains a Jira issue key
   (`[A-Z][A-Z0-9]+-\d+`), the branch is instead `<KEY>-<title-slug>` with no `zibby/`
   prefix (`jiraBranchName`; the title is the text after the key up to the first URL or
   newline, slug capped at 90 chars); if that branch already exists it becomes
   `<KEY>-<runId>`. Autonomy recognises only `zibby/*` branches as ZIBBY's own, so
   pushes to Jira-named branches wait for the operator. Returns the `Workspace` record
   (`{ branch, path, baseRef }`) that gets stored on the run aggregate. Throws
   `WorkspaceSetupError` on any git failure — the caller fails the run rather
   than silently falling back to the operator's main checkout. The
   `git worktree add` itself runs under `GIT_NETWORK_TIMEOUT_MS` (60 s), not the
   10 s local bound — a checkout of a large monorepo exceeds the latter.
3. **`checkpoint({ worktreePath, phaseId, summary })`** (Phase 9.3) — commits
   whatever is dirty in the worktree as `zibby-checkpoint(<phaseId>): <summary>`,
   using a synthetic `zibby@local` / `ZIBBY` git identity so it works even in a
   worktree with no configured user. Refuses (logs + returns `null`) unless
   `worktreePath` carries a `.git` worktree marker file — it can never fall
   back to committing the operator's main checkout. A clean tree also returns
   `null`. Never pushes.
4. **`commitLog` / `diffstat`** — `git log --oneline <baseRef>..HEAD` (and, for
   `diffstat`, also `git diff --stat`) since the branch was cut. Feeds the
   resume-context block a resumed/retried phase is prefixed with, and the
   human-readable diff the PR gate shows for the operator's review of the opened PR. Both are
   best-effort: a missing/cleaned worktree yields an empty string rather than
   throwing.
5. **`openPr({ cwd, branch?, title, bodyFile? | body? })`** — `git push -u
origin <branch>` then `gh pr create`. This is the actual outward
   action a `pr` output performs, the one sanctioned autonomous push (Tier-2,
   act-then-report). It is called when a `pr` output is delivered, or when a legacy
   parked gate is approved. The work-branch guard is unchanged. `branch`
   is passed explicitly when the caller already evicted the worktree (a
   task-output gate pushes from the repo dir at terminal, since the branch ref
   outlives `git worktree remove` — commit ≠ push); otherwise it's derived from
   the worktree's current branch. Returns `{ url }` on success, `null` on any
   failure (a failed PR open is a soft error — the branch's commits are safe).
   **Work-branch guard** (`assertWorkBranch`, shared with `pushRebased` and
   `pushFastForward`): before any push it refuses an empty branch (detached HEAD), a
   name `git check-ref-format --branch` does not echo back unchanged (a refspec like
   `a:main`, a leading dash), `main`, `master`, the project's `baseBranch` and the remote
   default branch (`origin/HEAD`, then `git remote show origin`). Nothing is pushed; in
   `openPr` the refusal is logged and surfaces as the usual soft `null`, the two push
   methods throw it.
   **`pushRebased({ cwd, head, base, expectedSha, allowRewrittenCommits?, rebasedSha? })`** (todo-11)
   — force-pushes a rebased PR head with
   `--force-with-lease=refs/heads/<head>:<expectedSha>`. Refuses invalid branch names or
   sha, `head` equal to `base` or the remote default branch, an in-progress rebase, dirty
   tracked files, a HEAD not on top of the freshly fetched `origin/<base>`, a PR with no
   commits of its own beyond `<base>`, and lost PR commits. Commits are counted with
   `rev-list --no-merges`, so a "merge base into feature" commit the rebase drops does
   not count. Without `allowRewrittenCommits` the counts must be equal and every
   original patch-id must survive; with it (operator-approved) HEAD only needs at least
   one own commit beyond `origin/<base>` (conflict resolution may squash or split). With
   `rebasedSha` (40-hex, the HEAD ZIBBY verified when parking the approval) the
   worktree HEAD must still equal it, and `<rebasedSha>:refs/heads/<head>` is pushed
   instead of `HEAD:`. Returns the pushed sha, throws the reason.
   **`pushFastForward({ cwd, head, expectedSha, sha })`** (PR inbox address-comments) —
   pushes `<sha>:refs/heads/<head>` with a plain `git push`: **never force**, so a remote
   head that moved since the click is rejected by git as non-fast-forward. Refuses an
   invalid branch name or a non-40-hex sha, the remote default branch, an in-progress
   rebase/merge, dirty tracked files, `sha === expectedSha` (no new commits), a worktree
   HEAD other than `sha`, and an `expectedSha` (the clicked head) that is not an ancestor of
   `sha`. Returns the pushed sha, throws the reason.
   **`rebaseFacts({ cwd, base, headSha })`** — what the rebase worktree really holds:
   `{ sha, log, stat }` from `rev-parse HEAD`, `log --oneline origin/<base>..HEAD` and
   `diff --stat <headSha> HEAD`; throws when HEAD is unreadable, log/stat best-effort.
6. **`removeWorktree({ projectPath, worktreePath })`** — `git worktree remove
--force` then `git worktree prune`, tolerant of an already-removed
   directory. **Never deletes the branch** — it may carry the PR, and pruning
   branches is the operator's call, not the system's.

- `apps/api/src/tasks/task-runs.service.ts` — `getChanges` calls `runChanges`
  for `GET /api/tasks/runs/:runId/changes` (see [tasks.md](./tasks.md)).

### `runChanges({ worktreePath?, repoPath?, branch?, from, baseRef? })`

The unified diff of what a run changed since `from`. If `worktreePath` exists on
disk, runs `git diff --no-color <from> --` in it (working tree vs `from`, so a
running run's uncommitted edits show). Otherwise, with `repoPath` + `branch`, runs
`git diff --no-color <from> <branch> --` in the project repo, but only when `from === baseRef`
(a PR-gate head sha never lands on the branch, so it yields `null`). With neither, or on any
git failure (bad `from`, missing branch), returns `null`. The result goes through
`capUnifiedDiff`: over 500 000 chars it is cut at the last whole-file boundary and
`truncated: true`.

Every push this service performs (`openPr`, `pushRebased`, `pushFastForward`) runs inside
`BrokerService.perform` (`docs/api/broker.md`), after the `assertWorkBranch` guard: a paused ZIBBY
or an unwritable receipt means nothing is pushed (`openPr` then returns `null` and logs that the broker refused).

### `liveChanges({ worktreePath, baseRef? })`

The branch of a live worktree and the files it is changing: commits on no remote
and not in `baseRef`, uncommitted edits and untracked files. Read-only
(`--no-optional-locks`, output up to 64 MB), null when the path is no repo. A workflow phase uses it
for the overlap warning ([workflows.md](./workflows.md), "Active work").

## Endpoints

None. `WorkspaceService` has no controller and no ts-rest contract — every
method above is called in-process by the runners.

## Cross-references

- The Builder ≠ Subject rule for self-development runs (a run against ZIBBY's
  own repo works in a worktree that is never the running builder's checkout)
  is documented in `../ops/self-development.md`.
- The `pr` task/workflow output kind that drives `checkpoint` → `diffstat` →
  `openPr` (opened immediately, Tier-2) is documented in `./tasks.md` and `./workflows.md`.

<!-- Last reviewed 2026-10-23: still accurate after the verify-phase / project-checks removal (D-024). -->

### GitLab merge requests

`openPr({ gitlab: { host, repo } })` runs `glab mr create --title <t> --description <body> --source-branch <head> --yes [--draft] -R <host>/<repo>` (`--target-branch <baseBranch>` is added only when the project has a `baseBranch`; otherwise GitLab uses the project's default branch) through the same shared exec as `gh pr create` (argv only, never a shell; no auto-merge, remove-source-branch or squash flags). The MR URL is parsed from stdout; no URL -> soft `null`, like the gh path. `git push` is unchanged. Callers (`TaskOutputService`, `WorkflowRunnerService`) pass `gitlab` when the project resolves to a GitLab link; the legacy parked-approval path has no project and stays on `gh`.

## Project base branch

`createWorktree({ projectBaseBranch })` (the project's `baseBranch`): after a successful `git fetch origin`, the run branch is cut from `origin/<projectBaseBranch>` when it resolves, else (warning logged) from `origin/<remote default>`. A hand-over `baseBranch` (local branch) still wins; the offline fallback (local `HEAD`) is unchanged; the operator's checkout is never pulled. `openPr({ baseBranch })` passes `gh pr create --base <b>` / `glab mr create --target-branch <b>`. The rebase/push-after-rebase guards (`pushRebased` etc.) work on an existing PR and keep using that PR's own base.
