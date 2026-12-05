# Durable background runs & automations — survive API restart

Date: 2026-12-05 · Status: approved by operator (same release as chat work sessions)
Companion to `2026-12-05-chat-work-sessions-design.md` (reuses its primitives).

## Intent

The operator wants everything they start in ZibbyOS — tasks/runs, workflows, automations,
goals — to keep going when the desktop app quits or the API restarts (herdr-like), not
only chat sessions. Released together with chat work sessions in one patch release.

## Current state (verified 2026-12-05)

- Runs (agent, skill, workflow stages, opencode) spawn in `runner/runner-core.ts`
  (`spawn(..., {detached:true, stdio:["ignore","pipe","pipe"]})` ~L507/605); stdout is
  piped to the API and tee'd to `<runId>.log`.
- Graceful shutdown (`AgentRunner`/`WorkflowRunner.onModuleDestroy` → `core.shutdown()`,
  runner-core ~L443-490) **SIGTERMs every running / awaiting-approval child** → the run
  dies on every desktop quit / ts-node-dev reload.
- Boot (`RunnerCore.init` ~L352-430): running + live pgid → `monitorPgid` reattach (no
  output — the pipe is gone); dead → `interrupted`. Mid-run approval park without spec →
  `interrupted`. `WorkflowRunner.reconstruct` (~L4537) turns a `running` aggregate with no
  surviving child into `failed`.
- Loops: `LoopRunner.reconstruct` parks running loops `awaiting-resume` (Law 3 boot gate)
  unless `goalAutoResume`.
- Automations (`automations/scheduler.service.ts`): minute tick matching cron; missed
  ticks skipped by design; boot `fires.reconcile()` closes running fires as
  `error: "interrupted (process restart)"`. Agent/workflow targets become tasks/runs;
  briefing / memory-distill etc. run in-process.
- Goals: data + periodic tick (`goal-engine.service.ts`); only in-memory `dirtyRefs` lost
  (latency only). Steps are tasks → covered by run durability.

## Goals

1. **Runs survive shutdown/restart.** Child stdout/stderr go to a per-run output file
   (not a pipe); the API tails it with `tailFile` (chat Task 2) and feeds the existing
   stream parser / log tee. Shutdown never signals running children (stops tailers
   only). Boot: live (tri-state `liveness`, chat Task 3 semantics — never treat a failed
   `ps` as death; pid fingerprint against reuse) → reattach, replay from the persisted
   offset, continue; dead → settle from the file (success if the stream has a successful
   `result`, else `interrupted`). Same for opencode runs.
2. **Workflows continue.** A workflow aggregate whose current stage child is alive after
   boot stays `running` and advances to the next phase when the stage settles (no
   `failed`). Sub-run waits re-sync as today.
3. **Mid-run approval waits survive.** The child blocked in the PreToolUse approval hook
   (`runner/claude-approval-hook.mjs`) and the opencode run gate plugin must tolerate the
   API being down: retry/poll with backoff until the API is back, never treat
   "API unreachable" as deny or allow. The run stays `awaiting-approval` across restart and
   the pending approval stays answerable.
4. **Automations.** (a) A fire interrupted by a restart is re-run once on boot (new fire,
   linked to the interrupted one, reason `rerun-after-restart`). (b) Missed schedule during
   downtime: on boot, for each enabled automation, if at least one cron match fell between
   the last scheduler heartbeat and now, fire **once** (the latest missed slot), reason
   `catch-up`. Requires a persisted scheduler heartbeat (`lastTickAt`).
5. **Goals:** no change needed beyond (1); verify a goal step task that was running
   resumes/settles via the run reattach.

## Non-goals

- Resuming a dead run automatically from its claude session (`--resume`) — dead stays
  `interrupted` with today's manual continue/rerun.
- Changing the Law 3 loop boot gate (`awaiting-resume`) — reattaching an already-running
  maker is not a new spawn and is allowed; re-dispatch stays gated.
- Remote chat turns (Slack/operator channel) stay on the bounded pipe path.

## Anti-goals

- A run killed or marked failed/interrupted because the API restarted while its process
  was alive.
- Duplicate side effects: a reattached run's events/outcome applied twice; an automation
  fired twice for the same slot (rerun + catch-up must dedupe per automation).
- A failed `ps` or reused pid causing a kill or a false settle.

## Constraints

Same repo conventions as the chat spec (contract-first, files are source of truth, scoped
tests). Reuse `tailFile`, the tri-state liveness and fingerprint helpers from
`apps/api/src/chat/chat-turn.store.ts` / `chat-turn-tail.ts` — move them to a shared
`apps/api/src/process/` module if the runner needs them (no duplication). Docs:
`docs/run-states.md` must be updated (it states runs do not survive restarts).

## Left to the builder

Output file naming/rotation vs the existing `<runId>.log`, offset persistence, where the
scheduler heartbeat lives, exact dedupe key for automation fires.
