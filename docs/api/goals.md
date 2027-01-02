# Goals

A goal is a mandate the operator gives ZIBBY: an outcome plus constraints (scope, deadline or
cadence, budget, autonomy ceiling). This document covers the contract, storage, CRUD API and the
engine that plans and acts. Spec: `docs/plans/goals-mandates-spec.md`.
Not to be confused with the loop (`docs/api/loops.md`, maker + verifier), which a goal can use
as an internal way to execute work (`run-loop`).

## Model

`libs/contracts/src/goals/`: `Goal` (`goal.schema.ts`), `GoalState`, `GoalInstance`,
`GoalTimelineEvent`, `GoalRollup` and `rollupGoal` (`goal-state.schema.ts`), `GOAL_PRESETS`
(`goal-presets.ts`), `goalsContract` (`goals.contract.ts`).

- `deadline` and `cadence` are mutually exclusive; `cycleHours` needs `cadence`; `ceiling`
  defaults to `tier2`.
- `cadence.weekday` (0 = Sunday … 6 = Saturday, Prague calendar) is allowed only with
  `every: week`; absent means Monday. A goal file: `cadence: { every: week, hour: 17, weekday: 0 }`.
- **Mandate verbs** (`verbs?: GoalVerb[]`, non-empty). Absent = every action the ceiling allows.
  Present = the goal may use only the listed work kinds, still filtered by the ceiling (both must
  allow). Restrictable kinds (`GOAL_ACTION_RESTRICTABLE` / `GoalVerbSchema`): `start-task`,
  `run-loop`, `pr-action`, `message`, `propose`, `merge`, `triage-ticket`.
  **`triage-ticket` is opt-in:** unlike the others it is allowed only when `verbs` lists it, so a
  goal without `verbs` never triages tickets. The list is an allowlist, so to add triage and keep
  everything else, list all seven:
  `verbs: [start-task, run-loop, pr-action, message, propose, merge, triage-ticket]` (listing
  `merge` grants nothing without a merge grant). The goal form has one switch for it,
  "Rozhodovat o ticketech od agentů": switching it on adds `triage-ticket` to a stored list, or
  lists all seven when the goal had none, and switching it off removes only `triage-ticket`. The
  other verbs have no UI; set them through `PATCH /goals/:id` with the operator token. The bookkeeping kinds (`note`,
  `report`, `wait`, `done`, `park`, `update-checklist`) are always allowed and cannot be listed
  (422). A `propose` whose winner starts work goes through `start-task`, so starting a decided
  candidate needs both verbs.
- **Expiry** (`expiresAt?`, ISO date-time): the end of the mandate; absent = none. Create needs
  it in the future (422). From `expiresAt` on (`goalExpired`; an unparseable value counts as
  expired) the engine starts nothing for the goal: see Tick, the executor and the merge grant.
  The roll-up shows the goal `paused` with `expired: true`. `verbs` and `expiresAt` are cleared
  with `null` in a PATCH.
