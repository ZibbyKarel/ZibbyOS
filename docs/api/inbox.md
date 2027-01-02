# Inbox

One place that answers "what do I have to process?" — a read-only view over the
live list of the issues assigned to the operator, plus the operator's GitHub
PRs. Jira/GitHub stay the source of truth for the _task_; the Inbox never edits
titles or descriptions. Three PR actions exist, all operator-clicked: a code review
posted only after a Tier-3 approval (Phase 129), a rebase onto the base branch
(todo-11; force-push with lease, Tier-3 when conflicts were resolved), and
squash-and-merge through the projects merge route. UI spec: `docs/plans/inbox-ui-spec.md`.

## Pieces

<!-- 2026-11-17 reviewed: `inbox.module.ts` comment updated — TeamsModule now imports MemoryModule (KB registry); inbox behaviour unchanged. -->

| Piece      | File                                                   | Role                                                          |
| ---------- | ------------------------------------------------------ | ------------------------------------------------------------- |
| Contract   | `libs/contracts/src/inbox/inbox.schema.ts`             | Item/epic/PR/state schemas                                    |
| Contract   | `libs/contracts/src/inbox/inbox.contract.ts`           | `inboxContract`, `/api`                                       |
| Service    | `apps/api/src/inbox/inbox.service.ts`                  | Cross-project item list, PR classification, state             |
| Service    | `apps/api/src/inbox/inbox-review.service.ts`           | "Do code review" task + `pr-review` approval runner           |
| Service    | `apps/api/src/inbox/inbox-rebase.service.ts`           | "Rebase" task + `pr-rebase` approval runner                   |
| Service    | `apps/api/src/inbox/inbox-stack-update.service.ts`     | "Update stack" task (`gh stack` / `glab stack`)               |
| Service    | `apps/api/src/inbox/inbox-address-comments.service.ts` | "Address review comments" task + `pr-address-comments` runner |
| Service    | `apps/api/src/inbox/inbox-fix-ci.service.ts`           | "Fix CI" task + `pr-fix-ci` runner                            |
| Service    | `apps/api/src/inbox/inbox-pr-diff.service.ts`          | One PR's unified diff from GitHub (500 KB cap)                |
| Store      | `apps/api/src/inbox/inbox-state.store.ts`              | `InboxStateStore` — hidden items, one JSON file               |
| Controller | `apps/api/src/inbox/inbox.controller.ts`               | `@TsRestHandler(inboxContract)`                               |

## Endpoints

| Method | Path                                                        | Body                                                                                                                                      | Response                                                                                                                                                              |
| ------ | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/roadmap/items`                                        | —                                                                                                                                         | `InboxItemsResponse`                                                                                                                                                  |
| GET    | `/api/inbox/prs`                                            | —                                                                                                                                         | `InboxPrsResponse`                                                                                                                                                    |
| POST   | `/api/inbox/prs/review`                                     | `{ projectId, repo, number, title?, level? }` (strict; `level` = `quick` \| `thorough` \| `tested` \| `browser`, absent = `quick`)        | 201 `{ taskId }`; 404 project; 422 no GitHub/GitLab link / repo not the project's; 502 GitLab read failed                                                             |
| POST   | `/api/inbox/prs/rebase`                                     | `{ projectId, repo, number, title?, method? }` (strict; `method` merge (default) / rebase)                                                | 201 `{ updated: true }` or `{ taskId }`; 404 project; 422 no GitHub link / not the project's repo / fork / closed / head is base or default                           |
| POST   | `/api/inbox/prs/update-stack`                               | `{ projectId, repo, number, title?, numbers }` (strict; `numbers` = 2-20 PR/MR numbers of the stack bottom-to-top, must include `number`) | 201 `{ taskId }`; 404 project; 422 no GitHub/GitLab link / repo not the project's                                                                                     |
| POST   | `/api/inbox/prs/address-comments`                           | `{ projectId, repo, number, title? }` (strict; same body as rebase)                                                                       | 201 `{ taskId }`; 404 project; 422 no GitHub link / foreign repo / fork / closed / head is base or default / run in flight                                            |
| POST   | `/api/inbox/prs/fix-ci`                                     | `{ projectId, repo, number, title? }` (strict; same body as rebase)                                                                       | 201 `{ taskId }`; 404 project; 422 no GitHub link / foreign repo / fork / closed / head is base or default / run in flight                                            |
| GET    | `/api/inbox/prs/:projectId/:number/diff`                    | —                                                                                                                                         | 200 `{ diff, truncated }`; 404 project/PR; 422 no GitHub link/token rejected; 502 GitHub error                                                                        |
| GET    | `/api/inbox/prs/:projectId/:number/threads`                 | —                                                                                                                                         | 200 `InboxPrThread[]`; 404 project/PR; 422 no GitHub link/token rejected; 502 GitHub error                                                                            |
| POST   | `/api/inbox/prs/:projectId/:number/threads/:threadId/reply` | `{ body?, resolve? }` (at least one; `body` 1–65536 chars trimmed)                                                                        | 200 the updated `InboxPrThread`; 404 unknown project or PR/thread GitHub does not know; 422 no GitHub link / token rejected / thread not on this PR; 502 GitHub error |
| POST   | `/api/inbox/prs/rewrite-reply`                              | `{ body, mode, comment? }` (strict; `body` 1–4000 trimmed, `mode` shorter \| longer, `comment` = the thread context, ≤8000)               | 200 `{ body }` (the rewritten reply, 1–4000 chars); 422 the model call failed or no concrete rewrite came back (502 is declared, unused)                              |
| GET    | `/api/inbox/prs/:projectId/:number/reviewers`               | —                                                                                                                                         | 200 `InboxPrReviewers` (see Reviewers below); 404/422/502 as threads                                                                                                  |
| POST   | `/api/inbox/prs/:projectId/:number/reviewers/request`       | `{ login }`                                                                                                                               | 201 the updated `InboxPrReviewers`; GitHub refusal → 422; 404/502 as threads                                                                                          |
| GET    | `/api/inbox/state`                                          | —                                                                                                                                         | `InboxState`                                                                                                                                                          |
| PUT    | `/api/inbox/state`                                          | `{ integrationId, externalId, hidden }` (strict)                                                                                          | `InboxState`                                                                                                                                                          |

`/api/roadmap/items` has no `:projectId` segment, so it can't collide with the
per-project `/api/projects/:projectId/roadmap/...` routes.

Every non-GET inbox route requires the operator token header (`x-zibby-operator-token`,
missing or wrong → 401) — see _Operator token_ in `docs/api/approvals.md`.

## Items (`GET /api/roadmap/items`)

Issues **assigned to the operator**, fetched live from Jira (`assignee = currentUser() AND
statusCategory != Done`, one query per Jira account, deduped across projects; an issue is attributed to the project
whose team `board` or routing rule names its Jira project) and GitHub
(`is:issue is:open assignee:@me repo:<repo>` per project repo) — nothing is copied to disk
(`docs/plans/live-issues-plan.md`, `InboxIssuesService`). Item ids are
`roadmapItemIdForSource(integrationId, key)`. A roadmap-store item with the same id is ZIBBY's
work record and overlays `runs`, `lastFailureReason`, `dependsOn` and a ZIBBY lifecycle
(`enqueued`/`running`/`awaiting-merge`/`failed`, or any record closed here, i.e. carrying a
`resolution`); `resolution`, `duplicateOf` and `assignee` are carried over too. The records are
read on every request (only the tracker fetch is cached), so any change to one shows at once, and
`process` never writes a listed `archived` back. `hasRecord` says whether such a record exists:
without one, close, play and assign answer 404, so the ticket page offers only Process. On-disk items missing from the live list are
ignored. `linkedPr` pairs the issue with an existing PR, whichever way it was made (ZIBBY task,
chat delivery, by hand), matched in memory from the cached open-PR list plus one search per repo per
refresh for the operator's PRs merged in the last 30 days (GitHub `is:pr is:merged author:@me`,
GitLab `merge_requests?state=merged&scope=created_by_me`, max 50; a failed read only drops those
links). Jira: the key as a whole token, case-insensitive, in a PR title, description or head branch
(`PROJ-1` never matches `PROJ-12`); the item's project's PRs are tried first, then any other
project's. GitHub/GitLab issues: `#N` in a PR title or description (`#12` never matches `#123`) or a
head branch `N-...` / `issue-N`, in the same repo only. An open PR always wins over a merged one; a
merged match carries `merged: true`. Merged PRs have no head branch (search results omit it on
GitHub), so they match on title/description only.

- Cached 5 min (dropped on `INBOX_REFRESH_ACTIVITY_KINDS`); `?refresh=true` bypasses it, and
  the PR cache too. The web's Sync buttons call both list routes with `refresh=true`
  (`useRefreshInboxMutation`) and write the responses into their query caches.
- `epics` — Jira parents of type Epic (or `hierarchyLevel` 1); `done/total` come from one extra
  `parent in (...)` query per integration.
