# Projects (the target-directory registry + per-project services)

<!-- Reviewed 2026-07-29 (roadmap-sync-mine arc): the projects change this session
was test-fixture-only (the now-required `GitHubConfig.username` in
project-pr.service.test.ts); ProjectPrService behaviour is unchanged. This doc
remains accurate. -->

<!-- Reviewed 2026-08-08 (get_status hang fix): added a request timeout to
`listOpen` (see the "GitHub PRs" section below) — the fix for a slow
briefing/`get_status` chat response caused by Release's unbounded, fully
sequential PR enrichment. `merge`/`getPr`/`isMerged` are untouched. -->

The catalog of target directories agents, skills and workflows run against.
A project is a **registry entry** (`_projects.json`), not files of its own —
deleting a project removes only the registry record, never the files it
points at on the host. The module also owns everything that hangs off a
project: per-machine clone resolution, run secrets, a vault grounding mirror,
GitHub PR overview/merge, and (Phase 70/72) the
company-merged "effective" context.

## Pieces

| Piece                   | File                                                                            | Role                                                                      |
| ----------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Contract                | `libs/contracts/src/projects/project.schema.ts`                                 | `ProjectSchema` + profile/budget/identity sub-schemas                     |
| Contract                | `libs/contracts/src/projects/projects.contract.ts`                              | `projectsContract` — CRUD + 9 sub-resources                               |
| Contract                | `libs/contracts/src/projects/project-pr.schema.ts`                              | `ProjectPrSchema`, merge request/result shapes                            |
| Contract                | `libs/contracts/src/projects/resolved-project-context.schema.ts`                | `ResolvedProjectContextSchema` — the wire shape of the merged view        |
| Registry storage        | `apps/api/src/projects/projects.storage.service.ts`                             | `ProjectsStorageService` — JSON-manifest CRUD, logo asset externalization |
| Categories              | `apps/api/src/projects/project-categories.storage.service.ts`, `.controller.ts` | project taxonomy, `/api/projects/categories`                              |
| Controller              | `apps/api/src/projects/projects.controller.ts`                                  | implements `projectsContract`                                             |
| Errors                  | `apps/api/src/projects/projects.errors.ts`                                      | 6 typed errors (see below)                                                |
| Local-clone resolution  | `apps/api/src/projects/project-local.service.ts`                                | `ProjectLocalService` — per-machine path/clone resolution (Phase 76/77)   |
| GitHub PRs              | `apps/api/src/projects/project-pr.service.ts`                                   | `ProjectPrService` — list-open + operator-triggered merge (Phase 78)      |
| Vault mirror            | `apps/api/src/projects/project-vault.service.ts`                                | `ProjectVaultService` — writes a grounding note per project               |
| Secrets                 | `apps/api/src/projects/project-secrets.store.ts`                                | `ProjectSecretsStore` — write-only per-project secret env vars            |
| Attribution             | `apps/api/src/projects/project-matcher.ts`                                      | `matchProject` — deterministic task→project attribution (Phase 8.1)       |
| Company merge (service) | `apps/api/src/projects/resolved-project.service.ts`                             | `ResolvedProjectService` — the DB-facing merge seam (Phase 70)            |
| Company merge (pure)    | `apps/api/src/projects/resolved-project.helpers.ts`                             | pure merge rules: `mergePeople`, `mergeBudget`, `mergeIntegrationsByKind` |
| Modules                 | `apps/api/src/projects/projects.module.ts`, `resolved-project.module.ts`        | wiring, see "Module graph" below                                          |

## Data model (`ProjectSchema`)

```typescript
{
  id: string;                 // filename-safe (reuses AgentIdSchema)
  name: string;
  path?: string;               // host root dir — OPTIONAL (Phase 98); falls
                                // back to <cloneRoot>/<id> when absent
  desc?: string;
  category?: string;
  checks?: string[];           // workflow verify-phase commands, joined with &&
  budget?: ProjectBudget;      // run-count + USD caps, per day/week/month + concurrency
  env?: Record<string, string>;// NON-secret env injected into this project's runs
  plugins?: string[];          // Claude Code plugin dirs, one `--plugin-dir` per entry (after the agent's)
  hasSecrets?: boolean;        // computed at read time from ProjectSecretsStore
  logo?: Avatar;                // data URI or bundled /-path; externalized on disk
  identity?: { people?: ProjectPerson[] };
  companyId?: string;           // Phase 68 link — see resolved-project.service.ts
  gitRemote?: string;           // Phase 76 clone source, validated (see below)
  baseBranch?: string;           // integration branch: runs are cut from origin/<it>, PRs/MRs target it; absent = remote default; PATCH `null` clears
  web?: { url: string };        // TODO 13 web-project marker; http(s) only — gates `requires: ["web"]` workflows
  healthCheck?: { url: string; intervalSec: number }; // TODO 11 — polled health URL, http(s) only, 30–3600 s (default 300); see project-health.md
  ciIgnoredChecks?: string[];    // check-run names the PR inbox ignores for CI state (max 50 × 1–200 chars); exact case-insensitive match, `/regex/` = case-insensitive regex (invalid → matches nothing)
}
```

