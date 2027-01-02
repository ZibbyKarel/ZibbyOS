# Task scheduling & routing

## What is a Task

A `ScheduledTask` is a deferred or immediate unit of work created by the operator.
At dispatch it goes through classification → routing → the same runners a direct
agent start would use.

## Task lifecycle

```
scheduled    ← created with a future scheduledAt
    ↓
  tick()     ← daemon runs once per configured interval
    ↓
queued       ← no run slot free right now: the global `maxConcurrentRuns` or the project's
                 `budget.maxConcurrent` is full
                 (no approval). Drained by project round-robin -> oldest first.
held         ← spend exceeded the budget cap (waits for approval to release)
pending      ← interactive path (dialog): accepted, classification + spawn run IN THE BACKGROUND
    ↓
dispatched   ← handed to a runner
    ↓
awaiting-output ← legacy: a `pr` output parked at the old gate (durable; approve/reject
    ↓             → outcome, back to dispatched). New `pr` outputs open immediately
    ↓             (Tier-2, no park) — this state only drains runs parked before that change.
success | failed | cancelled
```

`TaskSchedulerService` owns the whole lifecycle.

Tasks are one `<id>.json` each. The store also keeps the live ones (`dispatched` with no outcome) in
memory (`ScheduledTasksStorageService.listActive`): its own writes update the index at once and
every full listing rebuilds it, so a task file edited by hand shows up after the next full listing.

### `pending` — background dispatch (interactive path)

So the New Task dialog doesn't block on the full spawn (Haiku naming, classification,
and starting the runner can take seconds), the interactive path (`POST /api/tasks` from
the dialog) runs with `background = true`: the fast guards (limit / budget /
capacity) run synchronously, then the task is persisted as `pending` and the
response returns **immediately** as `{ outcome: "pending", task }`. Classification
and spawn finish in the background (`dispatchPending`) → the task flips to
`dispatched` (born linked to `taskId`), or to `failed` with a reason when there's
nowhere to route it (never a silent no-op — Law 5). The dialog redirects to
`/runs?run=<task.id>` and the feed row flips in place from `pending` to the run
(selection follows `taskId`).

Server-side callers (chat, channel triage, proposed-task) don't set `background` —
they stay synchronous and keep the original `dispatched` / `EmptyCatalogError`
semantics.

## Creating a task

```
POST /api/tasks
Body: {
  title?: string             # optional short name; blank → derived from `text` via Haiku (`spawnOneShot`, haiku tier — `claude -p` or opencode per the engine, A32, 15s), falling back to the first non-empty line
  text: string                # the task description (what the RUN receives)
  routingText?: string        # the text to ROUTE on, when it differs from `text`.
                              # Absent (the ordinary case) → `text` is used for both.
                              # For a caller that wraps the operator's/issue's own words
                              # in framing an ACTOR needs but a RANKER must not see —
                              # today only the roadmap gate. See "Routing text" below.
  paths?: string[]            # files / directories (max 64)
  attachmentSetId?: string    # a previously-uploaded attachment set (POST /api/tasks/attachments)
                              # a workflow target gets it in <run>/context/attachments/
  todoId?: string              # the TODO note (docs/api/todo.md) this task was created
                               # from; stamped handled after the task is created (best-effort)
  projectTodo?: { projectId, number }  # vault TODO line to tick when the run is done
                               # (docs/api/todo.md)
  fromRunRef?: string          # start from that workflow run's latest artifact: a workflow run
                               # gets it in context/from-run/, an agent run appended to the prompt
  scheduledAt?: number         # epoch ms; absent or in the past → immediate dispatch
  output?: TaskOutput          # what happens to the finished work (PR / file / void).
                               # Absent = inherit (a workflow target keeps its own
                               # outputs:, an agent/orchestrator target delivers
                               # nothing). See "Task output" below.
  target?: TaskTarget          # Phase 11: a pre-chosen target that skips classification
                               # (a scheduled loop carries { kind: "loop", id }; the
                               # scheduler re-dispatches to that target on tick instead
                               # of re-classifying). An agent target may carry
                               # skills?: SkillId[] (max 8) — injected into the
                               # run's task in order (see agents-runs.md)
  source?: "operator" | "department"  # ZB-04a / O-18: who created this task. Only these
                               # two are client-settable (any other value is a 400; the
                               # other legs stamp it server-side, see below); absent
                               # defaults to "operator", or "department" when the target
                               # is an explicit @department mention.
  immediate?: boolean          # Operator-set (quick action "Run immediately"), and forced on
                               # for every `source: "automation"` task (NOT `"goal"` — goal
                               # tasks take a slot and queue when the cap is full): the run
                               # takes no run slot, so it bypasses the global and per-project
                               # concurrency caps. Budget hold, usage limits and gates still apply.
  engine?: "claude" | "opencode"  # The firing automation's engine override (+ engineModel); wins over
  engineModel?: string            # the agent's own engine for an agent target. Persisted on the task.
                                  # Over HTTP (`POST /api/tasks`) either one needs the operator token (401).
                                  # The usage-limit deferral / Claude-budget bypass honour it too (agent targets).
  automationId?: string        # Stamped by the automation scheduler: the automation firing
                               # the task. Persisted on the task and enriched onto its
                               # `TaskRun.automationId` (drives the Bridge "Automation runs" widget).
  goalId?: string              # Stamped by the goal engine (`source: "goal"`, docs/api/goals.md):
                               # the goal whose start-task / run-loop started it. Persisted and
                               # enriched onto `TaskRun.goalId`.
}
```