- `syncProjectIds` — projects whose resolved integrations include Jira or GitHub
  (empty = "no integrations" state).
- `syncedAt` — when the live list was fetched.
- `errors` — per project and source failure of this fetch; one failing integration does not
  fail the list.

**GitLab** (`source: "gitlab"`, via `glab`, no stored credential): open issues of the project's
linked repo (`issues?state=opened&scope=assigned_to_me`, first 100) map to items with
`source.kind: "gitlab"`, `externalId: "issue:<iid>"`, `externalKey: "#<iid>"`. A failed project is an
`errors[]` entry with `source: "gitlab"`.

## Detail page fallback

`/dashboard/inbox/issues/:projectId/:itemId` is the ticket page of every item, also the one a
board card opens (`/dashboard/board`, see [roadmap.md](roadmap.md)). The list above is scoped, so
an item missing from it (manual, closed, out of scope), or a failed list, is read from the store
(`GET /api/projects/:projectId/roadmap/items/:itemId`). Such a page has no Hide and no Process,
and no "why it is here" panel. Only the store's 404 shows "not found".

Every ticket page offers Close / Reopen, an assignee (tasks only) and Play (a `todo` task), and
shows the resolution of a closed item with a link to the duplicated one.

## Process (`POST /api/inbox/items/process`)

Body `{projectId, itemId}`. Finds the item in the live list (404 when absent), writes a minimal
local roadmap record if none exists, then plays it via `RoadmapGateService.play` (201 with the
roadmap item; 422 when the gate refuses, e.g. already in flight or `external`). A record closed
on the roadmap is left as it is, so the gate refuses it until it is reopened.

Optional `title` (≤200), `text` (≤8000), `target` (TODO 7 — the new-task page's `?issue=` flow)
are stored on the record as `taskOverride`; the gate's release then uses them for the task's
title, the description in its text/routing text, and as the explicit target (classification
skipped). The override is one-shot: a successful or a failed release clears it, so a restart
uses the issue's own words; only a routing park keeps it, and the approval's release uses it with
the approved target. A refused play (422) takes back the override this call wrote. Processing
without one drops a stale override.

## PRs (`GET /api/inbox/prs`)

For every distinct repo of a project with a GitHub integration (token via
`resolveGithubToken`), using GitHub Search:

Each PR carries its description as `body` (todo-15), capped at 20,000 chars (a surrogate pair is
never split); a capped one also sets `descriptionTruncated: true` and the UI links to GitHub.

- **mine** — `is:pr is:open repo:<repo> author:@me`
- **to review, direct** — `user-review-requested:@me`
- **to review, team** — `team-review-requested:<org>/<slug>` for each of the user's
  teams (`GET /user/teams`) in the repo owner's org. 401/403/404 → no teams plus a
  non-blocking `errors` note (token needs `read:org`). Teams with a configured `slug`
  (`Team.slug`, qualified with the repo owner when org-less) are searched too, deduped
  case-insensitively against memberships; other-org slugs are skipped and a failing
  team search (e.g. 422) degrades to none. `reviewTeams` lists every such team whose search
  returned the PR (deduped, any bucket); `reviewTeam` stays the first/display team.
  `authorTeams` lists every configured-slug team the PR author is a member of
  (`GET /orgs/{org}/teams/{slug}/members`, first 100; a failed read → none).
- **stacked drafts** (todo-19) — GitHub requests no review on a draft, so a colleague's
  draft matches none of the searches above. For every listed same-repo PR head,
  `GET /repos/<repo>/pulls?state=open&base=<headRef>` adds the open drafts based on it
  (level by level, so deeper stacks too) as `bucket: "reviewed"` with no `commented`
  fallback verdict; they show as DRAFT. A failed read → none. Ready PRs are not followed.

Direct beats team; mine is never in to-review. GitHub drops a review request once the
user reviews and re-adds it on a re-request, so a PR leaves/returns to "to review"
on its own. Comment `@org/team` mentions are not included.

Per PR: `GET /pulls/<n>` (draft, mergeable, author, created), `/reviews` (latest
non-COMMENTED review per reviewer: any CHANGES_REQUESTED → `changes-requested`, else
any APPROVED → `approved`, else `none`) and `/commits/<sha>/check-runs` (any
failure/cancelled/timed_out → `failing`, any not completed → `pending`, ≥1 and all
success/neutral/skipped → `passing`, else `unknown`; combined commit status is not
read). Check-runs matched by the project's `ciIgnoredChecks` (e.g. a review-approval check that
fails until approved) are left out; all ignored → `unknown`. With readable checks the PR also carries
`ciSettled` (≥1 non-ignored check and all `completed`), `ciFailingChecks` (sorted, deduped names of
failed non-ignored checks) and `ciCompletedAt` (latest `completed_at` among them, omitted if none).
On a failing PR `ciFailingJobs` (`{ name, status, url? }[]`, optional) lists the same failed check-runs / jobs with
their conclusion (`failure` / `cancelled` / `timed_out`) and a link to the run (https only; absent when the host gave none).
`blocker`: ci failing → changes requested → `mergeable === false` → approved
and passing = `ready-to-merge` → `awaiting-review`.

`section` (Phase 129 P1, `INBOX_PR_SECTIONS` order = display order): to-review →
`needs-your-review` (direct) / `needs-team-review` (team only); mine → `needs-action`
(draft, CI failing, changes requested or `mergeable === false`), else `ready-to-merge`
(approved + CI not pending — `unknown`, i.e. a repo without checks, counts; `mergeable: null` still counts), else `waiting`. `bucket` and
`blocker` stay for back-compat.

A failing repo lands in `errors` and never fails the request. The GitHub part is
cached in memory for 5 min (a rate-limited repo keeps serving its last good PRs, with the error); any successful merge / close / draft toggle (`ProjectPrService.onPrChanged`) clears
it. `codeReview` (the latest review task, of any level, per `repo#number`, from the tasks
store) is joined on every read, uncached. A `running` review whose task failed or
whose run errored reads `failed`. `runs` lists every ZIBBY run of the PR (`kind`: review,
address-comments, fix-ci, rebase; the action's `state`, same dead-task rule; `runRef` /
`taskId` for the run detail), newest first. The dashboard's PR sheet shows it in place of
approval cards: approving happens on the run detail.

Each row carries `updatedAt` (GitHub's `updated_at`: any comment, review, push or
re-request bumps it). `codeReview.finishedAt` / `addressComments.finishedAt` are stamped
when the run succeeded (`posted` / `pushed` + follow-up). The UI hides "Review" / "Address
review comments" while `updatedAt <= finishedAt + 60 s` (the slack absorbs ZIBBY's own
writes and clock skew): the PR's GitHub state alone (team review request, changes
requested, unresolved threads) doesn't re-offer an action already handled.

### GitLab merge requests

A project whose git host is GitLab (`resolveGitHostLink`) lists the operator's open MRs as
`InboxPr { source: "gitlab" }` (`inbox.gitlab.ts`; `number` = iid, `repo` = full path, `url` =
`web_url`). Lists per project: `scope=created_by_me` and `scope=assigned_to_me` -> `mine`;
`reviewer_username=<operator>` -> `to-review` (`reviewReason: "direct"`), or `reviewed` with
`myReview` once the operator's reviewer state is `approved` / `requested_changes` / `reviewed`
(`approved` / `changes-requested` / `commented`; GitLab keeps the reviewer on the MR). `title` has any
leading `Draft:` / `[Draft]` / `(Draft)` markers stripped; `draft` carries the state. The operator is the integration's `username`, else `glab api user`. Per MR:
CI from the head pipeline's jobs (`jobAsCheckRun` feeds the same `ciState`/`ciDetails` as check-runs,
so `ciIgnoredChecks` applies to job names; `allow_failure` and `manual` jobs never fail CI);
`review` = `changes-requested` when any other reviewer's state is `requested_changes`, else
`approved` when `approvals.approved`; `mergeable` false on `detailed_merge_status`
`conflict` (or `has_conflicts`), true on `mergeable`, else null (`need_rebase` is unknown, not a conflict); `behind` when
`diverged_commits_count > 0`; `unresolvedThreads` (own MRs) counts resolvable discussions with an
unresolved note, `awaitingThreads` those whose last non-system note is not the viewer's (discussions 403/404 degrade to no count, any other failure rejects the MR). A failing project becomes an `errors[]` entry with `source: "gitlab"`. Within an MR
only a 403/404 on an optional endpoint (e.g. approvals on a tier without them) degrades; any other
per-MR failure surfaces as an `InboxSourceError`, it is not skipped. One git host per project: a
project whose link is GitLab does not list GitHub PRs. Teams, `authorTeams` and stacked drafts are
GitHub-only.

## Code review (`POST /api/inbox/prs/review`)

Every write this section makes to the git host (posting a review, replies, resolves, review
requests, the pushes of the address-comments / rebase / fix-ci tasks) goes through the broker
(`docs/api/broker.md`) as `pr.review` / `pr.comment` / `git.push`; a paused ZIBBY posts nothing.

