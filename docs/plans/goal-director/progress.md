# Goal Director — progress log

Each session: read `design.md`, `features.json`, this file and `git log --oneline -15`
first. Do one slice, verify it (scoped tests + prettier + eslint on changed files),
flip `passes` in features.json ONLY for features you verified, append a dated entry here,
commit. Never delete or rewrite feature entries.


## 2026-12-09 — F1 contracts
- Added `libs/contracts/src/goals/goal-director.schema.ts`: GoalEngineSchema, GoalDirectorConfigSchema,
  GoalCriterionSchema (+GoalCriterionVerifySchema), GoalJournalEntrySchema (+GoalJournalKindSchema),
  GoalDirectorSessionSchema, GoalDirectorModelLevelSchema (int 0..2: 0 default, 1 opus, 2 opus+max effort),
  GoalDirectorViewSchema, GoalDirectorNoteInputSchema; caps GOAL_LEDGER_MAX_CHARS 20000,
  GOAL_JOURNAL_VIEW_MAX 100, GOAL_CRITERIA_MAX 50, GOAL_DIRECTOR_NOTE_MAX_CHARS 4000. Exported from index.ts.
- goal.schema.ts GoalInputObject: optional engine, director, plannerModel (AgentModelSchema = ModelTierSchema:
  haiku|sonnet|opus|fable), plannerEffort (AgentThinkingSchema: high|medium|low). Patch/create derive from it; OK.
- goals.contract.ts: getGoalDirector (GET) and addGoalDirectorNote (POST; body is loose passthrough so the handler
  parses GoalDirectorNoteInputSchema and answers 422, like merge-grant). Controller has async 404 "not implemented" stubs (F12 replaces).
- Tests added to goals.contract.test.ts (31 pass). tsc green for contracts, api, web. docs-sync clean; docs/api/goals.md has a short Director (contract) section.
- Note: 2 pre-existing failures in apps/api goal-engine.service.test.ts (pr-action tests) fail without my changes too.

## 2026-12-09 — F2-F6 phase 0 (planner improvements)
- F2: `AgentRunnerService.startSynthetic(agent, prompt, project, title, matchedTerms?, opts?: {model?, thinking?})`
  launches a shallow COPY of the agent (READ_ONLY_AGENTS is identity-keyed, the copy is what gets marked); model/thinking
  flow via agent.model/thinking into ClaudeRunOptions (`--model`/`--effort`; opencode via tier + effort variant).
  Planner passes `goal.plannerModel ?? "opus"`, `goal.plannerEffort ?? "high"`.
- F3: `goal-catalog.service.ts`: `GoalCatalogService.list(): {agents, workflows, skills, loops}` of `{id,name,description}`
  (provided/exported by GoalEngineModule, imports LoopsModule+SkillsModule); `buildGoalCatalogSection(catalog, max=80)`
  (lines <=160 chars). Planner prompt has `<untrusted-data name="catalog">`; `targetId` must be an agent/workflow id from it.
- F4: facts caps summary 2000 / error 800; done/failed task facts carry `runId` (task store has no output path).
- F5: `goal-verifier.service.ts`: `GOAL_VERIFIER_AGENT`, `GoalVerifierService.verify({goal, instanceKey, project,
  criteria:[{id,text}], evidence, model?, effort?, signal?, recordRun?}) -> [{id,passes,evidence}]` (throws on run failure/limit),
  `parseVerdicts`, `buildGoalVerifyPrompt` exported. Shared poll helper `goal-synthetic-run.ts` (`waitForRun`, `stopRun`).
  Engine `verifyDone` (optional last ctor arg): planner `done` + predicate -> verify; fail => report "Ověření selhalo: ..." and not done.
- F6: goal tasks are NOT immediate (only automation; task-scheduler.service.ts) — prompt was already truthful; fixed docs/api/goals.md
  and the task.schema.ts comment. design.md claim "run immediate" was wrong.
- Pre-existing 2 pr-action test failures: root cause contract drift — `wantsAddressing` now uses `awaitingThreads`, tests set
  only `unresolvedThreads`. Fixed tests (set awaitingThreads).