`ProjectBudgetSchema` is `.strict()` (an unknown key can never smuggle in a
fifth knob): `dailyRuns`/`weeklyRuns`/`monthlyRuns`, `maxConcurrent` (optional positive
int — this project's own cap on runs in flight at once, on top of the global
`maxConcurrentRuns`; see [tasks.md](./tasks.md) → _Run slots_), and
(Phase 12) `dailyCostCapUsd`/`weeklyCostCapUsd`/`monthlyCostCapUsd` — priced
off accumulated `costUsd`, not a run count. See `docs/api/budget.md` for the
enforcement side. `wipLimit` and `ticketMaxAttempts` (positive ints) and
`ticketCostCapUsd` (positive USD) are the roadmap gate's limits
([roadmap.md](./roadmap.md) → _WIP limit and ticket caps_). They merge with the company
default like every other knob, and raising or removing one needs the operator token.
`maxConcurrent` is live again (it was dropped for a while under
staffing-driven capacity; that design was superseded by `docs/plans/remove-employees.md`).

`isValidGitRemote` (also re-exported as `apps/api/src/shared/git-exec.ts`'s
`validateRemote`) is a fail-closed allowlist against clone-remote command
injection (CVE-2017-1000117 class): only `https://`, `ssh://`, or scp-like
(`user@host:path`) forms, rejecting a leading `-` (argv/option injection),
`ext::` (git's arbitrary-command transport), `file://`/bare paths, `git://`,
and — checked against the authority split on the **last** `@` (not the first,
which a second `@` could exploit) — any user/host segment itself starting with
`-`. Enforced both at clone time (`ProjectLocalService.clone`) and on every
disk read (`ProjectSchema.gitRemote.refine`), so a hand-edited malicious value
on disk is caught before any run tries to clone it.

`CreateProjectSchema` = the full entity minus `hasSecrets`. `UpdateProjectSchema`
makes everything but `id`/`hasSecrets` optional, and re-widens `companyId`/`teamId`/`logo`/`healthCheck`
to accept an explicit `null` — the JSON-PATCH-can't-express-"unset" problem: a
present `null` means "clear the link/logo/health check", an absent key means "leave it".

## `ProjectsStorageService`

Single JSON manifest (`_projects.json`), same shape/atomicity/backfill pattern
as `CompaniesStorageService` (see `docs/api/companies.md`) — sorted by id,
atomic temp-file+rename writes, schema-invalid entries dropped rather than
failing the whole listing, `people[].id` backfilled on read.

Phase 113 adds **logo asset externalization**: an uploaded `data:image/*`
logo is written to `<dir>/assets/<id>.<ext>` on disk (`toDiskProject`) and
inlined back to the full data URI on read (`inlineLogoRef`) — the wire entity
always carries the full data URI or a bundled `/`-path, never the bare
on-disk reference. `onModuleInit` runs a one-shot idempotent sweep
(`sweepInlineLogos`) migrating any pre-existing inline `data:` logo left in
the raw manifest from before this externalization existed.

## System project (the recipes repository)

`system-project.ts` overlays the recipes checkout on `ProjectsStorageService.list()` when
it is a git checkout. Nothing is written to `_projects.json`.

- A registered project with the same real `path` (or, without a path, the same remote as
  the recipes setting) is marked `system: { kind: "recipes", derived: false }`; id, links
  and settings stay. Delete and a change of `path`/`gitRemote` are refused (409).
- Otherwise a derived entry `zibby-recipes` is listed (`derived: true`), path following the
  setting. Delete and any edit are refused (409); creating a project with its id is a 409
  unless it registers the recipes directory itself (which then gets marked). Secrets can
  still be set. Tasks can target it.
- The derived entry starts nothing by itself: no `gitRemote` (no PR/CI polling), no account
  resolves to it (`resolveIntegrations` and `inheritingProjects` skip it, so no issue sync
  or channel routing), and goals with scope `all` and the security scan leave it out.

## Errors (`projects.errors.ts`)

| Error                         | HTTP | Raised when                                                                                                                    |
| ----------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------ |
| `ProjectNotFoundError`        | 404  | unknown id                                                                                                                     |
| `ProjectConflictError`        | 409  | `create` with an id already taken                                                                                              |
| `ProjectNoRemoteError`        | 422  | `clone` with no `gitRemote`                                                                                                    |
| `ProjectAlreadyClonedError`   | 409  | `clone` when already present on this machine                                                                                   |
| `ProjectLocalUnresolvedError` | —    | `resolveForRun`: a named `path` that doesn't resolve, no remote — dispatch fails clearly (a path-less project is not an error) |
| `NoGithubLinkError`           | 422  | `merge`: no resolved git host link (github integration + token, or gitlab integration)                                         |
| `PrNotMergeableError`         | 409  | GitHub reports 405/409 on the merge attempt                                                                                    |
| (no operator token)           | 401  | `POST /projects/:id/prs/:number/merge` without the operator token                                                              |
| `PrUpdateRefusedError`        | 409  | `close` / `setDraft`: GitHub refused the change (PR not open, 403/409/422, GraphQL error)                                      |

## Per-machine clone resolution (Phase 76/77 — `ProjectLocalService`)

`project.path` is the canonical **synced** registry field, but on any one
machine it may not exist (a fresh machine, a not-yet-cloned project). This
service tells the caller what THIS machine sees, and can clone on demand —
`path`/the registry are **never** mutated here, cloning is a local filesystem
side effect only.

- `resolve(project)` → `{ present, isGitRepo, resolvedPath, source, cloneRoot }`.
  `source` is `"path"` (canonical path exists + is a git repo), `"cloneRoot"`
  (a prior clone at `<cloneRoot>/<id>` exists instead), or `"none"`.
- `clone(project)` → 422 without a `gitRemote`, 409 if already present;
  otherwise `validateRemote()` gates the remote (defense-in-depth, the same
  check the schema already enforces) immediately before the **only production
  call site** of `WorkspaceService.clone()`.
- `resolveForRun(project)` (Phase 77) — what a run dispatch (agent/loop/
  workflow) should actually use on this machine: present → use it; absent with
  a `gitRemote` → clone then use it; absent with no remote but `path` is an
  ordinary (non-git) folder → use it directly, no worktree (the pre-Phase-76
  posture); an **abstract** project (neither `path` nor `gitRemote` — just a
  grouping of runs) → `{ path: null, isGitRepo: false }`, runs go sandbox-only
  with no worktree; a project that names a `path` which resolves to nothing
  here and has no remote → throws `ProjectLocalUnresolvedError` rather than
  spawning into a directory that may not exist.

## GitHub PRs (Phase 78 — `ProjectPrService`)

`ProjectPrService.merge` (GitHub and GitLab) goes through the broker (`docs/api/broker.md`) as
`pr.merge`; its callers say who merges (`actor`, `mandate`). `POST /projects/:id/prs/:number/merge`
needs the operator token (401 without it; the web shows the operator-token notice under the
merge button) and is attributed to the operator (`actor: "operator"` on the receipt). The chat
self-API denies the route.

Reuses the CI monitor's GitHub-REST posture (`Bearer` token, 429/403 →
rate-limit error, injectable `fetchImpl` for tests).