- `mergeGrant` exists on `Goal` only. Create and update reject it (422); only the token-protected
  merge-grant route sets or clears it (see [Merge grant](#merge-grant)).
- Roll-up status: `paused | planning | acting | waiting | needs-you | done | held`, counts
  `{ total, done, parked, active }` and `needsYou`. Disabled or expired = `paused` (expired adds
  `expired: true`); no instances = `planning`;
  any parked instance (every `parkedReason`) = `needs-you`; all done = `done`; every active
  (not done, not parked) instance `held` (Manual autonomy, see the Autonomy paragraph below) = `held`;
  otherwise the busiest of acting > planning > waiting. Every reader (list, widget, sheet, detail
  page) takes `held` from the roll-up; the web derives nothing itself.
- **Steps.** `GoalInstance.steps?: GoalStep[]` (`{ id, title, status, taskId?, note? }`, status
  `pending | running | done | failed | blocked | skipped`) is the planner's explicit list of
  deliverables toward the outcome (e.g. one per book, one per model). The planner defines it on
  the first plan of a cycle and maintains it: the plan block's optional top-level `steps` is
  the full list and replaces the stored one (capped at `GOAL_STEPS_MAX` = 100; a step it does
  not restate with a `taskId` keeps the engine's). The engine keeps `running` / `done` /
  `failed` current itself (see Tick). A step may list `dependsOn` (ids of steps that must be
  `done` first). A new cycle clears the steps. The roll-up carries
  `steps?: { done, total }`: summed over the instances that have steps, `done` = status `done`,
  `skipped` is not counted, absent when no instance has steps. `counts` stays instance counts.
- `GOAL_PRESETS`: 11 prepared goals (`enabled: false`, Czech text, `group`). Data only, never
  written to disk.

## Files on disk

```
<data>/goals/<id>.goal.md              frontmatter = every field except id/outcome; body = outcome
<data>/goals/state/<id>/state.json     GoalState (atomic write)
<data>/goals/state/<id>/timeline.jsonl append-only GoalTimelineEvent lines
```

They live in `<data>/goals`. A missing or corrupt state file reads as an empty state
(cycle 0, no instances); corrupt timeline lines are skipped.

## Routes (`/api`)

| Route                                        | Notes                                                                                                                                                 |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /goals`                                 | goals, each with its `rollup`                                                                                                                         |
| `POST /goals`                                | 201; 409 duplicate id; 422 invalid / `mergeGrant` / a `verbs` entry that is not restrictable / `expiresAt` not in the future                          |
| `GET /goals/:id`                             | 404                                                                                                                                                   |
| `PATCH /goals/:id`                           | partial, no defaults applied (a lone `{ enabled }` keeps the stored `ceiling`); 422 as for create (also if the merged goal is invalid)                |
| `DELETE /goals/:id`                          | removes the definition and `state/<id>/`                                                                                                              |
| `GET /goals/:id/state`                       | `{ state, rollup }`                                                                                                                                   |
| `GET /goals/:id/timeline?instance=&cycle=`   | newest last, at most 500                                                                                                                              |
| `POST /goals/:id/wake`                       | clears every instance's `fingerprint`, logs a `wake` event                                                                                            |
| `POST /goals/:id/instances/:instance/resume` | parked -> `planning`, clears `parkedReason` and `planFailures`, sets `resumedCycle` and `resumedRuns`; 404 unknown, 409 not parked                    |
| `PUT /goals/:id/merge-grant`                 | body `{ projectIds, until }`; operator token (401); 422 unless ceiling tier3, `until` in the future and ≤ 24 h ahead, projects non-empty and in scope |
| `DELETE /goals/:id/merge-grant`              | revokes the grant; operator token (401)                                                                                                               |

Only the operator token creates an **enabled** goal (a disabled one, e.g. from the chat
self-API, is open) or **widens** one through `PATCH` (401 otherwise). `goalPatchWidens`
(`apps/api/src/goals/goal-widening.ts`) compares the patch with the stored goal: enabling it,
a higher `ceiling`, a budget cap raised or removed, a `directional` block added (it lets the
engine start decisions) or its `maxDecisionsPerMonth` raised, a
`scope` other than `none` or a subset of the stored `projects` list, or any change to
`engine`, `director`, `loop`, `plannerModel`, `plannerEffort`, `deadline`, `cadence` or
`cycleHours` widens. So does adding a kind to `verbs` or clearing `verbs` on a goal that has
them, or listing `triage-ticket` where it was not listed (otherwise setting `verbs` on a goal
without them, or removing kinds, narrows), and moving
`expiresAt` later or clearing it (adding one or moving it earlier narrows; against an
unparseable stored value every change widens). Narrowing, pausing, renaming and text edits
stay open.

## Engine

`apps/api/src/goals/goal-engine.module.ts` (`GoalEngineModule`, separate from `GoalsModule` so
the briefing and the events channel read the stores without the engine's dependencies).

| Piece           | File                      | Role                                                                         |
| --------------- | ------------------------- | ---------------------------------------------------------------------------- |
| Heartbeat       | `goal-engine.service.ts`  | `GoalEngineService` (`TickingWatcherBase`, watcher id `goal-engine`)         |
| Cadence         | `goal-cadence.ts`         | `nextCycleStart`, `latestCycleStart` in `Europe/Prague` (DST-aware)          |
| Facts           | `goal-facts.ts`           | `GoalFactsService` over the `GOAL_FACTS_SOURCES` list; `goalFingerprint`     |
| Planner seam    | `goal-planner.ts`         | `GoalPlanner` behind the `GOAL_PLANNER` token; `goalPlanNoteId`              |
| Planner         | `goal-planner.service.ts` | `GoalPlannerService`: one model run, prompt, `<goal-plan>` parser, note      |
| Action executor | `goal-action-executor.ts` | `GoalActionExecutor`: ceiling filter + one handler per action type           |
| Work handlers   | `goal-work-handlers.ts`   | `GoalWorkHandlers`: `start-task`, `run-loop`, `pr-action`                    |
| Goal brief      | `goal-brief.ts`           | the attachment of a started task, the text of a finding                      |
| Wake sources    | `goal-facts-sources.ts`   | `PrFactsSource`, `ApprovalFactsSource`, `ReplyFactsSource`                   |
| Ticket triage   | `goal-ticket-triage.ts`   | `TicketFactsSource` (`triage` facts) and the `triage-ticket` handler         |
| Messages        | `goal-message.service.ts` | `GoalMessageService`: `message`, the `goal-message` runner, `messages` facts |
| Plan contract   | `goal-plan.schema.ts`     | `GoalPlanSchema`, `GoalActionSchema`, `GOAL_ACTION_MIN_CEILING`              |

### Tick

`systemConfig.goalEngineTickMs` (default `60_000`, `0` disables, primary instance only).
**Expired mandate:** an enabled goal past its `expiresAt` gets no bookkeeping, facts or plan:
each open instance parks once with `parkedReason: "expired"` (timeline `parked` + a
`goal-parked` activity), and an operator resume is re-parked on the next tick. A plan's `park`
action cannot use `expired`. While
Autonomy is paused the tick does nothing at all (no bookkeeping, no plan, no park, no failure
count); the queued dirty refs stay and the next tick after resume picks them up. A plan that
finishes after the pause starts no spending action (`start-task`, `run-loop`, `pr-action`: a
report "Not done: <type> — Autonomy is paused."). Paused goals can miss a deadline silently: nothing
is written while paused, a one-off goal parks on the first tick after resume, and a standing goal
whose cycle ended is rolled to the current cycle without a deadline park.

**Usage limit.** A planner run that ends `paused-limit` is not a planner failure: it is
stopped, the instance goes `waiting` with `limitedUntil` (the window's reset) and no planner
run happens before then, whatever changes. An operator wake or resume clears it.

**Autonomy ("starting and deciding goals", `autoDecideGoals`).** Every instance runs under the
effective `autoDecideGoals` at its place (the project > team > company
cell, the team being the project's own `teamId`; no cell = `manual`; a `_` instance has no place, so it takes the highest `autoDecideGoals` cell anywhere in the table: `AutonomyService.levelsAnywhere()`), read by
`GoalMessageService.goalStartLevel` with the same place helper as `autoCommunicate`. It fails
closed: an unreadable project, a missing service or an unknown level is `manual`. Pause wins
over all of it.

- `manual`: the instance is **held**. The engine starts nothing for it on its own: no facts read,
  no planner run, no task, loop, PR action, message or proposal, no deadline/budget park, no
  failure count, no spend, and no "started" record: a new held instance is seeded without the
  `goal-started` activity or the "Instance started." timeline line, and a new cycle in which every
  instance is held writes no "Cycle N started." line or activity (the hold carries over the
  cycle reset). The start level is resolved for every key before that bookkeeping and again by
  each instance's pass. The instance gets `held: "autonomy-manual"`
  and ONE timeline event when it becomes held (kind `held`, text "Held: Starting and deciding
  goals is Manual here, so ZIBBY starts nothing for this goal on its own. Raise the level or
  wake the goal for one report-only pass."); further held ticks, and later
  cycles while it stays held, write nothing. The roll-up reads `held` (above).
  Raising the level clears `held` and forces a re-plan. Resuming a parked instance does not
  bypass the hold.
- `semi` (Poloautomat): the engine plans and **starts work**: `start-task` and `run-loop` run
  through the ordinary auto path (same budget, ceiling, `actionId` idempotency and executor
  checks as `auto`). What reaches outward still waits: `pr-action` and `merge` become a report
  "Not started (Semi-auto): <type> (<title / text / repo#n>) — do it yourself or raise Starting
  and deciding goals to Auto." (never recorded as applied, nothing to approve); `message` follows
  `autoCommunicate` alone (see "Tier" below: sent at once only at `auto` to a known recipient,
  otherwise a `goal-message` approval); `propose` raises a `goal-decision` approval.
- `auto`: unchanged (ceiling, budget, merge grant, Never rules).
- **Re-check after the plan:** the planner can run for minutes, so the level is read again once
  the plan returns and the actions run at the stricter of the two. A level lowered to `manual`
  meanwhile makes the pass **report-only** (`GoalActionContext.reportOnly`): it still runs as
  `semi` for `message` / `propose` (approvals as before), but nothing starts, every starting
  action (`start-task`, `run-loop`, `pr-action`, `merge`) becomes the report "Not started
  (Manual): <type> … — raise Starting and deciding goals to Semi-auto or Auto to let it start.";
  the next tick holds the instance. A level lowered to `semi` meanwhile keeps starting tasks.
- A resume clears `operatorWake`, so a wake that landed before a park buys no extra pass.
- **Wake** (`POST /goals/:id/wake`) on a held instance sets `operatorWake: true` on it (only held
  ones): the next tick runs exactly one **report-only** pass (the instance is really `manual`, so
  nothing starts; `message` / `propose` still raise their approvals), the instance stays held and no
  second `held` event is written.

The pass's level is `GoalActionContext.autonomy` (plus `reportOnly`); the planner gets them as
`ctx.autonomy` / `ctx.reportOnly`.
Each tick, per enabled goal (one goal failing never blocks the others):

1. **Instances** from the scope: none -> `_`; `projects` -> those ids; `company` -> that
   company's projects; `all` -> every project.
2. **Bookkeeping** under the state lock (`bookkeep`). A standing goal past a cadence boundary
   starts ONE new cycle anchored at the latest boundary (missed boundaries are not replayed):
   every in-scope instance goes back to `planning` with no `taskIds` and no `steps` (its still-live
   tasks are carried over, see Cycle rollover), nudges and the message
   records are cleared, and a
   `cycle-started` timeline line plus a `goal-started` activity are written. `cycleHours` sets
   the cycle's `deadlineAt`; a one-off goal's `deadlineAt` is `goal.deadline`. A new in-scope
   project gets an instance; one that left the scope becomes `done` ("Left the goal's scope.").
3. **Per instance** (sorted, each in its own try/catch), skipping `parked` and `done`:
   - **Autonomy** first: a `manual` instance without `operatorWake` is held and skipped (above).
   - Past `cycle.deadlineAt` -> park `deadline`. The cycle budget used up and no task in
     flight -> park `budget`; used up with a task still in flight -> nothing (no paid
     re-plan; it parks once the work ends). All happen before the wake check, with no planner
     call. The deadline park does not apply to an instance the operator resumed in this cycle
     (`resumedCycle` = the cycle index; a new cycle clears it): a resumed one-off goal past its
     deadline is not parked again for that deadline (the operator's choice); its planner calls
     stay bounded by the fingerprint and the wake floor. The budget park gives a resumed instance
     exactly one more run: resume stores `resumedRuns` = the instance's `taskIds.length`, and the
     budget park is skipped only while `taskIds.length <= resumedRuns`. After that one run the
     budget parks it again. A resumed instance without `resumedRuns` (written before this field)
     parks on the budget as before.
   - **Wake check.** The facts are fingerprinted (sha256 of the key-sorted JSON, no clock in
     it). The planner runs only when the fingerprint differs from the stored one, `wakeAt` is
     due, or a dirty ref matches: one of the instance's `taskIds` or a `waitingOn` ref that
     settled (`ApprovalsService.settled()`, a `task-outcome` activity). Otherwise no model call.
   - A `goal-woke` activity, then `planner.plan(ctx)`, validated with `GoalPlanSchema`. A throw,
     an invalid plan or a run over `PLAN_TIMEOUT_MS` (10 min) counts in `planFailures`; 3 in a
     row park `failed`. The timeout aborts `ctx.signal`, and the planner stops its model run.
   - **Feasibility.** The first plan of a cycle (`instance.feasibility` unset, `ctx.firstPlan`)
     must carry `feasibility`; one without it is a plan failure. The engine stores it on the
     instance, writes a `feasibility` timeline line and, when the plan sets `atRisk: true`,
     sends a report "Cíl je ohrožený: <feasibility>" (operator notification). Later plans of
     the same cycle do not write it again; a new cycle clears it. A plan with a non-empty
     `plan` sets `instance.planNoteId`.
   - The actions run through the executor. Then: `waitingOn`/`wakeAt` set -> `waiting`; a task
     in flight -> `acting` (`waiting` when all of them wait on the operator); otherwise `planning`. The fingerprint is taken again over the
     post-action facts,
     so the actions' own changes do not wake the planner on the next tick. When that read throws,
     the actions are still applied: a timeline note, and the pre-plan facts stand in, so the
     stored fingerprint is the one this plan saw and the same facts never re-plan in a loop.
4. The result is written under the lock onto the freshly read instance. It is dropped when the
   cycle changed, the instance went away or was parked meanwhile, and a timeline line
   ("Tick result dropped: …") says so. A `wake` that landed meanwhile keeps its cleared
   fingerprint. Task ids recorded by a handler are kept either way (see below).

The state store's `update`, `wake` and `resume` read the file before writing: a missing file
starts from an empty state, but an existing file that does not parse (or a read error) throws and
is never overwritten. That fails only this goal's tick (the per-goal try/catch); the display read
still falls back to an empty state.

An instance whose processing throws puts back the dirty refs it consumed, so the next tick
still sees them. A goal that throws before reaching its instances puts back only the refs that
no successfully processed instance consumed, so other goals do not re-plan off them every tick. An
idle tick writes nothing (`GoalStateStore.update` skips an unchanged
state), so it emits no `goals` SSE event.

Remaining budget (live: each `recordTask` lowers `runs`, so one plan cannot overspend):
`maxRunsPerCycle - taskIds.length`, and `maxCostUsdPerCycle` minus
`BudgetLedgerStore.sumCostForTasks(taskIds, cycle.startedAt, now)` (`docs/api/budget.md`).

### Goal brief (`start-task`, `run-loop`)

A task one of these starts gets an attachment set with one file, `goal-brief.md`; its text and
title are unchanged, and the run's prompt names the file like any attachment. It holds the goal's
name, wanted outcome and predicate, then (each inside a data envelope, "none" when empty) the
steps with this task's step marked, the last 8 attempts of the cycle (600 characters each, running
ones included), the newest 10 `finding` events of earlier cycles, and the open decisions (waits,
blocked steps, titles of pending candidates). It ends by asking the run to say what it decided,
learned and left open. Best effort: when the state cannot be read or the file saved, a warning is
logged and the task starts without it. `pr-action` gets no brief. The set is removed by the
attachment sweep like any other.

### Findings (`finding` timeline events)

Each tick, before anything decides whether to call the planner, a task with a settled outcome
(done or error) that has no finding yet gets one `finding` timeline event with `refs.taskId` (and
`runId`): the error or the outcome summary, then the `Decided`, `Learned` and `Open` bullets of
the run's `summary.md`, at most 1,000 characters. Once per task, across ticks and restarts (the
timeline is the record). A finding is not a fact: it starts no planner call and changes nothing on
the goal (mandate, autonomy, budget, approvals). Later cycles read it in the goal brief, as data.

A finding can be **late**: a held, parked or done instance records none until it ticks again, and
a run that died without an outcome records none unless it is resumed and settles. It can be
**lost**: a task that finishes across a cycle change (also one carried over), a goal that expired,
or a result dropped as stale on a parked instance that is never resumed. A failed write or read is
logged and the tick goes on.

### Actions and the ceiling filter

| Action             | Fields                                                                                                    | Min ceiling | Handler in this phase                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------- |
| `note`             | `text`                                                                                                    | tier1       | timeline line                                             |
| `report`           | `text`                                                                                                    | tier1       | timeline + `goal-acted`                                   |
| `wait`             | `waitingOn?`, `wakeAt?` (one required)                                                                    | tier1       | adds the waits; the earliest `wakeAt` wins, ≥ now + 5 min |
| `done`             | `summary?`                                                                                                | tier1       | status `done`, `goal-done`                                |
| `park`             | `reason`, `text?`                                                                                         | tier1       | status `parked`                                           |
| `start-task`       | `actionId`, `text`, `title?`, `targetId?`, `stepId?`                                                      | tier2       | `createTask` in the instance's project, with the brief    |
| `run-loop`         | `actionId`, `text`, `stepId?`                                                                             | tier2       | `createTask` with the goal's loop, with the brief         |
| `pr-action`        | `actionId`, `op` (review/address-comments/fix-ci), `projectId`, `repo`, `number`                          | tier2       | inbox service, `auto: true`                               |
| `message`          | `actionId`, `to: { kind: slack-user \| pr, ref }`, `text`, `about?: { repo, number }` (required for `pr`) | tier2       | `GoalMessageService` (below)                              |
| `propose`          | `candidates[]` (`id`, `title`, `why?`, `size` small\|large, `task`), ranked best first                    | tier1       | `GoalDecisionService` (below)                             |
| `update-checklist` | `id`, `done`                                                                                              | tier1       | `GoalDecisionService`: ticks a checklist item             |
| `triage-ticket`    | `itemId`, `decision` (accept/reject), `reason` (≤ 500)                                                    | tier2       | `GoalTicketTriage` (below)                                |
| `merge`            | `actionId`, `projectId`, `repo`, `number`, `approvedSha` (40-hex)                                         | tier3       | `GoalMergeService`: only under a merge grant (below)      |

A work action (`GOAL_ACTION_RESTRICTABLE`) on an expired mandate ("Not done: <type> — the
goal's mandate expired at …"), an action above the goal's `ceiling` (`ceilingAllows`), a work
action outside the mandate's `verbs` (`verbsAllow`: "Not done: <type> — the goal's mandate
allows only …"), a starting action (`start-task`,
`run-loop`, `pr-action`, `merge`) in a pass below `auto`, or one with no handler, becomes a
`report` naming what was not done, and so does a spending action (`start-task`, `run-loop`,
`pr-action`: each starts a paid run) once `ctx.remainingBudget` is used up. A handler that
throws (a refused or out-of-scope service, a host error) becomes a report "Not done: <type> —
<error>" too: never a thrown tick and never a paid re-plan. A `pr-action` refused again for the
same reason is only a timeline note; the operator is told once per reason. After `done` or `park` no further
action runs. A later phase adds a handler with `GoalActionExecutor.register(type, handler)`, a
facts source by appending to the `GOAL_FACTS_SOURCES` factory.

**Parallel steps, one live task per step.** Independent steps start together: the planner
returns one `start-task` / `run-loop` per step (`stepId`) in one plan and every one runs. The
engine does not throttle: a goal-started task takes a run slot and queues in the task
scheduler when the cap is full, so ten queued tasks never block a re-plan. What
`GoalActionExecutor` enforces (`STEP_ACTIONS`, after the ceiling, autonomy, pause and budget
checks, not only by the prompt) is, per step, `ctx.stepBlocker`: a start is refused while the
step's task is still live (queued, running or waiting on the operator, from the facts the pass
planned on, or started earlier in the same plan), while a task carried over from the last cycle
for the same `stepId` is live, when the step is already `done`, and while a step in its
`dependsOn` (optional list of step ids on `GoalStep`) is not `done` (an unknown id is
ignored). The refused action becomes a timeline note "Not started: <type> (<what>) [step

<title>] — step <id>: <reason>." and is never recorded as applied, so the planner restates it
later. A step whose task failed or was cancelled may be started again. A start without a
`stepId` has no per-step check (only the `actionId` idempotency). The budget check
(`maxRunsPerCycle`, live per started task) still caps the pass. `pr-action`, `message` and the
rest are never blocked by this. When a started task carries a `stepId` of a known step, the
step becomes `running` with that `taskId`. Before every planner run the engine settles
running steps whose task finished (`reconcileSteps`): outcome `done` -> `done`; outcome
`error` (or a cancelled / failed / dead-lettered task) -> `failed` with the error as `note`
(300 chars). The planner sees the settled state and its own statuses win afterwards.
Runs now survive an API restart (see [runner.md](./runner.md)), and goals need no restart-specific
handling: a step whose task is still running stays `running` after a boot (the lost in-memory
dirty set only means one extra look), and when a reattached run settles and its outcome lands,
the next tick settles the step exactly once.

**Task states.** Each `facts.tasks.tasks[]` entry carries `state`: `queued` (task `queued` /
`scheduled`, or its run queued), `running`, `waiting-operator` (task `awaiting-output` /
`held`, or its run `parked` / `awaiting-approval` / `held` / `paused`; `reason` = the task
status or the run's park note, phase and attempts, read from the run feed via
`TaskRunsService.listTaskRuns()` once per tick), `failed` (error outcome, cancelled, failed,
dead-letter or missing, or a dispatched task whose newest run is `interrupted` / `error` and
wrote no outcome: `error` = outcome summary, 800 chars, or `run interrupted` / `run error`;
the run itself can still be resumed by the operator) or `done` (`summary` = the
outcome summary, 2000 chars: publication links, status). A done or failed task also carries `runId`, the finished run record (its log and artifacts; the task store keeps no output path of its own). The wake fingerprint treats `queued`
and `running` as one state, so a slot hand-over costs no planner run; `waiting-operator`
changes it. A task newly waiting on the operator produces ONE `report` (timeline + `goal-acted`
activity, with the reason); its id is kept in `instance.reportedWaiting` and forgotten when
the task moves on, so it is not repeated every tick (this also happens on a tick that does not
plan). An instance whose only live tasks wait on the operator is `waiting`, not `acting`. A
successful plan clears the instance's stale `summary` (e.g. "Planner failed 3 times in a row.")
unless it ends `done` / `parked`.

**Cycle rollover.** A new cycle drops `taskIds`, `steps` and `appliedActionIds`, but tasks of
the old cycle still in flight are carried: `bookkeep` stores every old task id (and the ids
already carried) as `instance.carriedTasks: { taskId, stepId? }` (`stepId` from the step whose
`taskId` it was; planner runs are not carried). The facts list a carried task only while it is
queued / running / waiting on the operator, marked `carried: true` with its `stepId`; the
engine drops an ended one (done or failed) from `carriedTasks` on its next tick, and the
planner prompt says to count a carried task toward the new cycle instead of starting a
duplicate. A carried task also blocks a `start-task` for the same `stepId`. Carried tasks do
not count toward the new cycle's `maxRunsPerCycle`.

**Idempotency.** `start-task`, `run-loop`, `pr-action` and `message` carry a planner-supplied
`actionId`
(`[A-Za-z0-9._:-]{1,64}`). A handler that starts a task must `await ctx.recordTask(taskId,
actionId)` before returning: both ids land in the stored instance (`taskIds`,
`appliedActionIds`) in one `store.update`, so a crash or a dropped result neither forgets spent
work nor separates the two. The executor skips an action whose id is already in
`appliedActionIds` (timeline "Skipped <type> <id>: already applied this cycle."), so a retried
tick or a re-plan restating the same work starts it once. A new cycle clears the list. The
prompt shows the applied ids and asks the planner to keep an id stable. A refused action (scope,
Autonomy, error) records no id.

**Ticket triage** (`goal-ticket-triage.ts`). Agents file work they find as `triage` tickets
([roadmap.md](./roadmap.md#tickets-filed-by-agents)). A goal can decide them:

- **Opt-in:** only a goal whose `verbs` list `triage-ticket` (see Mandate verbs above).
- **Facts** `triage`: up to 20 `triage` tickets of the instance's project that have no
  recommendation yet, oldest first, as `{ itemId, name, description (300 chars, then `[…truncated]`and`truncated: true`), fromTaskId }`.
  Left out for a `_` instance, with none waiting, or when the goal's ceiling or verbs exclude
  `triage-ticket`. So a new ticket changes the facts and **wakes every goal of that project that
  may triage it** (one planner run each). The text is an agent's claim: it sits in the prompt's
  facts data section, and a rule says so.
- **`triage-ticket`** needs ceiling `tier2`. At autonomy `auto`, `accept` runs
  `RoadmapGateService.accept` (`triage` to `todo`) and `reject` closes the ticket as `wont-do`.
  At `semi` neither happens: the ticket stays in `triage` with a `triageRecommendation`
  (`decision`, `reason`) that the operator sees next to Accept and Reject. In a `manual` or
  report-only pass and while Autonomy is paused it is a report. It costs no budget and starts
  nothing itself, but with the project's `autoImplement` on the next roadmap tick may start an
  accepted ticket.
- **What `auto` may not accept** (it records a recommendation instead, so the ticket waits for the
  operator): a ticket filed by the work on a ticket that an agent itself filed, or on a ticket in
  an epic an agent filed (the origin is `discoveredFrom.itemId`, or else the filing task's ticket;
  a filing task, origin or epic that no longer exists counts too; one generation, so accepted
  tickets cannot feed themselves without end), a ticket whose text was truncated, and any
  ticket once the cycle's budget is used up. The recommendation says which as `heldBy` (`chain`,
  `truncated`, `budget`); the ticket page shows it. A `semi` recommendation to accept carries
  `chain` or `truncated` too.
- **Scope:** the project is always the instance's own; a ticket of another project, or one no
  longer in `triage` (checked again under the gate lock), is a report and does not change.
- **Not its own tickets:** planner runs have no tools, and a director run has no task, so
  `propose_ticket` refuses it. A goal can still accept a ticket filed by a task it started: the
  one who files and the one who decides are different runs.

**Work handlers** (`GoalWorkHandlers`, registered in `onModuleInit`):

- `start-task`: `TaskSchedulerService.createTask({ text, title?, source: "goal", goalId },
now, <instance's project> ?? null, target, false)`, exactly as any task: gates, limits,
  approvals and the delivery loop apply. A `_` instance passes `null`: the task has NO project
  and the text project matcher is skipped (planner text may quote untrusted facts, so naming a
  project must not move the task into it). `targetId` becomes an explicit target only when that
  agent or
  workflow exists; otherwise the classifier routes the text (timeline note). A `goal` task is NOT `immediate` (only `automation` tasks are): it takes a run slot like an operator task and queues in the task scheduler when the cap is full; budget, limits and gates apply.
- `run-loop`: the same path with target `{ kind: "loop", id: goal.loop.loopId }`; a goal
  without `loop` gets a report.
- `pr-action`: the PR must be in this tick's PR inbox (otherwise a report). Scope: a project
  instance acts only when `projectId` is its own (the service also rejects a repo that is not
  the project's); a `_` instance only on one of the operator's own PRs (`bucket: "mine"`).
  Eligibility, with `PrAutomationService`'s own helpers, so a toggle covers exactly the PRs it
  covers there: `review` needs `wantsReview` (to-review, not a draft, a head) and no review run
  for that head (`isFresh`); `address-comments` needs `wantsAddressing` (my PR with unresolved
  threads) and `isFresh`; `fix-ci` only on my own PR. Anything else is a report. Then the place, as
  `PrAutomationService` resolves it (`prLocationOf`: company + the PR's teams + project): when no
  place's Autonomy automation toggle (`autoReview` / `autoAddressComments` / `autoFixCi`) starts
  that op, the action is a report "<op> <repo#n>: připraveno, čeká na tebe" — the goal's
  ceiling never raises a level. Otherwise `InboxReviewService.start` (level `quick`, the PR's
  head, `autonomyAt`), `InboxAddressCommentsService.start` (`autonomyAt`) or
  `InboxFixCiService.start`, all with `auto: true`; posting and pushing stay behind their
  approvals.

**Messages to colleagues** (`GoalMessageService`, spec "Rulings → Messages"). ZIBBY asks a
colleague for something, sent as the operator. In order:

1. **Concrete or not drafted.** A text under 8 characters or with a placeholder (TODO, TBD,
   `{{`, `[jméno]`, lorem ipsum, …) is a report, no approval.
2. **Closed recipients.** `slack-user`: `ref` must be a Slack user id (`U…`/`W…`) that
   `users.info` finds as a live human on one of the Slack accounts serving the instance (a
   project instance: the project's resolved accounts; `_`: the operator's personal ones). It is
   sent as a DM. `pr`: the PR (`about`) must be in this tick's PR inbox and in the instance's
   scope (the `pr-action` rule), and `ref` must be its author or one of its requested reviewers
   (`InboxPrThreadsService.reviewers`, users + team members). It is posted as a PR comment
   starting `@<login>`. Any other `@mention` (PR) or `<@…>`/`<!…>` (Slack) in the text is
   refused. A refusal is a report and records the `actionId`. A `users.info` error is
   classified: an account/token/scope error (`invalid_auth`, `not_authed`, `account_inactive`,
   `token_revoked`, `token_expired`, `missing_scope`, `no_permission`, …) is permanent, a report
   ("Slack účet nefunguje … oprav připojení") with the `actionId` recorded. Any other error (rate
   limit, network) with no account finding the user is transient: the action is deferred
   (`wakeAt` +15 min, a timeline note, `actionId` not recorded, `instance.lookupRetries[actionId]`
   +1), at most 3 times per `actionId` and cycle; the 4th attempt is a report and is recorded. The
   display name is capped at 80 characters.
3. **Working hours.** Outside Mon–Fri 9–17 Europe/Prague the action is deferred: `wakeAt` = the
   next working 9:00 (`nextWorkingStart`), a timeline note (time in Europe/Prague), no approval,
   and the `actionId` is NOT recorded, so the re-plan then decides again. Working hours bind
   ZIBBY, not the operator: an approval given outside them sends immediately (the operator's own
   act).
4. **Anti-nagging.** At most 2 per person (`slack:<userId>` / `pr:<login>`) per cycle, counting
   `state.nudges` (sent) plus this cycle's `pending`/`sending` drafts. Over it: a report. The cap
   is checked again inside the locked write that stores the draft. Counters are per ref and per
   goal: a person reachable as both `slack:<id>` and `pr:<login>` has two counters, and another
   goal counts separately.
5. **Tier.** Sent at once (act, then report: `message-sent` timeline + `goal-acted` activity
   with `action: message`) only when `autoCommunicate` resolves to `auto` at the instance's place (the goal pass's
   `autoDecideGoals` level does not matter: a goal message is outbound communication like any other)
   (`prLocationOf`; `_` = global), Autonomy is not paused, **and the recipient is known to the
   goal**, read from structural fields only, never from remote or planner-written text: a `pr`
   recipient always is (author/requested reviewer); a Slack id only when the operator wrote it
   into the goal (`name`, `outcome`, `predicate`, checklist `title`/`acceptance`; no stored goal
   field is written by the planner or a remote) or it is the sender id (`replies[].last.from`) of
   a reply to one of this instance's own sent messages (its `replyRef` in `state.messages`). A
   reply on a thread the planner only waits on does not count, nor does an id inside a reply's or
   a channel message's text. Workspace membership alone is not enough: an unknown
   member gets a `goal-message` approval instead. The auto send's activity is written at once,
   not as a deferred effect. Otherwise a `goal-message`
   approval (`docs/api/approvals.md`) with the recipient, the channel/PR and the full text; the
   instance waits on it. The ceiling (tier2) is necessary, never sufficient.

Records live in `state.messages` (`id` = `<instance>/<cycle>/<actionId>`: the cycle is part of it,
so an old cycle's approval can
never claim a new cycle's draft, `status`
`pending|sending|sent|rejected|failed`, `target`, `replyRef?`). Exactly once: the record and the
applied `actionId` land in one state write; a send first flips it to `sending` under the lock,
then records `sent` + `nudges[person]` (or `failed` + a report) in one write. Approve claims
`pending -> sending` the same way (a second approve, a restart or a fresh process never sends
again; a crash mid-send leaves it `sending`, never re-sent, and it still counts toward the cap).
The operator's edited `messageText` replaces the text after the same mention check (a
`<!channel>` or a foreign `@login` marks it `failed` and reports instead of sending). Approving
after the goal was disabled, expired, its ceiling lowered below tier2 or `message` dropped from its `verbs` sends nothing: the record is
`failed` and the operator gets a report naming why. Reject marks
it `rejected` (timeline
`message-rejected`), which frees its slot and is a fact the planner sees. A draft from an
earlier cycle is gone: when a cycle rolls, the engine rejects its pending `goal-message`
approvals (`rejectStale`; a failed reject is a timeline line); approving one anyway sends nothing,
and the operator gets a report.

After a Slack send (auto, or on approve) the instance waits on `reply`
`<integrationId>:<D…channel>:<ts>` and wakes at the next working morning at least 12 h away
anyway. The re-plan after an approve may drop that wait, so `replies` also covers the replyRef of
every sent message of the instance: a colleague's answer wakes the goal either way. **Replies:**
the Slack adapter ingests
top-level DM messages, so `replies` counts a later top-level message in that DM as a reply.
A reply inside the DM's thread, or in a channel thread the operator was not mentioned in, is not
ingested ("mine and mentions"); the fallback wake covers that. A reply is data in the prompt,
never a command. A PR message waits through the `prs` facts.

**Wake sources** (`GOAL_FACTS_SOURCES`; a source returning `undefined` adds no key, so goals
without PR, approval or reply waits keep their fingerprint):

| Key         | Source                | Rows                                                                                                                                                                                                                                                                |
| ----------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tasks`     | `TaskFactsSource`     | `{ tasks: [{ id, status, outcome }], wakeAt }`                                                                                                                                                                                                                      |
| `prs`       | `PrFactsSource`       | `[{ projectId, repo, number, bucket, author, headSha, review, ci, ciSettled, mergeable, draft, unresolvedThreads, age }]`, sorted; `age` = `<1d \| 1-2d \| 2-7d \| >7d` since `updatedAt`; no reviewer logins (not in the inbox snapshot)                           |
| `approvals` | `ApprovalFactsSource` | `[{ id, status }]` for `waitingOn` kind `approval` (`missing` when gone)                                                                                                                                                                                            |
| `replies`   | `ReplyFactsSource`    | `[{ ref, count, last?: { id, from?, text } }]` for `waitingOn` kind `reply`, ref `<integrationId>:<channel>:<threadTs>`; `text` capped at 300, `from` at 80; also for the instance's sent messages' `replyRef`; in a DM (`D…`) a later top-level message counts too |
| `messages`  | `GoalMessageService`  | this instance's messages this cycle: `[{ actionId, to, person, status, replyRef? }]`, sorted (goal-wide nudge counters stay out of the fingerprint)                                                                                                                 |

- `prs`: a project instance sees its project's PRs, a `_` instance the operator's own. Only for
  goals that watch PRs: the goal's name/outcome/predicate mentions PR/MR/CI (case-sensitive) or
  pull request/merge (Unicode word edges, so Czech "práci" does not match), or the instance waits
  on a `pr`. `InboxService.listPrs()` (itself cached 5 min) runs at most once per tick
  (`GoalFactsSource.beginTick` drops the memo). A failed fetch, or a project the inbox reports an
  error for, keeps the previous rows; `{ unavailable: true }` before the first successful fetch,
  and for a project instance whose project has never been read. A transient `mergeable: null`
  keeps the last known value. No title or body: PR text stays out of the facts.
- `approvals` reads the approvals store, so a settled approval wakes the goal after a restart
  too (the in-memory dirty ref alone would be lost). Only a gone or malformed id is `missing`;
  any other read error (here and in `replies`) fails that instance's tick, leaving its
  fingerprint as it was.
- `replies` reads the channel items of that integration only for instances waiting on a reply.

### Directional goals (`GoalDecisionService`)

A goal with `directional` (`checklist`, `maxDecisionsPerMonth`, optional `matrixNoteId`) lets the
planner `propose` ranked candidates. A non-directional goal's `propose` is a report. The
level is the pass's (the engine's `autoDecideGoals` at the instance's place, see "Autonomy"
above; an operator wake on a held instance: `semi`) and is stored on the instance as
`autoDecide: { level, reason }` (shown on the detail page and given to the planner): Autonomy
paused caps `auto` at `semi` (`paused`); a `tier1` ceiling means `manual` (`ceiling`). The planner never decides: the handler enforces the level. `propose` runs
at `tier1` so that a tier1 goal still gets the ranked report.

- `manual` (only via a `tier1` ceiling: a held instance never plans): ranked report on the
  timeline (+ activity), nothing else.
- `semi`: one `goal-decision` approval (runId `<goalId>/<instance>/<cycle>/<n>`, `n` unique per
  proposal) listing the
  candidates; the instance waits on it; one open proposal per instance (a second `propose`
  meanwhile is a report). Approve starts the top candidate; `POST /approvals/:id/answer` with a
  candidate id starts that one (an id not in the stored proposal starts nothing and marks it
  `failed`); an approve whose start the executor refuses (budget, ceiling, a failing service) is
  reported and also settles it as `failed`, so a later `propose` raises a fresh approval; reject
  records it (`rejected`). Candidates come only from the stored proposal,
  matched by id: inbound channel or PR text is a fact and never selects or starts one. A new
  cycle drops the proposals and rejects their pending approvals.
- `auto`: the top candidate starts at once through the ordinary `start-task` path (budget,
  ceiling, `actionId` `dec-<cycle>-<candidateId>`) when `decisionsThisMonth.count <
maxDecisionsPerMonth` (the candidate's `size` does not matter: the autonomy row decides); then `decisionsThisMonth`
  (`{ month: "YYYY-MM", count }`, Europe/Prague, per goal) is incremented. Otherwise it falls back
  to `semi` and the approval text says why (cap reached). Approved starts are
  the operator's call and not counted.

`update-checklist { id, done }` rewrites that item in the goal definition; when every item is
done the instance is `done`. An unknown id is a report.

### Planner (`GoalPlannerService`)

Planner, verifier and director runs never appear in run history: `isGoalSyntheticRun` and
`isPlannerRun` live in `goals/goal-synthetic-agents.ts` and `TaskRunsService.collect()` drops
those runs from every run list (they stay openable by id, so timeline links resolve). The Goals
widget still shows a goal as planning.

The prompt offers only the actions both the ceiling and the mandate's `verbs` allow and states
"Allowed verbs (mandate)" and "Mandate expires" in its Mandate section: a courtesy, the executor
is the guarantee.

One fresh model run per plan, the loop verifier's precedent: the synthetic, unstored agent
`goal-planner` (model `goal.plannerModel` ?? `opus`, effort `goal.plannerEffort` ?? `high`,
passed as `startSynthetic` opts; the engine is the global config's, as for any agent)
through `AgentRunnerService.startSynthetic`, in the instance's project (its usual run
worktree) or sandbox-only when there is no project or no local clone. Memory grounding is
picked by the words of the goal's name and outcome, not by the prompt (so facts cannot steer
which notes land in the system prompt).

**Read-only run.** `startSynthetic` builds the command with `ClaudeRunOptions.readOnly`: the
planner has no tools at all (the facts are already in the prompt) and can only answer. On
claude: `--tools ""`, `--permission-mode dontAsk`, `--disallowedTools` with
`READ_ONLY_DENIED_TOOLS` (Bash, Write, Edit, NotebookEdit, WebFetch, WebSearch, Agent, Task,
Workflow, Skill, ToolSearch, ListAgents, RemoteTrigger), `--strict-mcp-config` with no
`--mcp-config`, no `--agents`, `--plugin-dir`, `--add-dir` or custom hooks, no operating
contract and no execution directive (verified on claude 2.1.332: the init event lists
`tools: []`, `mcp_servers: []`). On opencode: one permission rule, `* deny`, no MCP servers,
no gate plugin, no granted dirs, no directive. Its output only counts through
`GoalPlanSchema` and the engine's ceiling filter.

- **Prompt** (English; the plan, feasibility and every note/report/message text are asked for
  in Czech). It carries the goal (outcome, predicate), the instance, cycle + deadline + now,
  the ceiling, the budget left after this planning run, the nudge counters, the effective
  `autoCommunicate` (`manual|semi|auto|paused`, `GoalMessageService.communicationLevel`), the
  month's
  decision count, the current plan note and the facts. The offered actions are generated from
  `GoalActionSchema` (one JSON schema per action), filtered by the ceiling, by
  `GoalActionExecutor.handles(type)` (the rest are named "not executable yet"), by the
  budget (no spending action — `start-task`, `run-loop`, `pr-action` — when this run uses the
  last run or the cost is spent) and by what can work for this goal: `run-loop` only with a
  `loop`, `propose`/`update-checklist` only on a directional goal, `merge` only under an
  unexpired grant listing the instance's project, `triage-ticket` only with a project. The mandate line says whether this instance has
  a merge grant and until when. The rules explain `actionId` (stable per piece of work) and
  list the cycle's `appliedActionIds`, and say a `pr-action` runs only where Autonomy starts it.
  Steps: the current steps sit in their own `<untrusted-data name="steps">` section and the
  output block may carry `steps`. The rules ask for one step per deliverable on the first plan
  with stable ids and Czech titles, independent steps started in parallel (`stepId` on each
  `start-task`, `dependsOn` for a step that needs another's result), the task states of the facts
  and carried tasks explained, and **re-planning around a
  blocker**: when a failed task's `error` (in the facts) says an API key is missing or credits /
  quota are exhausted, the planner marks that step `failed`/`blocked` with the reason, leaves
  the other steps of that kind pending, starts a step of a different kind instead (a 3D model
  rather than a book), reports once in Czech what is blocked and why, and parks
  (`needs-operator`) only when no other kind is left.
  For `message`: closed recipients, no other mentions, max 2 per person, working hours, and wait
  on a sent message's `replyRef` instead of chasing it.
- **Catalog.** `GoalCatalogService.list()` returns the stored agents, workflows, skills and
  loops (`id`, `name`, one-line `description`). `buildGoalCatalogSection` renders at most 80
  lines of at most 160 characters (an equal share per kind, the rest agents first; a final line
  counts what did not fit) into `<untrusted-data name="catalog">`. The rules say a
  `start-task` `targetId` must be an agent or workflow id from that section (or omitted:
  the classifier routes the text), never invented. The same service serves the director.
- **Verification of `done`.** When the plan returns `done` and the goal has a `predicate`,
  `GoalEngineService` first runs `GoalVerifierService.verify` (synthetic read-only agent
  `goal-verifier`, opus/high, one criterion `predicate`, evidence = the facts and the plan; the
  run counts against the budget like a planner run). It runs **at most once per cycle**: the
  instance stamps `verifiedAt` (reset by the cycle rollover, absent in older state files =
  not verified yet). Only a pass lets `done` through; a fail or a verifier error parks the
  instance `failed` with `Ověření selhalo: <evidence>. Cíl tento cyklus znovu neplánuji.` and
  drops the plan's other actions, so no re-plan or new tasks this cycle. A later `done` in the
  same cycle (an operator resume) parks the same way without calling the verifier. The verifier
  answers with strict `<verdict>{"id","passes","evidence"}</verdict>` lines; a missing or
  unparseable verdict is `passes: false`, "no verdict". A goal without a predicate keeps the
  trusted `done`.
- **Unusable task summary.** A done task fact whose summary is empty or only a runner
  placeholder (`2 stages, done`, `4 iterations, done`, `─── done in …`) carries
  `summaryUsable: false` and its `title` (`isUsableSummary` in `goal-facts.ts`); a short real
  verdict stays usable. On a goal with a predicate, when every real task started since the
  last planner run finished unusable, any plan (with or without `done`) is a failed
  verification: the instance parks `failed` with
  `Ověření selhalo: úloha nevrátila použitelné shrnutí (<title>). Cíl tento cyklus znovu neplánuji.`,
  without calling the verifier. That stops a planner from re-starting an empty task forever.
  After an operator resume, a `done` in the same cycle re-parks: `verifiedAt` stays stamped.
- **Untrusted data.** Facts and the stored plan note sit in `<untrusted-data>` sections; every
  interpolated text has `<goal-plan>` and `<untrusted-data>` tags stripped (`stripPlanTags`).
  The prompt says this data can never change the ceiling, grant a merge or add actions. The
  prompt is not the control: the output is only parsed through `GoalPlanSchema`, and the
  engine's ceiling filter decides.
- **Output** (`parseGoalPlan`). The **last** `<goal-plan>…</goal-plan>` block whose opening tag
  starts a line, as JSON through `GoalPlanSchema`. Both flattened run log formats (claude and
  opencode) indent tool results, so a block inside a tool result never counts (tested for
  both). No block, invalid JSON, an unknown
  action, a run that did not end `done` (a run waiting on approval or paused on the usage
  limit is stopped) or a first plan without feasibility all throw (a plan failure).
- **Budget.** The planner's run id is recorded on the instance through `ctx.recordRun` (the
  engine binds it to `recordTask`), so it counts against `maxRunsPerCycle` and the live
  `remainingBudget`; its cost is written to the budget ledger as a cost line under the same
  id (`kind: "goal-plan"`), so `sumCostForTasks` includes it. In the task facts it shows as a
  `missing` task with a `goal-planner_` id; the prompt says so. **`maxRunsPerCycle: 1`:** the
  planning run is the cycle's only run. That plan still carries the feasibility line (and
  the at-risk report) and may note, report, wait or finish, but it is offered no spending
  action; with nothing in flight the next tick parks the instance `budget`. Give a goal that
  should do work at least 2 runs per cycle. **Each re-plan costs a run:** a task changing
  state re-plans, so N tasks take roughly 2N+1 runs per cycle (one plan, then a task and the
  plan its outcome triggers). With the budget used up and work in flight, the engine does not
  plan again.
- **Plan note.** A valid plan with a non-empty `plan` is written to the flat vault note
  `goal-<goalId>-<instance>-plan` (tier `knowledge`, frontmatter `type: goal-plan`, `goalId`,
  `instance`): created on the first plan and linked from the `goals` MOC (`updateIndex`),
  updated (body replaced) afterwards. It is read back as the next plan's input. A failed plan
  never touches it.

### Activity, notifications, live updates

Activity kinds (group `goals`): `goal-started`, `goal-woke`, `goal-acted`, `goal-parked`,
`goal-done`, `goal-merged`, with refs `goalId`, `itemId` (instance key) and `projectId`. The
operator channel sends `goal-parked` (Tier 3) and `goal-done` / `goal-merged` / report `goal-acted`
as `goal-update` (Tier 2), see `docs/api/operator-channel.md`. `goal-merged` is always sent,
regardless of the notify toggles and of whether Autonomy is on. Parked instances are briefing
needs-you items, acting/waiting ones a watching line (`docs/api/briefing.md`). Every state write
and timeline append emits the SSE scope `goals` (`docs/api/events.md`).

## Merge grant

**The merge grant is the one sanctioned autonomous merge in ZIBBY** (an exception to Law 3's
"no auto-merge", made explicitly by the operator per goal). Without a valid grant a `merge`
action is always a `report` "ready to merge".

- `MergeGrant { projectIds, until, grantedAt }` on the goal. Written only by
  `PUT /goals/:id/merge-grant` (set; `grantedAt` stamped by the server) and
  `DELETE /goals/:id/merge-grant` (revoke), both behind the operator token (`hasOperatorToken`,
  the same check as the Autonomy raise/resume). Never accepted by create/update, never written by
  the engine or the planner, never derived from inbound content.
- Set only on a goal with ceiling `tier3`; `until` at most 24 h ahead (`MERGE_GRANT_MAX_HOURS`);
  `projectIds` non-empty and within the goal's scope (a `none` scope cannot have one; for
  `company` / `all` any project of that scope). An expired grant is treated as absent (no
  background cleanup).
- `GoalMergeService` (`apps/api/src/goals/goal-merge.service.ts`) merges only when every
  precondition holds **at merge time**; anything else, or any error while checking, is a report
  "Připraveno k merge (ready to merge): repo#n — <the failed precondition>":
  1. the action's `projectId` is the instance's project (a `_` instance never merges);
  2. the goal **re-read from storage** has an unexpired mandate (`expiresAt`) whose `verbs`, if
     any, list `merge`, still has ceiling `tier3` and an unexpired grant listing
     the project, with `grantedAt` not in the future and both `until - grantedAt` and
     `until - now` at most 24 h (the file is hand-editable, so the cap is re-checked here from
     both ends; a missing or unparseable date fails); a revoke during the tick wins;
  3. Autonomy is not paused, and "starting and deciding goals" is `auto` both for this pass and
     freshly at the instance's place (a `semi` pass or a wake on a held instance never merges);
  4. read live from GitHub (`ProjectPrService.mergeState`, never from the facts snapshot or the
     plan): the PR belongs to the project's repo, is open, not a draft, not yet merged; no
     reviewer's latest review requests changes; head SHA === `approvedSha` (no commits after the
     approval) and some reviewer's latest approval was given on that SHA (only an approval from
     a repo OWNER/MEMBER/COLLABORATOR counts; a change request blocks from anyone); CI is green
     and settled
     (every check run completed with success/neutral/skipped and every commit status `success`;
     no checks at all is not green); `mergeable === true` and `mergeable_state === "clean"` (every
     branch-protection requirement met, so an admin token never merges past protection;
     `blocked`, `unstable`, `behind`, `unknown`, `has_hooks`, `dirty` or missing all report). A PR
     with 100 or more reviews, check runs or statuses never auto-merges (page limit, fail closed).
     GitLab projects are not supported (the review's commit is not read
     there), so they always report.
- Points 2 and 3 are checked again right before the merge, after the slow host read.
- The merge goes through `ProjectPrService.merge` with the head SHA pinned (`sha`), so a push
  after the check makes GitHub refuse it. On success: the `actionId` is recorded at once, a
  `merged` timeline line, activity `goal-merged` (operator notification `goal-update`), plus the
  service's own `merge-completed`. The same `actionId` is skipped on the next tick; a different
  one on an already merged PR reports "already merged" without a merge call.
- Web: the goal detail page's "Merge grant" panel (tier3 goals only; otherwise one line saying a
  grant needs tier3): project multi-select, "until" picker, revoke; a 401 shows the locked state.

## Web

- **Goals page** `/work/goals` (nav entry "Cíle"): the goals as design cards (`GoalCard` over
  the DS `GoalLoopCard`): a ring of done of total projects, the roll-up pill, the schedule, scope /
  ceiling / loop, the newest timeline event as "Poslední krok" and the actions for the status
  (Rozhodnout on needs-you, Probudit + Pozastavit, or Zapnout). The header counts total, working,
  needs-you, held ("N drží manuál") and done; filter chips Vše / Čeká na tebe / Aktivní /
  Pozastavené / Hotové (held counts under Pozastavené, never under Aktivní). A "Připravené cíle" section with the `GOAL_PRESETS` (one click creates the goal, **paused**), and
  a create dialog (`@zibby/forms`; creates the goal paused, then navigates to the detail page).
  There is no other goals screen: the old maker + verifier screens are gone (the loop has no UI of
  its own, see `docs/api/loops.md`).
- **Goal detail** `/work/goals/<id>`: a hero (roll-up pill, name, outcome, scope / ceiling / loop /
  merge-grant tags, the done-of-projects gauge and only the meters the mandate carries: cycle
  deadline, decisions this month, runs this cycle), the loop (`GoalLoop`: Plán ⇄ Vykonání, the
  arrow lit by acting / planning, dashed while it needs you), "Co bude", the cycle timeline
  ("Průběh" for one-off goals; the live cycle's tone follows the roll-up), the waiting cards,
  "Splněno, když", settings (edit top-right), per-project status, plan note, merge-grant panel and
  the directional panel; actions enable/pause, "Probudit" (wake) and resume on parked instances.
  A goal that no longer exists (404) says so instead of the retry error.
- **Director UI**: the goal form has an "Engine" choice (Planner default / Director). Director shows
  a model select (`haiku|sonnet|opus|fable`, default opus) and an effort select (`high|medium|low`,
  default high); Planner shows an optional "Model plánovače" (`plannerModel`). On edit the director's
  stall / re-plan / turn caps are sent back unchanged, and a blank planner model leaves a stored one
  as is (not clearable). The settings card has an "Engine" row. On a director goal the detail page
  shows one `GoalDirectorPanel` per instance: criteria (pass/fail, verify kind, evidence; `operator`
  criteria get "Splněno" / "Nesplněno" buttons, `POST .../criteria/:id/verdict`), the ledger as markdown,
  the journal (newest first, 50 shown), session stats (turn, stall, re-plans, model level, last summary,
  next wake) and the "Poznámka pro Directora" box (`POST .../notes`). The director query lives under the
  `["goals"]` key prefix, so the `goals` SSE scope refreshes it.
- **Held** (roll-up `held`): the pill reads "Drží manuál" / "Held by Manual" in the idle tone (no
  pulse), the card's last step and the hero show the reason ("Spouštění a rozhodování cílů je
  tady na Manuálu — ZIBBY sám nic nespustí.") only while the goal is held, the loop shows a calm
  held line and no waiting-on / wake lines, the live cycle is not "run", each held instance's pill
  reads "Drží manuál" (parked or done wins), and the directional panel shows the hold instead of
  the last plan's level. Wake stays available.
- **Dashboard widget "Cíle"** (Bridge widget type `goals`, `GoalsWidget`): the goals picked in the
  widget settings (`scope.goalIds`; empty or absent = every enabled goal) as the same goal cards,
  compact (no parties, no actions), in a grid that auto-fills columns of at least 260px (DS `Grid`
  `minColWidth`); needs-you first, then acting / planning, waiting and held, done, paused. The
  last step is left out while the timeline loads or failed. A click opens the `goal` `AnchoredSheet` (`GoalSheet`) whose
  title links to the goal page. The sheet has "Co se dělo" (every stored event, newest first; the store keeps the latest 500 per goal) and
  "Co bude" (per instance what it waits on and when it wakes, the next cycle or the deadline, the
  plan note), plus enable/pause, wake and resume. Live through the `goals` SSE scope.
- **Autonomy matrix** (`/governance/autonomy`): `autoDecideGoals` (cs "Spouštění a rozhodování
  cílů", en "Starting and deciding goals") is the sixth capability column and project rows nest under their company, see
  `docs/api/autopilot.md`.

## Multi-company arming

The tick skips a goal whose scope belongs to a company this machine does not arm (`isGoalScopeArmed`, see `machine.md`); its state is left untouched for the owning machine.

## Director

A goal can opt into a second engine, `engine: "director"` (absent = `planner`, unchanged, byte-for-byte
the engine described above). The director replaces the one-shot planner call with one **turn** of a
resumable, tool-using strategist session (`goal-director` agent, opus/high by default). It records
criteria, a ledger and a journal on disk, and an independent verifier decides when the goal is done.
Spec: `docs/plans/goal-director/design.md`; status: `docs/plans/goal-director/progress.md`.

Config: `director` (`model`, `effort`, `stallTurns` 3, `maxReplans` 3, `maxTurnsPerCycle` 40) plus the
planner tuning `plannerModel` / `plannerEffort`. Schemas: `libs/contracts/src/goals/goal-director.schema.ts`.

### Routes

- `GET /api/goals/:id/instances/:instance/director` returns `{ criteria, ledger, journal (last 100,
newest first), session }`; 404 for an unknown goal or instance.
- `POST /api/goals/:id/instances/:instance/director/notes` with `{ text }` (1..4000 chars) answers 202
  `{ ok: true }`. The note is journaled (kind `operator`), queued in `session.pendingOperatorNotes`
  (last 20) and the instance is woken (`GoalStateStore.wakeInstance`: fingerprint cleared, only that
  instance). 404 unknown goal/instance, 422 invalid body.
- `POST /api/goals/:id/instances/:instance/director/criteria/:criterionId/verdict` with
  `{ passes, evidence? }` is the operator's verdict on an `operator` criterion; answers 200 with the
  updated director view. 404 unknown goal/instance/criterion, 422 invalid body or a criterion whose
  `verify.kind` is not `operator`. It writes `GoalDirectorStore.recordVerdicts`, journals a `verify`
  line ("operator: ..."), and when every criterion then passes finishes the instance
  (`GoalEngineService.markDirectorDone`, reached through the lazy `GOAL_DIRECTOR_ENGINE` port because
  the controller's module is upstream of the engine); otherwise it wakes the instance.
- A new cycle of a cadence goal resets every criterion to unmet (`GoalDirectorStore.resetVerdicts`:
  text and verify stay, passes/evidence/checkedAt clear) and journals "Nový cyklus: kritéria resetována".
- Deleting a goal also removes its director files (`GoalDirectorStore.removeGoal`).

### Turn lifecycle

`GoalEngineService.tickInstance` keeps every gate in front (manual hold, deadline, budget, limit
window, fingerprint / wake / dirty-ref logic); where the planner would run, a director goal calls
`GoalDirectorService.runTurn` (through the `GOAL_DIRECTOR` port) instead.

1. `session.turn` and `turnsThisCycle` are bumped BEFORE the launch. Past `maxTurnsPerCycle` the
   instance parks `budget` without a run.
2. The wake brief (`buildDirectorBrief`) carries the role and loop, goal, mandate (ceiling,
   autonomy, budget left), turn / stall / re-plan state, a RE-PLAN block after a forced re-plan, the
   operator notes, and the criteria, ledger, last 30 journal entries, facts and catalog as
   `untrusted-data` sections.
3. Launch through `AgentRunnerService.startDirector`: model by `session.modelLevel` (0 = goal
   config, default opus/high; 1 and 2 = opus/high, `high` is the highest effort the schema has). The
   claude session is resumed unless a re-plan was forced or the turn number is a multiple of 20.
   The run is registered in `GoalDirectorRunRegistry` for the turn, counted against the cycle budget
   and its cost is written to the ledger (`goal-director`). Timeout 30 min (stopped, no progress).
4. The director may not edit files or run a shell: `--disallowedTools Write Edit MultiEdit
NotebookEdit Bash` is passed for its process. Real work goes through `goal_act`.
5. After the run: the new session id is stored, `session.pendingTurnResult` is read (only when its
   turn matches) and cleared. `progress` resets `stall`, anything else (no `finish_turn`, errored,
   timed out, stopped for an approval) is a journaled no-progress turn. A usage-limit pause is not a
   stall (the turn is not counted; the instance waits for the reset like a planner limit).

### Stall, escalation, park

- `stall >= stallTurns`: `replans++`, `stall = 0`, journal `replan`, the next brief has the RE-PLAN
  block and starts a fresh session. When `replans` reaches 2 the model level rises by one (journal
  `escalate`).
- `replans > maxReplans`: the instance parks `needs-operator` with the director's last question or
  "Director se zasekl: <summary>" (journal `park`); `replans` and `stall` restart for a resume.
- `turnsThisCycle` restarts when a new cycle starts; the journal and criteria are never wiped.
- A turn that names no `nextWakeAt` while nothing is in flight gets a 15 minute fallback wake, so
  stall turns keep ticking.

### Engine write-back

The turn is long and its tools change the instance meanwhile, so the tick never writes back its
pre-turn copy. It clears what it owns before the turn (`wakeAt`, `waitingOn`, `limitedUntil`, the
operator-wake mark) and afterwards writes only status, `wakeAt`, fingerprint, failure counters and a
park onto the freshly read instance under the state lock. A `done` or tool-made park that landed
meanwhile wins; a wake that landed meanwhile (operator note, verdict) keeps its cleared fingerprint.
A failing turn counts like a planner failure (3 in a row park `failed`).

### Director files on disk

`GoalDirectorStore` (`apps/api/src/goals/goal-director.store.ts`) keeps the director's state
per instance in `<data>/goals/state/<goalId>/director/<instance>/`:

- `criteria.json`: criteria can be added, and their text edited until they pass. They are
  never removed. Only `recordVerdicts` writes `passes` and `evidence`.
- `ledger.md`: the director's plan, capped at 20k chars.
- `journal.jsonl`: append-only, trimmed to the last 2000 lines, and never wiped by a new
  cycle.
- `session.json`: the session id, the turn and stall counters, re-plans, model level and
  pending operator notes.

All writes are atomic and run under a path lock.

### Director tools (`zibby-run` MCP)

A director run (`goal-director`, launched by `AgentRunnerService.startDirector`) sees nine more
tools on the `zibby-run` MCP server next to `ask_operator` / `ask_advisor`: `goal_get`,
`catalog_list`, `criteria_define`, `ledger_write`, `journal_append`, `goal_act`, `get_run`,
`request_verification`, `finish_turn`. They are exposed ONLY when the run's
`X-Zibby-Run-Id` resolves in `GoalDirectorRunRegistry` and carries its valid `X-Zibby-Run-Sig`
(see `docs/api/runner.md`; in-memory, fail closed: no header, an unsigned or forged id, the
chat token, an unregistered or unregistered-since run, or a build without the goal engine
all see exactly the old tools). The handlers are `GoalDirectorToolsService`; each acts on the
one instance the registry names.

Guarantees, all enforced server-side:

- `goal_act` takes one `GoalAction`. `done`, `merge` and `propose` are refused (finish with
  `request_verification`; merging is the operator's). Everything else goes through
  `GoalEngineService.applyDirectorAction`, which builds the same `GoalActionContext` as a
  planner tick (facts, live budget, autonomy level at the instance's place) and runs the same
  `GoalActionExecutor`: expiry, ceiling, verbs, level, budget, idempotency, step and handler
  checks. A disabled or expired goal, or a held (Manual), parked, done or Autonomy-paused
  instance, refuses up front. The brief states the mandate's allowed verbs and its expiry. A missing `actionId` is
  generated (`dir-<turn>-<n>`); the action and its outcome are journaled.
- `criteria_define` adds criteria or rewords unpassed ones, never touches `passes`, never
  edits a passed one, caps at 50. `passes` is written only by the verifier.
- `request_verification` is non-blocking: it starts the verifier in the background (one per
  instance, no duplicates) and returns "verification started" at once. The verifier judges `judge`
  (and, for now, `command`) criteria from the ledger, the last 30 journal entries and the task
  facts; `operator` criteria are journaled as "needs the operator". When it finishes, the verdicts
  are in the criteria and journal and the instance is woken (`GoalEngineService.wakeDirector`) so
  the next turn sees them. Only when every criterion passes does
  `GoalEngineService.markDirectorDone` finish the instance (status, timeline, activity).
- `finish_turn` records `{ summary, progress, nextWakeAt?, question? }` as
  `session.pendingTurnResult` (wake at least 5 minutes ahead); the director service reads and
  clears it after the run.
- The PreToolUse hook does not classify `mcp__zibby-run__*` calls (builtin server), so these
  tools are not opaque `mcp.write` asks; their gates are the ones above.

## Steps on the roadmap

After every stored tick (and director turn or action), a project-bound instance's `steps` are
written to that project's roadmap (`GoalRoadmapMirrorService`, `goal-roadmap-mirror.ts`):

- One epic per goal and project, id `goal-<goalId>` (`done` once the instance is done), and one
  task per step, id `goal-<goalId>-<slug(stepId)>`. A `-<8 hex of sha1(stepId)>` suffix is added
  when the slug differs from the step id. All carry `goalId` and `source.kind: "manual"`.
- Status map: `pending`, `blocked` → `todo`; `running` → `running`; `done` → `done`; `failed` →
  `failed`; `skipped` → `archived` with resolution `wont-do`. The step's task is a run on the item.
- A step that left the plan is archived as `wont-do`, never deleted. A `done` one stays `done`,
  so a new cycle's plan does not rewrite finished work. An instance without `steps` (for example
  right after a cycle rollover) leaves the items alone.
- The `_` instance (a goal without a project) is not mirrored.
- `GoalInstance.steps` stays the engine's gating record. The items are a view: the roadmap gate
  never starts them (`docs/api/roadmap.md`, "Goal-owned items"), and a sync overwrites edits.
  A write failure is logged and never fails the tick.
