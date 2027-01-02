# Budget (Phase 8.1, dollar caps Phase 12)

The budget guard decides whether a dispatch (an agent run, a workflow run, or one
loop iteration) is allowed to start. It is **fail-closed**: an unreadable ledger or
usage snapshot reads as "spend position unknown" and is treated as over-cap (hold +
approval), never as "assume fine." This is the one place in ZIBBY where fail-open
would be wrong.

## Pieces

| Piece           | File                                           | Role                                                                                                                            |
| --------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Contract        | `libs/contracts/src/budget/budget.schema.ts`   | `GlobalBudget`, `BudgetStatus`, `ProjectBudgetStatus`, `CostWindowUsage` schemas                                                |
| Contract (HTTP) | `libs/contracts/src/budget/budget.contract.ts` | ts-rest router — read-only status + the global config read/write                                                                |
| Config store    | `apps/api/src/budget/budget-config.store.ts`   | `BudgetConfigStore` — reads/writes `data/budget.json` (operator-owned, committed, atomic writes)                                |
| Ledger          | `apps/api/src/budget/ledger.store.ts`          | `BudgetLedgerStore` — append-only `<YYYY-MM-DD>.jsonl` ledger; dispatch lines (run counts) + cost lines (Phase 12, dollar sums) |
| Service         | `apps/api/src/budget/budget.service.ts`        | `BudgetService` — the guard: `check`, `recordDispatch`, `recordCost`, `countRunning`, `status`                                  |
| Controller      | `apps/api/src/budget/budget.controller.ts`     | Implements `budgetContract` against `BudgetService` + `BudgetConfigStore`                                                       |

## Endpoints (`/api/budget`)