The `{ kind: "chain" }` target was removed along with the chains feature: it can no
longer be created, and a legacy stored one reads as absent. Signal-triggered work is
handled by [automations](./automations.md#signal-bus).

There is no client-supplied `projectId` field — project attribution is always
derived server-side by `matchProject` (deterministic, no tokens), never asserted by
the caller (Law 4). The same rule keeps **`roadmapItemId`/`roadmapItemLabel`** off
this input: they are provenance too, written onto the persisted `ScheduledTask` by
`RoadmapGateService.release()` (see
[roadmap.md](./roadmap.md#the-issue--run-link-both-directions)) and enriched onto
`TaskRun` in `enrichRunWithTask`, so a run detail can link back to the issue it
solves. A client-settable "this task belongs to issue X" would be forgeable
provenance.

**`reworkOfTaskId`** is likewise server-written only: an address-comments pass carries the id of
the task that opened its PR (see
[inbox.md](./inbox.md#address-review-comments-post-apiinboxprsaddress-comments)). The run feed
and archive fold such a pass into the origin run, which lists it in `reviewPasses` (oldest
first); the pass is still served by id and links back through `reworkOf`. A pass whose origin run
is gone stays a feed row of its own.

**`prReview`** (Phase 129 P2) is the same kind of server-only provenance: stamped by
the PR inbox's "Do code review" flow (`InboxReviewService`, `docs/api/inbox.md`) via
`ScheduledTasksStorageService.setPrReview`. At terminal `done`,
`TaskOutputService.handleTerminal` checks it before the `output` sink: it reads
`zibby-pr-review.md` (`PR_REVIEW_ARTIFACT`) from the run's `cwd` and parks a Tier-3
`pr-review` approval with the review as `detail`; no artifact → no approval,
`prReview.state = "failed"`. Every inbox review level is now a `pr-review-*` workflow,
so the live path is `TaskSchedulerService.writeWorkflowOutcome` →
`TaskOutputService.parkPrReview(task, text, run.approvedFinalGate, run.approvedReviewEvent)` (`parseThreadOutcomes` there tolerates an `Outcome:` label before `done in` / `skipped:` / `question:`): when the
operator already approved the final `comment` phase at its gate, the approval is
recorded and approved in one go (posted with the review event the operator picked at the gate (todo-10; none → COMMENT)), otherwise it parks as pending.
The parked text is one readable document — a summary plus `### path:line (Severity)`
blocks (todo-22) — which `suggestReviewEvent` reads (a labelled finding line or a
severity heading → REQUEST_CHANGES); the runner posts the blocks as inline comments
(see `docs/api/inbox.md`), pinned to `prReview.headSha` (`commit_id`) when the PR head was
read at start.

**`prRebase`** (todo-11) is the rebase counterpart: stamped by `InboxRebaseService.start`
via `ScheduledTasksStorageService.setPrRebase`, written to `awaiting-approval` by
`TaskOutputService.parkPrRebase` from `writeWorkflowOutcome` (with the run's `worktree`
and `rebasedSha`, the worktree HEAD ZIBBY read then — the only sha the runner pushes),
and to `pushed`/`discarded`/`failed` by the `pr-rebase` approval runner. An interrupted
run with `prRebase.state === "running"` gets an error outcome, like a review. The runner
pushes only while `prRebase.state === "awaiting-approval"`; a clean approval
(`isCleanPrRebase`: `conflictAtStart === false` + `Conflicts: none`) pushes with
`allowRewrittenCommits: false`, any other — resolved conflicts approved on the spot
(todo-17) or operator-approved — with `true`. A PR squashed before the rebase (more than
10 own commits) reports `Conflicts: 0 files`, which `isAutoPushPrRebase` accepts and which is not
"clean", so its rewritten commit passes the guard.

**`prAddressComments`** (PR inbox redesign) is the "Address review comments" counterpart:
stamped by `InboxAddressCommentsService.start` via `setPrAddressComments` (`repo, number, url,
head, base, headSha, state: "running"`), written to `awaiting-approval` by
`TaskOutputService.parkPrAddressComments` from `writeWorkflowOutcome` (with `report`,
`worktree`, `approvalId` and `fixedSha`, the worktree HEAD ZIBBY read — the only sha the runner
pushes; no report / no worktree / no new commits → `failed` + `note`), and to
`pushed`/`discarded`/`failed` by the `pr-address-comments` approval runner, which pushes only
from `awaiting-approval`, fast-forward only. An interrupted run with `state === "running"` gets an
error outcome (a run that ends while the task is still `approved`, i.e. the `deliver` phase never ran, marks it `failed` with note `run ended before delivery`). `replies` / `replied` / `repliesNote` record the thread replies, `resolved` / `reviewersRequested` / `followUpNote` the thread resolving and the review re-request (`reviewersRequested` = authors of the addressed threads plus users with changes requested; see
`docs/api/inbox.md`). `auto: true` (todo-16, server-written by `PrAutomationService` only) marks
a heartbeat-started run: its push is never approved on the spot, even after `Addressed: all`.
`prReview.auto: true` marks a heartbeat-started review the same way (posting is gated as always).
A heartbeat-started review or address-comments task also carries `autonomyAt`: the PR's places in
the autonomy tree (one `{ companyId, teamId, projectId }` per team, or just the company and project) where autonomy
resolves its approvals (`docs/api/autonomy.md`; an empty place has no cell and is always `manual`; while ZIBBY is off, i.e. paused, nothing is auto-approved anywhere).

**`prFixCi`** ("Fix CI") mirrors `prAddressComments` without replies: stamped by
`InboxFixCiService.start` via `setPrFixCi` (`repo, number, url, head, base, headSha, ownPr,
state: "running"`), written to `awaiting-approval` by `TaskOutputService.parkPrFixCi` from
`writeWorkflowOutcome` (with `report`, `worktree`, `approvalId` and `fixedSha`, the worktree HEAD
ZIBBY read — the only sha the runner pushes; no report / no worktree / no new commits → `failed` +
`note`), and to `pushed`/`discarded`/`failed` by the `pr-fix-ci` approval runner, fast-forward
only. An interrupted run with `state === "running"` gets an error outcome; a finished run whose
`prFixCi` awaits approval reads `awaiting-approval` in the run list. A heartbeat-started fix
("Automatická oprava CI mých PRs") also carries `auto: true` (never pushed by the click rule —
only an `auto` Oprava CI level (`autoFixCi`) pushes it onto the operator's own PR) and `triageTaskId`.

**`prCiTriage`** ("CI triage") is stamped by `InboxCiTriageService.start` on a `pr-ci-triage`
task (`repo, number, url, head, headSha, failingChecks, ciCompletedAt, state: "running"`).
`TaskOutputService.parkPrCiTriage` reads `zibby-pr-ci-triage.md` and writes `triaged` +
`verdict` (`flaky | infra | code | unclear`) + `report`, or `failed` when there is no verdict.
The PR heartbeat then moves it to `rerun` (failed jobs re-run; `awaiting-approval` → a
`pr-ci-rerun` approval unless `autoFixCi` is `auto`, `discarded` on reject), `fix-started`
(`fixTaskId` of the `pr-fix-ci` task) or `parked` (gave up, `note`). An interrupted run with
`state === "running"` gets an error outcome.

`todoId` (the new-task sheet's `todo` preset) names a TODO note: once the task exists — in any
starting state (queued, running, scheduled, held) — `createTask` stamps the note
`handled: { taskId, at }` (see [todo.md](./todo.md#task-link)). A missing note is ignored; a failed
write is logged and never fails the create. The id is not stored on the task.

`scheduledAt` absent or in the past → `createTask` runs classification + dispatch
immediately. From the dialog (`background = true`), dispatch happens in the
background and the endpoint returns `pending` right away (see "`pending` —
background dispatch" above).

### Routing text — what a ranker sees vs. what a run sees

`routingText` splits the two readings of a task that had always been the same string.
It is **routing-only by contract**: nothing dispatches, logs or displays it, and the
run always receives `text`.

It exists because the roadmap gate appends a trust-boundary footer to every imported
issue (`buildRoadmapTaskText`, see
[roadmap.md](./roadmap.md#the-footer-must-not-reach-the-ranker)) — ~120 words of
English prose about system-generated framing, instructions and untrusted content. That
is the right thing to show an agent about to _act_ on the item, and the wrong thing to
feed a term-overlap ranker: its vocabulary (`code`, `content`, `including`, `create`)
overlaps prose-heavy agent descriptions far more than it overlaps any real task, so the
footer competes with the item's own words.

It measurably decided a misroute. Two JIRA-imported items — a pnpm/Turborepo monorepo
skeleton and a feasibility spike — were both ranked onto `documentation-engineer`,
whose catalog blob ("…create, architect, or overhaul comprehensive documentation
systems … keeps pace with code changes") shares exactly those terms with the footer.
The gate now sets `routingText` to the item's bare name + description
(`buildRoadmapRoutingText`) while `text` keeps the framing.

⚠️ It has to be honoured at **both** stages. Stage 1 runs in the gate, but stage 2 runs
later inside `createTask` (`resolveDepartmentTarget`), which reads
`input.routingText ?? input.text` — stripping the footer only for stage 1 would have
left it in the haystack of the pass that actually picks the running unit.

This is the same failure class as
[explicit-only agents](#explicit-only-agents-never-in-the-catalog), closed at the
source rather than one agent id at a time.

## Classification (TaskClassifierService)

**File:** `apps/api/src/tasks/task-classifier.service.ts`

The classifier finds the best target for the task's text, in up to two stages:

1. **Stage 1 — the switchboard. DEPARTMENTS ONLY (NS2 F9).** The catalog is exactly
   one coarse `department` candidate per department that owns ≥1 workflow or active
   agent (`departments` membership) — `stage1DepartmentCandidates`, and nothing else. A
   department candidate's `search` is its Czech mandate, so mandate-term overlap
   ranks it in the keyword-scorer leg too.

   Stage 1 asks exactly one question: **"whose domain is this?"** Concrete agents
   and workflows are no longer offered here.

   > **Changed in F9.** Stage 1 used to list every active agent and every workflow
   > _alongside_ the department candidates, and let one ranking pass choose between
   > them. That asked the router to compare units at two different levels of
   > abstraction — `code-reviewer` (an agent) against `Dev` (the department that
   > owns that very agent). They are not peers: one contains the other, so
   > whichever won was arbitrary, and the two winners produced materially
   > different runs. A direct agent/workflow pick also skipped the size policy
   > entirely, since `EFFORT_RULE` only ever reaches the scoped stage-2 preamble —
   > which is how a one-line fix could draw the full five-phase `delivery`
   > workflow with nothing asking whether the hammer fit.
   >
   > The knock-on effect is the enforcement behind F9's "no free units": an agent
   > or workflow with **no `department`/`departments` is unroutable by construction**,
   > because no catalog contains it and the classifier can emit nothing else.

2. Keyword scoring — counts word overlap between the task text and each candidate's
   `search` blob (an LLM router runs first in production; the keyword scorer is the
   deterministic fallback; `isCoherent` rejects an orchestrator/loop pick, but a
   seated `department` pick is coherent)
3. Returns a `TaskRouting`:
   ```typescript
   {
     // stage 1 emits only "department" | "orchestrator" since F9;
     // "agent" / "workflow" come from the scoped stage-2 pass or an explicit target
     target: "agent" | "workflow" | "department" | "orchestrator"
     id?: string        // agent/workflow/department id (the orchestrator has none)
     confidence: number // 0–1
     reason: string     // why this target
     runnerUp: { target, confidence, reason } | null  // NS2 F10
     ambiguous: boolean                               // NS2 F10
   }
   ```
4. If the catalog is empty → `EmptyCatalogError` → HTTP 422

### An outage and a coin flip are different failures (NS2 F10)

`route()` returns a `RouteResult` — `{ kind: "routed" | "ambiguous", routing }` — because
the two ways routing can fail want opposite handling. Both carry a usable `routing`, so a
caller that doesn't care reads `.routing` and behaves exactly as before.

| What happened                                                                       | Kind        | Keyword scorer | Outcome                               |
| ----------------------------------------------------------------------------------- | ----------- | -------------- | ------------------------------------- |
| Router answered decisively                                                          | `routed`    | skipped        | dispatch                              |
| Router unusable — CLI missing, 8s timeout, unparseable, unknown id, no `confidence` | `routed`    | **consulted**  | dispatch (scorer, then terminal rule) |
| Router answered, but its top two are inseparable                                    | `ambiguous` | **skipped**    | caller's tier decision                |

The keyword scorer is strictly an **availability net**. A dead subprocess must never
become an operator question — so that path always resolves, and a terminal fallback is
never flagged `ambiguous`. Conversely, an ambiguous verdict never consults the scorer: a
term-overlap guess is not a tie-breaker for a model's own admitted doubt, just a
differently-shaped guess that would silently out-rank it.

**The signal is a margin, not a threshold.** `isAmbiguous(routing)` (pure, exported) is
true when `confidence - runnerUp.confidence < ROUTER_AMBIGUOUS_MARGIN` (0.15), or when
`confidence < ROUTER_CONFIDENCE_FLOOR` (0.35) — the latter catching a reply that names no
alternative at all. Absolute `confidence` is Haiku's own self-assessment
(`claude-cli-router.ts` asks for its "calibrated 0..1 belief") and is not calibrated: it
collapses onto 0.9/0.95, so an absolute gate either never fires or fires arbitrarily. Both
numbers in a margin come from one completion and share that bias, so their difference stays
informative.

Relatedly, a reply with **no usable `confidence` is now rejected outright** rather than
defaulted to `0.5`. The old default was harmless only while nothing read the number; once a
threshold does, a mid-scale default turns a parse gap into a routing decision.

**Who acts on `ambiguous`** — the asymmetry is about what a wrong pick costs:

| Caller                                                  | On ambiguous                                                                                                                  |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `classify()` — the interactive preview                  | Carries the flag to the wire. The preview + manual picker _is_ the intervention; no gate.                                     |
| `classifyWithinDepartment()` — stage 2                  | **Strips it and guesses.** Bounded cost: one `cheapestWorkflow` run inside a named department.                                |
| `classifyDepartment()` — the autonomous roadmap release | **Exposes it.** A wrong pick is a whole wrong department and nobody sees a preview → Tier-3 park (see `docs/api/roadmap.md`). |

`POST /api/tasks/classify` returns this **raw stage-1 verdict** — a `department`
target is NOT resolved further by this endpoint, so previewing a task shows the
switchboard's coarse pick as-is.

### Explicit-only agents (never in the catalog)

`EXPLICIT_ONLY_AGENT_IDS` (`libs/contracts/src/tasks/task.schema.ts`) lists agents the
classifier must **never** pick out of free text. They are real, stored, dispatchable
agents — the only sanctioned way in is a caller supplying an `explicitTarget`, i.e. the
house rule "an explicit target skips the classifier", read from the other side.

The filter lives in `TaskClassifierService.agentCandidates` — the single projection shared
by `buildCandidates` (stage 1) and `departmentCandidates` (stage 2) — so neither the
top-level switchboard nor a scoped department pass can reach one, even if such an agent is
later given an `department`. Because the id is then absent from `candidates`,
`isCoherent` also rejects an LLM verdict that names it outright.

Current members:

| Agent id                                                                                                                        | Explicit dispatcher                                 | Why                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------ |
| `roadmap-decomposer` (skill of `builder`; the id is also kept in the list so a legacy stored agent of that id stays unroutable) | `RoadmapDecompositionService.dispatch` (Phase 125g) | Answers only with a decomposition artifact — any other task yields `[]`. |

This is a **structural** guarantee on purpose. Before it existed, the promise lived only as
a sentence in the decomposer's own system prompt, and an ordinary roadmap task — whose text
the roadmap gate itself stamps with an epic/roadmap-heavy "ZIBBY ROADMAP CONTEXT" footer —
out-scored every real delivery target, ran the decomposer, got `[]` back, produced no
artifact, and died `failed`. See [roadmap.md](./roadmap.md#the-artifact).

That footer went on to win a second misroute the same way, for a non-listed agent
(`documentation-engineer`), which is why the fix moved upstream: routing now reads the
item's own words via [`routingText`](#routing-text--what-a-ranker-sees-vs-what-a-run-sees)
rather than the framed text. This list stays as the per-agent backstop for agents whose
_own_ description is the hazard.

### Stage 1 only — `classifyDepartment` (department-first callers)

A caller that wants the switchboard to answer **only** "whose domain is this?" — and
to let the department pick its own unit — calls `classifyDepartment(input, preferred?)`
instead of `classify`. `RoadmapGateService.release()` is the first such caller (see
[roadmap.md](./roadmap.md#department-first-release)). It is the North-Star-2 Department
Charter read literally: _"The global classifier only picks the department; the department
picks the unit."_

Three differences from `classify` that carry weight:

- **The catalog is department-only** — concrete agents/workflows are never offered, so
  the verdict cannot skip the department layer. A router verdict naming a concrete unit
  fails `isCoherent` (it isn't in this catalog) and falls through.
- **Every candidate is SEATED by construction.** `stage1DepartmentCandidates` only emits
  departments owning ≥1 workflow or active agent, so the returned target can never trip
  `DepartmentEmptyRosterError` downstream — the one real hazard of routing this way,
  since 7 of the 11 departments own nothing today.
- **No `enrich`** — no loop synthesis, no tool-grant proposal. Those belong to the
  interactive composer; a gate release wants the bare verdict.

`preferred` is the caller's domain default, used only when nothing matches confidently
and only if that department is actually seated (otherwise the first seated candidate
wins). Returns `null` only when NO department is seated at all — which a caller must
read as "don't direct this task", not as a failure.

⚠️ A stage-1 department candidate's `search` blob is the department's **mandate**, not its
owned units' descriptions. Keyword-leg overlap is therefore against mandate wording
(and the mandates are Czech).

### Stage 2 — inside a department (`classifyWithinDepartment`)

When an actual task dispatch (not the preview endpoint) lands on a `kind: "department"`
target — either the switchboard's own stage-1 pick, or an operator's explicit
`@`-mention — `TaskSchedulerService` resolves it to a concrete unit before starting a
run, via `resolveDepartmentTargetOrNull` / `resolveDepartmentTarget`:

- **0 owned units** (no workflow or active agent with that `department`) — the
  undirected switchboard path falls back to the orchestrator (soft, like any other
  low-confidence verdict); the explicit `@mention` path instead throws
  `DepartmentEmptyRosterError` (a clear Czech message) → HTTP 422 — a mandate without
  capability shouldn't pretend to execute.
- **1 owned unit** → dispatches straight to it (workflow before agent); the scoped
  classifier is never called.
- **2+ owned units** → `classifyWithinDepartment(input, departmentId)` — the same
  router/keyword-scorer machinery reused with the catalog restricted to that
  department's own workflows + active agents (never another department), and the LLM
  router prompt gets an extra `preamble` (the department's mandate + an "owned units"
  list, each line labelled with its ladder rung, + `EFFORT_RULE`) so it reasons about
  the mandate, not bare catalog rows. A low-confidence stage-2 verdict resolves per
  `DEPARTMENT_FALLBACK[departmentId]`: `"orchestrator"` (defer to the global
  orchestrator) or `"primary"` (stay inside the department, dispatch its **cheapest
  owned workflow**) — a typed `Record` over the closed `DepartmentId` enum, so a new
  department id fails `tsc` until it's given a policy.

Both counts above are counts of **eligible** units, not owned ones — the required-sink
constraint below is applied first, so a roster of one agent + one PR workflow is a
1-eligible resolution (no classify round-trip) rather than a 2-owned ranking.

#### A required `pr` sink is a hard constraint, not a hint

`ClassifyTaskInput.output` carries the sink the finished work **must** land in, and
`constrainByOutput` applies it to the stage-2 catalog **before any ranking happens**:

| `output`               | Stage-2 catalog                                           |
| ---------------------- | --------------------------------------------------------- |
| `{ type: "pr" }`       | **only workflows that declare a `pr` sink** in `outputs:` |
| `{ type: "file" }`     | unchanged — any unit can write a note                     |
| `{ type: "void" }`     | unchanged                                                 |
| absent (unconstrained) | unchanged — the full owned roster                         |

Filtering the candidate list, rather than adding a sentence to the preamble, is the
whole point: no leg can then pick an ineligible unit — not the LLM router, not the
keyword scorer, not the terminal fallback. A prompt rule is only as good as the model
reading it, and the model reading stage 2 is Haiku over a dozen similar-sounding rows.
It is the same posture as Law 1 (approval-first is wired into the floor, not into an
agent's config), applied to capability.

**Every agent is dropped, and that is deliberate rather than an omission.** A task that
must produce a PR is never routed to a lone agent. The rung that looks like "one
implementer agent" already exists as a workflow — dev's `quick-fix` (`light`: a
`builder` phase gated by a `reviewer` phase, plus a declared `pr` output) — so the invariant costs no
expressiveness while keeping review, verification and a real sink in the path. The
motivating misroute landed on `documentation-engineer`, an agent whose tool list has no
`Bash`: no build, no test, no commit, so the `pr` sink was an unsatisfiable contract.

Two consequences worth naming:

- **The preamble swaps rules.** A constrained catalog gets `PR_SIZING_RULE` instead of
  `EFFORT_RULE`, because the latter's rung (1) is "a single owned AGENT" — misleading
  wording once no agents remain, and the rung-1 pull is what invited a small model to
  hand a narrow-sounding ticket to one agent. The question becomes purely _how big is
  this_, over three workflows instead of a dozen mixed units, with a bounded worst case:
  pick `patch` where `delivery` was warranted and the work still lands as a PR.
- **It overrides `DEPARTMENT_FALLBACK`'s `"orchestrator"` policy.** Escaping to the
  orchestrator would break the very invariant the constraint holds (no PR-shaped
  output → `reconcileRunning` kills the item), so a constrained fallback always names
  the cheapest eligible workflow.

If a department owns **no** PR-capable workflow, the filter keeps the full roster and
`warn`s instead of emptying the catalog: that is a roster gap for the operator to fix,
and routing it the old way while saying so beats routing it nowhere. Only dev, personal
and knowledge own a PR workflow today.

`TaskSchedulerService.resolveDepartmentTargetOrNull` mirrors this rule for the direct
(non-classifying) resolution paths, so a 1-eligible dispatch and the scoped classifier
never disagree about what counts as eligible.

**This is where "a small change shouldn't run the whole workflow" is decided** — and
since NS2 F9 it is the ONLY place a concrete unit is chosen, for every department
rather than just dev. Every seated department now owns specialist agents plus a
graded set of workflows, so `EFFORT_RULE` (`task-classifier.service.ts`) describes a
**four-rung ladder** instead of a binary agent-vs-workflow rule:

1. a single owned **agent** — narrow, single-surface: one file, a rename, a copy fix,
   a small bug, a lookup, a single reply
2. a **`light`** workflow — still narrow, but wants a second pair of eyes or a check
3. a **`standard`** workflow — ordinary work needing review and verification
4. a **`deep`** workflow — multi-surface, or genuinely needs design + review + tests +
   docs

The rule says "prefer the cheapest rung that can do it safely", and the scoped catalog
is ordered cheapest-first (agents, then workflows by `complexity`) so the list itself
reinforces it. The wording stays prose in the preamble rather than a contract field —
the preamble is already the one place per-department routing policy lives — but the
_ordering_ it describes is data (`WORKFLOW_COMPLEXITY_ORDER`, see
[workflows.md](./workflows.md)).

**`DEPARTMENT_FALLBACK.dev` is `"primary"`, not `"orchestrator"`.** It used to be
`"orchestrator"`, on the reasoning that dev's units are delivery _specialists_ so an
unsure pick was better self-delegated. That is wrong for the work dev actually
receives: escaping to the global orchestrator yields a session with no PR-shaped
output, and `RoadmapGateService.reconcileRunning` then kills the item as _"Run finished
without producing an artifact"_ — the very failure the fallback was meant to avoid.
`"primary"` makes "unsure" mean "run a workflow", which is the safe direction.

> **What `"primary"` resolves to changed in F9.** It used to read `candidates[0]`,
> which — with workflows sorted first — was dev's `delivery`, the most _expensive_
> unit it owns. Now that the catalog is ordered cheapest-first, `candidates[0]` is an
> agent, which is precisely the wrong answer for an unsure verdict (a bare agent is
> what produced the artifact-less runs above). So the fallback stops reading list
> order at all and names its unit explicitly via `cheapestWorkflow()`: the lowest
> _workflow_ rung. Same safety, a fraction of the cost — and the fallback is no longer
> coupled to catalog ordering, which is what made it safe to reorder the catalog for
> the router's benefit.

`knw` and `per` became `"primary"` in F9 (each now owns a `light` workflow).
`inc` and `ledger` are `"orchestrator"` but the value is **inert**: they own no
dispatchable units by design, so they are never seated at stage 1 and stage 2 is
unreachable for them.

The resolved target IS the run's "via `<department>`" attribution — any consumer can
already read `Workflow.department` / `Agent.department` off the dispatched id,
so no extra run-level field is needed for that. The verdict itself is separately
persisted as the task's `ClassificationTrace` and enriched onto the run
(`TaskRun.classification`, read-only) so `RunDetail` can show "why this was routed
here."

### The trace records BOTH stages, and which leg answered

`ClassificationTrace` carries the stage-1 verdict (target, confidence, reason,
matchedTerms, and — when it named a department — the department id) plus:

| Field                      | Meaning                                                                        |
| -------------------------- | ------------------------------------------------------------------------------ |
| `leg`                      | `router` \| `scorer` \| `fallback` — which leg produced the stage-1 verdict    |
| `stage2.target`            | the unit stage 2 picked (also on `ScheduledTask.target` — here with its "why") |
| `stage2.confidence/reason` | the stage-2 rationale                                                          |
| `stage2.leg`               | which leg answered stage 2                                                     |
| `stage2.rankedCandidates`  | how many candidates were ranked **after** the constraint filter                |
| `stage2.constrainedBy`     | `pr-output` when a required sink narrowed the catalog                          |

`leg` exists because a silent degradation to the keyword scorer is invisible in the
record and reads exactly like a real decision. In the motivating misroute both items
carried an identical `confidence: 0.55` and `reason: "Matched catalog terms: code"` — a
number only the scorer's curve can produce (`0.42 + 0.13×1` for one matched term and a
tie with the runner-up) — but nothing said so, and diagnosing it meant reverse-engineering
that arithmetic by hand. `route()` now also `warn`s when the router was unusable.

`rankedCandidates: 1` is the honest distinction between _"the router picked delivery"_ and
_"delivery was the only PR-capable workflow dev owns"_.

`stage2` was previously discarded outright: `resolveDepartmentTargetOrNull` returned
`routing?.target ?? primary`, dropping the reason, the confidence and the leg of the
decision that picks the thing that actually runs. It is absent only when no usable
verdict existed and the fallback unit was taken.

⚠️ **Gap.** `stage2` is persisted on the undirected classify path (`dispatch` builds the
trace). On the explicit-target path — which includes the roadmap release, since the gate
hands `createTask` a resolved department — the trace is written by
`RoadmapGateService.writeClassificationTrace` from the stage-1 verdict only, so `stage2`
is logged (`"stage-2 verdict"`, with target/confidence/reason/leg/rankedCandidates) but
not yet on the record. Closing it means one writer owning the whole trace.

## Budget guard

Before every dispatch (immediate or from the scheduler):

1. `matchProject(task, projects)` — attributes the task to a project (deterministic, no tokens)
2. `BudgetService.check(projectId, now)` — checks the project's daily/weekly budget
   (see [budget.md](./budget.md) for the enforcement details; not duplicated here)
3. Over the cap → the task moves to the **held** state:
   - A `task`-kind `Approval` is created with `action: "spend-past-cap"`. The hold is
     recorded against the gate floor at the task's project, resolved through
     `AutonomyService.actionAt` (company › team › project, including a team's company),
     so the record carries the same decision the autonomy page shows for that project
   - The operator approves it via the generic approvals surface
     (`POST /api/approvals/:id/approve` — see [approvals.md](./approvals.md)), which
     triggers the scheduler's `releaseHeld` for this task
   - Once approved, the task re-enters dispatch (the budget check is skipped once for
     this id)

## Run slots

The only concurrency throttle. `RunSlots` (`apps/api/src/run-slots/run-slots.service.ts`,
provided by `RunSlotsModule`) hands out **one slot per run instance** the task system
starts: a single-agent run, an orchestrator run, a whole workflow run (however many stages
or agents it spawns inside) or a loop run. Two caps apply, both must have room:

- **global** — `systemConfig.maxConcurrentRuns` (default `3`, read live);
- **per project** — the project's effective `budget.maxConcurrent` (company defaults
  merged, `BudgetService.maxConcurrent(projectId)`), optional; empty = only the global cap.

`dispatch()` takes the slot (`tryTake`) **before** spawning and `startHolding()` records it
by run ref (`runId` / `workflowRunId` / `loopRunId`). It is released on the run's terminal
status (agent `done|error|interrupted`, workflow/loop `done|failed|interrupted`), or at
once if the spawn throws or the run was already terminal when `start()` returned.

**A slot is held only by a run that is working.** A run that **parks** (any `parkedReason`:
stage gate, exhausted retries, budget, operator question, pause, a mid-stage approval) and a
single-agent run **`awaiting-approval`** give the slot back at once (`releaseOnPark`, from
the run-status listeners): the global and the project count drop and the queue drains, so
one parked run can no longer pin a project's only slot for hours. The run is remembered in
`parkedReleased` (run ref → task id). `paused-limit` is the one exception — it still holds
its slot, because the usage-limit auto-resume (`LimitResumeService`) bypasses the queue — and
so does an `immediate` (uncounted) run, which has nothing to give back.

**Continuing re-takes a slot through the queue** (same mechanism as the operator continue
below, same round-robin / FIFO fairness):

- an operator resume of a parked run → `queueContinue(..., parked: true)` (always, a parked
  run holds no slot; a run parked on an **approval** is not resumed this way — it answers
  with the runner's 409, the approval is the way in);
- an **approval decision** (`workflow-stage`, `workflow-gate` approve/revise, single-agent
  `agent`) goes through the runners' `setSlotGate` hook: the scheduler resumes it at once
  when the run still holds a slot, else stores the resume closure (`deferredResumes`),
  queues a `parked` continue for the backing task, and the drain performs the approval's
  resume under the freshly taken slot. A reject needs no slot. The closure is in-memory: it
  is lost on a restart (the approval record stays decided; resume the run by hand).
- a run that returns to `running` by a path that bypasses the queue (usage-limit
  auto-resume, a sub-run mirror) best-effort re-takes a slot (`reclaimOnRunning`), over-
  admitting rather than leaving it uncounted.

**Survivors of a restart are counted.** Slots are in-memory and start empty at boot. After the
outcome sweep and **before** the boot queue drain, `holdSurvivorSlots` takes a slot (`tryTake`,
else an uncounted one) for every dispatched, non-immediate task whose run is still `running` or
`paused-limit`, recorded by run ref so the run's terminal status releases it. A parked or
approval-waiting run holds none. So with `maxConcurrentRuns = N` and N survivors the boot drain
starts nothing until one settles.

**Chain workflows and slots.** Sub-runs of a `workflow` / `parallel` phase take **no slot of
their own** — only the top-level run is dispatched through the scheduler, so a parent
waiting on its children can never deadlock against them for a slot. While a child works the
parent is `running` and keeps the one slot; when the child parks, the parent mirrors it
(`parked`, reason `child`) and gives the slot back; resuming either (an operator resume
delegates to the child) re-takes one for the top-level run. Nested runs (a loop's
maker/verifier iterations) likewise ride on the parent's slot; chat conversation, channel triage
and system automations (briefing, distill, …) take none. Everything that creates a run
instance through the scheduler counts, including tasks started from chat and `agent` /
`workflow` automations (see [automations.md](./automations.md)).

Goal-started tasks (`source: "goal"`) take a slot exactly like operator tasks: with the
global cap or the project's `budget.maxConcurrent` full they wait **queued** and drain when
a slot frees. Only automation-fired tasks are forced `immediate`.

A task with `immediate: true` takes **no slot**: `takeRunSlot` returns an uncounted no-op
slot, so it dispatches past both caps and `RunSlots.inUse()` does not count it. A rerun or
an operator continue of such a run does not carry the flag: `markQueuedContinue` drops it,
so the continue waits for a slot like any other task.

**Exclusive MCP servers (one browser per profile).** A single-agent task whose agent
`tools` / confirmed `toolGrants` name an exclusive MCP server (see
[extensibility.md](./extensibility.md)) takes that server's lock (`McpExclusiveLocksService`)
together with its slot. While another run holds the lock the task is **queued without a
slot** (`dispatch` checks the lock before taking one, so no slot is spent waiting) and the
lock's release re-drains the queue. The lock is freed on the run's terminal status, or at
once if the spawn throws. Workflow stages lock per stage inside the runner (see
[workflows.md](./workflows.md)).

Nothing waits inside `RunSlots`: when `tryTake` returns `null` the task moves to
**queued** (no approval), persisting its resolved `target` / `classification` so a drain
does not re-classify it. Waiting is a field, not a lifecycle status. The counts are
in-memory: a run that survives an API restart (its child is reattached at boot) is not counted until it ends, so the limit
can briefly over-admit after a reboot.

An operator "continue" of a failed/interrupted run (resume `mode: "continue"`) goes
through the same queue: `queueContinue` marks the task **queued** with a
`continueRun: { kind, runRef, note? }` marker (clearing the old outcome), and the drain
takes a slot and continues the workflow/loop in place or re-runs the agent. Until then
the run itself reads `queued` in the feed (no separate task row). A run with nothing
left to continue at is dispatched fresh from the same task, with the note appended. A
run with no backing task (a self-dev loop) still continues at once, uncounted.

Resuming a **parked/paused** workflow or loop run continues it in place at once only while
it still holds its run slot (`holdsRunSlot`). A parked run has given its slot back (see
above; also lost on an API restart, or the run started uncounted), so the task is queued with
`continueRun: { kind, runRef, note?, parked: true }` and the drain calls `resumeParked`
under a fresh slot.

On every terminal run, slot release or `maxConcurrentRuns` change the scheduler calls
`drainQueues()`: queued tasks are tried by `priority` (`high`, then `normal` or absent,
then `low`), then by project round-robin counted inside each priority tier, then oldest
first; a task whose project cap is full is skipped (other projects still start), and the
drain stops when the global cap is full. `priority` is set on `POST /api/tasks` or
inherited from the roadmap item the gate released.

`withCapacityLock` (per project) serializes the budget read-then-dispatch window so two
concurrent creates cannot both pass the budget check; slots are granted synchronously
in-process, so they are atomic in themselves.

`budgetApproved: Set<string>` in memory — task ids that were released past the cap;
a drain skips the budget check for these once, then removes them from the set.

## Daemon tick

```typescript
// taskTickMs (runtime system config) = 30_000 by default (0 = disabled, used in tests);
// the scheduler re-arms live via SystemConfigStore.onChange() when the config changes.
setInterval(() => tick(), systemConfig.current().taskTickMs);
```

`tick()`:

1. Loads every `scheduled` task with `scheduledAt <= now`
2. Calls `attemptDispatch(task)` for each
3. `attemptDispatch` → budget check → concurrency check → route → dispatch

## Routing and dispatch

| Target         | Dispatcher                                                                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent`        | `AgentRunnerService.startRun(agentId, { prompt, project })`                                                                                   |
| `workflow`     | `WorkflowRunnerService.startRun(workflowId, { prompt, project })`                                                                             |
| `department`   | Resolved to a concrete `agent`/`workflow` target first (stage 2, see above), then dispatched like any other — never reaches a runner directly |
| `orchestrator` | `AgentRunnerService.startRun(ORCHESTRATOR_ID, { prompt })`                                                                                    |

After dispatch, `runRef` is written back to the task record.

## Outcome

The daemon watches the run's terminal state:

- `AgentRun.status: done | error | interrupted` → the task gets `outcome: { status, summary }`
- `WorkflowRun.status: done | failed` → the same
  (a failed run's `summary` is its `failedReason` when set; otherwise the one-line excerpt of the
  run's engine-written `output/summary.md`, and only without one `<n> stages, <status>`)
- `summary` is truncated to `SUMMARY_MAX_CHARS = 200` characters
- An agent run's `summary` is a one-line excerpt of the `## Summary` of its
  engine-written `<run cwd>/output/summary.md` (see [runner.md](./runner.md#run-summary-run-summarymd));
  only when that file cannot be produced does it fall back to the last log line. An `interrupted` run
  keeps its "why it stopped" text. The excerpt is the first meaningful line that is not a placeholder,
  an "Asked:"-style line or an echo of the task text (`summaryLine`), so the goal planner reads the
  result, not the prompt. `file`/`pr` sinks receive the full summary prose, not the excerpt.

A workflow run's row also carries `runOutcome` (`pr-opened | no-change-needed |
needs-decision | failed`), the engine-derived result from `output/summary.md` (see
[workflows.md](./workflows.md#log-polling-unified-surface)). The run list shows a
"needs decision" label from it, and the finished run's detail opens on the Output tab
with that summary.

### Address-comments gate and follow-up filing

`prAddressComments.state` also has `approved` (the in-run gate was approved, the run continues) and
`gateRunId` (the workflow run parked at the `describe` gate; absent = legacy post-run park).
`TaskSchedulerService` registers the workflow runner's gate presenter (`presentAddressCommentsGate`: a `running`
address-comments task gets its `pr-address-comments` approval from `parkPrAddressComments`, else the default gate).
Delivery is a normal workflow phase, not a terminal hook: the recipe's `deliver` system phase runs the
`pr-address-comments.deliver` action (registered by `InboxAddressCommentsService` through `scheduler.runner.registerSystemAction`), which pushes,
files the issues, posts the replies. The only terminal-hook branch left (`failUndeliveredAddressComments`) marks a task still in `approved`
when its run ends (cancelled / failed before `deliver`) as `failed`, note `run ended before delivery`. `prAddressComments.followUps { state: filing | done | failed, created?, note? }` records the filing; the old
`prFileFollowUps` filer task is gone (see `docs/plans/workflow-branching.md`).

## API endpoints

```
POST   /api/tasks/classify            classify text without creating a task
POST   /api/tasks                     create a task — dispatch now, or schedule for scheduledAt
GET    /api/tasks/scheduled           list deferred tasks (newest first)
DELETE /api/tasks/scheduled/:id       cancel a still-waiting task (scheduled | queued | held)
POST   /api/tasks/attachments         upload files as a durable attachment set (multipart); optional
                                      `attachmentSetId` field appends to a pending set
DELETE /api/tasks/attachments/:setId/:name   remove ONE file from a pending set
GET    /api/tasks/attachments/:setId/:name   stream one file back
GET    /api/tasks/parents             the parent/subtask read model (ZB-04a §5, below)
GET    /api/tasks/:id                 one task, with its subtasks[] (ZB-04a §5, below)
```

**Route order.** `TasksModule` registers `TaskRunsController` and
`TaskRunLogsController` before `TasksController`. Express matches the first route that
fits, so if `TasksController` came first, `GET /api/tasks/:id` would capture
`GET /api/tasks/runs` as `id = "runs"` and return 404. Keep the literal `/api/tasks/runs*`
controllers ahead of it. `unified-runs.e2e` and `health.e2e` guard this order.

The COO chat also uses `POST /api/tasks/attachments` to upload attachments (D-020). The chat
transcript store is a third `AttachmentSetRefProvider` for the 24-hour orphan sweep, so a set a
chat message references is never deleted.

**Adding to / removing from a set (composer "attach more").** A chat turn resolves its whole set
by `attachmentSetId` server-side, so the composer keeps ONE pending set per draft:

- `POST /api/tasks/attachments` with a multipart text field `attachmentSetId` (sent before the
  `files` parts) APPENDS to that set and returns the FULL `{ attachmentSetId, files }`. A name
  already in the set is suffixed (`a.txt` -> `a (2).txt`), never overwritten. The 20-file / 50 MB
  limits count the whole set (413). Unknown set -> 404. Without the field a new set is created.
- `DELETE /api/tasks/attachments/:setId/:name` drops one file (bytes + metadata) and returns the
  remaining files, so a file removed in the composer is genuinely not sent. Unknown set/file -> 404.
- `GET /api/tasks/attachments/:setId/:name` streams the bytes behind the instance guard with
  `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`. Only inert raster
  images (`image/png`, `image/jpeg`, `image/gif`, `image/webp`) open inline; everything else,
  SVG and PDF included, is `Content-Disposition: attachment`, so an uploaded HTML file never
  runs on the API origin (security audit lead 16). The web links to it from `FilePreview`; it
  never embeds it.
- A set id must be one plain path segment: `.`, `..`, an empty id or one with `/`, `\` or NUL is
  an unknown set (404 on the routes, `[]` from `list`), never a path outside the attachments root.
- **Sent sets are immutable.** Both mutations answer 409 when any `AttachmentSetRefProvider` (chat
  transcript incl. queued turns, automations, roadmap) already references the set, so history is
  never rewritten. The composer drops its `attachmentSetId` on submit, so the next draft starts a
  fresh set. A set that was never sent is swept after 24h like any orphan.

## Parent/subtask read model (ZB-04a §5)

A `ScheduledTask` carries four additive, server-derived fields, plus the operator-set `immediate` (`parentTaskId` and `chain` are legacy: they still parse read-only but nothing writes them any more) —

| Field          | Set by                                                                                                                                                                                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parentTaskId` | Legacy (chains removed): the chain step's parent task id. Parses read-only; no longer written.                                                                                                                                                                                   |
| `chain`        | Legacy (chains removed): `{ id, step }`. Parses read-only; no longer written.                                                                                                                                                                                                    |
| `source`       | O-18: who created the task — `operator` \| `department` \| `channel` \| `automation` \| `goal` \| `inbox` \| `monitor` \| `project-ci` \| `project-health` \| `roadmap` \| `chat` (legacy values `chain` / `handoff` still parse). Stamped once, at creation (never re-derived). |
| `department`   | O-06: the department that owns the DISPATCHED unit. Stamped at dispatch time (not creation — a scheduled/held/queued task has no resolved unit yet), from the classifier's stage-1 verdict or an explicit `@department` target.                                                  |
| `immediate`    | Quick-action "Run immediately": persisted only when `true` (absent otherwise). Operator-set via `CreateTaskInput.immediate`; the only server-side setter is the automation leg (`source: "automation"`), never goal tasks. The run takes no run slot (see "Run slots").          |

**Source stamping per creation leg** — every creator stamps its own `source`;
`TaskSchedulerService.createTask` throws on a task without one (`ServerCreateTaskInput.source`
is required). Over `POST /api/tasks` a client may only send `operator` / `department`
(`ClientTaskSourceSchema`; any other value is a 400), so it can never claim a server leg (Law 4):

| Leg                                                                                  | `source`                                                                            |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `POST /api/tasks` from the New Task dialog (`TasksController`)                       | `operator` (or `department`, when the input names an explicit `@department` target) |
| Run re-run / handover (`TaskRunsService`, the operator's click)                      | `operator` / `department` as above — never the original task's source               |
| Channel triage (`ChannelTriageFlowService`)                                          | `channel`                                                                           |
| The automations scheduler (`case "task"`)                                            | `automation`                                                                        |
| The goal engine (`start-task`, `run-loop`)                                           | `goal`                                                                              |
| PR inbox actions (review, address comments, fix CI, CI triage, rebase, stack update) | `inbox`                                                                             |
| Monitor watcher (`MonitorWatcherService`)                                            | `monitor`                                                                           |
| Project CI watcher (`ProjectCiService`)                                              | `project-ci`                                                                        |
| Project health watcher (`ProjectHealthWatcherService`)                               | `project-health`                                                                    |
| Roadmap gate and decomposition                                                       | `roadmap`                                                                           |
| The operator chat's `create_task` tool (`ChatToolsService`)                          | `chat` (also for an `@department` mention)                                          |

Only `automation` forces `immediate`; the `manual` flag on `task-created` stays limited to the
dialog path with `operator` / `department`. Tasks stored before this change are not
re-attributed: the scheduler used to default an absent source to `operator`, so older inbox,
monitor, project-CI/health, roadmap and chat tasks are stored as `operator` (and
`?source=inbox` does not list them); very old ones may have none.

**`TaskParentsService`** (`apps/api/src/tasks/task-parents.service.ts`) serves all three reads
off `ScheduledTasksStorageService`'s existing full listing — no separate index:

```
GET /api/tasks/parents?company=&project=&department=&state=&source=&before=&limit=
  → { items: TaskParent[], nextCursor: string | null }   cursor-paginated, newest-first

GET /api/tasks/:id
  → TaskDetail   (ScheduledTask & { subtasks: SubtaskSummary[] })

GET /api/departments/:id/subtasks
  → SubtaskSummary[]   every subtask (parentTaskId set) stamped to this department
    (see docs/api/departments.md)
```

A `TaskParent`'s `state` is derived, not stored — one of `error | blocked | working | done |
thinking`, rolled up from its subtasks (or its own state, when it has none yet — an ordinary
task with no subtasks):

| Rule (checked top-to-bottom, first match wins)                      | State      |
| ------------------------------------------------------------------- | ---------- |
| any entry `failed` / `dead-letter`, or an `outcome.status: "error"` | `error`    |
| any entry `held` / `awaiting-output`                                | `blocked`  |
| any entry `dispatched` with no `outcome` yet                        | `working`  |
| every entry is `done`-or-`cancelled`                                | `done`     |
| otherwise (scheduled / queued / pending)                            | `thinking` |

(The legacy `chainEndedAt` field still parses read-only; it no longer affects the roll-up.)

There is no dedicated "list all tasks" or "update a scheduled task" endpoint — the
unified run feed (`GET /api/tasks/runs`, below) is how every task/run is browsed, and
a held task is released through the generic approvals surface, not a task-specific
override endpoint.

## The unified run surface (`/api/tasks/runs`)

A task is the entity that runs; the processor (agent / workflow / loop) is metadata.
Every operation on a run lives under one surface — no per-kind run routes. A run is
only ever started by creating a task (`POST /api/tasks`); starting is not part of
this surface. `TaskRunSchema` is a superset of the feed row plus an optional
`processor: { kind, id, name }` (the name falls back to the id when the definition
was deleted). Loop maker/verifier child runs are folded into the feed (not peer
rows), but stay reachable from the loop's detail view. Workflow sub-runs (a run with
`parentRunId`, started by a `workflow` or `parallel` phase) are hidden the same way; the
parent's stage links to them. While a `parallel` phase waits, `TaskRun.pendingBranches`
mirrors the run's branches (id, workflow, child run id, status) so the run detail can
show them live, and a parent parked on branches reports its first parked branch as the
waiting descendant. `TaskRun.department` (ZB-04a) is
enriched from the underlying task's `department` field in `enrichRunWithTask` — the same
value the parent/subtask read model above uses.
`TaskRun.engine` / `engineModel` (optional) name the engine the run executes on: an
agent run's own, a workflow run's latest stage that recorded one; absent = claude. See
[ai-engines.md](./ai-engines.md).

An exhausted Claude window defers a task unless its known target runs wholly off the
Claude subscription: an agent on an opencode model other than `claude-agent/*`, or a
workflow whose every agent phase is, with the phase's own `engine` / `engineModel` and
every escalation rung's tier resolved (no sub-workflow phases). The same check skips the
budget's global Claude % ceiling (`pauseAtRollingPct` / `pauseAtWeeklyPct`, see
[budget.md](./budget.md)). A `claude-agent/*` target
defers like a claude one (A18).

Workflow runs also expose per-stage timing: every non-synthetic `stageRuns[]` entry
carries `startedAt` / `finishedAt` (ISO; absent on old runs and on the synthetic
`.escalated` marker), and `TaskRun.currentStageStartedAt` is the start of the stage
currently running (cleared once it lands), which the live rail row uses as its clock.

**Pause.** `POST /tasks/runs/:runId/pause` asks a running workflow run to stop at its
next stage boundary (the current stage finishes; nothing is killed). Until it lands
the view stays `running` with `pauseRequested: true` (the UI shows PAUSING); then the
run reads `status: "paused"` (a `parked` aggregate with `parkedReason: "paused"`).
Agent, loop and scheduled runs have no boundary → 409 (`TaskRunNotPausableError`);
so does a workflow run that is not running. RESUME on a `paused` run re-enters it in
place; RESUME while it is still pausing just withdraws the request. `paused` is not
an archived state.

**Stop.** `POST /tasks/runs/:runId/stop` also takes a run waiting on the usage window
(`paused-limit`, agent or workflow): it lands `interrupted` and is never auto-resumed.
A loop run is stoppable only while `running`. The run detail keeps PAUSE / STOP
reachable in every state that has them (a button, else the ··· menu); STOP on a
still-queued task cancels it out of the queue.

**Handover.** `POST /tasks/runs/:runId/handover` creates a new task for the operator's
chosen agent / workflow / department (e.g. a misrouted `development-patch` run that
burnt its retries → `delivery`). The original goal (task text, else the run prompt)
is followed by a handover section: the original run id, its folder, its PR url, its
branch, its output file and outcome summary, and the operator note; the goal is
truncated so the section survives the 8000-char cap. Paths, attachments, tool grants,
output choice and project carry over. When the original branch still resolves
(checked in the original worktree), the task stores it as `baseBranch` (server-set,
never accepted from a client) and the new run's worktree is cut from it
(`git worktree add -b <new> <dir> refs/heads/<branch>`), so the commits are continued
on a new branch; the text only says so. No git command is put in the text. An
unresolved branch starts from the usual base and the text says that. The new run opens
its own PR through its normal output (it never pushes onto the original PR branch).
A run that would resume on its own (`paused-limit`, `awaiting-approval`, `parked`,
`paused`) is stopped first, so it can't finish too; if it can't be stopped (a loop),
the handover is refused (409), as it is for a live or not-yet-dispatched run. 422 / 503
mirror `createTask` (empty catalog or department roster / claude unavailable).

**Operator messages.** `POST /tasks/runs/:runId/messages { text, to = "all" }` queues
a message for a workflow run that is not finished. There is no live channel into a
running claude child, so it is delivered when the next agent stage starts (to `all`,
or when the named phase next runs) through that stage's resume-context system prompt.
`TaskRun.messages[]` is the run's record: `{ id, text, to, at, deliveredAt?,
deliveredPhaseId? }` (no `deliveredAt` = still queued; still queued on a finished run =
not delivered). A resume note on a paused run is queued the same way; a resume note on
another park is recorded as already delivered to the phase it re-enters. Agent, loop
and scheduled runs, finished runs, and a `to` that is not an agent phase of the
workflow → 409 (`TaskRunNotMessageableError`). Nothing replies on the agent's behalf.

**Resume modes.** `POST /tasks/runs/:runId/resume { note?, mode = "continue" }`.
`continue` keeps the old context: a parked/paused workflow resumes in place, a failed
workflow/loop continues from where it stopped, an errored agent run re-runs with
`--resume <sessionId>` (the note, when given, is the `-p` prompt of that resumed turn).
A failed/errored/interrupted task-backed run is queued for a run slot first (see Run
slots) and the call returns the run as `queued`.
`fresh` throws the context away: a `done`, errored or interrupted run is re-run as a
NEW task from the original inputs (an agent run with no backing task re-runs without
`--resume`); a parked/paused workflow is stopped (kept as `interrupted` history) and
re-run as a new task. `continue` on a `done` run, `fresh` on a parked loop or a
still-pausing run, and `fresh` with no backing task to rebuild from → 409. The note is
never dropped: it reaches the resumed stage/session, or is appended to the re-run
task's text as `Operator note: …`. (A loop's continue-in-place does not take a note
yet.)

`TaskRun.diffstat` (`{ files[], additions, deletions }`, per-file rows from
`git diff --numstat`; binaries are a row counted 0/0) is the structured diff: for a
workflow run parked at a PR gate it is the would-publish diff (`run.pendingDiffstat`,
cleared when the gate resolves), otherwise the published PR's `prOutput.files`. The
legacy `diffstat.txt` artifact is still written.

```
GET    /api/tasks/runs                                       the unified feed (newest-first; agent/workflow/loop/scheduled)
GET    /api/tasks/runs/archive                                the `/archiv` page's feed: cursor-paginated, search/department-
                                                                filtered, archived-only (below)
GET    /api/tasks/runs/archive/counts                          per-department archive counts (search-scoped) + the unsearched total
GET    /api/tasks/runs/:runId                                a single run's detail
GET    /api/tasks/runs/:runId/logs?offset=                   log chunk from a byte offset
GET    /api/tasks/runs/:runId/logs/stream                    SSE tail (falls back to the offset-poll above)
GET    /api/tasks/runs/:runId/stages/:phaseId/logs?offset=&stageRunId=  one workflow stage's log
GET    /api/tasks/runs/:runId/stages/:phaseId/logs/stream     SSE tail for a workflow stage's log
GET    /api/tasks/runs/:runId/artifacts/:name                a whitelisted artifact (pr-draft.md, verdict.txt, …)
GET    /api/tasks/runs/:runId/files                          a workflow run's folder tree (read-only; no dotfiles, depth <= 4,
                                                                <= 500 entries -> `truncated`; dirs first; symlinks that resolve
                                                                outside the run root are skipped; no file contents); 404 for
                                                                non-workflow runs
GET    /api/tasks/runs/:runId/file?path=<rel>                raw bytes of one previewable file (png/jpg/webp, pdf, stl, 3mf) inside
                                                                the workflow run's own folder (inline run-detail / approval previews);
                                                                `..`, symlink escapes, dotfiles and other extensions -> 404
POST   /api/tasks/runs/:runId/stop                            stop a running run
POST   /api/tasks/runs/:runId/pause                           pause a running workflow run at the next stage boundary (409 for
                                                                other kinds / states)
POST   /api/tasks/runs/:runId/handover                        hand the run's task to `{ target: agent|workflow|department, note? }`
                                                                (explicit target, no classifier): a NEW task with the original goal +
                                                                the run id, run folder, PR, branch, output file, outcome and note;
                                                                409 while the run is running / its task still waits to dispatch
POST   /api/tasks/runs/:runId/messages                        queue an operator message for the next agent stage of an open
                                                                workflow run (409 for other kinds / finished runs)
POST   /api/tasks/runs/:runId/open-folder                     open a workflow run's `book/` (else run root) folder in Finder, or with `{ artifact }` that run artifact (same allowlist as `artifacts/:name`; viewer file types only) in its default app; operator-initiated, no approval; 404 for non-workflow runs / missing artifacts
POST   /api/tasks/runs/:runId/skip-parked                     skip the parked phase of a retries/limit-parked workflow run and continue at the next one (409 otherwise)
POST   /api/tasks/runs/:runId/resume                          resume a parked/paused workflow or parked loop run (with a note;
                                                                on a still-pausing run it withdraws the pause), or re-run an
                                                                errored/interrupted agent run (with `--resume` if a session id
                                                                was captured, else a fresh run of the same task), or CONTINUE an
                                                                errored/interrupted workflow/loop run in place from the phase /
                                                                iteration it stopped on (finished phases are kept; fresh retry
                                                                budget) — a task-backed run waits `queued` for a run slot
                                                                first. Nothing to continue at (failed before any stage, or
                                                                every phase finished) → the same task is dispatched fresh. `mode: "fresh"`
                                                                re-runs as a new task instead (also for `done` runs) — see
                                                                Resume modes above
DELETE /api/tasks/runs/:runId                                  delete a run and its artifacts
PATCH  /api/tasks/runs/:runId/project                          assign a run into a project, or clear it back to "bez projektu"
                                                                with a null projectId
```

**The order above is load-bearing, not cosmetic.** `@ts-rest/nest` registers Express
routes in the order the contract object declares them, and Express matches first-wins —
so every literal `/tasks/runs/<word>` route MUST be declared before `getTaskRun`'s
`/tasks/runs/:runId`, or the parameterised route swallows it and the literal path
resolves as a run id. This is not hypothetical: the two `/archive` routes sat _after_
`:runId` in `task-runs.contract.ts` and `GET /api/tasks/runs/archive` returned
`404 Task run "archive" not found` in production, which is what broke the `/archiv`
page (phase 126e). `/archive/counts` survived only because its extra path segment
cannot match a single-param route. Keep the contract's key order matching this table.

Both `/logs/stream` endpoints live outside the ts-rest contract as raw NestJS `@Sse`
routes (ts-rest doesn't model event streams) — the concrete implementation of the
"SSE for live streams, polling for state" DNA rule. The resolver looks up `runId` and
dispatches to the owning runner. The only per-kind run endpoints left are the catalog
liveness routes `GET /api/agents/running` and `GET /api/workflows/runs` (badges/counts
in the catalog) — see [agents-runs.md](./agents-runs.md) and [workflows.md](./workflows.md).

**Synthetic goal-agent runs are not listed.** Runs of `goal-planner`, `goal-verifier` and
`goal-director` (engine plumbing, not operator history) are filtered out of
`TaskRunsService.collect()` by `isGoalSyntheticRun` (owner or `<agentId>_` run-id prefix), so the
feed, the archive and its counts never show them. They stay openable by id (`getTaskRun` and
`kindOf` collect with `includeSynthetic`), and their cost still counts in the ledger.

### The archive feed (`/api/tasks/runs/archive`)

The `/archiv` page's flat, lazy-loaded list: every archived run (`done` / `error` /
`interrupted` / `parked` — NOT `paused-limit`, a mid-run pause), newest-first, with
search and department filtering both running server-side so they reach every archived
run rather than only whatever page the frontend has already loaded. Built on the same
in-memory merge `GET /api/tasks/runs` uses (`TaskRunsService.collect()`) — there is no
separate archive store.

```
GET /api/tasks/runs/archive?search=&departments=&before=&limit=
  search       free text, matched against a run's display title and project
  departments   comma-separated department ids, or "none" for runs with no department
               attribution (an agent/loop run, or a workflow whose owner isn't
               tagged) — omitted/empty means "all departments"
  before       opaque `<startedAt>|<runId>` cursor from the previous page's
               `nextCursor` — keyset pagination, not offset-based
  limit        clamped to [1, 100], default 40
  statuses     (todo-14) comma-separated TaskRunStatus list replacing the archived set —
               the Activity → Runs table passes every status so live runs list too
  project      (todo-14) one projectId
  company      (todo-14) one company id — runs whose project belongs to it (via projectId)
  kind         (todo-14) agent | workflow | loop | scheduled
  sort, dir    (todo-14) started | title | state | duration | cost, asc | desc (default
               desc). With `sort` the cursor is an offset (`@<n>`), not the keyset one;
               an unfinished run's duration counts up to now

  → { items: TaskRun[], nextCursor: string | null }   nextCursor is null once exhausted

GET /api/tasks/runs/archive/counts?search=&statuses=   (statuses as above, todo-14)
  → { counts: Record<string, number>, total: number }
    counts: per-department-id (or "none") count among archived + search-matched runs,
            computed BEFORE any department selection (picking one department in the UI
            must not zero out every other option's count)
    total:  every archived run, ignoring search entirely — feeds the page's
            "archive is genuinely empty" vs. "this filter matched nothing" distinction
```

### What a run changed (`/api/tasks/runs/:runId/changes`)

```
GET /api/tasks/runs/:runId/changes  → { diff: string, truncated: boolean }
```

The unified diff of what this one run changed, not the whole PR. `from` is the owning
task's PR-gate `headSha` (`prAddressComments` ?? `prFixCi` ?? `prRebase`), else the run's
`workspace.baseRef`. The run is resolved from the runners' on-disk + in-memory listing, so
historic runs (past the in-memory retention, or from before an API restart) work. A live
worktree is diffed against its working tree (a running run's uncommitted edits show); a
removed worktree falls back to `from..branch` in the project repo (workflow/loop runs only;
agent runs carry no `projectPath`) **only when `from` is the workspace `baseRef`** — for a
PR-gate `headSha` the branch never receives the run's commits, so the answer is 404. 404
also when the run is unknown, has no `workspace`, is a child run of a loop (the loop shows
the cumulative diff), its task lookup fails for any reason but "task gone", or git cannot
produce a diff (bad `from`, missing branch).
The diff is capped at `MAX_DIFF_BYTES` (500k) at a file boundary; `truncated` says so.

## Task output (`output`)

In the New Task dialog, the operator chooses **what happens to the finished work** —
the counterpart to a workflow's `outputs:` block. It's deterministic and owned by the
system (no agent, no tokens). `TaskOutput` is a discriminated union:

| `type` | Fields       | What it does                                                                                                                                                                                                                                                            |
| ------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pr`   | —            | Opens a PR from the finished run's branch. **Tier-2 (act-then-report): opened immediately, no approval gate** — the north-star's "open a PR for a fix".                                                                                                                 |
| `file` | `dest`, `to` | Writes the run's result (a summary) to a file — into the project's worktree (`dest: project`) as a vault note (`dest: vault`) or as a file under the generated-artifacts root (`dest: generated`, no `..`; also leaves a pointer note in the vault). Tier-1, immediate. |
| `void` | —            | Explicitly no output (also suppresses a workflow-declared `pr`).                                                                                                                                                                                                        |

**A missing field means inherit, not void.** For a workflow target, its own
`outputs:` apply; for an agent/orchestrator target, nothing is delivered (today's
behavior). "Didn't choose" and "chose void" are two different states.

**pr.open is autonomous (Tier-2).** It is deliberately **not** on the policy floor
(`ASK_FLOOR_ACTIONS`): opening a PR runs without asking. The raw `git.push` /
`git.force_push` it rides still gate, and `pr.merge` is a locked deny — publishing a PR
is the one outbound git step ZIBBY takes autonomously.

**Two paths, one behaviour.**

- **Workflow target** — `output` is passed to the runner as a per-run override of the
  declared `outputs:` (stored as `WorkflowRun.outputsOverride`; `void` → `[]`). A `pr`
  sink opens the PR immediately in `runOutputs` and records `WorkflowRun.prOutput`
  (`{ url, additions, deletions }`).
- **Agent / orchestrator target** — the sink lives at the task level
  (`TaskOutputService`). When the run ends `done`:
  - `file` is delivered immediately (Tier-1), the outcome is written normally.
  - `pr` **commits** the branch (`checkpoint` — `git add -A && commit`, owned by the
    system, independent of the agent; commit ≠ push), then **pushes from `repoPath` and
    runs `gh pr create` immediately** (the branch ref survives worktree cleanup), with
    `--base` / `--target-branch` set to the project's `baseBranch` when it has one. The
    outcome carries `pr: { url, additions, deletions }` (line totals from
    `git diff --numstat`); the run detail's "Výstup úkolu" surface shows just the PR
    link and the coloured `+/−` totals. A failed push is a soft no-op (the work stays
    committed on the branch); no commits or no worktree → a soft no-op too.

_(A `task-output`/`workflow-output` approval resolver is retained only to drain any run
parked on disk from before this change; new PR outputs never park.)_

## Phase 11 — unified assignment (loop shape + path scoping)

Classification stays **free of side effects**, and the catalog still only routes to
agent/workflow/orchestrator (an `isCoherent` `loop` target is still excluded). But
`TaskRouting` now carries three additional, backward-compatible fields (an old client
ignores them):

```typescript
{
  // …target, confidence, reason, matchedTerms, candidates…
  mode: "single" | "loop"            // default "single"
  proposedLoop: ProposedLoop | null  // the synthesized loop, when mode === "loop"
  paths: ResolvedPath[]              // detected paths attributed to projects
}
```

- **Loop detection (two paths).** The LLM router may return `loop: true` (an
  annotation on its own agent/workflow pick), or the deterministic
  `detectLoopCue(text)` (cs+en, diacritic-folded) finds a cue like "until it passes"
  or "keep retrying". When either fires and there is a concrete maker, the classifier
  assembles a `proposedLoop` (`synthesizeLoop`): `objective`/`instructions` = the raw
  task text (Law 4 — data, not a command), `maker` = the chosen agent/workflow
  (orchestrator → the first workflow in the catalog, otherwise `mode` falls back to
  `single`), `verifier: { kind: "claude", agent: "reviewer", skills: ["code-reviewer"] }` (`DEFAULT_LOOP_VERIFIER_AGENT` / `_SKILLS`; `skills` is an optional ordered list injected into the verifier run),
  `maxIterations = DEFAULT_LOOP_ITERATIONS`. **Nothing is written** — the `.loop.md`
  is only created on submit from the web (`createLoop` → `startLoopRun`; for a
  scheduled loop, `createLoop` → `createTask` with `target: loop`).

- **Path scoping.** The classifier attributes each `paths[]` entry to a project via
  `matchProject` (read-only attribution). The web renders "in project <name>", or —
  for a path outside any project — offers to **grant access**; the operator's confirm
  calls `createProject` (registers the folder as a workspace root). No autonomous
  path ever calls the grant (Law 1). A non-git granted folder runs directly as the
  cwd (no worktree, no `WorkspaceSetupError`).

## Activity records

| Event             | When                                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task-created`    | A task was created (`refs.manual: true` when the operator made it by hand — the `background` dialog/composer path with source `operator`/`department`; read by the GapDetector) |
| `task-dispatched` | A task was handed to a runner                                                                                                                                                   |
| `task-queued`     | A task was queued (no capacity)                                                                                                                                                 |
| `task-held`       | A task was parked for budget approval                                                                                                                                           |
| `task-outcome`    | A run finished, outcome written back                                                                                                                                            |

<!-- Last reviewed 2026-11-16: CreateTaskInput/ScheduledTask gained engine/engineModel (automation override, agent targets). -->

PR output for a GitLab-linked project opens a merge request via `glab mr create` (see `workspace.md`).

The `TERMINAL_AGENT` / `TERMINAL_WORKFLOW` / `TERMINAL_LOOP` terminal-status sets in `task-scheduler.service.ts` are exported for reuse by the chat run-watch service (`chat.md`, "Waiting for a run").

## Gate inputs (2026-12-14)

The auto-approve check (`GateEvaluatorService.autoApproves`) behind `pr-review`, `pr-address-comments` and `pr-fix-ci`
evaluates the intent at the task's stamped place only. A task's target agents and
departments no longer contribute rules: gate decisions come only from the autonomy table.

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->

## Stuck runs

`StuckRunWatcherService` (watcher id `stuck-run`, every `stuckRunTickMs`) looks at each
`dispatched` task whose agent or workflow run is `running`. Loops, chat turns and runs waiting on
the operator, the usage limit or a run slot are never judged. While ZIBBY is paused the watcher
does nothing.

- **Signal.** The newest of the run's log mtime, its current stage start and its start. A workflow
  is judged by the log of the stage (or sub-runs) executing now. A `system` stage runs in-process
  and has no log, so it is not judged; later stages are. Time spent waiting is not silence.
- **Backoff.** Restart number k needs `stuckRunMinutes` (default 30, `0` turns detection off)
  times 2^(k-1) of silence.
- **Restart.** The watcher stores `stuck.pendingRestart` on the task, stops the run and continues
  it (`--resume` for an agent) with a note telling it to check what it already did outside the
  repository before repeating anything. While `pendingRestart` is set an `interrupted` run writes
  no task outcome. The flag is durable: after an API restart the next tick finishes the continue.
- **No session.** An agent run without a captured session is never re-run from scratch; it is
  given up at once.
- **Give-up.** After `stuckRunMaxRestarts` (default 2) the run is stopped, the task gets an
  `error` outcome and `stuck.gaveUpAt`, a roadmap item gets `failureKind: "stuck"`, and the
  operator is told (`run-stuck`). Resuming it by hand clears the state.
