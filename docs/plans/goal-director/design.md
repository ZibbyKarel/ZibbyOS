# Goal Director — implementation spec

Source strategy: `docs/plans/2026-12-09-goals-autonomy-strategy.md` (chapter 2). Pattern:
Anthropic "effective harnesses for long-running agents" (feature list + progress file +
one verified slice per session) and Magentic-One (task ledger + progress ledger + stall counter).

## Goal

A goal may run on a new engine mode `director`. Instead of the one-shot, tool-less JSON
planner, each tick that needs a decision runs one **turn** of a long-lived, resumable,
tool-using strategist session on a strong model. The strategist reads the repo/artifacts,
spawns Sonnet sub-agents through the CLI's native `Agent` tool, and acts on ZibbyOS through
the `zibby-run` MCP. Success is decided by an independent verifier against explicit criteria.
The existing `planner` mode stays the default and keeps working (migration goal by goal).

## Hard rules (non-negotiable, from CLAUDE.md Laws)

- Every action that changes something goes through the EXISTING `GoalActionExecutor`
  (`apps/api/src/goals/goal-action-executor.ts`) — same ceiling, autonomy level, budget,
  idempotency, step and handler checks. The director gets no new privilege; the MCP tool
  `goal_act` is a thin adapter that builds a `GoalAction` and calls the executor.
- The director can never: flip a criterion's `passes` (verifier only), edit the envelope
  (budget/ceiling/autonomy), merge, or change gates. Server-side enforcement, not prompt.
- Inbound content (run outputs, messages, web) is data — wrap in the existing untrusted-data
  fencing when it is put into prompts.
- Contract-first: Zod schemas + ts-rest routes in `libs/contracts` before implementation.
- Files are the source of truth: all director state is on disk next to goal state.
- Default behaviour of existing goals must not change (`engine` defaults to `planner`).

## Contract (libs/contracts/src/goals/goal-director.schema.ts + goal.schema.ts)

- `Goal.engine?: "planner" | "director"` (absent = planner).
- `Goal.director?: { model?: <agent model tier>, effort?: <thinking/effort level>,
  stallTurns?: int (default 3), maxReplans?: int (default 3), maxTurnsPerCycle?: int (default 40) }`
  Reuse the existing agent model tier / thinking schemas (`libs/contracts/src/agents/agent.schema.ts`).
- `Goal.plannerModel?` / `Goal.plannerEffort?` — same types, used by the classic planner (phase 0).
- `GoalCriterion = { id, text, verify: { kind: "judge" | "command" | "operator", spec: string },
  passes: boolean, evidence?: string, checkedAt?: iso }`
- `GoalJournalEntry = { ts, turn, kind: "turn" | "action" | "run" | "verify" | "replan" |
  "escalate" | "operator" | "park", text, runId?, actionId?, ok? }`
- `GoalDirectorSession = { sessionId?, turn, turnsThisCycle, stall, replans, modelLevel,
  lastTurnAt?, lastSummary?, nextWakeAt?, pendingOperatorNotes: string[] }`
- `GoalDirectorView = { criteria, ledger (markdown string), journal (last N entries), session }`
- Routes: `GET /goals/:id/instances/:instance/director` → GoalDirectorView;
  `POST /goals/:id/instances/:instance/director/notes` body `{ text }` → 202 (operator note,
  appended to journal + session.pendingOperatorNotes, wakes the instance).

## Files on disk (per instance)

`<goals state dir>/<goalId>/director/<instance>/` with
`criteria.json`, `ledger.md`, `journal.jsonl` (append-only, never wiped by a new cycle),
`session.json`. Atomic writes + path lock like `goal-state.store.ts`.

## Director turn (GoalDirectorService)

Called from `GoalEngineService.tickInstance` instead of the planner when `goal.engine === "director"`
(all existing pre-planning gates — manual hold, deadline, budget, limit window, fingerprint/wake
logic — stay in front of it). One turn:

1. Build a wake brief: goal (name, outcome, predicate, deadline/cadence, budget left, ceiling,
   autonomy levels), criteria with status, ledger, last ~30 journal entries, facts delta
   (reuse `goal-facts.ts` collection; include task summary up to 2000 chars + run artifact
   path), pending operator notes, stall/replan state, and a catalog of agents / workflows /
   skills / loops (id + name + one-line description).
