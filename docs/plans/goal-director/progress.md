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