- `listOpen(projectId)` — for a GitLab link lists open merge requests through `glab` instead
  (`project-pr.gitlab.ts`: number = iid, url = web_url, author username, source branch, draft);
  otherwise resolves the project's **effective** (company-merged)
  github integration + stored token via `ResolvedProjectService.resolveIntegrations`;
  returns `[]` (never an error) when there's no link/token — a missing
  integration reads as "nothing to show". A real GitHub failure still throws.
  The repo comes from `githubRepoFor`: always the project's `gitRemote` (github.com only),
  never the account's owner or `config.repo`. No resolvable repo reads as no link. `resolveGithubToken` (shared with
  inbox, release, security, review-learning) uses the same helper.
  The request is bounded by `LIST_OPEN_TIMEOUT_MS` (`AbortSignal.timeout`) — this
  feeds Release's merge queue, which in turn feeds the briefing/`get_status`
  chat tool, so a stalled request must not hang that chain.
- `merge(projectId, number, method?, deleteBranch?, sha?)` — **the only merge path in ZIBBY**,
  reached from the operator-triggered controller route and from exactly one autonomous caller:
  the goal engine's `merge` action under an operator-set, token-protected, time-boxed merge
  grant (`docs/api/goals.md` "Merge grant"), which passes `sha` so GitHub refuses a moved head.
  No other scheduler/monitor/runner calls it. 422 with no link, 409 when GitHub reports
  not-mergeable (or the pinned `sha` no longer matches).