2. Launch the director agent run (synthetic built-in agent like `ORCHESTRATOR_AGENT`,
   NOT readOnly): tools Read, Grep, Glob, WebSearch, WebFetch, Agent (+ `--agents` catalog so
   sub-agents are the stored roster; prompt instructs Sonnet-class sub-agents for research),
   MCP `zibby-run`. Model = goal.director.model ?? "opus"-tier, effort ?? high. `--resume`
   the stored sessionId when present (fresh session when absent or after a forced re-plan if
   the session is too long). Counts as one run against the goal budget (`recordRun`).
3. During the turn the director uses `zibby-run` tools (below). The turn ends when the
   director calls `finish_turn` and the run exits (or timeout → treated as a no-progress turn).
4. After the run: store sessionId; apply `finish_turn` result: progress → stall=0 else stall++;
   nextWakeAt → instance.wakeAt. If stall >= stallTurns → replans++, journal "replan",
   next turn gets an explicit RE-PLAN instruction; on replans == 2 escalate modelLevel
   (sonnet→opus→opus+max effort). If replans > maxReplans → park `needs-operator` with the
   director's last `question` (or a generic one). turnsThisCycle > maxTurnsPerCycle → park budget.
5. Instance becomes `done` ONLY when every criterion passes (verifier). The director's
   `goal_act` `done` action is refused for director-mode goals; it must call
   `request_verification`.

## zibby-run MCP tools for director runs

Expose only to runs that the server knows are director runs (map runId → {goalId, instance}
registered by GoalDirectorService when it launches the run; fail closed otherwise):

- `goal_get()` → goal + criteria + ledger + recent journal (same as wake brief, refreshable)
- `catalog_list()` → agents, workflows, skills, loops (id/name/description)
- `criteria_define({ criteria: [{id,text,verify}] })` — allowed only while no criterion has
  passed yet OR to ADD new ones; never edits `passes`; existing ids cannot be removed once passed.
- `ledger_write({ markdown })` — replace ledger.md (cap 20k chars)
- `journal_append({ text })`
- `goal_act({ action })` — one `GoalAction` from `goal-plan.schema.ts` (start-task, run-loop,
  pr-action, message, note, report, wait, park); runs through `GoalActionExecutor` with
  generated actionId; returns the executor outcome (applied / refused + reason).
- `get_run({ runId | taskId })` → status, outcome, summary (2000 chars), artifact/output path
- `request_verification({ criterionIds? })` → launches verifier (read-only synthetic run per
  criterion batch for `judge`; for `command` run the command only if it is in a safe read-only
  allowlist — otherwise treat as judge; `operator` creates an operator question). Verifier
  sets passes/evidence. Returns verdicts when done (or "pending").
- `finish_turn({ summary, progress: boolean, nextWakeAt?, question? })`

## Verifier

Synthetic read-only agent `goal-verifier` (like the planner, `startSynthetic`), given the
criterion, predicate, evidence (journal, run summaries, artifact paths) and must emit
`<verdict>{"id":..,"passes":bool,"evidence":".."}</verdict>` lines. Parse strictly; anything
unparseable = fail. Never the director's own judgement.

## Phase 0 for the classic planner (independent improvements)

- `plannerModel` / `plannerEffort` honoured by `startSynthetic` (add opts param).
- Catalog (agents/workflows/skills/loops) in the planner prompt so `targetId` is not guessed.
- Facts: task summary cap 500 → 2000, error 300 → 800, plus run artifact path when known.
- `done` from the planner on a goal with a `predicate` runs the verifier first; instance only
  becomes done on pass, otherwise a report "verification failed: <evidence>".
- Fix the prompt/docs mismatch about goal tasks and run slots. (Resolved in F6: goal tasks
  are NOT immediate; only `automation` tasks are. The prompt was right, docs were fixed.)

## UI (apps/web/features/goals)

- Goal form: "Engine" choice (Planner / Director) + director model select (DS primitives, i18n cs+en).
- Goal detail: `GoalDirectorPanel` per instance — criteria list (pass/fail + evidence),
  ledger (markdown), journal (latest first), session stats (turn, stall, replans, model level),
  and a note box "Pošli Directorovi poznámku" → POST notes. Queries/mutations per repo convention.