- Typecheck: `pnpm exec tsc -p apps/api/tsconfig.json --noEmit` green.

## 2026-12-09 — F7 director store (orchestrator commit)

`GoalDirectorStore` in `apps/api/src/goals/goal-director.store.ts` (+10 tests). Constructor
`@Inject(GOALS_DIR)`; NOT yet registered in a module (F8/F9 must add it to the providers and
exports of `GoalEngineModule`). API: readCriteria / defineCriteria (throws `GoalCriteriaError`
reason cap|passed-immutable) / recordVerdicts / readLedger / writeLedger / appendJournal /
readJournal (newest-first) / readSession / updateSession / view / removeGoal. No change
emitter. Goal deletion must call `removeGoal` explicitly.

## 2026-12-09 — F8 director tools on zibby-run MCP

Built: `GoalDirectorRunRegistry` (`goals/goal-director-run.registry.ts`), `GoalDirectorToolsService`
(`goals/goal-director-tools.service.ts`, tools goal_get / catalog_list / criteria_define / ledger_write /
journal_append / goal_act / get_run / request_verification / finish_turn), port + DI token
`GOAL_DIRECTOR_TOOLS` (`runner/run-mcp-director.port.ts`, re-exported from the controller), tools registered in
`RunMcpController.buildServer` only when `resolve(runId)` hits the registry (ModuleRef, lazy). Engine entry points on
`GoalEngineService`: `directorState`, `applyDirectorAction(goalId, key, action) -> {applied,text}` (same ctx +
executor + `apply` as a tick; refuses held/parked/done/paused up front), `markDirectorDone`, `recordDirectorRun`.
`AgentRunnerService.startDirector` + `GOAL_DIRECTOR_AGENT` (`agents/goal-director.agent.ts`). Contracts:
`GoalDirectorSession.pendingTurnResult?: {turn, summary, progress, nextWakeAt?, question?, at}` (written by
`finish_turn`, F9 reads and clears). `GoalsModule` now exports `GOALS_DIR`; `GoalEngineModule` provides/exports
`GoalDirectorStore`, the registry and the tools service. Hook: `zibby-run` is in `BUILTIN_MCP_SERVERS`, so
`mcp__zibby-run__*` is NOT classified (no mcp.write ask) — no hook change needed.

### F9 launch notes (GoalDirectorService)

How a run gets the MCP: every non-readOnly agent run mounts all enabled registry MCP servers (`zibby-run` is seeded
enabled, not grantOnly) with `--allowedTools mcp__zibby-run__*`; `X-Zibby-Run-Id` is `${agentId}_${startedMs}`
(= `goal-director_<ms>`, the pid is unknown at spawn), the core record id is `goal-director_<ms>_<pid>`
(`AgentRun.runId`). The KbMcpAuthGuard "run" token is added by the runner automatically.

Recipe:
1. Turn start: `session = store.readSession`; bump `turn` (and `turnsThisCycle`) BEFORE launching; clear
   `pendingTurnResult`. Build the wake brief (prompt).
2. `const run = await agentRunner.startDirector(brief, project, "Goal <name> — turn N", { model, thinking,
   resumeSessionId: session.sessionId, onRunId: (id) => registry.register(id, {goalId, instanceKey, project, turn,
   startedAt}) })`. `model = goal.director?.model ?? "opus"` (modelLevel 0..2: escalate here), `thinking =
   goal.director?.effort ?? "high"` (level 2 = "max"/highest). `onRunId` fires before spawn so no tool call can race
   the registration. Throws if the project has no local clone (`ProjectLocalUnresolvedError`; fall back to
   project "" as the verifier does) or claude is unavailable. Unregister in `finally` (also if startDirector throws:
   the id was already registered).
3. Count it: `await ctx.recordTask(run.runId)` (budget) — or engine `recordDirectorRun`.
4. Wait: `waitForRun(runner, run.runId, signal)` (`goal-synthetic-run.ts`; stops gated/limit-paused runs) under a
   turn timeout; stop with `stopRun`. Note: unlike the planner the run may hit `awaiting-approval` (the hook gates
   floor actions: delete, deploy, ...). `waitForRun` stops it — decide whether F9 wants that or to treat the turn
   as `waiting-operator` instead.