- `mergeState(projectId, number)` — the merge grant's fail-closed live read (GitHub only; `null`
  on GitLab): head SHA, `mergeable`, the commit each reviewer's latest approval was given on, a
  current change request, and CI rolled up from check runs + commit statuses.
  Body `{ method?, deleteBranch? }` (Phase 129 P3). With `deleteBranch: true`, after a
  successful merge it reads the PR's head and `DELETE /repos/{repo}/git/refs/heads/{branch}`;
  a fork (head repo ≠ base repo) is skipped, a 422 (ref already gone) counts as deleted.
  The delete never fails the merge: the result carries `branchDeleted` and, when skipped or
  failed, a `note`. Every successful merge fires the `onPrChanged(repo, number)` listeners
  (the PR inbox drops its 30 s cache there; no module cycle).
- `close(projectId, number)` / `setDraft(projectId, number, draft)` (todo-15) —
  `POST /projects/:id/prs/:number/close` and `POST /projects/:id/prs/:number/draft` `{ draft }`.
  Same guard as `merge`: reached only from the operator's click in the PR detail (close behind
  a confirm dialog), denied to the chat self-API (`DENIED_ROUTES`), never called by a
  scheduler/monitor/runner. Close reads the PR first (already closed: no-op, no PATCH, no activity entry; 404 is a refusal), then a REST `PATCH state=closed`; the draft toggle reads the
  PR's `node_id` and runs GraphQL `convertPullRequestToDraft` / `markPullRequestReadyForReview`
  (no-op when already in that state). On success both record an activity entry like merge
  does (`pr-closed` / `pr-draft-changed`, refs `pr-<n>`; nothing on a no-op or refusal),
  return `{ url, state, draft }`, fire `onPrChanged`, and map to 404 / 422 (no link) / 409 (`PrUpdateRefusedError`).
- `getPr(projectId, number)` / `isMerged(projectId, number)` (phase 125e) — one PR's
  live state, for the roadmap gate's merge poll. `getPr` mirrors `listOpen`'s error
  posture exactly (404 → `null`, 429/403 → rate-limit error, other non-2xx → throws).
  `isMerged` wraps it **fail-closed**: unknown, gone, unlinked or rate-limited all
  read as `false`. That is deliberate — this answers "may a dependent roadmap item dispatch now?"
  A gate that guessed "merged" on an unreadable response would release work onto a
  base that does not yet contain its dependency, which is the exact failure phase 125
  exists to prevent.

### The roadmap gate's eager release signal (125e)

`recordMerge` fires `roadmapGate.onMerge(projectId, number)` — an item `awaiting-merge`
on that PR becomes `done` and its project's enqueued items drain.

It is **unawaited and independently `.catch`ed**. Both halves matter: unawaited so the
operator's merge response never waits on roadmap bookkeeping, and separately caught
because an unawaited rejection is invisible to the caller's own `.catch(() => {})` and
would surface as an unhandled rejection. **A roadmap bookkeeping failure must never
present as a merge failure** — by that point the merge has already happened on GitHub,
so reporting it as failed would be a lie the operator might act on.

`ProjectPrService` ↔ `RoadmapGateService` is a genuine provider cycle (RoadmapModule
already needs `ProjectsStorageService`). It is resolved with `forwardRef` on the two
**constructor injections only** — `ProjectsModule` does **not** import `RoadmapModule`;
`RoadmapModule` is `@Global()` instead.

That is deliberate and worth not "tidying up". Adding a `ProjectsModule → RoadmapModule`
import edge closes a **four-file** `require()` cycle (`agents → projects → roadmap →
tasks → agents`), and `forwardRef` cannot help there: it defers _NestJS's_ read of a
module reference at DI-resolution time, but Node still evaluates the underlying `import`
statements eagerly in file order. With four files in the ring, `agents.module.ts` is only
partially loaded when `tasks.module.ts` reads it, and the boot dies on an `undefined`
import rather than anything `forwardRef` can defer. The existing
`ResolvedProjectModule` ↔ `IntegrationsModule` ↔ `ProjectsModule` triangle works because
none of its members reaches back through a fourth file. See
`docs/plans/phase-125/DECISIONS.md` D-009.