Shown on PRs in the two review sections. The service resolves the project's GitHub
link (`resolveGithubToken`) and refuses a `repo` that isn't the project's (422); the
PR url is derived from repo + number, never taken from the client. It then:

1. `TaskSchedulerService.createTask` with the explicit workflow target for `level`:
   `quick` → `pr-review-quick` (code-reviewer → github-commenter); `thorough` →
   `pr-review-thorough` (architect-reviewer → code-reviewer → github-commenter);
   `tested` → `pr-review-tested` (test-automator checks out the PR head with
   `gh pr checkout --detach` in the run's own worktree and runs the repo's tests →
   architect-reviewer → code-reviewer → github-commenter); `browser` →
   `pr-review-browser` (`tested` + a `browser` phase before `aggregate`: ui-ux-tester runs
   the PR head locally — no `web.url`, that serves `main` — clicks through the changed
   journeys and saves screenshots to `$ZIBBY_RUN_DIR/screenshots/`; they are not uploaded to
   GitHub). The `aggregate` phase
   (code-reviewer) merges the reviewers' findings into `review.md`; the last phase,
   `comment` (`reviewer` + skill `github-commenter`, which holds the posting style), turns
   it into `zibby-pr-review.md` and has `approval: ask`. `trustedProjectId = projectId`, title
   `Code review[ (<level>)]: <repo>#<n> <title>` (`<repo>!<n>` for a GitLab MR). The text tells the agents to read the PR (`gh pr view` /
   `gh pr diff --repo`) and **not** post to GitHub, commit or push. The PR title is
   quoted as untrusted data. For a GitLab project the commands come from `host-cli.ts`
   (`glab mr view|diff|checkout … -R <host>/<path>`; the GitHub strings are unchanged) and the
   prohibition names `glab mr note`, `glab mr approve`, `glab mr merge` and any mutating `glab api`.
2. Stamps `ScheduledTask.prReview = { repo, number, url, state: "running", headSha? }`. `headSha`
   is the PR head read from `GET /repos/{repo}/pulls/{n}` right before the task is created; the
   brief tells every phase to review exactly that commit (`git checkout --detach <sha>`) and the
   comment phase's summary names it. A failed read starts the review without it (unpinned).

**Review scope — only my teams' files.** Before the task is created the service reads the PR's
changed files (`/pulls/{n}/files`, paged, ≤ 3000), the base branch's CODEOWNERS (`base.ref` from
the same pull read; GitHub's lookup order `.github/CODEOWNERS` → `CODEOWNERS` → `docs/CODEOWNERS`)
and the operator's identity from the project token (`GET /user` login + `GET /user/teams` as
`org/slug`; cached 10 min per token, CODEOWNERS 5 min per repo@ref —
`apps/api/src/inbox/code-owners.service.ts`, matching via `codeOwnersOf` in `pr-reviewers.ts`). A file is in scope when its LAST matching CODEOWNERS rule names
`@<my login>` or `@<org>/<team>` of a team I am in (email owners never count; a file no rule
matches is out of scope; a renamed file is in scope when its old or new path is). Then:

GitLab scope (`CodeOwnersService.reviewScopeGitlab`, parsing in `code-owners.gitlab.ts`; called by `start` for a GitLab project): the
file is read at the MR's target branch from `CODEOWNERS`, `docs/CODEOWNERS`, `.gitlab/CODEOWNERS` (a 404 on all = no
CODEOWNERS, not an error; no ref = the project's default branch). GitLab sections are supported: `[Section]`,
`^[Optional]`, `[Section][2]`, same-name sections merge, a section's default owners (`[Docs] @alice`) apply to entries
that list none; inside a section the last match wins and owners of all sections add up. `@group/sub` owners expand
through `groups/:id/members/all`; the operator is the integration `username`, else `glab api user`. A bare `@name` is a
user (a top-level group owner reads as one). Fail-open as above.

- no CODEOWNERS, every file in scope, or any lookup failure (e.g. `/user/teams` 403 without
  `read:org`) → the whole PR is reviewed (fail open), as before. Same when CODEOWNERS names
  `@<org>/…` teams but `/user/teams` shows none in the repo's org (a token not authorized for a
  SAML-SSO org still gets 200, just without that org's teams);
- some files in scope → the brief's "Every phase" section lists them (as many as fit the 8000-char
  task text, the rest described by their owners) and tells every phase to review, test-select and
  comment only on them;
- no file in scope → an operator click still runs the full review (explicit target overrides),
  the brief noting that none of the files belong to the operator's teams. The PR automation
  starts nothing: no task, no approval, activity `pr-review-skipped` (remembered per head in
  memory, so it is not re-checked every tick).

**Run → approval mechanism:** the existing terminal-output hook,
`TaskOutputService.handleTerminal`, which the scheduler already calls exactly once
(under the per-task lock) when an agent task's run ends `done`. When the task has
`prReview`, it reads the artifact from `run.cwd` and calls
`ApprovalsService.requestApproval({ kind: "pr-review", runId: taskId, action:
"github.pr.review", detail: "Post review to GitHub — <repo>#<n>\n\n<body>", suggestedReviewEvent,
sourceUrl })` — the approvals UI shows `detail` in full as the preview. No artifact →
no approval (a reply is concrete or it is not drafted), `state: "failed"`.

A workflow-level review has no `handleTerminal` call (that hook is agent-only).
The run parks at the `comment` phase's gate (a `workflow-gate` `stage-approval`; the
sheet renders `zibby-pr-review.md`). **Notes** ("request changes") re-run `comment`
with the operator's note and park at the same gate again; **reject** fails the run
and nothing is posted. **Approve** finishes the run and stamps
`WorkflowRun.approvedFinalGate` (plus `approvedReviewEvent` — the review type the operator picked on that gate; the gate approval carries `suggestedReviewEvent` from `zibby-pr-review.md`). `TaskSchedulerService.writeWorkflowOutcome` then, on a
`done` run whose task has `prReview.state === "running"`, reads `zibby-pr-review.md`
via `WorkflowRunnerService.readArtifact` and calls `TaskOutputService.parkPrReview`
with that gate id and pick: the `pr-review` approval is recorded and approved in one go, so the
operator decides once. A run that ended without the final gate parks the approval as
pending. A `failed` run parks nothing, and the row reads `failed` from the task outcome.

`InboxReviewService` registers as the `pr-review` runner: **approve** →
`POST /repos/{repo}/pulls/{n}/reviews` with `{ body, event, comments? }` (see Inline comments below) — `event` is the operator's pick on approve (`reviewEvent`; APPROVE / REQUEST_CHANGES / COMMENT, preselected from `suggestedReviewEvent` = REQUEST_CHANGES when the review has a `Critical:`/`Important:`/`Minor:` finding, else APPROVE; no pick → COMMENT, ZIBBY never picks one itself) — using the
project's resolved token, `state: "posted"`;
a GitHub error sets `failed` + `note` and throws. **Reject** → `discarded`, nothing
is sent. The PR row links to the task while the review is running or parked.

**Own review (todo-36).** At the sign-off the operator can discard ZIBBY's review and write
their own: approve with `ownReview: true` and `reviewDocument` = their text. It goes through the
same path (gate → artifact → `pr-review` approval → this runner) and replaces ZIBBY's document
entirely; a blank text is allowed only with `APPROVE` and posts `{ event: "APPROVE" }` with no
body — "approve without comment".

**GitLab project** (`inbox-review.gitlab.ts`): `start` pins `sha` and `target_branch` from `GET merge_requests/:iid`
(a failed read rejects: 404 -> 404, 401/403 -> 422, else 502 — no unpinned fallback), takes the changed files from
`merge_requests/:iid/diffs` and scopes them with `reviewScopeGitlab` (fail-open with a reason, as above). The repo
mismatch guard (`ReviewRepoMismatchError`) applies. Posting (`post`): every inline finding is its own discussion
(`POST discussions`) with `position { position_type: "text", base_sha, start_sha, head_sha (from the MR's diff_refs),
new_path, old_path, new_line }` plus `old_line` for an unchanged line; a finding whose line is not on the new side of the
diff, a head that moved since the review started, or a 400 on the position folds into the summary note (the review `note`
says why). The summary is one `POST notes`. The verdict is applied before any discussion or note (so a refusal leaves
nothing behind), and an `APPROVE` on a head that moved since the review started fails up
front. `APPROVE` -> `POST approve` pinned to the reviewed `sha`; `REQUEST_CHANGES` -> the
note, plus `POST unapprove` when the operator had approved (only a 404 is ignored; a 403 surfaces); `COMMENT` -> notes only.
A `REQUEST_CHANGES` with an empty summary and no inline comments is refused with 422 before any write (GitLab has no
request-changes state, so it would only unapprove), and an operator glab cannot name is a 422 too. Nothing else is
swallowed: a failure marks the review `failed` with what was already posted (the calls are not atomic).

