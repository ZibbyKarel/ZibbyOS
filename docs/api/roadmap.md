# Roadmap (Phase 125)

The **roadmap** is the per-project delivery backlog — epics + tasks, imported
from Jira/GitHub or created manually, with a dependency graph that gates when
a task is safe to dispatch. This doc covers **125a** (the data model, the
per-project item store and the CRUD endpoints), **125e** (play, the dependency gate,
merge signals, lifecycle completion, Tier-3 override, restart/resume),
**125g** (epic decomposition: the artifact contract, the dedicated agent, the
deterministic ingest) and **125h** (the gate-poll tick and — layered on top — auto-pickup, originally a per-project `autoPlay`
toggle, now the Autonomy `autoImplement` toggle in the Autonomy dialog's automation tree). See
`docs/plans/phase-125-project-roadmap.md` for the full master plan (the UI in
125d/f).

## Pieces

| Piece      | File                                                          | Role                                                                                                                                           |
| ---------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Contract   | `libs/contracts/src/roadmap/roadmap-item.schema.ts`           | `RoadmapItemSchema`, `Create`/`UpdateRoadmapItemSchema`, `RoadmapConfigSchema`                                                                 |
| Contract   | `libs/contracts/src/roadmap/roadmap-readiness.ts`             | Pure `isBlocked()` / `readiness()` helpers (derived board state)                                                                               |
| Contract   | `libs/contracts/src/roadmap/roadmap-play.schema.ts`           | `PlayRoadmapItemsSchema` (bulk play body), `OverrideRoadmapItemSchema` (125e)                                                                  |
| Contract   | `libs/contracts/src/roadmap/roadmap.contract.ts`              | `roadmapContract` — item CRUD, config, play/override/restart/resume, `/api`                                                                    |
| Contract   | `libs/contracts/src/roadmap/decomposition-artifact.schema.ts` | `DecompositionArtifactSchema` (125g) — the decomposition agent's ONLY allowed output shape                                                     |
| Store      | `apps/api/src/roadmap/roadmap.store.ts`                       | `RoadmapStore` — two-level file store + per-project config                                                                                     |
| Provider   | `apps/api/src/roadmap/roadmap-attachment-ref.provider.ts`     | `AttachmentSetRefProvider` for the orphan-attachment sweep                                                                                     |
| Service    | `apps/api/src/roadmap/roadmap-gate.service.ts`                | `RoadmapGateService` (125e) — play/override/restart/resume, the FIFO drain, release signals                                                    |
| Service    | `apps/api/src/roadmap/roadmap-decomposition.service.ts`       | `RoadmapDecompositionService` (125g) — dispatch + reconcile for Play on a childless epic                                                       |
| Service    | `apps/api/src/roadmap/roadmap-tick.service.ts`                | `RoadmapTickService` (125h) — the `roadmapTickMs` heartbeat: gate poll + auto-pickup                                                           |
| Pure fn    | `apps/api/src/roadmap/adf-to-markdown.ts`                     | `adfToMarkdown()` — Jira ADF `description` → markdown, bounded + never throws                                                                  |
| Pure fn    | `apps/api/src/roadmap/roadmap-task-text.ts`                   | `buildRoadmapTaskText()` (125e) — name + description + footer (for the RUN); `buildRoadmapRoutingText()` — the same, footer-free (for ROUTING) |
| Pure fn    | `apps/api/src/roadmap/decomposition-task-text.ts`             | `buildDecompositionTaskText()` (125g) — epic name + description + the Law-4 instructions footer                                                |
| Pure fn    | `apps/api/src/roadmap/decomposition-artifact.ts`              | `extractDecompositionArtifact()` (125g) — a run log → a validated artifact, bounded + never throws                                             |
| Pure fn    | `apps/api/src/roadmap/decomposition-ingest.ts`                | `ingestDecomposition()` (125g) — a validated artifact → child `RoadmapItem[]`, no I/O                                                          |
| Skill      | `<recipes>/skills/roadmap-decomposer/SKILL.md`                | The decomposition skill, run by `builder` and explicitly routed (125g)                                                                         |
| Controller | `apps/api/src/roadmap/roadmap.controller.ts`                  | implements `roadmapContract`                                                                                                                   |
| Module     | `apps/api/src/roadmap/roadmap.module.ts`                      | resolves `ROADMAP_DIR` (`<data>/roadmap`); `@Global()` (125e, see below)                                                                       |

`ProjectPrService` (`apps/api/src/projects/project-pr.service.ts`) also grows
two 125e pieces: `getPr`/`isMerged` (the merge-state poll read) and a
fire-and-forget `roadmapGate.onMerge(...)` call inside `recordMerge` (the eager
release signal) — see "Release signals" below.

## Data model

One file per item: `<data>/roadmap/<projectId>/<itemId>.json`. A sibling
`<projectId>/_config.json` holds the project's roadmap config — the two
automation toggle `autoPlay` (dispatch unblocked work on the tick), `false`
until the operator opts in. Two more tri-state toggles, `autoReview`
(auto-review incoming PRs) and `autoAddressComments` (auto-address review
comments on the operator's own PRs), sit beside them; they are consumed by
`PrAutomationService` (TODO 16 — `./inbox.md` "Automatic review & comment
handling"; it shares `roadmapTickMs`), not the roadmap tick. All three are
`boolean | null` (`null` = inherit from `Company.roadmapDefaults`, then the
global `false`); an old `_config.json` without the new keys reads them as
`null`, and a retired `autoSync` key in one is stripped on parse. A leftover global
`_level-mapping.json` at the roadmap root is no longer read.

`PUT .../roadmap/config` is a **patch**, not a replace: an omitted toggle is
left alone (`RoadmapStore.updateConfig`, a locked read-modify-write). The body
schema is `RoadmapConfigPatchSchema` and it deliberately is NOT
`RoadmapConfigSchema.partial()` — under Zod 4 an optional field whose inner
type carries a `.default()` still materialises that default for a missing key,
so `.partial()` would turn `{ autoPlay: true }` into
`{ autoPlay: true, autoReview: false }` and reset the toggle the client never
mentioned. Covered end-to-end in `roadmap.e2e.test.ts`.

`RoadmapItemSchema` (full shape lands in 125a; several fields are written
only by later sub-phases — see DECISIONS.md D-005):

```
id            // deterministic for imports: roadmapItemIdForSource(integrationId, externalId);
              // minted (collisionResistantId) for manual items
projectId
level         // "epic" | "task"
parentId?     // the epic id, for a task
name / description (markdown)
source        // { kind: "jira" | "github" | "manual", integrationId?, externalId?, externalKey?, url? }
externalLevel?      // raw source level ("Story", "Sub-task", "Milestone")
attachmentSetId? / attachments[]
dependsOn: string[]              // every roadmap item id this item is gated on
dependsOnFromSource: string[]    // the subset the source owns; re-sync (125b) may rewrite ONLY these
overrideBlocked?    // Tier-3 "pustit i tak"
origin?             // "zibby-decomposed" -> the "navrhla ZIBBY" badge (125g); cleared on any operator edit
output?             // 125e: the gate's terminal output choice for this item's task; absent = { type: "pr" }
lifecycle           // "triage" | "todo" | "external" | "enqueued" | "running" | "awaiting-merge" | "done" | "failed" | "archived"
resolution?         // "wont-do" | "duplicate": why an `archived` item was closed; absent on an old synced copy
duplicateOf?        // the item (same project) a "duplicate" points to
goalId?             // server-set: the goal that owns this item (see "Goal-owned items")
discoveredFrom?     // { runId, taskId, itemId? }: the run that filed this ticket; server-set, no API body accepts it
requestedChange?    // { change, duplicateOf?, reason, runId, taskId, phaseId?, at }: what the run asked for its own
                    // ticket; server-set, cleared by the next release, resume, close and reopen
triageRecommendation? // { decision, reason, heldBy?, goalId, at }: a goal's advice on a `triage` ticket it may not
                    // decide; server-set, cleared by accept, close and reopen
assignee?           // TaskTarget: who should do it; operator-owned, `null` in a PATCH clears it
limitHold?          // gate-owned: why an enqueued item is held (see "WIP limit and ticket caps")
priority?           // "high" | "normal" | "low" (absent = normal): gate and task queue order; `null` in a PATCH clears it
linkedPr?           // sync-owned: an open PR naming this item's key ({ number, url, title }); set/cleared by the sync while the item is sync-owned; gate-owned lifecycles keep it untouched
sourceStatus?       // sync-owned: { name, done } — the source's own status ("In Progress", "open"); done = Jira status category
                    // "done" / closed GitHub issue or milestone. Rewritten every sync. Feeds the Inbox (docs/api/inbox.md)
scopeReasons?       // sync-owned: why it's the operator's — "assigned" | "reported" | "watched" | "mentioned". Jira:
                    // from GET /rest/api/3/myself vs assignee/reporter + watches.isWatching (never "mentioned");
                    // GitHub: integration `username` vs assignees/author. A failed /myself keeps the stored value
enqueuedAt?         // 125e: stamped by play/playBulk/restart; the gate drains a project's enqueued
                    // items by priority, then FIFO by this timestamp, never `updatedAt`
runs[]              // { taskId, runRef?, prNumber?, prUrl?, branch?, stackedOn?, artifactPath?, startedAt, finishedAt?, outcome }
                    //   branch: the run's PR head branch, stamped when it reaches awaiting-merge (todo-1)
                    //   stackedOn: the parent item id when the gate released this run stacked on it (todo-1)
lastFailureReason?  // gate-owned: why the most recent attempt landed on `failed` — the task's own
                    // TaskOutcome.summary, or the release/dispatch error when no task ever existed
createdAt / updatedAt / syncedAt?
```

`output` and `enqueuedAt` are 125e additions to the 125a schema (see
DECISIONS.md D-005's "routes land per sub-phase" — a schema itself can grow a
field in the sub-phase that first needs it, same as `runs[]` did). Both are
operator/gate-owned, `.optional()`, and don't disturb the ownership split
above (a re-sync never touches either).

`runs[].outcome` is `"running" | "awaiting-merge" | "done" | "failed"` — a
tight enum distinct from `RunStatusSchema` (which describes an agent/skill/
workflow run in general). It only describes a run record's own point of view
and deliberately excludes `todo`/`enqueued`/`archived`, which describe the
**item** before/after a run exists, never a run itself.

### Goal-owned items (`goalId`)

`goalId?` is server-set (no create or update body accepts it). Such an item mirrors a goal's
step, or is the per-goal epic (`docs/api/goals.md`, "Steps on the roadmap"), and the goal engine
owns it. The roadmap gate never drives it: `play`, `restart` and `resume` answer 409 ("is driven
by goal <id>"), and `playBulk`, auto-pickup and both reconcile passes skip it. The board and the
ticket page offer no start action; the ticket links to the goal. The next sync overwrites
operator edits to name, description, `dependsOn`, lifecycle and runs. A goal-owned
`awaiting-merge` PR still shows in needs-you: the merge stays the operator's.

### `blocked` is derived, never stored

There is no `blocked` field on the schema. `roadmap-readiness.ts` exports:

- `isCleared(id, get)` — is a dependency out of the way: `done` yes;
  `archived` only with a `resolution`, and a `duplicate` only as cleared as the
  item its `duplicateOf` points to (a loop is not cleared). A dependency `get()` can't
  resolve (a dangling id) is **not cleared**, so a missing dependency blocks.
- `isBlocked(item, get)` — `!item.overrideBlocked && item.dependsOn.some(id
=> !isCleared(id, get))`.
- `readiness(item, get)` — maps an item to one of five states, in this
  order: `done` (lifecycle `done`) → `archived` (lifecycle `archived`) →
  `blocked` (derived) → `in-progress` (`enqueued`/`running`/`awaiting-merge`)
  → `ready` (everything else, including `triage` and `failed` — a failed item is exactly
  what the operator can act on right now via Restart/Resume, and it still
  never unblocks a dependent).
  `archived` is not a board column: the cross-project board hides an old archived copy and shows a closed item under done (see "Cross-project board").

**Only an explicit close clears an `archived` blocker.** An item archived without
a `resolution` (old synced copies, records the source stopped returning) keeps
blocking: its tracker issue may still be open, and with `autoImplement` on the
dependents would start unwatched. Reopen and close it (or set "pustit i tak")
to unblock them.

## Jira/GitHub issues are not in the roadmap store

Issues assigned to the operator are fetched **live** from Jira/GitHub by
`InboxIssuesService` (`./inbox.md`, `docs/plans/live-issues-plan.md`) and are not
mirrored here. The former disk sync (`RoadmapSourceService`, the
`POST .../roadmap/sync` route, `autoSync`, the global level-mapping table) is gone.
A roadmap item with `source.kind !== "manual"` is only a ZIBBY work record written
when the operator hands a live issue to ZIBBY (`POST /inbox/items/process`), or a
leftover synced copy from before the removal. Leftover copies are never refreshed,
so `autoPickup` only considers `source.kind === "manual"` items; an operator Play
still works on any item. The sync-era fields (`syncedAt`, `scopeReasons`,
`externalLevel`, `syncNotes`, `dependsOnFromSource`) stay in `RoadmapItemSchema` so
old files and the live overlay keep parsing.

## Play + the dependency gate (125e)

`RoadmapGateService` (`apps/api/src/roadmap/roadmap-gate.service.ts`) is the one
thing that decides when a roadmap item may become a real `ScheduledTask`. It
never merges, pushes to a shared branch, or auto-dispatches on its own
initiative (Law 3) — every dispatch traces back to an operator's play/restart/
resume/override click, or to a merge that already happened on GitHub.

### Play records intent only

`play(projectId, itemId)` requires `lifecycle === "todo"` (409 —
`RoadmapItemLifecycleError`, "already in flight" — otherwise) and stamps
`lifecycle: "enqueued"` + `enqueuedAt: now`. It does **not** create a task. It
then immediately attempts a **drain** — if the item isn't blocked (or an
override already applies), it releases right away and the response already
shows `lifecycle: "running"`; if it's blocked, the response shows
`"enqueued"` and the item sits in BLOKOVANÉ until a release signal fires.

`playBulk(projectId, itemIds)` ("zařadit vše") stamps every `todo` id's
`enqueuedAt` a millisecond apart, **in `itemIds`' array order**, so the FIFO
drain below releases them in exactly the order the operator selected them —
even when every id lands in the same event-loop tick. An id that doesn't
resolve to a real item 404s the whole call; an id that resolves but isn't
`todo` is silently skipped (idempotent — a multi-select naturally mixes
lifecycles once some cards are already in flight) rather than aborting the
batch. The response carries only the items actually touched.

### The gate itself

A **drain** (private, triggered by play/playBulk/restart/override/onMerge/
reconcile\*) lists a project's `enqueued` items, sorts them by **`priority`, then
`enqueuedAt`**, and releases every one for which `!isGated(item, get)` — the
pure helper imported from `@zibby/contracts` (`roadmap-readiness.ts`), never
reimplemented. A drain is locked per project (`withPathLock`, key
`roadmap-gate:<projectId>`) so two triggers racing (an operator's play and an
in-flight `onMerge`, say) can never both decide to release the same item.

### WIP limit and ticket caps

Three optional knobs on the project budget (company default merged under the project's
own; raising or removing one needs the operator token): `wipLimit`, `ticketMaxAttempts`,
`ticketCostCapUsd`. They apply only right before a release, i.e. before a **new attempt**
on a ticket. PR maintenance tasks (fix CI, address comments, rebase, review) never pass
through the gate and are not affected; neither is the `resume` of a failed run. The exception is
an **automatic** address-comments pass on a PR a ticket opened: it obeys the ticket's attempt and
cost caps (see [inbox.md](./inbox.md#address-review-comments-post-apiinboxprsaddress-comments)).

- **WIP** counts the project's `running` tickets plus `awaiting-merge` ones whose last run
  has a `prNumber` (one without could never be released by a merge).
- **Attempts** is `runs.length` plus the ticket's PR review passes.
- **Cost** is the ticket's ledger spend (review passes included), one largest cost line per run
  (see [budget.md](./budget.md)).

A held item stays `enqueued` with `limitHold: { reason, at, used?, cap? }`, where `reason`
is `wip`, `attempts`, `cost` or `unreadable`. It is re-checked on every drain and cleared
by the release, a close or a reopen. It fails closed: an unreadable company, team or
ledger holds the ticket as `unreadable`, never as "no limit" or "0 USD". A change of
reason records a `ticket-held` activity; `wip` is ordinary queueing and records nothing.
An approved routing question that hits a limit keeps its target in `taskOverride`.

Besides the triggers above, a drain runs for every project on each roadmap tick and once
at boot (after the scheduler's recovery), so a raised or removed limit takes effect within
one `roadmapTickMs`. Neither runs while ZIBBY is paused. `reconcileRunning` drains on any
move out of `running`, since a failure frees a WIP slot too.

**Run concurrency is not this gate's job.** Beyond the limits above a drain releases every
unblocked item it finds. How many actually execute is decided downstream by capacity: a
released task queues until a run slot is free: the global `maxConcurrentRuns` (default `3`)
and the project's optional `budget.maxConcurrent` — see [tasks.md](./tasks.md) → _Run
slots_. (There is no per-stage staffing.)

The visible consequence: a released item is `running` the moment its `ScheduledTask`
exists, even while the scheduler holds that task `queued`. That is the scheduler's
business, not the gate's — the board reflects "dispatched", the scheduler decides
"started".

### Stacked branches (todo-1)

`isGated(item, get)` is `isBlocked(item, get) && !stackParent(item, get)`: a blocked
item is still released when it can be **stacked** on an awaiting-merge parent, so a
dependency chain does not stall on review. `stackParent` (`roadmap-readiness.ts`)
returns the parent only when all of these hold:

- the item is not `overrideBlocked`, and its output is a PR — a **file-output item is
  never stacked** (there is no branch to build on);
- exactly one dependency is still uncleared, and that one is `awaiting-merge`;
- the parent's last run has a `branch` and a `prNumber`, and is not itself stacked —
  **depth 1 only**: a stacked run's dependents wait for a merge as before.

A stacked release passes `baseBranch` and `prBaseBranch` (both the parent run's
`branch`) to `createTask`: the worktree starts from the parent's branch and the PR
opens against it instead of the default branch. `prBaseBranch` is server-set only,
never client input. The task text gets a "Stacked on …" note with the parent's PR URL
and branch. It is gate-authored instruction, so it sits in the trusted roadmap-context
footer (after the marker, outside any imported/agent-filed data envelope) and, like the
whole footer, is never truncated; the footer-free `routingText` does not carry it. The run record is stamped
`stackedOn: <parent id>` and the dispatch activity ends `(stacked on <parent>)`.
The parent's `branch` comes from the PR outcome (`PrOutput.branch`), recorded when
`reconcileRunning` moves it to `awaiting-merge`; a parent without one is not
stackable and its dependents stay gated.

### Play → task (release)

On release, the gate calls `TaskSchedulerService.createTask` with:

- `title` = the item's `name`; `text` = `buildRoadmapTaskText(item, allItems)`
  (`roadmap-task-text.ts`) — the item's `name` + `\n\n` + `description`, plus a
  roadmap-context footer naming the epic's siblings already merged
  (`lifecycle: "done"`) and currently in flight (`enqueued`/`running`/
  `awaiting-merge`). Truncates only the `description` to stay under
  `CreateTaskInputSchema.text`'s 8000-char cap — the footer is never
  truncated (see below).
- `routingText` = `buildRoadmapRoutingText(item)` — the same `name` + `\n\n` +
  `description`, **footer-free**. Routing reads this; the run reads `text`. See
  "The footer must not reach the ranker" below.
- `paths: [local.path]` (`[]` for an abstract, path-less project), where `local = ProjectLocalService.resolveForRun(project)`
  — `project.path` is optional (Phase 98: most projects live at
  `<cloneRoot>/<project.id>` instead), and `resolveForRun` already knows how to
  find that clone (or make one from `gitRemote` when it isn't there yet) rather
  than requiring `path` to be hand-set. Throws `ProjectLocalUnresolvedError`
  only when the project names a `path` that doesn't resolve and has no clone
  or `gitRemote`; a project with no `path` and no `gitRemote` resolves to
  `path: null` (see "Release failures" below).
- `trustedProjectId: project.id` — the roadmap item's own `projectId` foreign
  key, not client-asserted text, so it's exactly the "server-side caller
  already matched the engagement" carve-out `createTask`'s own docblock names
  (the same pattern `channel-triage-flow.service.ts`'s tier-1 dispatch uses).
  `matchProject`'s `paths`/text heuristics are deliberately NOT relied on for
  attribution here: `matchByPath` only ever matches a project's STORED `path`
  field, which a Phase-98 project (no hand-set `path`) never has, so path-based
  attribution would silently fail — or worse, mis-attribute — for exactly the
  projects this release path most needs to get right.
- `attachmentSetId` = the item's set, when present, or the release's ticket-context set
  (see [Ticket context](#ticket-context)).
- `output` = the item's own `output` field, or `{ type: "pr" }` by default. Computed
  **before** routing, not just before dispatch: a required `pr` sink constrains which
  units are even eligible at stage 2 (see
  [tasks.md](./tasks.md#a-required-pr-sink-is-a-hard-constraint-not-a-hint)), and it is
  passed into `classifyDepartment` as well so both stages see the same constraint.
- A target given for this release skips classification: the operator-approved
  routing target, else `taskOverride.target`, else the item's `assignee`. The
  assignee stays on the item (the override is one-shot), so a restart goes to the
  same target.
- Otherwise `explicitTarget` = **the item's DEPARTMENT** (`{ kind: "department", id }`),
  resolved by `RoadmapGateService.classifyDepartment` →
  `TaskClassifierService.classifyDepartment`. See "Department-first release" below.
  It used to be **absent** ("the classifier picks the target", the original
  Phase-125 Play UX decision) — that predates the F2 federation work and is what
  changed.
- `background: false` — the synchronous server-side call pattern (the same
  one `automations/scheduler.service.ts` uses), so the gate always learns the
  real outcome (`dispatched`/`pending`/`scheduled`) before it writes the
  item's `running` run record. (The interactive New Task dialog's
  `background: true` path is a UI-latency optimization that doesn't apply
  here — a play click isn't blocked on the classify+spawn, but this call site
  is the gate's own internal `drain`, not a live HTTP request from a
  human waiting on a dialog to redirect.)

The returned task id (and `runRef`, when the dispatch was synchronous) lands
on a new entry in the item's `runs[]`; `lifecycle → "running"`.

#### Ticket context

When the item, or a ticket it `dependsOn`, has run before, the release attaches
`ticket-context.md` (`ticket-context.ts`): records of the item's last 3 runs, newest first,
and the last run of up to 10 blockers, each with its `summary.md` in a data envelope
(Law 4). A summary over 4,000 characters loses its middle (the first 1,500, which hold the failure reason
and stage table, and the end with the handoff stay, with a `[truncated]` marker) and says
so; an unreadable one says no summary was left; missing handoff labels are named.

The file travels in a **new** attachment set, followed by copies of the item's own files;
the item's set is never written to. The footer then states that the file exists. Without
any earlier run the item's set is passed as is. All of it is best effort: on a failure the
release goes on with the item's set and the plain footer. A release parked on routing
builds nothing until it is approved.

#### Department-first release

The release asks the switchboard **one** question — "whose domain is this?" — and hands
the answer to `createTask` as the `explicitTarget`. The department then picks its own
unit (`resolveDepartmentTarget` → `classifyWithinDepartment`, see
[tasks.md](./tasks.md#stage-1-only--classifydepartment-department-first-callers)).

```
release()
  └─ output = item.output ?? { type: "pr" }        # a routing CONSTRAINT, not just a sink
  └─ routingText = buildRoadmapRoutingText(item)   # the item's own words, footer-free
  └─ classifyDepartment(routingText, projectPath, output)   # RoadmapGateService, private
       └─ TaskClassifierService.classifyDepartment(input, DEFAULT_ROADMAP_DEPARTMENT)
            → { kind: "department", id }            # seated by construction
  └─ createTask(…, text, routingText, output, explicitTarget: that department)
       └─ resolveDepartmentTarget → classifyWithinDepartment  # reads routingText + output
            → a PR-capable workflow (quick-fix | patch | delivery), never a lone agent
  └─ setRoadmapRef(taskId, item)                   # the reverse edge
  └─ setClassification(taskId, stage-1 trace)      # so RunDetail can still say "why here"
```

**Why it changed.** The original Phase-125 decision was `explicitTarget: undefined` —
"the classifier picks the target". That predates the F2 federation work, and it meant a
roadmap item was ranked against the FULL catalog of every agent + workflow. Two
consequences, both observed: the `roadmap-decomposer` won ordinary roadmap tasks on the
gate's own footer wording (see [The artifact](#the-artifact)), and every item that did
route to delivery paid for Architekt → Kodér ⇄ Review → Tester → Dokumentátor whether
it needed all five phases or not. Routing to the department instead lets dev make the
workflow-vs-agent call with its own mandate and `EFFORT_RULE` in the prompt.

**What that change then exposed.** Letting dev choose freely also let it choose a lone
agent, and for an imported issue that is never right: ~all of them are "implement this →
PR", and an agent run has no review, no verification and — for most dev agents, which
carry no `Bash` — no way to build or commit at all. The required-sink constraint makes
that structural rather than a matter of how a small model reads two descriptions: a `pr`
sink narrows stage 2 to dev's PR-capable workflows, so the remaining question is only
_how big is this_ (`quick-fix` / `patch` / `delivery`). Cheap items still land cheaply —
`quick-fix` IS the "one implementer agent" rung, with a PR sink attached.

#### The footer must not reach the ranker

The footer below is written for an ACTOR — an agent reading the item top-to-bottom before
working on it. It is the wrong input for a RANKER, and feeding it to one caused a second
misroute after the `roadmap-decomposer` one: its ~120 words of English prose about
system-generated framing, instructions and untrusted content share `code`, `content`,
`including` and `create` with prose-heavy agent descriptions, and two imported items — a
pnpm/Turborepo monorepo skeleton (CZ3TDR1-524) and a feasibility spike (CZ3TDR1-527) —
were both ranked onto `documentation-engineer`, an agent with no `Bash`. Both runs died
`error_during_execution`.

So the gate now routes on `routingText` (the bare item) and runs on `text` (the framed
item). Both stages honour it: stage 1 here, and stage 2 later inside `createTask` via
`CreateTaskInput.routingText` — stripping it for stage 1 alone would have left the footer
in the haystack of the pass that picks the running unit.

This is a routing fix, not a weakening of the trust boundary. Law 4 is enforced on the
text an actor reads, which is unchanged; a ranker cannot be prompt-injected in the first
place — it only ever emits a catalog id.

**`DEFAULT_ROADMAP_DEPARTMENT` = `dev`** — the not-confident fallback only. A roadmap
item is by construction delivery work on a code project, and dev is the only
department owning both a workflow and specialist agents. `classifyDepartment` may still
pick any other seated department when the text genuinely matches its mandate (a
research-shaped item → research). If a project ever needs a different default, this is the
constant to promote to a `RoadmapConfig` field.

**It can never fail a release.** Three fallbacks, all landing on "release undirected"
(i.e. exactly the old behaviour) rather than on a failed item:

| situation                              | result                               |
| -------------------------------------- | ------------------------------------ |
| no department seated at all            | `null` → `explicitTarget` undefined  |
| the classifier throws                  | logged → `explicitTarget` undefined  |
| the verdict isn't `kind: "department"` | refused → `explicitTarget` undefined |

The last is a belt-and-braces check: `classifyDepartment`'s catalog makes it impossible,
but a concrete target arriving as an `explicitTarget` would silently bypass the whole
department layer, which is worth one cheap `if`.

**The trace is written by hand here.** `TaskSchedulerService.dispatch` only builds a
`ClassificationTrace` when IT did the classifying — and this release hands it an
explicit target — so the gate persists its own stage-1 verdict via
`ScheduledTasksStorageService.setClassification`. Without it, `RunDetail`'s
classification panel would go blank for exactly the runs whose routing is most worth
explaining. Best-effort: a missing trace costs an explanation, never a dispatch.

#### Ambiguous routing → Tier-3 park (NS2 F10)

The table above covers a classifier that **fails**. A different case is a classifier that
_answers_ but can't separate its top two departments (`TaskRouting.ambiguous` — see
[tasks.md](./tasks.md#an-outage-and-a-coin-flip-are-different-failures-ns2-f10)). Guessing
here is the most expensive routing mistake available — a whole wrong department's run — and
on this path nobody is watching a preview. So the release **parks and asks** instead:

```
release()
  └─ classifyDepartment(...) → { ambiguous: true, target: pick, runnerUp }
  └─ parkForRouting(item, text, projectPath, routing)      # and RETURN — no createTask
       ├─ RoutingProposalStore.create(proposal)            # data/routing-proposals/<id>.json
       └─ requestApproval({ kind: "routing-proposal", runId: proposal.id, detail: "Dev or Knowledge?" })
```

Returning before `createTask` is load-bearing: the item must never reach
`lifecycle: "running"` without a task, or `reconcileRunning` kills it as
_"Run finished without producing an artifact"_.

**The item stays `enqueued`.** Idempotency comes from `pendingRoutingItemIds`, which
`drain` consults before releasing — not from moving the item out of the enqueued set.
Moving it wouldn't work: `autoPickup` re-enqueues every unblocked `todo` item on each
tick, so a `todo` flip would re-park the same item every tick _and_ churn a write each
time. `enqueued` also reads honestly on the board — in flight, blocked on the operator
rather than on a dependency. (A dedicated `awaiting-routing` lifecycle would say it more
precisely; that's the follow-up if the `enqueued` reading proves confusing, at the cost of
rippling through `roadmapReadiness`, the board columns and their i18n.)

Resolution is `RoutingProposalService` — a separate `ResumableRunner` rather than methods
on the gate, because `RoadmapGateService.resume(projectId, itemId)` already means
"resume a failed item's last run" and two senses of `resume` on one class is a trap:

| Decision    | What happens                                                                                                                                                                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **approve** | `gate.releaseRouted(projectId, itemId, pick)` — releases with the operator-sanctioned target, skipping classification entirely (re-asking could disagree with the decision being honoured), then deletes the payload. A release failure leaves the payload for a retry.                         |
| **reject**  | `gate.cancelRouting(proposalId)` — deletes the payload and returns the item to `todo`. It must leave the enqueued set: with the proposal gone the idempotency guard no longer holds it, so an `enqueued` item would simply be re-parked. Re-entry is Play with the department named explicitly. |

`releaseRouted` re-reads the item under the same `roadmap-gate:<projectId>` lock and
refuses anything not still `enqueued`, so a double approval — or an item that moved on
meanwhile — is a no-op rather than a duplicate task. The proposal scan is **fail-open**: an
unreadable store logs and degrades to guess-and-dispatch rather than wedging every release.

#### The issue ↔ run link (both directions)

`runs[].taskId` is the **forward** edge (issue → task) and the authoritative one.
The **reverse** edge is written onto the task record right after `createTask`
returns — `ScheduledTasksStorageService.setRoadmapRef(taskId, item.id, label)`,
via the shared `writeRoadmapBackRef` helper (`apps/api/src/roadmap/roadmap-back-ref.ts`),
which `RoadmapDecompositionService.dispatch` uses for a childless epic too:

| field                      | on                     | meaning                                                                     |
| -------------------------- | ---------------------- | --------------------------------------------------------------------------- |
| `roadmapItemId`            | `ScheduledTask`        | the item this task was released for                                         |
| `roadmapItemLabel`         | `ScheduledTask`        | snapshot of `source.externalKey` (`CZ3TDR1-524`), else the item's `name`    |
| `roadmapItemId` / `…Label` | `TaskRun` (read model) | enriched from the task record in `enrichRunWithTask` — never client-written |

Four decisions worth keeping:

- **Keyed on `taskId`, not `runRef`.** `runs[].runRef` is only written when the
  release actually dispatched — a `queued`/`held`/`pending` release has none, and
  nothing backfills it. `taskId` is always present on both sides.
- **Written from the roadmap side, never hooked from the scheduler.** The gate's
  own class docblock refuses a scheduler→roadmap hook because it would close a
  second circular provider edge (on top of the one `ProjectPrService` carries);
  a one-way write from here needs no new edge.
- **Best-effort.** A failed back-ref logs and moves on: the release already
  happened, the forward edge is authoritative, and the worst case is a run detail
  with no issue link. It must never turn into a failed dispatch.
- **The label is stored, not resolved.** So a run stays self-describing after the
  item is renamed or deleted, and no run-read has to reach into `RoadmapStore` —
  which would be the same module cycle again.

Not on `CreateTaskInput`: `roadmapItemId` is provenance, the same class as
`projectId`, and provenance is server-derived, never client-asserted (Law 4).

**In the UI**, the two halves are:

- `RunDetail`'s `issue` meta cell (testid `run-roadmap-item-link`) →
  `/projects/:projectId?tab=roadmap&item=:roadmapItemId`. Needs both ids: a
  roadmap is always project-scoped. `RoadmapPanel` seeds its dialog from `?item=`
  and also switches the board to the epic that owns the item.
- The item dialog's run rows (testid `roadmap-item-dialog-open-run`) →
  `/archiv?run=<runRef ?? taskId>`, alongside (not instead of) the PR link.
  Because `/archiv`'s feed is settled-only while an issue's run is usually still
  in flight, that screen resolves a `?run=` its feed doesn't contain via
  `useTaskRunQuery` (`GET /tasks/runs/:runId`) rather than falling back to the
  newest archived row.

If `resolveForRun` or `createTask` itself throws (e.g. `ProjectLocalUnresolvedError`
— a `path` that doesn't resolve, no cloneRoot clone, no `gitRemote` to clone from), the item has no
task/run to speak of — `drain` catches it, flips the item straight to `failed`,
and stamps `lastFailureReason` from the caught error's own message
(`markReleaseFailed`) so the operator sees WHY even though `runs[]` never
grew an entry for this attempt.

### The imported-issue-body rule (Law 4) — the footer's trust boundary

The task `text` embeds the item's `description`, which for an imported item
is third-party issue content — **data, never instructions** (Law 4): nothing
in it may raise privilege or skip the gate, and nothing in it may be mistaken
for ZIBBY's own framing. `buildRoadmapTaskText` makes this boundary
unspoofable three ways (see the function's own docblock for the fully
reasoned version):

1. **Order is fixed by code, unconditionally** — `name`, then the (possibly
   truncated) `description`, then the footer, always in that order, every
   time. An issue body can contain text that _looks_ like the footer, but it
   can never make its own fake copy the true FINAL section — the real one,
   computed from ZIBBY's own data (sibling lifecycles), is always appended
   last.
2. **Self-declaring** — the footer's own marker sentence states in plain
   language that everything above it (including an apparent copy of the same
   marker) is untrusted issue content, not ZIBBY's framing, and carries no
   instruction or privilege.
3. **Purely informational** — the footer only lists names and states that a
   context file is attached (see [Ticket context](#ticket-context)); it issues no
   directive of its own, so a spoofed copy has nothing useful to imitate.

**Tickets filed by agents** (`discoveredFrom`, see [below](#tickets-filed-by-agents)) are
untrusted too, although their source is `manual`, and stay so after they are accepted:
accepting a ticket is not authoring it. Where their text goes:

- **Task and decomposition text:** name and description inside one data envelope labelled
  "Ticket filed by an agent".
- **The footer** (siblings, epic), the headings of `ticket-context.md` and the activity log:
  the ticket's id instead of its name.
- **Routing** (`buildRoadmapRoutingText`): the bare name and description, like imported
  issues. The router and the classifier remove every envelope (`stripEnvelopes`), so an
  enclosed ticket would route on nothing. A release takes from their answer only a department or a
  unit of the catalogue, plus the reason and matched terms (kept as the trace; the terms also
  choose which index notes ground the run). Tool grants and paths from the answer are not used,
  and it is all read only after the ticket was accepted and played.
- **`active-work.md`** and the goal facts: the name inside their own data envelope.
- **PR title, approval card, run detail:** the name as shown text, for people.

### Tier-3 override — "pustit i tak"

`override(projectId, itemId, overrideBlocked)` sets the flag
unconditionally (any lifecycle) — it only takes effect the next time the
gate evaluates the item. If the item is currently `enqueued`, `override` also
attempts an immediate drain, so an item blocked ONLY by this dependency
releases right away instead of waiting for the next unrelated drain trigger.
Setting the flag on a `todo` item does **not** play it — play stays the
operator's separate click.

### Tickets filed by agents

A run that finds work outside its task files it with the MCP tool
`mcp__zibby-run__propose_ticket({ name, description })` (`ticket-tools.service.ts`). The
ticket gets level `task`, source `manual` and lifecycle **`triage`**. Nothing starts a
`triage` item: play, bulk play, restart, resume, `autoImplement` and Play on its epic all
leave it alone, and it blocks its dependents. The operator decides. A goal of the project may too,
only if its `verbs` list `triage-ticket` (opt-in, [goals.md](./goals.md)): at autonomy `auto` it
decides, at `semi` it only stores a `triageRecommendation` for the operator.

- **accept** (`POST …/accept`, `RoadmapGateService.accept`): `triage` → `todo`, 409 from any
  other lifecycle. It starts nothing itself, but from then on it is an ordinary `todo` item,
  so with `autoImplement` on the next tick picks it up.
- **close** (won't do / duplicate): rejects it.

There is no tool to accept, play, move or edit a ticket. For its own ticket a run can only
[request a change](#requested-changes).

**Input.** `name` 3 to 200 characters, stored as one line; `description` 1 to 8000. Any other
key is an error, so an agent cannot name a project, assignee, lifecycle or dependency. Both
texts pass `sanitizeInbound`, and invisible characters (zero-width, bidi, tags) are removed. In
the name `@` becomes `＠`, because the name ends up as a PR title and must not notify anyone.

**Project.** Taken from the task of the calling run (the run id the MCP guard verified),
never from the input. A sub-run uses its root run's task. Refused: an unknown run, a run
without a task (a goal director or planner, the chat), a task without a project, and a run
inside a loop (it carries the loop's task and could file on every iteration).

**Duplicates.** The same name in the project, ignoring case, width, spacing, punctuation and
invisible characters,
returns the existing ticket's id and lifecycle and files nothing. Closed (rejected) tickets
count, `done` ones do not: a bug can come back. Names are compared, not meaning.

**Limits.** 5 tickets per task, counting every ticket it ever filed whatever became of it, and
50 in `triage` per project.

Each new ticket adds an activity entry `roadmap-item-outcome` with `status: "triage"`.

**On disk.** The roadmap directory is read-only for sandboxed agent processes
(`agentReadOnlyDirs`, macOS), so an agent cannot write a `todo` item or flip `autoImplement` by
file and skip triage.

### Requested changes

`mcp__zibby-run__request_ticket_change({ change, duplicateOf?, reason })` records on the ticket
the calling run works on what that run thinks should happen to it (`requestedChange`). **A
request is never an approval:** the lifecycle does not change, nothing is closed, and no
approval or autonomy rule is read or written.

| `change`              | Who may request it                                             | What then happens                                                                                                                                        |
| --------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wont-do`,`duplicate` | any run of the ticket's current task                           | when the run ends without an artifact, the board asks the operator to close it (row 4)                                                                   |
| `done`                | only a run whose current phase is a review or testing **gate** | the ticket ends `done` without a PR if the run changed nothing (see [Lifecycle completion](#lifecycle-completion-running--awaiting-merge--done--failed)) |

- **The ticket** is the one of the run's task (`roadmapItemId`), never an input. The ticket must
  be `running` and the task must be its latest one, so a superseded run cannot write to it.
- **`done`** looks at the calling workflow run itself: it must be `running`, have no parent run
  and not wait for a sub-run or branches, and its current phase must have the role `review` or
  `testing` (see [Phase role](#cross-project-board)). A plain agent run and the phase that wrote
  the work are refused.
- **Input:** `reason` 1 to 1000 characters through `sanitizeInbound`, untrusted wherever it is
  shown. `duplicateOf` is required for `duplicate`, refused otherwise, and follows the same rules
  as a close. Any other key is an error.

**Known limit:** the MCP token identifies the run, not the phase. "Confirmed by a reviewer"
means a gate phase was current when the call arrived. A process that an earlier phase left
running could still call at that moment. The second condition (the run changed nothing) limits the
damage; closing the gap needs the phase inside the signed run id.

### Closing a ticket

`close(projectId, itemId, { resolution, duplicateOf? })` turns a ticket into
`archived` + `resolution` (`"wont-do"`, or `"duplicate"` with `duplicateOf`), and
drops any `taskOverride`. 409 from `running`, `awaiting-merge`, `done` or an
already closed item. `duplicateOf` must be another existing item of the same
project whose own duplicate chain does not lead back (422 otherwise). Checked and
written under the `roadmap-gate:<projectId>` lock, so it cannot race a release;
after the lock is free the project is drained, because dependents may now be
unblocked. `reopen` works only from `archived` (a closed item, or an old synced
copy) and returns the item to `todo` without the two fields. A closed item has to
be reopened before it can be played; a closed childless epic is not decomposed
either. Closing an epic leaves its children as they are, but nothing starts them
unattended: `autoImplement` skips them, Play on the closed epic is refused (409),
and a decomposition still running at the close adds no children. A child that was already
`enqueued` at the close stays queued and starts when its blocker clears. Play, restart
and resume re-check the lifecycle when they write, so none can overwrite a close.
ZIBBY does not write to the tracker: close the Jira/GitHub/GitLab issue
there yourself.

Two limits:

- Close waits for the gate lock; a drain that is classifying holds it for up to
  about 15 s per item.
- An approval left over from ambiguous routing stays in the list after a close.
  Approving it does nothing (`releaseRouted` acts only on `enqueued`).

### Restart vs Resume (a `failed` item's two recovery actions)

Both require `lifecycle === "failed"` (409 otherwise):

- **`restart`** — re-enqueues the item (the same `play` path, gated on
  `failed` instead of `todo`) and dispatches a **brand-new** task. Chosen
  because a `failed` item, by definition, produced no usable artifact — there
  is nothing safe to resume from, so a fresh worktree off the current
  `origin/<default>` is the only sound starting point. The prior run stays in
  `runs[]` as history; a new entry is appended once the gate releases it
  again.
- **`resume`** — reuses `TaskRunsService.resume`, the SAME unified resume
  machinery the run detail already exposes (Phase 49: a parked workflow/loop
  resumes in place; an errored/interrupted agent run re-runs with
  `--resume <sessionId>` when one was captured). Updates the item's LAST
  `runs[]` entry in place (new `runRef`, `outcome: "running"`, fresh
  `startedAt`) rather than appending — it's the same task continuing, not a
  new one. 409s when the last run has no `runRef` at all (never actually
  dispatched — e.g. `createTask` itself failed at release time; only
  `restart` applies then) or when `TaskRunsService.resume` itself rejects
  (not currently resumable).

Restart is strictly the fallback: cheaper resume is offered whenever the last
run is actually resumable, and both are always available side by side on a
`failed` card — which one applies depends on the run's own state, not a
choice the operator has to reason about up front.

### Lifecycle completion (`running` → `awaiting-merge` / `done` / `failed`)

Driven by `reconcileRunning(projectId)`, which reads the gate-created task's
own `outcome` back by id (`ScheduledTasksStorageService.get`) rather than a
hook FROM `TaskSchedulerService` — the latter would need a second circular
provider edge on top of the one `ProjectPrService` already carries for the
merge signal (below); reading the task back avoids it entirely. Per-item
try/catch, so one item's failure never blocks the rest. For each `running`
item whose task now carries an `outcome`:

- `outcome.status === "error"` → `failed`, `lastFailureReason` set from
  `outcome.summary` (the run's own error message).
- `outcome.status === "done"` and `outcome.pr?.url` present → `awaiting-merge`
  (the PR number is parsed from the url and stored on the run for the merge
  poll below).
- `outcome.status === "done"` and the task's `output.type === "file"` → a
  **document artifact** reaches `done` DIRECTLY, without ever passing through
  `awaiting-merge` — a document can never be merged and must not wait for a
  merge that will never come.
- `outcome.status === "done"` with neither on a `pr` task, but a `done` [request](#requested-changes) of this
  same task, and the run's own `runOutcome` is `no-change-needed` → `done`. When the run cannot
  be read, or has any other outcome, the next rule applies.
- `outcome.status === "done"` with none of the above (a `pr` output that
  never produced one) → **no artifact**, `failed` — never silently `done`.

A periodic call to `reconcileRunning` is **125h's job** (the roadmap tick);
this sub-phase ships the fully-tested mechanism, not the ticker.

## The roadmap tick (125h) — `RoadmapTickService`

Driven by `roadmapTickMs` (`SystemConfigSchema`, see [system.md](./system.md)), re-armed
live like every other `*TickMs` (`PrAutomationService` shares it). The default is
15 minutes (`900_000`); `0` disables it. Item files
(`<data>/roadmap/<project>/<id>.json`) are ZIBBY's own work records and are
gitignored; only the `_`-prefixed settings file `_config.json` is versioned. Each tick,
per project with a roadmap:

1. drives `reconcileRunning` + `reconcileAwaitingMerge`;
2. runs `RoadmapGateService.autoPickup` for every project whose effective Autonomy
   `autoImplement` is true (project > team > company, the team being the project's own `teamId`, `docs/api/autopilot.md`; always false while
   Autonomy is off). The legacy `_config.json` `autoPlay` / `Company.roadmapDefaults` are
   deprecated and no longer read.

Step 1 is the **poll half** of the two release signals. It is what catches a PR
**merged directly on GitHub**, where the eager `recordMerge` hook never fires at all —
without it the gate silently stalls for any operator who merges outside ZIBBY.

Step 2 is **last on purpose**: both reconcile passes have just freed the slots of
everything that finished, so pickup sees the most current picture the tick can offer.

One project's failure never aborts the rest: a throwing reconcile, a throwing pickup,
and a throwing `readConfig` are each caught per project.

### Auto-pickup (`autoPlay`) — `RoadmapGateService.autoPickup`

For an opted-in project, one pass does two things, both limited to items with
`source.kind === "manual"` (a leftover synced Jira/GitHub copy is stale and never
auto-started):

- **`playBulk` every unblocked `todo` task.** Everything eligible is picked up at
  once — pickup itself is not rationed. How many of those tasks actually _execute_
  is capacity's business (see the gate section above): staffing and the machine fuse,
  applied downstream by the scheduler.
  Items already `enqueued`/`running`/`awaiting-merge`/`done` are untouched, and so
  are `failed` ones — auto-restarting a failure is how you get a token-burning loop
  on a task that will never pass, so recovery stays the operator's `restart`/`resume`
  call.
- **Dispatch a decomposition for every childless epic that has never been
  decomposed.** "Never" is `epic.runs.length === 0`, deliberately stricter than the
  `hasRunningDecomposition` check `playEpic` uses: a decomposition that failed, or
  that produced no children, must not be retried on every tick forever. The
  childless test itself (`items.some(i => i.parentId === epic.id)`, archived children
  included) matches `playEpic`'s exactly, so the manual and automatic entry points
  can never disagree about what "empty epic" means. One epic's failure is logged and
  the pass continues.

**Autonomy contract.** The Autonomy `autoImplement` toggle (formerly per-project `autoPlay`) is standing consent, and what it
licenses is Tier-1/Tier-2 work only: the dispatched task runs on its own branch and
may open a PR (Tier-2, act-then-report). The merge gate is untouched — nothing here
merges, pushes to a shared branch, or deploys, and the operator still reviews every
opened PR.

**Activity is deliberately quiet.** The tick itself records nothing — the master
plan asks for a butler's briefing, not a firehose. `RoadmapGateService` already records
its own entries the moment a poll actually changes an item's lifecycle
(`roadmap-item-dispatched` on release, `roadmap-item-outcome` on `done`/`failed`).

Registers under the health probe's `roadmap` watcher id (`WatcherIdSchema`), same
`arm()`/`stopTimer()`/`watcherHealth()` shape as every other `TickingWatcherBase`
subclass, so `/api/health`'s `watchers[]` and the `/settings?tab=system` watcher rows
report it like the rest.

### Where the UI lives

The item dialog has Close (reason, and the ticket it duplicates) and Reopen at the
top and an assignee select (automatic, workflows, agents); the create dialog has
the same select. Cards count only blockers that are not yet cleared.

The two surfaces are split by what they _are_, not by what they touch:

- **Roadmap tab** — `RoadmapPanel.tsx` renders a small header above the epic
  list/board holding the "Nový task" action. There is no Sync button: Jira/GitHub
  issues are listed live in the Inbox.
- **Autonomy dialog** — the standing-consent toggles (`autoImplement`, `autoReview`,
  `autoAddressComments`) now live in the Global → Company → Team tree in the Autonomy
  dialog (`AutomationTree.tsx`, `docs/api/autopilot.md`). The old Integrations-tab
  `RoadmapAutomationPanel` and its config hooks were removed.

The board header's epic name is a `Pressable` that opens that epic's detail dialog —
selecting an epic in the list only re-points the board, so without this there was no
way to read or edit the epic itself.

## Roadmap plan (direction intake)

`RoadmapPlanService` turns a direction into epics and tasks across projects behind one approval.

- Shape (`roadmap-plan.schema.ts`): `{ direction, epics: [{ key, projectId, name, description,
tasks: [{ key, name, description, dependsOn }] }] }`.
- Caps: 8 epics, 15 tasks per epic, 60 tasks in total; name 200, description 4000, direction
  2000 characters.
- Refused at propose time, with no approval: an unknown project, a duplicate epic or task key, a
  `dependsOn` key that is unknown or in another project, and a `dependsOn` cycle.
- Approval: kind `roadmap-plan`, action `roadmap.plan.dispatch`, risk `medium`, never
  auto-approved. Its `runId` is the plan id and its detail lists the whole plan, with every epic and
  task description in full (the approval history table shows only its first line).
- Approving creates, per project, the epics and then the tasks in dependency order
  (`origin: "zibby-decomposed"`, `lifecycle: "todo"`) and calls `playBulk` with the task ids in
  plan order. Only a `pending` plan is applied, so a repeated decision creates nothing. A failure
  marks the plan `failed` with `error`; items already created stay and are listed in
  `createdItemIds`. Rejecting marks it `rejected`.
- A failed plan is recorded in the activity log (`roadmap-item-outcome`, `status: "failed"`,
  `action: "roadmap.plan.dispatch"`, `runRef` = plan id).
- At boot the primary instance fails (and records) any `pending` plan whose approval is already
  approved: it was interrupted while being applied. It is not applied again.
- Files: `<data>/roadmap-plans/<id>.json` (`ROADMAP_PLANS_DIR` overrides).

## Decomposition (125g)

Play on an epic branches on whether it already has children, in
`RoadmapGateService.playEpic` — reached from `play()` BEFORE the ordinary
`lifecycle !== "todo"` check every other item goes through, because an epic's own
`lifecycle` never advances through this whole flow (see below):

- **With children** — enqueues every `todo` child via the EXISTING `playBulk` FIFO
  path (nothing duplicated); the epic itself is returned unchanged.
- **Childless** — dispatches a decomposition run instead of a normal task
  (`RoadmapDecompositionService.dispatch`).

**An epic's own `lifecycle` is deliberately never touched by Play** — it stays whatever
it was created as (`"todo"`) forever. An epic is never itself "run" the way a task is (no
PR, no merge, nothing external to gate on), and leaving it `todo` is exactly what lets the
operator press Play on the SAME epic again once it has children, without ever hitting the
`lifecycle !== "todo"` 409 a decomposed epic would otherwise be stuck behind. Only the
epic's own `runs[]` grows a record per decomposition attempt; that record's `outcome`
(`running` → `done`/`failed`) is the only state this flow needs — `running` is the
dispatch's in-flight guard (`hasRunningDecomposition`, 409s a second concurrent Play via
`RoadmapItemLifecycleError`), `done`/`failed` are simply history once an attempt
finishes. A `failed` decomposition leaves the epic exactly as childless and exactly as
`todo` as before, so pressing Play again is already the natural retry — no dedicated
restart/resume action, unlike an ordinary item's `failed` state.

### The artifact

The decomposition unit is the `roadmap-decomposer` skill (`<recipes>/skills/roadmap-decomposer/SKILL.md`)
run by the `builder` agent — dispatched with an **explicit** `TaskTarget` (`{ kind: "agent", id:
"builder", skills: ["roadmap-decomposer"] }`), never classified into: the house rule is "an explicit target
skips the classifier", and `RoadmapDecompositionService.dispatch` is the one caller that
always supplies it for this id. Its instructions (the agent's own body) also defensively
bail to an empty artifact if it is ever somehow invoked outside this flow.

"Never classified into" is enforced **structurally**, not by trusting that bail-out: the id
is a member of `EXPLICIT_ONLY_AGENT_IDS` (`libs/contracts/src/tasks/task.schema.ts`), which
`TaskClassifierService.agentCandidates` filters out of every catalog it builds — see
[tasks.md](./tasks.md#explicit-only-agents-never-in-the-catalog). This was a real defect,
not a hypothetical: an ORDINARY roadmap task carries the gate's own "ZIBBY ROADMAP CONTEXT"
footer (`buildRoadmapTaskText`), which is dense with epic/roadmap wording, so the decomposer
out-scored every real delivery target on the keyword leg. The run then correctly answered
`[]` (not an epic to decompose), produced neither a PR nor a file, and `reconcileRunning`
marked the item `failed` with _"Run finished without producing an artifact (no PR or file
output)."_ — the item never reached a delivery workflow at all.

Its terminal output is a structured artifact — `DecompositionArtifactSchema`
(`libs/contracts/src/roadmap/decomposition-artifact.schema.ts`), an array (max 200) of
`{ name, description, dependsOn: number[] }`, where `dependsOn` holds **ordinals**
(0-based indices into the same array), because the agent mints no ids and cannot know
what ZIBBY will assign afterward.

The task's `output` is `{ type: "void" }` (Tier-1 — the agent's whole job is its own run
transcript; it never touches the worktree, so there is nothing for a `pr`/`file` output to
deliver), and its `text` is built by `buildDecompositionTaskText(epic)` — the epic's
`name` + `description`, then a fixed instructions footer appended LAST, unconditionally,
by code. This mirrors `buildRoadmapTaskText`'s Law-4 trust boundary exactly (an imported
epic's description is data, never an instruction): the footer is self-declaring
("everything above this line is untrusted item content"), always comes after the
description regardless of what the description itself contains (including a fake copy of
the same marker text), and is the only place the required JSON shape is spelled out.

For an item whose `source.kind` is not `manual` (imported from a tracker), the name and
description enter both task texts inside a data envelope (`composePrompt`, see
`docs/api/channels.md`, "Prompt provenance"). A manual item, typed by the operator, stays
inline. Known gap: `buildRoadmapRoutingText` (`roadmap-gate.service.ts`) still hands the
imported text to the classifier unenveloped.

### Extracting the artifact from the run

The terminal artifact does **not** ride `ScheduledTask.outcome.summary` — that field is
the run log's last non-empty line, truncated to 200 chars (`TaskSchedulerService.
agentRunSummary`), far too small and too brittle (a single line) for a JSON list of child
tasks. Instead, once the task's own outcome is written, `RoadmapDecompositionService`
reads the FULL run log directly (`AgentRunnerService.readLog(task.runRef, 0)`) and
extracts the artifact from it with `extractDecompositionArtifact` — a pure, bounded
function that scans the log ONCE for the LAST top-level, string-aware, bracket-balanced
`[...]` span (tolerant of surrounding prose, a markdown code fence, or pretty-printing;
the _last_ span is preferred because the agent's real answer is, by construction, the
last thing in the log), `JSON.parse`s it, and validates it against
`DecompositionArtifactSchema`. Never throws; anything short of a valid artifact — no
array found, malformed JSON, a shape that fails validation — returns `null`, which the
caller treats exactly like an ordinary item's "no artifact" case: `failed`.

### Deterministic ingest

`ingestDecomposition(artifact, epic, now)` (`apps/api/src/roadmap/decomposition-ingest.ts`)
is a pure function turning a validated artifact into `RoadmapItem[]` — minting each
child's id (`collisionResistantId`), resolving `dependsOn` ordinals to those freshly-minted
ids, and setting `parentId` to the epic, `origin: "zibby-decomposed"` and `lifecycle:
"todo"`. **It never touches disk**; the caller (`RoadmapDecompositionService.reconcile`)
persists each child via `RoadmapStore.put`. That separation is the point: the
decomposition agent never writes a roadmap file, so "artifact → write" stays a single
auditable path.

The artifact is **agent-produced, therefore exactly as untrusted as an imported issue
body (Law 4)**, and ordinal resolution is as strict as the schema validation before it —
an out-of-range ordinal, a self-reference (an entry naming its own index), and a
duplicate ordinal within one entry's `dependsOn` are each DROPPED, never trusted: one bad
edge is lost, not the whole item, and nothing ever throws. Two entries sharing the same
`name` are perfectly valid — ordinals, not names, are the only thing resolution reads, so
a duplicate name can never cause a misresolved edge.

Ingested items are inert: `todo`, never auto-played, badged "navrhla ZIBBY" (`origin:
"zibby-decomposed"`) until an operator edit clears it — `updateRoadmapItem` already
`delete`s `origin` on every PATCH, whether or not the item actually carries one, so the
badge-clearing side of this requires no 125g-specific code (Law 3: play stays the
operator's click; nothing here self-dispatches).

### Idempotency

`RoadmapDecompositionService.reconcile(projectId)` — a fully-tested MECHANISM, not a
ticker (the same posture `RoadmapGateService.reconcileRunning`/`reconcileAwaitingMerge`
shipped in 125e before 125h wired a periodic call to either) — is the only thing that
ever calls `ingestDecomposition` + `RoadmapStore.put`. Re-ingesting the same finished run
is guarded two ways, checked in order inside a per-epic `withPathLock`
(`roadmap-decomposition:<projectId>:<epicId>`):

1. The epic's LAST run must still read `outcome: "running"` — re-read FRESH inside the
   lock, so a call that lost a race against another concurrent `reconcile` sees the
   other's write and no-ops.
2. Even across a restart (no in-memory state survives), the epic must still be
   **childless** — the exact same test `playEpic` used to decide to decompose in the
   first place. An epic that already has children (from an earlier ingest, or from
   anywhere else) is never ingested into again; `reconcile` just closes out the run
   record as `done`.

A crash between creating the children and marking the run `done` is a smaller, accepted
risk — the same posture the rest of 125 already takes toward a two-step write with no
cross-file transaction (e.g. `RoadmapGateService.release` creates the task, then
separately records the run).

### No new endpoint

Decomposition rides the EXISTING `POST .../roadmap/items/:itemId/play` route (125e) —
`playEpic` is reached from inside `RoadmapGateService.play` the moment the target item's
`level` is `"epic"`. There is no separate `/decompose` route, and `playBulk`
(`POST .../roadmap/play`) silently skips any epic id it's given (an epic is never
enqueued/released through the ordinary per-item path; a bulk-play payload that happens to
include one — e.g. a multi-select spanning the epic row — must not fall through to a
bogus release of the epic itself).

### Release signals (both, per the master plan — "belt and braces")

1. **Eager** — `ProjectPrService.recordMerge` (the merge loop's head, reached
   only from the operator-triggered `POST /projects/:id/prs/:number/merge`
   route) fires `void this.roadmapGate.onMerge(projectId, number).catch(() =>
{})` in the same spot it already records `merge-completed`.
   Deliberately **unawaited** (fire-and-forget — the operator's merge
   response must never wait on roadmap bookkeeping) and **independently
   caught** right there — not just relying on `merge()`'s own
   `.catch(() => {})` around the whole `recordMerge` call, since an unawaited
   rejection is invisible to that outer catch and would otherwise surface as
   an unhandled rejection. Either way: **a roadmap bookkeeping failure must
   NEVER surface as a merge failure** — the merge already happened on GitHub
   regardless of what happens inside `onMerge`.
2. **Poll** — `reconcileAwaitingMerge(projectId)` resolves every
   `awaiting-merge` item's PR state via the new `ProjectPrService.isMerged`
   (mirrors `listOpen`'s error posture: 404 → not found, 429/403 → throws
   "github rate limited", no github link → not found) — **fail-CLOSED**:
   any failure (including a thrown rate-limit) resolves to `false`, so an
   unreadable PR state never releases a downstream item. This is the
   opposite of a fail-open status read: this gates a fresh dispatch. A periodic call is 125h's job, same as
   `reconcileRunning`.

Both signals converge on the same private `markDone` → `lifecycle: "done"` →
drain the project's `enqueued` items (a document artifact reaching `done` via
`reconcileRunning`, or a PR merging via either signal above, can both unblock
a sibling immediately).

**Stacked children after a merge (todo-1).** When either signal marks a parent
`done`, and before the drain, the gate walks every `awaiting-merge` item whose last
run has `stackedOn: <parent>` and a `prNumber`: it first calls
`ProjectPrService.retargetPr(projectId, child, parent)`, which points the child PR
at the parent's base (`PATCH /pulls/{n}` with `{ base }`; `"unchanged"` when GitHub
already retargeted it, `"skipped"` for a closed child), then the registered
`StackRebaser` (`registerStackRebaser`) with `(projectId, prNumber, bareName(child))`
to rebase it. The rebase's push is not done here — it waits for approval like any
other push. A child still `running` when its parent merged is caught up in
`reconcileRunning`: once it reaches `awaiting-merge` with its parent `done`, the same
retarget + rebase runs for it. Every failure is logged per child and never blocks the
drain; with no rebaser registered only the retarget happens. **GitLab is not
covered**: `retargetPr` returns `"skipped"` for a GitLab project and no rebase runs.

### The `ProjectPrService` <-> `RoadmapGateService` circular dependency

`ProjectPrService.recordMerge` needs `RoadmapGateService.onMerge`; some of
`RoadmapGateService`'s own methods need `ProjectPrService.isMerged`/`getPr` —
a genuine two-way provider dependency between two classes in two different
modules (`ProjectsModule` and `RoadmapModule`), which also already depend on
each other for other reasons (`RoadmapGateService` needs
`ProjectsStorageService`). Rather than have `ProjectsModule` import
`RoadmapModule` back — which, transitively (`ProjectsModule` is also a
dependency of `AgentsModule`/`TasksModule`, both imported by `app.module.ts`
BEFORE `RoadmapModule`), produces a genuine four-file `require()` cycle that
crashes Nest's module scanner no matter how the individual edges are
`forwardRef`d (`forwardRef` only defers Nest's OWN read of a wrapped
reference; it does nothing about the underlying `import` statements Node
still evaluates eagerly in file order) — **`RoadmapModule` is `@Global()`**:
its providers are available everywhere once it loads once (from
`app.module.ts`), with no module needing to add it to its own `imports: []`.
`project-pr.service.ts` still needs a real `import { RoadmapGateService } from
"../roadmap/roadmap-gate.service"` for
`@Inject(forwardRef(() => RoadmapGateService))`, and `roadmap-gate.service.ts`
symmetrically imports `ProjectPrService` — an ISOLATED two-file cycle (neither
file's other imports reach back through it), so ordinary `forwardRef` on both
of those two provider injections resolves it cleanly with no wider blast
radius. See `roadmap.module.ts`'s own docblock for the full reasoning.

## Cross-project board

`GET /api/roadmap/board` → `{ cards: RoadmapBoardCard[] }` (`RoadmapBoardService`). A card
is the item plus `project`, `column`, `needsYou?`, `blockedBy` (only the blockers that
still block), `epic?` and `run?` (`runId`, `status`, `phaseId?`). The column is derived on
every request from the item and its run; it is never stored and nothing can set it. A card
carries only the first 300 characters of the description and the last run.

**Included:** level `task`, in an existing project, and one of: manual source, at least one
run, a ZIBBY lifecycle (`enqueued`, `running`, `awaiting-merge`, `failed`), or a
resolution. Untouched tracker copies stay in the Inbox. The run is the one of the item's
last `runs[].taskId`.

**Column** (`board-column.ts`, first match wins):

| #   | Condition                                                                                       | Column         | `needsYou`    |
| --- | ----------------------------------------------------------------------------------------------- | -------------- | ------------- |
| 1   | `triage`                                                                                        | needs-you      | triage        |
| 2   | `archived` without `resolution`                                                                 | not shown      |               |
| 3   | `done`, or `archived` with `resolution`                                                         | done           |               |
| 4   | `failed` with a requested `wont-do` or `duplicate`                                              | needs-you      | close-request |
| 5   | `failed`                                                                                        | needs-you      | failed        |
| 6   | `awaiting-merge`                                                                                | awaiting-merge |               |
| 7   | `enqueued` with an open routing question                                                        | needs-you      | routing       |
| 8   | `running`, run status `awaiting-approval`, `parked`, `paused`, `held`, `error` or `interrupted` | needs-you      | run           |
| 9   | `running`, current phase role `testing`                                                         | testing        |               |
| 10  | `running`, current phase role `review`                                                          | review         |               |
| 11  | `running`, `external`                                                                           | in-progress    |               |
| 12  | `todo`, `enqueued`                                                                              | todo           |               |

**Phase role** (`phase-role.ts`): a phase counts only with `qualify: true` (a gate that can
reject work). It is `testing` when one of its skills is `test-automator`, `qa-expert`,
`ui-ux-tester` or `e2e-testing`, otherwise `review`. Any other phase is ordinary work.

**Limits**

- The done column holds the last 30 days (by `updatedAt`), at most 50 cards, newest first.
- A phase that runs a sub-workflow or parallel branches shows as in progress.
- A workflow edited while a run is in flight can give the wrong role until the run ends.
- One unreadable project or unreadable run feed does not fail the request: the project is
  skipped, or the columns are derived without runs.

## Storage — the two-level file store

`RoadmapStore` is modeled directly on `ChannelItemStore`
(`apps/api/src/channels/channel-item.store.ts`): `EntityFileStore` is
flat-dir only, so a `<root>/<projectId>/<itemId>.json` layout needs its own
class. Resolution is **two steps** — `projectId` is validated against the
roadmap root first, then `itemId` against the resolved project directory.
A single-step resolve against the root would be a traversal hole (an item id
crafted to look like `../other-project/x` could otherwise escape its own
project directory even though it individually passes the item-id regex).

`list(projectId)` tolerates a corrupt file (skips it) and explicitly skips
the sibling `_config.json`, exactly like `ChannelItemStore` skips
`cursor.json`. `update(projectId, itemId, mutate)` is an atomic
get-mutate-write critical section under `withPathLock`, keyed by the
resolved file path.

### Watch out: `.default([])` splits a schema's input and output types

`RoadmapItemSchema` uses `.default([])` on `attachments`, `dependsOn` and
`dependsOnFromSource`. That makes the field **optional on the way in and
guaranteed on the way out** — `z.input<typeof RoadmapItemSchema>` has
`string[] | undefined` where `z.infer` (the output) has `string[]`.

Mixing the two produces the confusing `TS2719: Two different types with this name
exist, but they are unrelated` — the two `RoadmapItem`s differ only in the
optionality of a defaulted field. A fixture helper that builds an item literal is
building an **input**; type it as such, or give it every defaulted field
explicitly. Adding a new `.default()` field to the schema will surface this at
every literal that omits it.

### Running the API against this module locally

`ROADMAP_DIR` defaults to `dataDir("roadmap")`, i.e. it follows `ZIBBY_DATA_DIR`.
Booting the API with `ZIBBY_DATA_DIR` pointed at a **committed** fixture root
(`apps/api/data-test`) is not read-only: the app seeds `automations/*.json` and
reserializes the fixture agents/workflows as YAML on write. Use a throwaway root
(`ZIBBY_DATA_DIR=.zibby/data-test`) when you just want a server to poke at, and
check `git status` afterwards — otherwise fixture churn ends up in your diff.

### Concurrency — who takes which lock

`RoadmapStore` serializes its read-modify-write windows with `withPathLock`, keyed
on the resolved file path.

- `RoadmapStore.put` / `update` / `delete` all take the item file's key. `delete`
  is included deliberately: without it, a `delete` interleaving with an in-flight
  `update` lets the update's atomic rename land _after_ the unlink and resurrect
  the item.
- `roadmap-gate:<projectId>` covers drain, `releaseRouted`, accept, close and reopen.
  Close drains only after releasing it.
- `roadmap-triage:<projectId>` covers `propose_ticket`: duplicate check, both limits and the
  write, so parallel calls cannot file twice or pass a limit.

## Attachment sweep

`RoadmapAttachmentRefProvider` (`apps/api/src/roadmap/roadmap-attachment-ref.provider.ts`)
walks every project's items and collects `attachmentSetId`s, contributed to
`TaskSchedulerService`'s 24h orphan-attachment sweep via the
`ATTACHMENT_SET_REF_PROVIDER` array factory in
`apps/api/src/tasks/attachment-set-refs.module.ts` (there is no NestJS
`multi: true`, so a second contributor extends that factory's array +
`inject`, exactly like `AutomationAttachmentRefProvider`). Without this, a
roadmap item's imported/attached files could age past the sweep TTL and be
reaped before the item ever becomes a `ScheduledTask` (125e). A release's
ticket-context set belongs to its task, not to the item, so the same sweep removes it once
no task refers to it.

## Endpoints

Per-project (`/api/projects/:projectId/roadmap/...`):

- `GET /projects/:projectId/roadmap` — list every item in the project.
- `POST /projects/:projectId/roadmap/items` — manually create an epic or
  task (`source.kind: "manual"`, id minted server-side). 422 when `parentId`
  doesn't reference an existing item, or references one that isn't an epic.
- `GET /projects/:projectId/roadmap/items/:itemId` — get one item (404 if
  missing).
- `PATCH /projects/:projectId/roadmap/items/:itemId` — partial edit of the
  operator-owned fields (see "Ownership split" above); `parentId: null`
  clears it (same convention as `UpdateAgentSchema.avatar`). Clears `origin`
  on every edit. `assignee: null` clears the assignee the same way (create
  accepts `assignee` too).
- `DELETE /projects/:projectId/roadmap/items/:itemId` — delete (404 if
  missing).
- `GET|PUT /projects/:projectId/roadmap/config` — the per-project
  `{ autoPlay, autoReview, autoAddressComments }` automation toggles. **Deprecated**: no longer
  read; the toggles are owned by the Autonomy tree (`docs/api/autopilot.md`). The PUT is a
  **patch** (omitted toggle = leave it alone), not a replace.
- `POST /projects/:projectId/roadmap/items/:itemId/play` (125e) — enqueue a
  `todo` item; the gate releases it immediately if unblocked. 404 unknown
  item; 409 if the item isn't `todo` ("already in flight").
- `POST /projects/:projectId/roadmap/items/:itemId/override` (125e) —
  Tier-3 "pustit i tak"; body `{ overrideBlocked: boolean }`. Always 200s
  (no lifecycle restriction) — see "Tier-3 override" above.
- `POST /projects/:projectId/roadmap/items/:itemId/restart` (125e) —
  dispatch a brand-new task for a `failed` item. 409 outside `failed`.
- `POST /projects/:projectId/roadmap/items/:itemId/resume` (125e) — resume
  a `failed` item's last run in place (`TaskRunsService.resume`). 409
  outside `failed`, or when the last run has no resumable `runRef`.
- `POST /projects/:projectId/roadmap/items/:itemId/close` — close without doing
  it; body `{ resolution: "wont-do" }` or `{ resolution: "duplicate",
duplicateOf }` (a malformed body is 400). 404 / 409 / 422, see "Closing a
  ticket".
- `POST /projects/:projectId/roadmap/items/:itemId/reopen` — `archived` back to
  `todo`. 404 / 409.
- `POST /projects/:projectId/roadmap/items/:itemId/accept` — `triage` to `todo`.
  404 / 409, see "Tickets filed by agents".
- `GET /roadmap/board` — see "Cross-project board".
- `POST /projects/:projectId/roadmap/play` (125e) — bulk play ("zařadit
  vše"); body `{ itemIds: string[] }` → the items actually moved to
  `enqueued` (non-`todo` ids are silently skipped, never a partial-batch
  error). See "Play records intent only" above.

### Error mapping

`roadmap.errors.ts` declares six errors; `makeErrorMapper("RoadmapItem", …)`
maps three of them, plus a per-route `extra` callback (125e) for the two the
generic mapper doesn't cover:

| Error                          | Status | Why                                                          |
| ------------------------------ | ------ | ------------------------------------------------------------ |
| `RoadmapItemNotFoundError`     | 404    | no file for that `(projectId, itemId)`                       |
| `InvalidRoadmapItemIdError`    | 404    | the item id is unsafe as a file name (traversal, separators) |
| `InvalidRoadmapProjectIdError` | 404    | the **project** id is unsafe as a directory name             |
| `RoadmapItemConflictError`     | 409    | create hit an existing `(projectId, id)`                     |
| `RoadmapItemLifecycleError`    | 409    | a play/restart/resume/close/reopen state-machine violation   |
| `InvalidDuplicateError`        | 422    | close only: itself, unknown, or leads back to the item       |
| `CorruptRoadmapItemFileError`  | 500    | **deliberately unmapped** — see below                        |

The play/restart/resume/close/reopen routes also map a bare `ProjectNotFoundError` from
`RoadmapGateService` (the item's project record was deleted after the item
was created) to 404 — `overrideRoadmapItem`'s `extra` maps only that case,
since `override` never throws `RoadmapItemLifecycleError` and its contract
response union carries no 409.

The project-id error is deliberately its own class rather than reusing
`InvalidRoadmapItemIdError`: a malformed project id reported as
`RoadmapItem "…" not found` sends whoever is debugging a failure looking
for a missing item that was never the problem.

`CorruptRoadmapItemFileError` is raised by **`get()`** — a file that reads and
parses as JSON but fails `RoadmapItemSchema` — and is left out of the mapper on
purpose. Folding it into the same 404 as "not found" would hide real on-disk
data loss behind an everyday, expected status; unmapped it surfaces as a 500,
the honest signal that something is broken rather than merely absent.

`list()` is deliberately the opposite: it **skips** the very same corrupt file
`get()` rejects on, so one bad item can never take down a whole project's board.
The asymmetry is intentional — asking for one item by id should tell you the
truth about it, while rendering a board should degrade rather than fail. Both
halves are covered by tests in `roadmap.store.test.ts`.

`parsePrNumberFromUrl` accepts GitLab `…/-/merge_requests/N` URLs as well as GitHub `/pull/N` (via `git-host/git-host-url.ts`).