## Vault mirror (`ProjectVaultService`)

Fire-and-forget: every `create`/`update` writes (and every `delete` removes) a
Markdown note at `vault/projects/<id>/<id>.md` (a legacy flat `projects/<id>.md` is moved
there), frontmatter-tagged `project: <id>` so grounding's ownership filter scopes it
correctly. An update rewrites only what the mirror generates: the frontmatter keys
`title`, `type`, `id`, `project`, `path`, `desc`, `category`, the `# <name>` title, the
`desc` quote and the `## Team` table at the top. Everything else (extra frontmatter keys,
operator text, distiller links, the [decisions and lessons](./memory.md#decisions-and-lessons)
section) is kept, also inside the generated part: a heading that is not the old title stays, and
so do Team rows that come from neither the old nor the new profile (they follow the generated
rows). A changed row counts as the operator's, so it stays next to the generated one. A note
with CRLF line ends keeps them. Deleting the project deletes the note, lessons included. A note whose frontmatter does not parse is left untouched. It renders the
project's own **raw** `identity.people`, deliberately **not** the company-merged effective
roster (documented as a Phase 70 DEFERRED decision: this is a synchronous side effect of a
plain mutation, and threading an async company lookup through it for advisory grounding
text isn't worth it yet). Failures are swallowed: the registry write always wins.

## Secrets (`ProjectSecretsStore`)

One `<projectId>.json` per project under a separate gitignored directory
(`<data>/project-secrets`), **write-only over HTTP** — the API only ever exposes
`hasSecrets`, never the values, and the store does no logging at all so a
token can't leak through a debug line. Same flat-dir containment
(`resolveSafeFile` + the agent id regex) and atomic write as the integrations
credentials store. Files are written `0600` and the directory is `0700`; every write (and
boot) also tightens an existing wider file or directory, no migration needed. Agent runs are
denied reads of the directory by the approval hook (`docs/api/approvals.md`).

## Task attribution (`project-matcher.ts`)

`matchProject(projects, { text?, paths? })` — pure, deterministic, **no LLM
call** (budget enforcement must be token-free and reproducible):

1. A `paths[]` entry under a project's `path` wins — longest-prefix match (the
   most specific containing project).
2. Else a whole-word match of a project `id`/`name` in `text`, diacritics-folded
   (Czech names match unaccented text), longest name wins ties.
3. Else `null` — unattributed, never queues, no per-project budget applies.

## Company-merged effective context (Phase 70/72)

`ResolvedProjectService` (DB-facing) + `resolved-project.helpers.ts` (pure,
independently unit-tested) compute a project's EFFECTIVE people/budget/
integrations by merging its linked company's data with its own **at read
time** — never persisted, never copied. A dangling/absent `companyId` degrades
to the project's own raw data at every merge, no special-casing needed.

- `mergePeople` — company roster first; a project person matching one
  (`samePerson`: by `id` if both sides have one, else case-insensitive name)
  **overrides** it field-by-field; an unmatched project person is added.
- `mergeBudget` — field-level: every field the project set wins, unset fields
  inherit the company's.
- `mergeIntegrationsByKind` — a `kind` the project itself has is entirely
  **owned** by the project's own integration(s) of that kind (company's
  same-kind ones dropped); a `kind` the project has none of is inherited whole.

