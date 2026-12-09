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