**Inline comments (todo-22).** `zibby-pr-review.md` is one readable document the operator
approves as is: a short summary on top, then one `### <path>:<line> (Critical|Important|Minor)`
block (or `<path>:<start>-<end>`) per finding. `parsePrReviewDoc` (`pr-review-doc.ts`) splits
it: the summary becomes the review `body`, each block one entry of `comments`
(`{ path, line, side: "RIGHT", start_line?, start_side?, body }`) without its severity label —
the label only drives `suggestedReviewEvent` (a severity heading counts as a finding). A heading
that doesn't parse (e.g. `path:line:col`) stays in the summary, `### ` lines inside ``` / ~~~ fences
are code, and the severity is case-insensitive; more than 100 blocks fold into it. A doc without blocks
posts `{ body, event }` as before. With `prReview.headSha` set, both the inline post and the fold
retry carry `commit_id: headSha`, so the comments land on the reviewed commit even if the PR moved. When GitHub rejects the inline comments (422 — a line outside
the diff), the review is retried once with every comment folded into the body
(`` `path:line` text ``) and `note`says the inline comments were rejected; a second failure is`failed` as above.

## PR diff (`GET /api/inbox/prs/:projectId/:number/diff`)

Read-only (Tier 1). `number` is a positive integer; the repo is derived from the
project's GitHub link, never taken from the client (a GitLab project: see below). Fetches
`GET /repos/{repo}/pulls/{n}` with `Accept: application/vnd.github.diff` using the
project's resolved token and returns `{ diff, truncated }`. GitHub `406` (diff too
large for GitHub) → `{ diff: "", truncated: true }`. A diff over 500,000 chars
(`MAX_DIFF_BYTES`) is cut before the last line-start `diff --git` boundary under
the cap and returned with `truncated: true` (the capping is the shared `capUnifiedDiff` helper in
`apps/api/src/shared/cap-unified-diff.ts`, behaviour unchanged). The request times out after 15 s. Errors (non-406 GitHub failures throw
`GithubDiffError` carrying the upstream status): 404 unknown project or GitHub 404, 422 project has no
GitHub link or GitHub 401/403, 502 any other GitHub failure.

**GitLab project** (`inbox-pr-diff.gitlab.ts`): `merge_requests/:iid/raw_diffs`; only a 404 there (GitLab older than 16.2)
falls back to composing `git diff` text from `merge_requests/:iid/diffs` (header, mode/rename lines, `---`/`+++`, hunks);
a patch GitLab withheld (`too_large`/`collapsed`) sets `truncated: true`. Same 500,000-char cap. Other failures: a
`GitlabApiError` maps 404 -> 404, 401/403/422 -> 422, anything else -> 502.

## Reviewers (`GET /api/inbox/prs/:projectId/:number/reviewers`)

todo-5. One GraphQL read of the PR (`reviewRequests`, the newest 100 `reviews` with `onBehalfOf` + comment count, first 100 `files`, base-branch CODEOWNERS from `.github/`, root or `docs/`) plus a best-effort `organization.teams(userLogins:…)` read (needs `read:org`; on failure people nest only by `onBehalfOf`). Without `read:org` GitHub nulls the team fields of the main read with `INSUFFICIENT_SCOPES` errors — that partial data is kept, so the tree degrades to people + CODEOWNER teams instead of failing. Teams = requested ∪ reviewed-on-behalf-of ∪ `@<owner>/<slug>` CODEOWNERS of a changed file (last matching rule wins); `codeOwner` marks the latter. A person sits under every listed team they belong to; others are top-level `users`. `state`: `pending` while (re-)requested, else the latest APPROVED / CHANGES_REQUESTED (DISMISSED clears it), else `commented`; `commented` = any COMMENTED review or review comment. The PR author's own reviews are skipped. A GitLab project: see below.

`POST …/reviewers/request` is the operator's click on the refresh icon next to a changes-requested reviewer: `POST /repos/{repo}/pulls/{n}/requested_reviewers` `{ reviewers: [login] }` behind `OperatorTokenGuard` (same tier as replying to a thread — the operator acting, no approval), records a `channel-reply` activity and drops the PR cache. If the re-read after a successful request fails, it returns just that person as `pending` (201) rather than a 502.

**GitLab project** (`inbox-pr-threads.gitlab.ts`): `users` = the MR's reviewers (`merge_requests/:iid/reviewers`;
`approved` / `requested_changes` map to `approved` / `changesRequested`, `unreviewed` / `review_started` to `pending`) plus
anyone in `approvals.approved_by`, the author excluded; `commented` = a non-system note in the MR's discussions. `teams` =
the `@group/sub` CODEOWNERS owners of the changed files (`codeOwner: true`, never `requested`), with the reviewers who
are members (`groups/:id/members/all`; an inaccessible group has no members). A failed read rejects (502); only 403/404
on `approvals` or a group's members degrade. `POST …/reviewers/request` resolves `login` through `users?username=` (exact match; unknown -> 422) and PUTs
`merge_requests/:iid` `reviewer_ids` = the current reviewers' ids + the new one (existing reviewers are preserved).
Someone already on the list is a 422 "already a reviewer, not re-requested" with no PUT and no activity: GitLab's REST API
cannot re-request a review. A reviewer state `reviewed` (commented, no verdict) reads as `commented`.

**PR comment (no endpoint).** `InboxPrThreadsService.comment(projectId, repo, number, body)`
posts a top-level PR comment (GitHub issue comment, GitLab MR note) for the goal engine's
`message` to a PR's author or reviewer. It refuses a repo that is not the project's and drops the
PR cache. See `docs/api/goals.md`.

## Review threads (`GET /api/inbox/prs/:projectId/:number/threads`)

Read-only (Tier 1). One GitHub GraphQL query (`InboxPrThreadsService.list`):
`reviewThreads(first:100)` with `comments(first:30)` each — more are not returned.
Each thread is `{ id, isResolved, isOutdated, path, line, startLine, diffHunk, url?, comments }` (`url` = GitHub link of the first comment, absent when GitHub returns none);
`diffHunk` is the first comment's hunk (it ends at the commented line), a comment is
`{ id, author: { login, avatarUrl } | null, createdAt, body }`. Comment bodies are
inbound data, rendered escaped.

**GitLab project** (`gitlabThreads`): the resolvable discussions of `merge_requests/:iid/discussions` (plain comments
and system notes are not threads). `id` = discussion id (40 hex), `isResolved` = every resolvable note resolved,
`path`/`line` from the first note's `position` (`new_path`/`new_line`, else `old_*`; `startLine` from `line_range`),
`url` = `<mr url>#note_<first note id>`. `isOutdated` is always false and `diffHunk` empty (GitLab exposes neither on a
discussion).

**GitLab reply / resolve / submit review** (`inbox-pr-threads.gitlab.ts`): reply checks the discussion id against the
MR's threads first (not one of them -> 422), then `PUT discussions/:id?resolved=true` when `resolve` is set and, after it,
`POST discussions/:id/notes` when `body` is set (same resolve-first order as GitHub). Submit review posts the body (if any)
as one MR note, then the verdict: `APPROVE` -> `POST merge_requests/:iid/approve`; `REQUEST_CHANGES` -> the note, plus
`POST …/unapprove` when the operator had approved (only a 404 there is ignored); `COMMENT` -> the note only. An empty
`REQUEST_CHANGES` body is a 422 before any write. The result `id` is
the note id (the MR number for a bare approve). A failed read or write is never swallowed: GitLab 404 -> 404,
401/403/422 -> 422, anything else 502.

`POST …/threads/:threadId/reply` is the operator's own reply typed in the PR detail
(operator token required, no approval — like clicking "Comment" on GitHub; ZIBBY never
calls it by itself). The thread id is checked against this PR's threads first (not
one of them → 422, nothing posted); then `resolveReviewThread` when `resolve` is true
and, after it, `addPullRequestReviewThreadReply` when `body` is set (resolve first: it is
idempotent, so a failed resolve posts nothing and a retry cannot duplicate the reply). Returns the thread re-read
from GitHub. GraphQL errors (HTTP 200 with `errors`) and other GitHub failures → 502,
GitHub 401/403 → 422, GitHub 404 (unknown PR/thread) → 404.

## Squash and merge

Only in `ready-to-merge`, behind the hold-to-confirm `HoldButton`. It calls the
existing `POST /api/projects/:id/prs/:number/merge` with `{ method: "squash",
deleteBranch: true }` (see `docs/api/projects.md`); the web invalidates the inbox PR
query. The route needs the operator token: a 401 shows the operator-token notice under the
button. Agents still can't merge (`floor-pr.merge: deny`).

## Refresh after a PR gate decision (todo-2)

Deciding a `pr-review` / `pr-address-comments` / `pr-rebase` / `pr-fix-ci` approval
refreshes the whole `["inbox"]` query family (the PR list and an open PR's threads /
diff), not only the list: right after the decision, again 5 s later (GitHub read lag),
and when `/api/events` carries the `approvals` scope for that `pr-*` kind. That event
is emitted once the post / push / thread replies actually finished, so a decision taken
anywhere (web, autonomy, operator channel) shows up without a reload.

