# Project CI — base-branch CI per project (todo-10)

Feeds the Bridge **Project status** widget (`projectStatus`): the CI state of each project's
base branch, down to the individual steps, plus an operator-clicked "Fix CI".

Contract: `libs/contracts/src/project-ci/` (`projectCiContract`). Implementation:
`apps/api/src/project-ci/` (`ProjectCiService`, `ProjectCiController`).

## `GET /api/project-ci/:projectId` → `ProjectCi`

| field         | meaning                                                                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`    | `github` (read), `gitlab` (read through `glab` when a gitlab integration resolves a repo; a bare `gitRemote` is only recognised, `state: "none"`), `none` (no GitHub link/token)            |
| `repoUrl`     | repo root on GitHub / GitLab (the sheet title links here)                                                                                                                                   |
| `branch`      | the project's `baseBranch` when set, else the repo's `default_branch` (GitHub and GitLab alike); a changed `baseBranch` drops the cached entry                                              |
| `headSha`     | newest commit on the branch that has workflow runs                                                                                                                                          |
| `state`       | `passing` \| `failing` \| `running` \| `pending` \| `cancelled` \| `skipped` \| `none` \| `error` — worst-first rollup of the workflows; `error` = the repo could not be read (see `error`) |
| `workflows[]` | one run per workflow on `headSha` (the newest attempt), each with `jobs[]` → `steps[]`, all carrying a `state`                                                                              |

GitHub reads: `GET /repos/{repo}` (default branch, once per API process; skipped when the project has a `baseBranch`) → the newest runs of
the repo from `GithubRunsReader` (`git-host/github-runs.reader.ts`, the one `actions/runs?per_page=50`
read per repo per 5 min that the CI monitor shares), filtered to the default branch; only when that
page has none of its runs, `GET /repos/{repo}/actions/runs?branch=…` →
`GET /repos/{repo}/actions/runs/{id}/jobs` per workflow. A `fresh` read (the fix click) skips the
shared cache. State mapping: `in_progress` → running,
other non-completed → pending; `success` → passing; `failure` / `timed_out` / `startup_failure` →
failing; `cancelled` → cancelled; any other conclusion (skipped, neutral, …) → skipped.

GitLab reads (`project-ci.gitlab.ts`, via `GitlabClient`): `projects/:id` (default branch; skipped when the project has a `baseBranch`) →
`pipelines?ref=<branch>` → `pipelines/:id/jobs` for every pipeline on the newest commit; each
pipeline is a `workflows[]` entry (`Pipeline #<id>`), its jobs carry `steps: []`. Status mapping:
`success` → passing, `failed` → failing, `running` → running, `canceled`/`canceling` → cancelled,
`skipped`/`manual` → skipped, anything else (created, pending, waiting_for_resource, …) → pending.
A read failure is `state: "error"` with `provider: "gitlab"`. The fix brief uses
`glab ci status --branch <branch>` / `glab ci trace <job-id-or-name> --branch <branch>` (both
non-interactive) instead of `gh run view`.

The result is **polled state**: cached in memory per project for 60 s (`PROJECT_CI_CACHE_MS`),
and the web polls every 60 s. The jobs of a **completed** run are immutable and fetched once; only
in-progress runs refetch their jobs. An unreachable repo is not an HTTP error: it returns `200` with
`state: "error"` and `error` ("rate limited" only for 429 or a 403 with `x-ratelimit-remaining: 0`,
otherwise "no access"), and is cached for the same 60 s. A missing link reads as
`provider: "none"`. `fixTaskId` names an open fix task for `headSha` (never cached). 404 only for
an unknown project.

## `POST /api/project-ci/:projectId/fix` → `201 { taskId }`

The operator's "Opravit CI" click on a red base branch. Re-reads CI (bypassing the cache), then
creates one ordinary task through `TaskSchedulerService.createTask` with `output: { type: "pr" }`
and a brief naming the failed workflow / job / steps (job names and logs are marked untrusted
data). The agent commits the fix on its own worktree branch and never pushes; on terminal the
task-output sink opens the PR itself — **Tier-2, act-then-report**. The operator reviews and merges.

The task is stamped `ScheduledTask.baseFixCi = { projectId, headSha }`. Clicks on one project are
serialised by an in-memory per-project lock, so a double click creates one task.

- `409` — the branch is not `failing`, or an open task (no outcome, not dead) with `baseFixCi` for
  this project and `headSha` exists. A GitLab project recognised only from its `gitRemote` (no
  gitlab integration) reads `provider: "gitlab"`, `state: "none"`, so it is a 409 too, not a 422.
- `422` — no GitHub / GitLab link (`provider: "none"`).
- `404` — unknown project.

The PR-level "Fix CI" (`POST /api/inbox/prs/fix-ci`, `pr-fix-ci` workflow) fast-forwards an
existing PR head and is not used here: a base branch gets a new PR instead.

> The git-host account (and its token) used here is the one that serves the project: its
> company's account, else the operator's personal one — see `docs/api/integrations.md`.