`ResolvedProjectContext` additionally carries `companyId`/`companyName` (a
separate additive lookup for the UI's "from company X" note) via
`resolveCompanyRef` — layered on by the controller, not part of `resolve()`'s
own tested return shape.

## Standup (M3 — `StandupService`)

In-memory-cached (per process), regenerated on demand: reads the past 24h of
activity filtered to the project (or global entries with no `projectId`),
buckets into **Yesterday** (`DONE_KINDS`), **In Progress** (`PROGRESS_KINDS`),
**Blockers** (`BLOCKED_KINDS`), renders Markdown, and appends a one-line
summary to today's vault daily note. Pure deterministic assembly, no LLM.

## Endpoints (`/api/projects`)

```
POST   /projects                        create
GET    /projects                         list
GET    /projects/search?q=                free-text search (before :id)
GET    /projects/:id                      get one
PATCH  /projects/:id                      partial update (raising/removing a budget cap: operator token)
DELETE /projects/:id                      delete (registry record only)
PUT    /projects/:id/secrets              set run secrets (write-only)
DELETE /projects/:id/secrets              remove secrets
GET    /projects/:id/profile              identity/autonomy
PUT    /projects/:id/profile              replace profile
GET    /projects/:id/resolved             effective (company-merged) context
GET    /projects/:id/local-state          this machine's clone resolution
POST   /projects/:id/clone                clone into this machine's cloneRoot
GET    /projects/:id/prs                  open GitHub PRs ([] with no link)
POST   /projects/:id/prs/:number/merge    operator-triggered merge only
```

Plus `project-categories.controller.ts`'s `GET/POST/PUT/DELETE /projects/categories[/:name]`,
mounted **before** `ProjectsController` so its static routes don't get
captured by `GET /projects/:id`.

**Budget caps and the operator token.** A PATCH that raises or removes a budget cap (`budgetCapsWiden` in `projects/resolved-project.helpers.ts`) needs the operator token (`x-zibby-operator-token`, 401 otherwise); lowering a cap or changing anything else stays as before. For a project the comparison is made on the effective budget (company defaults merged with the project's own).

## Module graph

`ProjectsModule` imports `MemoryModule` (vault dir), `WorkspaceModule` +
`MachineConfigModule` (leaf modules, no cycle risk), and — both via
`forwardRef` — `ResolvedProjectModule` and `IntegrationsModule`. The
`forwardRef`s exist because `IntegrationsModule` already imports
`ProjectsModule` directly (for its integration→project FK check) and
`ResolvedProjectModule` imports `IntegrationsModule`, so without breaking one
edge in each triangle, importing both directly would cycle.
`ResolvedProjectModule` is its own small module (not folded into
`ProjectsModule`) specifically so `IntegrationsController` can depend on it
without pulling in the whole projects module.

## Wired into the rest of the system

- **`companies`** — the merge source for effective context; see
  `docs/api/companies.md`.
- **`integrations`** — merged by kind into effective context; PR merge reads a
  resolved github integration's token via `CredentialsStore`.
- **`runner`/`agents`/`workflows`/`loops`** — `ProjectLocalService.resolveForRun`
  is the seam every run dispatch calls to get a real, on-this-machine path
  before spawning; see `docs/api/runner.md`.
- **`tasks`** — `matchProject` is the attribution step feeding budget/queue/
  briefing/triage.
- **`memory`** — `ProjectVaultService` mirrors profile data as a grounding
  note.
- **`workspace`** — `ProjectLocalService.clone` is the only production caller
  of `WorkspaceService.clone()`.

## Gotchas

- `path` is now **optional** (Phase 98) — don't assume every project has a
  host-resolvable directory without going through `ProjectLocalService`.
- The vault mirror renders **raw**, not effective, project data — don't treat
  `vault/projects/<id>/<id>.md` as authoritative for a company-linked project's
  actual people/budget.
- `deleteProject` never cascades to linked companies or to `companyId`
  references on other entities — same "allow delete, no cascade, dangling ref
  resolves to none at read time" posture as `companies`.
- `ProjectPrService.merge` is intentionally reachable from exactly one route.
  Do not add a second call site — it would violate the Law "Never: Auto-merge".

### GitLab merge-request actions (Task 9)

For a GitLab-linked project `getPr`, `merge`, `close` and `setDraft` branch to `project-pr.gitlab.ts`
(a project has one host: GitLab wins and the GitHub path is not tried). Read = `merge_requests/:iid`;
merge = `PUT …/merge` (an explicit method always sends `squash=true|false`, and `should_remove_source_branch=<deleteBranch>`
is always sent, so the operator's choice wins over the MR / project defaults;
`rebase` has no merge-time equivalent and is refused with `PrNotMergeableError`, no glab call; `branchDeleted` is reported only when GitLab's response confirms the source-branch removal; `getPr` surfaces 429 as a rate-limit error); close = `PUT` with
`state_event=close`; draft toggle = `PUT` with the title gaining/losing `Draft: ` (repeated markers are stripped; `changed` and `draft` come
from the PUT response, so a toggle GitLab did not apply is not reported as done). GitLab 405/406/409/422 on
merge is a `PrNotMergeableError` (409), 403/404/405/409/422 on close/draft a `PrUpdateRefusedError`. Same
operator-only gates as GitHub: no new caller, no automation, no auto-merge.