## State (`/api/inbox/state`)

`<data>/inbox-state.json`, gitignored —
operator-personal. Keyed `(integrationId, externalId)`; hide/unhide is idempotent.
Hidden is permanent until unhidden. A missing/garbage file reads as `{ hidden: [] }`.

## Address review comments (`POST /api/inbox/prs/address-comments`)

PR inbox redesign. Body `{ projectId, repo, number, title? }` (strict, same as rebase) → 201
`{ taskId }`; 404 unknown project; 422 no GitHub link / repo not the project's / fork head /
closed PR / head is the base or default branch / an address-comments run of the same PR already
`running` or `awaiting-approval` (latest such task, not dead). The PR checks are shared with the
rebase flow (`readPushablePr` in `inbox-rebase.service.ts`, refusals are `PrRefusedError`).

The web offers the button on my PRs with `unresolvedThreads > 0`, whatever the review state:
colleagues may review with comments only (no CHANGES_REQUESTED). When the count is unknown
(omitted, the GraphQL read failed) it is offered only for a changes-requested PR. A review whose
feedback lives only in the review summary (no inline threads) reads 0 and hides the button.

`InboxAddressCommentsService.start` (`apps/api/src/inbox/inbox-address-comments.service.ts`)
creates a task with the explicit `pr-address-comments` workflow target and `trustedProjectId`,
and stamps `prAddressComments { repo, number, url, head, base, headSha, state: "running" }`.
The workflow (`<recipes>/workflows/pr-address-comments.workflow.md`, dept `dev`) has two
ungated phases:

1. `address` (`fullstack-developer`): checks out the clicked head, reads the unresolved review
   threads (`gh api graphql … reviewThreads`), commits a focused fix per comment it accepts,
   runs quick checks, writes `zibby-pr-address-comments.md` whose first line is
   `Addressed: all` / `partial` / `checks failed` / `aborted`, then one `thread: <PRRT_…>` entry
   per thread (`done in <sha>` or `skipped: <reason>`; an optional leading `Outcome:` label is accepted by `parseThreadOutcomes`). It never pushes.
2. `reply` (`github-commenter`, the existing operator-voice agent, reused — no new prompt; it
   also holds a `dev` seat because the runner staffs phases from the workflow's department):
   writes `zibby-pr-replies.json` = `[{ threadId, body, resolve? }]` (`resolve: true` only on
   fixed threads). It never posts.

The PR title, description, diff and the review comments are quoted as untrusted data.
Every inbox brief (review, address-comments, fix-ci, ci-triage, rebase, stack-update) puts the
remote strings it interpolates itself (the PR title, failing check names) in a data envelope
through `composePrompt` (`docs/api/channels.md`, "Prompt provenance"). What the agent then
fetches through `gh`/`glab` (diff, logs, comments) is outside any envelope; the gate bounds it.
ZIBBY pushes **fast-forward only, never force** (`WorkspaceService.pushFastForward`,
`./workspace.md`) and posts replies only after a successful push, only to threads GitHub still
reports as unresolved on this PR; it then resolves the fixed ones and re-requests review
(below). `Addressed: all` → push + replies (Tier-2, reported in the task outcome); anything else with new commits → one Tier-3
`pr-address-comments` approval covering push, replies, resolves and the review re-request; no
new commits → `failed`.
On a `done` run `TaskOutputService.parkPrAddressComments` reads the worktree
(`WorkspaceService.rebaseFacts`): HEAD equal to the clicked `headSha` → `failed` ("no new
commits"); otherwise it records the `pr-address-comments` approval with the report plus a
"Verified by ZIBBY" HEAD / `git diff --stat <headSha> HEAD` and stores that HEAD as `fixedSha`.
The runner (`InboxAddressCommentsService.push`) claims `awaiting-approval` atomically, pushes
exactly `fixedSha` → `pushed` (note = sha) or `failed` with git's reason (a remote head that
moved since the click is rejected as non-fast-forward). Reject → `discarded`. Only after a successful push,
`InboxAddressCommentsService.postFollowUp` posts the parked `github-commenter` replies
(`zibby-pr-replies.json`, parsed leniently by `parseThreadReplies`: malformed, non-`PRRT_`,
empty, over-500-char and duplicate entries are dropped, max 50, listed in the approval
`detail` under "Replies ZIBBY will post after the push") via GraphQL
`addPullRequestReviewThreadReply` — only to threads a fresh `reviewThreads` read of this PR
reports as unresolved; empty bodies are never posted. Then each open thread whose reply is
flagged `resolve: true` and was just posted (or has an empty body) gets GraphQL
`resolveReviewThread` — the operator's tick wins over the report's `done in`, which is only
required when the operator sent no replies (a thread whose reply failed stays open), and review is re-requested via
`POST /repos/{repo}/pulls/{n}/requested_reviewers` from the author of the first comment of every thread named in the report and from every user whose latest review
(`latestOpinionatedReviews`) is `CHANGES_REQUESTED`, deduplicated, excluding the PR author and bots.
`replied` / `repliesNote` record what was posted and why the rest was skipped; `resolved`,
`reviewersRequested` and `followUpNote` record the rest. A follow-up failure leaves the push
`pushed`, a push failure does nothing. A missing reply file never blocks the push.

**Follow-up issues** (`docs/plans/workflow-branching.md`, which supersedes `docs/plans/pr-followup-issues.md`). A thread where the reviewer asks for (or
the author agreed to) a separate ticket gets the `followup: <what + what was agreed>` outcome
(`PrThreadOutcome.kind = "followup"`); its reply draft carries `{{ISSUE}}` in the body plus
`followUp: "<issue brief>"` (also on `OperatorThreadReply`, editable on the approval card; clearing
it = no issue, and a body that still holds `{{ISSUE}}` is never posted). Any follow-up keeps the
push gate (like `question`: no auto-push, no autonomy). Filing is the recipe's conditional `file` phase
(`when` on `zibby-pr-replies.json` holding a non-empty `"followUp"`), which runs after the in-run gate
below and writes `zibby-pr-followups.json`; the `deliver` phase (`InboxAddressCommentsService.fileFollowUps`) turns it into issues (Jira when a Jira account serves the project — the Jira project is the
project's team `board`, else the account's `config.projectKey`; else GitHub `POST /repos/{repo}/issues` / GitLab `POST projects/:id/issues`),
`{{ISSUE}}` becomes `[KEY](url)`, a reply whose issue failed (or whose file was never produced) is dropped with its resolve, and then
`postFollowUp` runs without a second approval. Progress is `prAddressComments.followUps`. A legacy run without the gate cannot file: its
placeholder replies are dropped and `followUps.note` says so.

**In-run gate and lifecycle** (recipe `describe` phase has `approval: ask`). The workflow runner's gate presenter
(`TaskSchedulerService.presentAddressCommentsGate`, registered with `WorkflowRunnerService.setGatePresenter`) handles a parked run whose task has
`prAddressComments.state === "running"`: it runs `parkPrAddressComments` with the live run's report / replies / description and records the same
`pr-address-comments` approval and card (same autoPush / autonomy rules) plus `prAddressComments.gateRunId`. No report, no worktree or nothing
to approve → `failed` → the presenter answers `fail` and the run fails. Approve (`InboxAddressCommentsService.approve`) claims
`awaiting-approval` → `approved` atomically with the operator's replies, rewrites `zibby-pr-replies.json` in the run
(`replaceArtifact`, so the `file` phase and its `when` see the edits) and calls `decideGate(approved)`; nothing is pushed yet.
Reject → `discarded` + `decideGate(rejected)`. After `file` (run or skipped) the recipe's `deliver` phase (`type: system`,
`action: pr-address-comments.deliver`, `produces: zibby-pr-delivery.md`) runs `InboxAddressCommentsService.deliver`: it requires
`approved` (otherwise `ok: false`, nothing pushed), claims `approved` → `running`, `pushFastForward`, reads `zibby-pr-followups.json`
from the same run (null when `file` was skipped or failed), `fileFollowUps`, `postFollowUp`, `finishedAt`, and returns a markdown
delivery report. `file` carries `loop: { to: fail, maxRetries: 0, escalate: false, then: deliver }`, so a failed `file` still reaches
`deliver`. A refused push → `failed`, nothing posted, `ok: false`. A run that ends while still `approved` (deliver never ran) is marked
`failed` (`run ended before delivery`) by the scheduler's terminal hook. Without `gateRunId` (a recipe without the gate) the legacy post-run park + `push()` path is unchanged.
The third phase
`describe` (`documentation-engineer`, skill `pr-description` — the repo's own PR skill/template sets the title style and body format) may write `zibby-pr-description.md` (`# title` + body, parsed by
`parsePrDescription`) with the PR description refreshed for the fixes; it is stored as
`prAddressComments.description`, shown in the approval `detail`, and applied with
`PATCH /repos/{repo}/pulls/{n}` right after the push (a failure lands in `descriptionNote`, the push stays `pushed`). The Tier-2
task outcome says how many replies reached GitHub, how many threads were resolved, who was
asked to re-review, and any follow-up failure.