5. After: `const done = runner.get(run.runId)` -> `done.sessionId` (captured from the first `system/init` line;
   claude engine only — absent on opencode, then the next turn starts fresh), `done.status`, `done.costUsd`
   (`BudgetLedgerStore.recordCost` as the verifier does). `store.updateSession(...)`: save `sessionId`, then read
   `session.pendingTurnResult` (only trust it when `.turn === turn`; absent = no-progress turn) and clear it.
6. `rerun()` of a director run works (`syntheticAgent`) but loses model/effort overrides; do not use it for turns.

Facts for F9/F10:
- The tools mutate instance state (`applyDirectorAction`, `markDirectorDone`) while the tick is still awaiting the
  run. `GoalEngineService.apply` overwrites `s.instances[key]` with the tick's working copy (merging only
  taskIds/appliedActionIds), so the tick's final apply MUST re-read the fresh instance and only set what the
  director service owns (status waiting/acting/planning, wakeAt from `nextWakeAt`, fingerprint); do not copy the
  pre-turn `before` over it. A `done`/`parked` instance set meanwhile must win (apply already drops a park).
- `--agents` catalog: `buildCommand` passes no `delegates`, so a library > 16 agents folds to the core set
  (`CORE_DELEGATE_IDS`). To pass the goal's relevant agents, extend `ClaudeRunOptions.delegates` plumbing via
  `launch`/`buildCommand` (not done here).
- Session tools: the session allow-list is the union of the director's tools and every catalog agent's tools, and
  `--allowedTools` is a permission list, not a filter, so the director process can physically call Write/Bash
  (gated only by the PreToolUse hook floor). The prompt tells it not to; if that is not enough, add a
  `--disallowedTools` option for non-readOnly runs.
- `request_verification` blocks the MCP call for the verifier run (timeout 8 min, then "could not run (pending)").
- `operator` criteria are only journaled (`escalate`); nothing lets the operator mark them passed yet (UI/route is
  F12+; until then an all-judge criteria set is the only way to `done`).
- `journal_append` / `finish_turn` use the registry's `turn` (so register the turn number F9 just bumped).

Tests: registry (4), tools service (19), controller exposure (3), engine director entry points (5),
`startDirector` + director intent evaluation (2), session schema. Scoped suites and `tsc -p apps/api` green.

## 2026-12-09 — F9-F12 director service, engine dispatch, routes

- F9: `GoalDirectorService.runTurn` (`goals/goal-director.service.ts`), pure `buildDirectorBrief` (`goal-director-brief.ts`),
  port + token `GOAL_DIRECTOR` (`goal-director.port.ts`; the engine depends on the port, so no DI cycle with the tools service).
  Model by `session.modelLevel` (0 = goal config, default opus/high; 1/2 = opus/high: `AgentThinkingSchema` tops out at `high`),
  fresh session on forced re-plan or `turn % 20 === 0`, 30 min turn timeout, cost line `goal-director`.
  RISK FIX: `ClaudeRunOptions.disallowedTools` (`--disallowedTools`), set by `AgentRunnerService` for the director
  (`GOAL_DIRECTOR_DISALLOWED_TOOLS`: Write Edit MultiEdit NotebookEdit Bash). RISK FIX: `request_verification` is async
  (background, one per instance, `whenVerificationIdle` for tests); on completion `GoalEngineService.wakeDirector` clears the fingerprint.
- F10: stall/replan/escalate/park/turn-cap in `settle` (one session update). Added `session.replanPending` (contract, optional).
  Park resets `replans`/`stall`/(budget: `turnsThisCycle`) so an operator resume gets a fresh allowance. New cycle ->
  `resetCycle` (engine calls it when `bookkeep` changed the cycle index). Not done: criteria `passes` are not reset on a
  new cadence cycle.