- `GET /budget` — the full readout: the global account ceiling (5h rolling + weekly
  usage, whether it's currently paused) plus one row per project that has a `budget`
  set (daily/weekly/monthly used vs. cap, the Phase-12 dollar-window counterparts,
  live concurrency, queued/held task counts).
- `GET /budget/config` — read the operator-owned global pause thresholds
  (`data/budget.json`).
- `PUT /budget/config` — replace them. Raising or removing a threshold (or rewriting an
  unreadable `budget.json`) needs the operator token (401 otherwise); lowering or adding one
  stays open.
- `POST /budget/held/:taskId/release` (no body) — the operator's release of ONE held task.
  Returns `{ taskId, status }` (the task's status right after: `dispatched`, or still
  `queued`/`scheduled` when it waits for a run slot or a usage-limit reset). `401` without the
  operator token, `404` for an unknown task, `409` with a plain sentence while ZIBBY is paused,
  when the task is not `held` any more, or when its approval was already decided.

There is deliberately **no write path for per-project caps** here — those live on the
project record itself (`PATCH /projects/:id`; the company default on `PATCH /companies/:id`;
raising or removing a cap needs the operator token, see `projects.md`), the single source of truth for an
engagement's `dailyRuns`/`weeklyRuns`/`monthlyRuns`/
`dailyCostCapUsd`/`weeklyCostCapUsd`/`monthlyCostCapUsd`. See
`docs/ops/environment.md`'s budgets & caps section for the full field reference and
`pauseAtRollingPct`/`pauseAtWeeklyPct` semantics.

**Held tasks.** The Budgets page lists held tasks and lets the operator release one at a time
(each behind a confirmation; "Release all" is the same route called once per task after one
confirmation that names the count — there is no bulk API). Invariants of the release:

- It never changes a cap. It approves the task's own `spend-past-cap` approval
  (`ApprovalsService.approve`), the same resume path as approving it in the approvals queue: the
  kind-`task` runner calls `TaskSchedulerService.releaseHeld`, which dispatches that one task with
  `skipBudget: true`. The decided approval on disk is the per-task override; every other task,
  and this task's next run, still meets the budget check.
- The run still passes everything else: the usage-limit deferral, the run-slot queue, every gate,
  Never-rule and autonomy level.
- Refused while ZIBBY is paused (`AutonomyService.isPaused()`) and when the task is not held.
- Only this HTTP route (operator token) and the existing approve route reach it. The chat
  self-API denies the whole `budget` and `approvals` routers, no MCP tool or heartbeat approves
  a kind-`task` approval (the `decidedBy: "autopilot"` callers approve only the approvals they
  just created themselves, none of kind `task`), and nothing re-dispatches a held task at a
  window reset.
- Logged as a `task-released` activity entry (`refs.taskId`, `approvalId`, `projectId`,
  `status` = the hold it bypassed, the task's `heldReason`), next to the `approval-approved`
  entry the decision writes.

Known limit: the "released once" mark that lets a released task wait in the run-slot queue
without being held again is in memory. After a restart such a task is held again behind a new
approval (fails closed).

## Flow

### The dispatch-time check

Every dispatch path (agent run, workflow run, one loop iteration) calls
`BudgetService.check(projectId, now, { offClaude })` before starting:

1. **Global account ceiling first**, regardless of project — skipped when `offClaude`
   is true: the task scheduler sets it when the task's known target runs wholly off the
   Claude subscription (the same `targetOffClaude` that skips the limit deferral: an
   agent on a non-`claude-agent/*` opencode model, or a workflow none of whose agent
   phases' attempts spends Claude). The ceiling is Claude's 5h / weekly %, so it must
   not hold an opencode run (A16/A18). The per-project caps below still apply. A loop
   iteration always gets the ceiling (known gap: the loop runner doesn't resolve its
   maker's engine, so an opencode loop maker is still held by Claude's %). Otherwise read `budget.json`
   (`pauseAtRollingPct`/`pauseAtWeeklyPct`) and the current usage snapshot from
   `LimitsService` (see `docs/api/limits.md`). If the account's 5h rolling or weekly
   usage is at or above the configured pause percentage, the dispatch is refused
   (`over: "global"`). Any read error here is also refused — fail-closed. A missing
   `budget.json` is no global caps (a fresh install); an unreadable or schema-invalid one
   makes `BudgetConfigStore.read()` throw, so the dispatch holds until the file is fixed or
   rewritten via `PUT /budget/config` (with the operator token: the route reads it first, and
   an unreadable file counts as a widening). `GET /budget/config`
   then errors; the `/budget` readout treats it as no caps (display only).
   The ceiling is skipped while the limits snapshot is `stale` (see `docs/api/limits.md`:
   no live reading and no status-line capture in the last 10 minutes), a normal state, so
   it is deliberately not treated as a hold.
   - ZB-10 / O-08: before that pause check, the same config/limits pair is also
     compared against the additive, lower `warnAtRollingPct`/`warnAtWeeklyPct` — a
     window CROSSING (not merely sitting above) its warn threshold writes a
     `budget-warn` activity notice (`ActivityLogService`, fire-and-forget) and lets
     the dispatch continue; edge-triggered in-memory (`BudgetService` fields
     `rollingWarned`/`weeklyWarned`) so a sustained over-warn spend notices once, not
     per dispatch.
2. **Per-project run-count caps** — resolve the project's _effective_ budget via
   `ResolvedProjectService.resolveBudget(project)` (Phase 70: the project's own
   `budget` fields merged over its company's defaults, field-level — a
   company-less project, or one with a dangling `companyId`, resolves to its own
   raw `budget` unchanged). If the effective budget has `dailyRuns`/`weeklyRuns`/
   `monthlyRuns` set, count how many runs have already been recorded for that
   project in the matching window (`BudgetLedgerStore.countDaily`/`countWeekly`/
   `countMonthly`) and refuse if the cap is reached
   (`over: "project-daily"|"project-weekly"|"project-monthly"`). A ledger read error
   also refuses. A project that does not exist (`ProjectNotFoundError`) has no project
   caps; any other error resolving its budget (e.g. its company) refuses
   (`over: "global"`). Known gap: `ProjectsStorageService.list()` reads an unreadable
   `projects.json` as empty, so that case still looks like "project does not exist".
3. **Per-project dollar caps** (Phase 12) — if the same effective budget has
   cost sum + run count (`BudgetLedgerStore.sumCostDaily`/`sumCostWeekly`/
   `sumCostMonthly`) and estimate `spentUsd + averageCostPerRun` (average cost per
   _finished_ run in the window; no cost line yet → average is 0, estimate =
   spentUsd). Refuse when the estimate exceeds the cap
   (`over: "project-daily-cost"|"project-weekly-cost"|"project-monthly-cost"`,
   carrying `metrics: { costUsd, capUsd }` on the `BudgetCheck`). A ledger read error
   also refuses. Skipped entirely for a project with no dollar cap set.
4. Otherwise `{ ok: true }`.

A refused check surfaces to the operator as a held task or a parked run, depending on
which layer called it (a loop iteration parks with reason `budget`, and so does a loop
iteration whose `check()` itself throws — see
`docs/api/loops.md`). A dollar-cap hold's `metrics` ride into
`GateEvaluatorService.evaluate({ action: "spend-past-cap", metrics })` so a
`threshold` floor rule can read `costUsd`/`capUsd`.

### Recording a dispatch

Once a dispatch actually starts, the caller awaits
`BudgetService.recordDispatch(entry, now)`, which appends one line
(`{ at, projectId?, taskId?, runRef, kind }`) to the **enforcement ledger** — a
`<YYYY-MM-DD>.jsonl` file per day under `<data>/budget-ledger`, cut on the
**Europe/Prague** calendar day. This is deliberately separate from the best-effort,
never-throws accountability activity log (`docs/api/activity.md`): the ledger is the
data the next `check()` counts against, so its writes are awaited, not fire-and-forget.
Reads are tolerant per line and per day (a missing day file counts as zero); a
genuinely unreadable ledger directory throws `LedgerUnreadableError` so `check()` can
fail-closed rather than silently under-count.

### Recording a cost line (Phase 12)

Once a dispatched run reaches a terminal state with a known price, `task-scheduler.
service.ts`'s `reconcileOutcome` (via `writeAgentOutcome`/`writeWorkflowOutcome`) awaits
`BudgetService.recordCost(entry, now)` best-effort — a write failure is logged, never
thrown, so it can't crash the outcome write-back. This appends a `type: "cost"` line
(`{ at, projectId, taskId?, runRef, kind, costUsd }`) to the SAME ledger file the
dispatch lines live in; `BudgetLedgerStore.countDaily`/`countWeekly`/`countMonthly`
skip `type: "cost"` lines so the run-count caps are unaffected, while the new
`sumCostDaily`/`sumCostWeekly`/`sumCostMonthly` read only them. A workflow run's cost
is the sum of its stage costs (`sumStageCosts`, shared with `task-runs.service.ts`'s
`TaskRun.costUsd` projection); a loop or chain run carries no aggregate `costUsd` today,
so no cost line is written directly on their outcomes — a loop's own maker runs are
themselves agent/workflow runs whose outcomes record cost individually.

A continued run records its cumulative cost again under the same `runRef`. Every cost sum
therefore counts only the rise since that run's previous line (looked up to 7 days before the
window), so a continue is never counted twice, and the part spent in an earlier window stays
there. A lower cost than before means the run's counter started over: that line counts in full.
The per-run average divides by the number of runs, not of lines.

`BudgetLedgerStore.sumCostForTasks(taskIds, since, now)` sums the cost lines whose `taskId`
is in the set, across the day files from `since` to `now` (`datesBetween`). The goal engine
uses it for a cycle's `budget.maxCostUsd` (`docs/api/goals.md`). `BudgetModule` exports
`BudgetLedgerStore` for it. The goal planner writes its own model run's cost line
directly (`BudgetLedgerStore.recordCost`, `kind: "goal-plan"`, `taskId` = `runRef` = the run
id, `projectId` only for a project instance), so the cycle's cost sum includes planning.

`BudgetLedgerStore.ticketSpendUsd(taskIds, since, now)` is what the roadmap gate's
`ticketCostCapUsd` reads: the cost lines of a ticket's tasks, taking the **largest** line
per `runRef` (a continued run records its cumulative cost again) and summing those. An
unreadable ledger throws, and the gate holds the ticket.

### Live concurrency

`countRunning(projectId)` counts top-level runs currently active for a project — agent runs in `running`/`awaiting-approval`/`paused-limit` labelled
with the project, and workflow runs in `running`/`paused-limit` whose `projectPath`
matches. Workflow **stage** runs live inside the workflow runner's own core and are
never counted separately (no double-counting). A run `paused-limit` on the usage
window still holds its slot — releasing it early would let a queued task and the
auto-resumed run both start at once when the window resets.

`budget.maxConcurrent` (optional positive int, company defaults merged like the run-count
caps) is the project's run-slot cap: `BudgetService.maxConcurrent(projectId)` feeds
`RunSlots`, and a task over it is **queued** (not held behind an approval — it is not a
spend cap). The global counterpart is the system config's `maxConcurrentRuns`. See
[tasks.md](./tasks.md) → _Run slots_.

Loop runs are not counted by `countRunning` (the readout's `running` figure).

### The status readout

`status(now)` is a pure read assembling `GET /budget`'s payload: the global ceiling
plus `paused` flag, and one row per project with an effective budget — resolved the
same way as `check()`, via `ResolvedProjectService.resolveBudget(project)` (Phase 70:
company defaults merged under the project's own overrides) — `daily`/`weekly`/
`monthly` (`{ used, cap? }`), the Phase-12 `dailyCost`/`weeklyCost`/`monthlyCost`
(`{ spentUsd, capUsd? }` — `spentUsd` always reported, `capUsd` only when the project
set a dollar cap on that window), `running` (from `countRunning`), and `queued`/`held` task counts. Projects that resolve to no budget at all (no
company defaults, no project override) don't appear in the readout.

The readout also carries `windowResets: { daily, weekly, monthly }` (epoch ms, optional
for back-compat): when the per-project ledger windows next reset — the next
Europe/Prague midnight, the next Monday 00:00 and the 1st of next month 00:00
(`windowResets(now)` in `ledger.store.ts`, DST-safe via `pragueMidnight`). The account
windows keep their own `global.rolling.resetsAt` / `global.weekly.resetsAt`.

### Company-level budget inheritance (Phase 70)

Per-project caps are no longer read directly off `project.budget`. Both `check()`
(the dispatch-time guard) and `status()` (the readout) call
`ResolvedProjectService.resolveBudget(project)`, which merges the owning company's
default budget fields under the project's own `budget` — the project's own fields
win field-by-field, so a project can override just one cap and still inherit the
rest from its company. A project with no company (or a `companyId` pointing at a
deleted company) resolves to its own raw `budget` unchanged, so this is
behavior-preserving for every engagement that never adopts a company.

### Concurrent dispatch safety (check→record TOCTOU)

Two sibling dispatches for the same project can both pass `check()` before either
has recorded a run — a naive implementation would let both through even though the
second should have seen the first's usage. `task-scheduler.service.ts`'s
`attemptCreateSync`/`dispatchPending` close this gap by wrapping the guard-check +
real dispatch in a `project-capacity:${projectId}` file lock: the synchronous
create path runs its whole guard-then-dispatch as one lock-held critical section,
and the background (interactive New Task) path re-verifies budget and concurrency
(`guardExisting`) immediately before the real dispatch, now serialized (same lock,
FIFO) against every other dispatch for the project. A task that loses this recheck
flips from `pending` to `held`/`queued` instead of also dispatching.

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->