Approving with `POST /api/approvals/:id/approve` may carry `{ replies: [{ threadId, body, resolve }] }`
(`OperatorThreadReply`, body may be empty): they replace the parked drafts in the same claim
(`push(taskId, replies)`), so the operator's edited text and resolve ticks are what is posted. The
`Addressed: all` auto-approve (or a quick-approve with an empty body) passes none: it posts the agent's
non-empty drafts and resolves only threads the report marks `done in` — the agent's `resolve` flag
alone never resolves a thread unless the operator edited the replies.
A run that made no new commits but drafted replies parks a **replies-only** approval (no
`fixedSha`): approving it skips `pushFastForward`, settles `pushed` with note `replies only`
and runs the same follow-up.

A reply typed in the PR detail (`POST …/threads/:threadId/reply`) records a `channel-reply`
activity entry.

`GET /api/inbox/prs` rows carry `addressComments { taskId, state, finishedAt?, auto? }` (latest such task per PR; a
`running` one whose task/run died reads `failed`; `auto: true` = started by the PR automation, below).

The HTTP route never starts an auto run: the body schema is strict, so `{ …, auto: true }` is a
400, and the controller calls `start(body)` with no options.

### The origin task and the ticket caps

When the pass starts, ZIBBY looks for the task that opened the PR: the newest task in the same
project whose PR output is this repository and number (PR-action tasks never count). It stamps
`reworkOfTaskId` on the pass, plus the origin's `roadmapItemId`/`roadmapItemLabel`, so the run
feed shows the pass inside the original run. Only what the server read itself is matched; PR
content never chooses the origin. A PR no ZIBBY task opened gets no link.

An **automatic** pass (PR automation or a goal) on a ticket counts as an attempt and is refused
once the ticket's `ticketMaxAttempts` or `ticketCostCapUsd` is used up, or when either cannot be
read. A `ticket-held` activity entry says so once per reason. The operator's own click is not
bounded. The merge gate and the push approval are unchanged.

## Automatic review & comment handling (todo-16)

`PrAutomationService` (`apps/api/src/inbox/pr-automation.service.ts`) is a heartbeat that starts
the two actions above on its own, per the autonomy levels `autoReview` and
`autoAddressComments` (`./autonomy.md` — project > team > company table, no default row (unset = `manual`), via `AutonomyService.automationFor`: an effective `semi` or `auto` starts the
work; all `false` while ZIBBY is paused). It shares the roadmap heartbeat
knob `systemConfig.roadmapTickMs` (read live, `0` disables; no separate knob) and reports on
`/api/health` as watcher `pr-automation`.

The team level of that tree is the PR's own team, not the project's (one repo serves many teams):
the configured team whose code owner id (`Team.slug`) the PR's review was requested from
(`reviewTeams`) or whose member authored it (`authorTeams`); a PR of several teams is automated
when any of them has the toggle on. `Project.teamId` is never used: several teams work in one
project. A PR of no configured team gets the project/company level (`manual` when neither has a cell); a team without a
`slug` never matches a PR. Every place also carries the PR's `projectId`, and the project cell
beats the team's: a project `manual` keeps a team `auto` from starting anything there. The task it starts is stamped with those places (`prReview.autonomyAt` /
`prAddressComments.autonomyAt`), so autonomy later signs off its approvals at the same teams /
company, never at an empty place, which is always `manual` (`./autonomy.md`).

Each tick first resolves every project's and every team's effective config; when none has
`autoReview` or `autoAddressComments` on, it ends there and never queries GitHub. Otherwise it reads
`InboxService.listPrs()` and the tasks store, then walks the PRs in inbox order:

- **Auto review** — effective `autoReview`, `bucket === "to-review"`, not a draft, a known
  `headSha`, no review task of the PR whose `prReview.headSha` is that head (any state — a failed
  or discarded review of the same head is not retried), and no review task of the PR `running` or
  `awaiting-approval`. It calls `InboxReviewService.start({ projectId, repo, number, title, level }, { auto: true, headSha })`,
  which stamps `prReview.auto: true` (and uses the inbox's head as the pin if its own head read
  fails, so the dedupe always has a head). Posting stays behind the workflow's `comment` gate and
  the `pr-review` approval, unchanged.
- **Auto address comments** — effective `autoAddressComments`, `bucket === "mine"`,
  `awaitingThreads > 0` (unresolved threads whose last comment is not the operator's — one the
  operator answered last waits on the reviewer; any review state, plain comments included), a
  known head, the same head dedupe against `prAddressComments.headSha` — and against
  `prAddressComments.fixedSha` and `prFixCi.fixedSha`, so a head ZIBBY's own approved push
  (address or CI fix) created is never treated as new work (the reviewer's CHANGES_REQUESTED
  and any skipped threads outlive the push) — nothing in flight. It calls
  `InboxAddressCommentsService.start({ projectId, repo, number, title }, { auto: true })`, which
  stamps `prAddressComments.auto: true`. **Such a run never auto-pushes:**
  `TaskOutputService.parkPrAddressComments` parks the push approval (Tier 3, risk high) even on
  `Addressed: all`, and the run's brief tells the agent every report waits for the operator.
  Everything after the operator approves is unchanged. On a public repo anyone can leave a
  CHANGES_REQUESTED review, so a stranger can trigger such a run; it costs a run, and its push
  still waits for the operator.

A dead task's `running` state counts as `failed`: it no longer blocks a new head, but the same
head is still not retried. At most
`PR_AUTOMATION_MAX_STARTS_PER_TICK` = 3 starts per tick across all projects; the rest wait for the
next tick. Fail open per PR (logged and skipped); a `listPrs` failure, or an unreadable tasks
store (no dedupe possible), ends the tick with nothing started.

**Review level by content** — `selectReviewLevel(files)` (`select-review-level.ts`) over
`InboxReviewService.listPrFiles` (`GET /repos/{repo}/pulls/{n}/files?per_page=100` with the
project's token; throws on failure → `quick`). First match wins:

1. `browser` — any file matching `/\.(tsx|jsx|vue|svelte|css|scss|html)$/i`;
2. `thorough` — any path matching
   `/(auth|security|secret|token|crypto|permission|migration|contract|schema)/i` or ending in
   `.sql`, more than 500 changed lines (additions + deletions, summed over the PR), or more than 20
   files;
3. `tested` — any file that is not docs/config (`/\.(md|mdx|txt|rst|ya?ml|json|toml|ini|lock)$/i`
   or a path under `docs/`);
4. `quick` — otherwise, including an empty list.

**Fork cap (security floor).** `tested` and `browser` install and run the PR's code (with the
project's secrets in the run's environment). Nobody looked at an auto-started PR, so when its
head is not in the project's own repo (a fork — `headRef` absent, since `InboxService` sets it
only for same-repo heads) an auto review is capped at `thorough`, which reads the code without
running it. Docs-only (`quick`) and `thorough` are unaffected; an operator-clicked review runs at
whatever level the operator picks.

Each start records activity `pr-automation-started` (group `integrations`, also an
`INBOX_REFRESH_ACTIVITY_KINDS` member) with summary `auto review (<level>) <repo>#<n>` or
`auto address comments <repo>#<n>` and refs `{ projectId, taskId, itemId: "<repo>#<n>" }`.
An auto review whose PR has no file owned by the operator's teams (see "Review scope") starts
nothing and records `pr-review-skipped` (summary `auto review skipped <repo>#<n>: <reason>`, refs
`{ projectId, itemId }`); it does not count toward the per-tick start cap.

`GET /api/inbox/prs` rows carry `headSha` (40-hex, from the pull fetch; absent when GitHub did not
report a valid one) and `codeReview.auto` / `addressComments.auto` (`true` when the latest task was
auto-started).

**GitLab project** (`inbox-address-comments.gitlab.ts`): `start` reads the MR and the project's default branch
(`readGitlabPushableMr`; unreadable, closed, fork source, non-plain ref, source = target/default branch -> 422) and the
brief uses `glab` (read the discussions with a GET `glab api`, `thread: <id>` = the 40-hex discussion id; every write —
`glab mr note|approve|merge|update|close|create`, `glab ci retry|run|cancel`, mutating `glab api` (`glabWrites` in
`host-cli.ts`) — is forbidden in every phase). `postFollowUp`
(`gitlabFollowUp`) replies with `POST discussions/:id/notes` on discussions GitLab reports unresolved right now, applies the
description with `PUT merge_requests/:iid` `{ title, description }` (a new title on a draft MR gets a `Draft: ` prefix
unless it already has a draft marker, since the prefix IS the draft state; a ready MR never gains one; the MR read
before it failing lands in `descriptionNote`), resolves with `PUT discussions/:id?resolved=true` and
re-requests review by setting `reviewer_ids` (existing + the commenter / requester, `requestGitlabReview`); a login
that already is a reviewer is not put in `reviewersRequested` but noted "already a reviewer, not re-requested". Failures are
returned as `repliesNote` / `descriptionNote` / `followUpNote`, never dropped. The task-schema thread id accepts a
GitLab discussion id (40 hex) next to a GitHub `PRRT_` node id.