- F11: `tickInstance` dispatches to `directorTurn` after the gates. RISK FIX: the tick never writes back its pre-turn copy;
  it clears wakeAt/waitingOn/limitedUntil/operatorWake before the turn and writes status/wakeAt/fingerprint/planFailures/park
  onto the fresh instance under the lock (done/park made meanwhile wins; a mid-turn wake keeps the cleared fingerprint).
  Tests in `goal-engine.director.test.ts`. `GoalDirectorStore` moved to `GoalsModule` (controller needs it; engine module imports it).
- F12: controller handlers; `GoalStateStore.wakeInstance`. e2e in `apps/api/test/goals.e2e.test.ts`.
- For F13 (web): GET view shape = `GoalDirectorView` (journal newest first, max 100); POST notes body `{text}` -> 202 `{ok:true}`;
  session fields incl. `replanPending`, `pendingOperatorNotes`; parked director instances show `parkedReason` needs-operator/budget with
  the question in `instance.summary`. Operator criteria still cannot be passed from the UI (no route).

## 2026-12-09 — F13 web + operator verdict route + cadence reset

- Backend gaps closed: `POST .../director/criteria/:criterionId/verdict` (`setGoalCriterionVerdict`, body `{passes, evidence?}`;
  422 for non-operator criteria; journals "operator: ..."; all passed -> `markDirectorDone`, else wake). The controller lives in
  `GoalsModule` (upstream of the engine), so it reaches the engine through a lazy `ModuleRef` lookup of the new
  `GOAL_DIRECTOR_ENGINE` port (`useExisting: GoalEngineService`), like `RunMcpController` does for the director tools.
  Cadence: `GoalDirectorService.resetCycle` now also calls `GoalDirectorStore.resetVerdicts` (criteria back to unmet, text/verify kept)
  and journals "Nový cyklus: kritéria resetována". Tests: store, service, e2e.
- Web: `useGoalDirectorQuery`, `useAddGoalDirectorNoteMutation`, `useSetGoalCriterionVerdictMutation` (under the `["goals"]` prefix,
  so the goals SSE invalidation covers them); goal form engine/model/effort (+ planner model); `GoalDirectorPanel` per instance on the
  detail page; "Engine" row in the settings card. No new DS primitives: the journal is a Stack of rows (DS `List` is a nav list).
  No engine badge on GoalCard/GoalHero (the settings row carries it). Limits: a blank planner model cannot clear a stored one
  (`plannerModel` is not a clearable field).

## 2026-12-09 — F14 + F15 (orchestrator)

- F14: `docs/api/goals.md` has one coherent `## Director` section (routes, turn lifecycle,
  stall/escalation/park, engine write-back, files on disk, MCP tools) plus the Web section.
  `docs/api/agents-runs.md` and `docs/api/runner.md` are updated. docs-sync is clean.
- F15: `pnpm check:types` passes. eslint is clean on goals/agents/runner/web goals/contracts
  goals. CI on PR #79 at c046c8e: typecheck, lint, build, cycles and self-knowledge are green.
  `test` has 61 failures, all of them also failing on `main` (b809398), and the 2 goal-engine
  pr-action tests that fail on main are fixed here. Locally the full suite shows extra
  failures because the container runs as root (uid 0); read-only-file and fake-CLI e2e tests
  depend on that. They pass in CI.
- Fix in 42c2f64: the director instructions allowed delegating *implementation* to `Agent`
  sub-agents, which would bypass `goal_act`. Sub-agents are now research and analysis only,
  and the session-wide `--disallowedTools` is the hard backstop.

### Known gaps / next steps

1. The effort schema tops out at `high`, so escalation level 2 is the same as level 1. Add
   `max` to `AgentThinkingSchema` if the CLI supports it.
2. The `--agents` catalog folds to the core set past 16 agents (`delegates` is not plumbed).
3. No end-to-end run with a real model yet. First real test: a research goal ("compare X/Y,
   write a vault note") with engine director and autonomy `semi`, then a small code goal.
4. Eval set of ~20 goals (strategy doc ch. 2.4, phase 3).
5. `plannerModel` cannot be cleared from the form (field is not nullable).
6. Phase 4: sub-goals, composing artifacts across goals.