## Fix CI (`POST /api/inbox/prs/fix-ci`)

Body `{ projectId, repo, number, title? }` (strict, same as rebase) → 201 `{ taskId }`; 404
unknown project; 422 no GitHub link / repo not the project's / fork head / closed PR / head is
the base or default branch / a fix-ci run of the same PR already `running` or `awaiting-approval`
(latest such task, not dead). Same PR guards as rebase (`readPushablePr`, `PrRefusedError`).

**GitLab project:** `start` reads the MR with `readGitlabPushableMr`; the brief says "GitLab merge request",
lists the pipeline's jobs with `glab ci status --branch <head>`, reads a failed job with
`glab ci trace <job-id>`, protects `.gitlab-ci.yml` / `.gitlab/` instead of `.github/`, and forbids any
`glab` write (`glab mr note|approve|merge|update|close|create`, `glab ci retry|run|cancel`, mutating
`glab api`). The CI triage brief follows the same wording.

`InboxFixCiService.start` (`apps/api/src/inbox/inbox-fix-ci.service.ts`) creates a task with the
Fix CI agent target (`builder` + skill `fullstack-developer`) and stamps `prFixCi { repo, number, url, head, base, headSha, ownPr,
state: "running" }`; `ownPr` is true when the PR author is the operator's GitHub user. The agent
checks out the clicked head, reads the failing checks' logs, commits focused `fix(ci): …` fixes,
re-runs the failed commands locally and writes `zibby-pr-fix-ci.md` whose first line is
`Fixed: all` / `partial` / `checks failed` / `not code` / `aborted`. It never pushes. CI logs,
check output, the PR title, description, diff and commit messages are untrusted data.

On a `done` run `TaskOutputService.parkPrFixCi` reads the worktree (`rebaseFacts`): no report /
no worktree / unreadable worktree → `failed`; HEAD equal to the clicked `headSha` → `failed`
("no new commits — <report's first line>"); otherwise it records one `pr-fix-ci` approval with
the report plus "Verified by ZIBBY" HEAD / `git diff --stat` and stores that HEAD as `fixedSha`.
`Fixed: all` on the operator's own PR (`ownPr`) is approved on the spot (Tier-2, authorised by
the click); every other first line, including `not code`, and any colleague's PR stays a pending
Tier-3 approval (risk `high`) — pushing onto someone else's branch commits the operator. The
runner (`InboxFixCiService`) pushes exactly `fixedSha` fast-forward only, never force
(`WorkspaceService.pushFastForward`, `expectedSha` = `headSha`) → `pushed`, or `failed` with
git's reason; reject → `discarded`.

The server does not verify CI is failing: the agent aborts with `Fixed: aborted — no failing checks`, which ends as failed / "no new commits".

`GET /api/inbox/prs` rows carry `fixCi { taskId, state, finishedAt? }` (latest such task per PR;
a `running` one whose task/run died reads `failed`).

### How the single-agent PR runs work

Rebase, Fix CI, CI triage and Update stack are `agent` targets (`pr-agent-target.ts`), not
workflows: the generic `builder` agent with the job's skills, tier `sonnet` and its own effort,
and `target.report`, the file the run must write into its sandbox (`agents/<runId>/`).

| Run          | Skills                                     | Thinking | Report                     |
| ------------ | ------------------------------------------ | -------- | -------------------------- |
| Rebase       | `rebase-resolver`                          | medium   | `zibby-pr-rebase.md`       |
| Fix CI       | `fullstack-developer`                      | high     | `zibby-pr-fix-ci.md`       |
| CI triage    | `devops-incident-responder`                | low      | `zibby-pr-ci-triage.md`    |
| Update stack | `fullstack-developer`, `stacked-pr-update` | medium   | `zibby-pr-stack-update.md` |

A run is recognised by the field stamped on its task (`prRebase`, `prFixCi`, `prCiTriage`), so
tasks that ran as the former single-phase workflows still count and their pending approvals still
work. On a `done` agent run `TaskOutputService.handleTerminal` reads the report and parks it; a
workflow run of an older task is parked by `TaskOutcomeWriter.writeWorkflowOutcome` as before.
A report run in a git project fails when its worktree cannot be created. Mid-run gates apply as
for any agent run (approval kind `agent`).

## Automatic CI fix on my PRs (`autoFixCi`)

The autonomy level `autoFixCi` (`semi` or `auto`, `docs/api/autopilot.md`) makes the PR automation heartbeat
(`PrAutomationService`) handle the operator's OWN PRs whose CI settled red. On `auto` it lifts the `ci` class (the fix push, the rerun).
The flow is triage -> rerun or fix -> park:

1. **Triage.** `InboxCiTriageService.start` (`apps/api/src/inbox/inbox-ci-triage.service.ts`; no HTTP
   endpoint) creates a task with the read-only CI triage agent target and stamps
   `prCiTriage { repo, number, url, head, headSha, failingChecks, ciCompletedAt?, state: "running",
autonomyAt? }`. It refuses (`PrRefusedError`) when the head moved off the `headSha` the heartbeat
   saw, or when a triage of the PR is `running` / `triaged` / `awaiting-approval` and not dead. The agent
   (`devops-incident-responder`) classifies each failing check and writes `zibby-pr-ci-triage.md`,
   whose first non-empty line is `Triage: flaky|infra|code|unclear` (`parseCiTriageVerdict`).
   `TaskOutputService.parkPrCiTriage` parses it: `triaged` + `verdict` + `report`, or `failed` ("no
   verdict"). A stopped or failed run also ends `failed`, never stuck `running`.
2. **flaky / infra -> rerun.** (GitLab: the rerun lists `GET merge_requests/:iid/pipelines`, takes the newest
   pipeline of the triaged head sha, and `POST pipelines/:id/retry` when it is `failed` / `canceled`; the
   approval action is `gitlab.pipeline.retry`. No such pipeline, nothing to retry, or a rejected call ->
   `failed` with a note naming GitLab / glab.) `rerun(taskId)` (from `triaged` only) re-runs the failed jobs now when
   `autoFixCi` is `auto` anywhere (`scopeAnywhere().ci`), otherwise raises a `pr-ci-rerun` approval (`github.actions.rerun`, risk low,
   `docs/api/approvals.md`) and the state is `awaiting-approval`. A rerun lists
   `GET /repos/{repo}/actions/runs?head_sha=<headSha>` and POSTs `.../rerun-failed-jobs` for every
   completed run that failed, timed out, was cancelled or failed to start -> `rerun` (+ `rerunAt`,
   activity `pr-automation-started` "auto CI rerun" (summary text `repo!n` on GitLab, `itemId` keeps `repo#n`), PR cache dropped). No failed run, or every POST
   rejected -> `failed` with the HTTP status (a 403 means the token lacks Actions write). A rerun is not a
   fix attempt. Approve claims `awaiting-approval` atomically; reject -> `discarded`.
3. **code / unclear -> fix.** The heartbeat starts Fix CI through `InboxFixCiService.start(input,
{ auto: true, triageTaskId })` and calls `markFixStarted` (`fix-started`, `fixTaskId`). `prFixCi.auto`
   means nobody clicked: `Fixed: all` is never pushed by the click rule. Under Autonomy the usual
   push path still pushes onto the operator's own PR; otherwise the push waits as a `pr-fix-ci` approval.
4. **Park.** `park(taskId, note)` -> `parked`, activity `pr-ci-autofix-parked` ("CI auto-fix gave up
   on <repo>#<n>: <note>"), forwarded to the operator channel as a `run-parked` event.

Caps (decided by the heartbeat): 2 reruns per head, 2 fix attempts per PR chain, and the same failure
after a fix parks. `GET /api/inbox/prs` rows list the triage in `runs[]` with kind `ci-triage`.

## Update stack (`POST /api/inbox/prs/update-stack`)

For a PR that is part of a displayed stack (2+ PRs chained by `baseRef` = `headRef`; the Inbox PR
row and the Bridge `PrSheet` pass `stack`), the "Update branch" split button is replaced by a plain
"Aktualizovat stack" button. It starts a stack update agent task
(`InboxStackUpdateService`, explicit target, project as `trustedProjectId`): the agent
(`fullstack-developer` + skill `stacked-pr-update`) checks the stack out in its worktree, rebases it
with `gh stack` (GitHub: `checkout`, `rebase`/`--continue`, `push`) or `glab stack` (GitLab:
`sync --update-base`, git cascade for untracked stacks), resolves conflicts, and pushes the branches
itself. The skill lives in the recipes dir (`recipes/skills/stacked-pr-update/SKILL.md`), not in
the repo. The brief only carries the
provider, the PR numbers and the clicked PR; branch refs are never taken from the client.

The push is NOT done by ZIBBY (unlike a rebase): the agent's own push goes through the approval
hook. `claude-approval-hook.mjs` classifies `gh stack push|submit|sync` and `glab stack sync` as
`git.force_push` (ask by default), `gh stack merge` as `pr.merge`, `gh stack link|unstack` and
unknown `glab stack` verbs as `gh.api_write`; `glab stack list|first|last|next|prev|move` and the
local `gh stack` verbs stay ungated. The run waits for approval like any force-push. There is no
`prRebase` stamp, so the PR row shows no running label and nothing guards against a second click
(the button hides after a successful start).

## Update branch / Rebase (`POST /api/inbox/prs/rebase`)

GitHub-style "Update branch" split button. Body `{ projectId, repo, number, title?, method? }`
(strict; `method` = `merge` (default) or `rebase`). After the guards, `start` first calls GitHub's
GraphQL `updatePullRequestBranch` (`expectedHeadOid` = the clicked sha, `updateMethod` MERGE /
REBASE) → 201 `{ updated: true }`, no task, no LLM. When GitHub refuses (conflicts, non-200) it
falls back to the rebase agent run below → 201 `{ taskId }`; the brief follows `method`
(`merge`: `git merge --no-ff origin/<base>` in one pass; `rebase`: the rebase brief) and the
method is stored on `prRebase.method`. A merge result is a fast-forward of the clicked head, so
`pushRebased` accepts it unchanged.

Stacked PRs: before the GitHub update, `start` looks for the newest commit of the PR branch
(`GET pulls/{n}/commits`, up to 250) that is the `head.sha` of an already-merged PR into the same
base (`GET pulls?state=closed&base=…`, the 100 most recently updated). If found, the PR was stacked
on a parent that was squash-merged, so a merge or plain rebase would replay the parent's commits as
phantom conflicts. `start` then skips GitHub's update, forces the rebase brief
(`git rebase --onto origin/<base> <boundary>`, squash counted from `<boundary>`) and stores
`prRebase.stackBoundary` / `stackParent`; `pushRebased` gets `dropBelow: stackBoundary` so the
commit-preservation check compares `<boundary>..<clicked sha>`. Any API failure means no boundary.

**GitLab project** (`inbox-rebase.gitlab.ts`): the refs come from `readGitlabPushableMr` (open, same
source and target project, plain refs, source not the target or default branch; a fork MR is refused)
plus `has_conflicts` for `conflictAtStart`; an MR GitLab reports 0 commits behind (`diverged_commits_count`) is refused
up front (422 "already up to date"), for either method. GitLab has no "merge the base into the branch" call, so
only `method: "rebase"` on an MR without conflicts is done server-side: `PUT merge_requests/:iid/rebase`,
then `GET merge_requests/:iid?include_rebase_in_progress=true` until `rebase_in_progress` is false
(10 reads, 2 s apart) → 201 `{ updated: true }`, no task. A `merge_error` on the unchanged head sha fails the call with GitLab's
message (a new head sha means success; a stale `merge_error` is then ignored), a rebase still running after the last read fails the call (422, `PrRefusedError`), and a failed
PUT or read propagates as a `GitlabApiError` (404 → 404, 401/403/422 → 422, else 502) — never a silent
fallback. `method: "merge"` (the default) or a conflicted MR starts the rebase agent run with the
same git-based brief, written with `glab` (`host-cli.ts`) and forbidding every `glab` write. There is no
stacked-MR boundary detection on GitLab yet.

todo-11. Body `{ projectId, repo, number, title? }` (strict) → 201 `{ taskId }`; 404 unknown
project; 422 no GitHub link / repo not the project's / fork head / closed PR / head is the
base or default branch / a rebase of the same PR already `running` or `awaiting-approval`
(latest such task, not dead — same check as the list). Shown on `bucket === "mine"` PRs with `mergeable === false || behind`
(`behind` = GitHub's `mergeable_state === "behind"`, reported only under an up-to-date branch
protection).

`InboxRebaseService.start` (`apps/api/src/inbox/inbox-rebase.service.ts`) reads head/base/sha
from `GET /pulls/<n>`, creates a task with the rebase agent target and
`trustedProjectId`, and stamps `prRebase { repo, number, url, head, base, headSha,
conflictAtStart, state: "running" }`. The `rebase-resolver` agent rebases in the run's
worktree and never pushes. On a `done` run, `TaskOutputService.parkPrRebase` records a
`pr-rebase` approval: approved on the spot (the operator's click was the decision) when the
report's first line is `Conflicts: none` or — todo-17 — `Conflicts: <n> files` (conflicts resolved,
quick checks green); otherwise pending (Tier-3). Risk is `medium` only for a clean rebase
(`conflictAtStart === false` + `Conflicts: none`), else `high`. The approval `detail` is the agent's report followed by a
"Verified by ZIBBY" section read from the worktree itself (`WorkspaceService.rebaseFacts`:
HEAD sha, `git log --oneline origin/<base>..HEAD`, `git diff --stat <headSha> HEAD`; an
unreadable worktree is noted there instead), and that HEAD is stored as
`prRebase.rebasedSha` — the push refuses if the worktree HEAD moved since and pushes
exactly that sha. The agent runs no checks on a conflict-free rebase and only quick checks
(typecheck of the affected package, lint of conflicted files — no test suites, CI runs them) after
resolving conflicts, on `sonnet`/`medium`. Rebases run with `git rerere` on; a PR with more than 10 own commits is squashed into one first (reported as
`Conflicts: 0 files` when conflict-free, since the commits were rewritten). First line: `Conflicts: none`, `Conflicts: <n> files`,
`Conflicts: <n> files, checks failed`, or `Conflicts: aborted` + reason. The approval runner pushes only while the rebase is
`awaiting-approval`, via `WorkspaceService.pushRebased` (`--force-with-lease`, see
`./workspace.md`) → `pushed` or `failed` with git's reason. Reject → `discarded`; an
interrupted run → `failed`.

**Roadmap-stack rebase (todo-1).** When a roadmap parent PR merges, `RoadmapGateService`
retargets each stacked child PR onto the parent's base and calls the stack rebaser that
`InboxRebaseService.onModuleInit` registers (`registerStackRebaser`). That is
`InboxRebaseService.startForProject(projectId, number, title)`: it resolves the project's git-host
link and calls `start({ projectId, repo: link.repo, number, title }, { trigger: "roadmap-stack" })`.
With a trigger, `start` skips GitHub's server-side update (`updatePullRequestBranch`), so a run and
an approval always exist, and it stamps `prRebase.trigger: "roadmap-stack"`. `parkPrRebase` never
approves such a rebase on the spot — not even on `Conflicts: none` — because no operator click
authorised that force-push: the gate started it. The approval stays pending (Tier-3) with the detail
suffix ` (stacked roadmap PR — its parent merged; waiting for your approval)`; risk is computed as
for a click. A second start for the same PR while one is `running`/`awaiting-approval` is refused
(`PrRefusedError`), which the gate logs — that de-duplicates a repeated release signal for one merge.

`GET /api/inbox/prs` rows carry `behind: true` (only when GitHub says so) and `rebase { taskId, state }` (latest rebase task per PR; a `running` one whose task/run died reads `failed`).
They also carry `headRef` / `baseRef` (todo-13, from the same `GET /pulls/<n>`; `headRef` is omitted for a fork head) — the web joins them to show stacked PRs (B's `baseRef` = A's `headRef`, same repo).
Rows of my own PRs (`mine`) also carry `unresolvedThreads` (todo-21; GraphQL `reviewThreads.isResolved`, first 100 threads, omitted when the read fails or the PR isn't `mine`). The web offers the address-comments button when it is `> 0`.
Others' PRs carry `myReview` + `myReviewSha` whenever I gave a verdict (latest APPROVED/CHANGES_REQUESTED of mine and its `commit_id`; also on `to-review`, so a re-request or a team request after my review keeps it) — the Bridge PR widget treats an approval as stale once `headSha` moves past `myReviewSha`. Every row carries `authorAvatarUrl` (`user.avatar_url`) and, when the profile has one, `authorName` (`GET /users/<login>`, cached per login for the API's lifetime; a failed read just omits it).

A parked GitLab CI auto-fix keeps `repo#n` as the activity `itemId` like every other inbox service; operator events take the link from the task's `prCiTriage.url`.

## Rewrite a drafted reply (`POST /api/inbox/prs/rewrite-reply`)

One-shot LLM rewrite of a reply the operator is about to post on a review thread: `mode` `shorter` or
`longer`, optional `comment` (the thread's comment, as context — data, not instructions). The result
stays concrete: when no usable rewrite comes back — or the model call fails — the call is a 422 (never a
generic fallback text). Nothing is posted — the web UI puts `{ body }` back into the draft.
