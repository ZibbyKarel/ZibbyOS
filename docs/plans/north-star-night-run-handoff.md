# North Star night run — handoff (2026-12-10)

Plan and evidence: `docs/plans/north-star-gap-analysis.md`. All work is on `main`, local only
(nothing pushed, no release, no version bump).

## Before the run

The working tree was dirty at start. To keep `main` clean it was committed as found, unreviewed:

- `0409dc497` CLAUDE.md split per app + the run prompt.
- `fb6b54f3e` a project's Autopilot place carries its own team. **Operator: please review.** It
  widens where a team-level `auto` applies (project > team > company). Scoped tests pass
  (roadmap-tick, channel-triage-flow, goal-message, governance, NodeCascade).

## Layers

| Layer                                                | Status | Commit      | Verified by                                                                                                                       |
| ---------------------------------------------------- | ------ | ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| L1a run approval hook                                | done   | `9e0b049fc` | `vitest apps/api/src/runner --project api` (677), `libs/contracts/src/gates --project contracts` (11)                             |
| L1b fail-closed config, budget, push guard, pause    | done   | `93e15956a` | scoped vitest over autopilot, budget, gate-rules, gates, limits-resume, loops, workspace (347)                                    |
| L1c operator token on widening                       | done   | `79f03936d` | goal-widening unit + goals/gate-rules/mandate/budget/tasks e2e (82), web panels (47)                                              |
| L1d prompt provenance                                | done   | `3dea957a5` | scoped vitest over shared/text, channels, tasks, roadmap, inbox, workflows, goals planner/verifier/brief                          |
| L1e + L4a broker and receipts (core)                 | done   | `91d992063` | `vitest apps/api/src/broker --project api`                                                                                        |
| Broker wired into push, PR open, merge, send, review | done   | `611edf03c` | `vitest apps/api/src/{broker,workspace,projects,channels,goals,inbox,tasks,workflows} --project api` (2225), `tsc -p apps/api`    |
| L3 initiative engine I1                              | done   | `938da771b` | initiative, briefing, autopilot, memory + initiative/health e2e (427), contracts (98), web autopilot (79), i18n (6), `tsc` web    |
| Merge click needs the operator token                 | done   | `4932ebefa` | projects unit + `projects.e2e` (17), web inbox components                                                                         |
| L2 goal verbs + expiry                               | done   | `a7eaf462e` | `vitest apps/api/src/goals`, `goals.e2e` (17), contracts goals                                                                    |
| L2 every task carries its source                     | done   | `03834717c` | tasks, inbox, monitors, project-ci, project-health, roadmap, chat, automations, channels (2835 with goals/projects), `tasks.e2e`  |
| Mid-run gate e2e repaired                            | done   | `625559bc7` | `approvals.e2e` (8), `activity.e2e` (3), `briefing.e2e` (4)                                                                       |

What each layer changed, in one line:

- **L1a** `claude-approval-hook.mjs` classifies through wrappers (`X=1 git push`, `/usr/bin/git`,
  `env`, `sudo`, `timeout`, `bash -c '…'`, git global flags); a classifier exception asks, an
  unparseable event is denied; a decision is accepted only with the request's nonce; merges
  through `gh api` (REST and GraphQL) are `pr.merge`; unclassified Bash is logged to
  `unclassified-bash.ndjson` in the run's intent dir (no behaviour change).
- **L1b** an unreadable or corrupt `gate-rules.json` (one bad rule is enough) makes everything
  ask; department lookup errors ask; a corrupt `budget.json`, an unreadable project budget or a
  failed loop budget check hold; a corrupt `autopilot.json` boots paused; limit-resume stops
  while paused; one guard refuses to push `main`, `master`, the base or default branch or a
  detached HEAD.
- **L1c** operator token for: any gate-rule write; creating an enabled goal or widening one
  (`goalPatchWidens`); turning a mandate flag on; raising or removing a budget threshold;
  choosing a task's engine or model. Narrowing and pausing stay open.
- **L1d** one composer (`shared/text/compose-prompt.ts`); the triage summary rides as data, the
  instruction is a fixed template; classification, routing, loop-cue detection and task naming
  see the text with envelopes stripped; goal planner/verifier/director, roadmap (imported items),
  six inbox briefs and two workflow-runner prompts moved to envelopes.
- **Broker + receipts** `BrokerService.perform`: refuses while paused (ZIBBY actor), writes an
  intent receipt before acting (no receipt, no action) and a result receipt after;
  hash-chained `<data>/receipts/<YYYY-MM>.jsonl`; `GET /api/receipts`, `GET /api/receipts/verify`.
  See `docs/api/broker.md` for the wired verbs.
- **I1** capability `initiative` (default `manual` = off), watchlist note `wiki/meta/watchlist.md`
  (never created automatically), OSV reader, daily observation budget, findings in
  `raw/reports/finding-*.md`, briefing alerts, pending proposals in `needsYou`,
  `GET /api/initiative`. See `docs/api/initiative.md`.

- **L2** a goal may list allowed `verbs` (work kinds only; restrict-only) and an `expiresAt`;
  an expired goal starts nothing, parks its open instances once as `expired` and its merge grant
  and approved messages are refused. Adding a verb, clearing the list, or moving the expiry later
  needs the operator token. Tasks: six new server-stamped sources (`inbox`, `monitor`,
  `project-ci`, `project-health`, `roadmap`, `chat`); a task without a source is refused; over
  HTTP a client can claim only `operator` or `department`.
- **Merge click** `POST /api/projects/:id/prs/:number/merge` needs the operator token and is
  recorded as the operator's act, so it works while ZIBBY is paused.

## Still red or flaky, not caused by this run

- `apps/web/features/bridge/components/sheets/PrSheet.test.tsx`: 41/41 fail at `938da771b` too
  (its mock lacks `useInboxPrConversationQuery`). UI test, left alone.
- `tasks.e2e` "a failing run writes outcome error onto its task" is flaky (2 of 5 runs fail on
  the commit before the task-source change as well): the run summary races the log's last line.

## Found red at baseline, fixed

- `apps/api/test/approvals.e2e.test.ts` (8/8), `activity.e2e.test.ts` (1), `briefing.e2e.test.ts`
  (1) timed out on the pre-run commit `0885959cb` too (checked in a temporary worktree). Cause:
  the fake agent fixture never took the gate lock (`intent.lock`), so the core dropped its
  request as stale. The fixture now holds the lock like the real hook; one test still asserted
  that a paused run is interrupted by a restart, while the code and `docs/api/runner.md` say it
  survives, so the test now checks the documented behaviour. All three files pass (8, 3, 4).
- `inbox-review.gitlab.test.ts` expected wording that left the prompt in `9f81f3994`; fixed.

## Parked

| What | Why |
| ---- | --- |
| Operator key as passkey / Touch ID | Chapter 15: hardware and device decision. The token is still a pasted string. |
| OS sandbox for autonomous runs | Chapter 15: scope and machine. Without it the hook stays the primary defence for agent shells. |
| Stripping git/gh/glab credentials from agent runs | Inbox agents push and comment through their own shell; the broker must cover those verbs first. |
| Confluence KB, live email + calendar shadow | Needs credentials entered and a live account; not allowed in this run. |
| Intent queue, merge of mandate / automations / roadmap pickup into Goal | Operator-visible rework of nine tickers; needs a decision on `docs/plans/2026-12-09-consolidation-proposal.md`. |
| Subsystem ownership on disk | Needs the subsystem-versus-department decision. |
| Unknown Bash asks by default | Would flood the inbox; the shadow log gives the data to decide. |
| Broker for CI re-run, server-side update-branch / GitLab rebase, follow-up issue creation | Outside the verbs wired in this run. |
| Review comments return to the same task; plan → recipe promotion; usefulness metrics; DM exclusion in ingest; company wall in grounding | Step 5 or later; not started. |

## Open decisions for the operator

1. **`fb6b54f3e`** (pre-existing change, committed unreviewed): keep or revert.
2. **Stale limits snapshot.** The global budget ceiling is skipped while the limits snapshot is
   stale (normal overnight when Claude Code is idle). Holding would stall background runs.
   Chapter 11 says "cannot be computed, do not spend".
3. **Roadmap routing.** Imported tracker text still reaches the classifier through
   `buildRoadmapRoutingText` (`roadmap-gate.service.ts`). Cutting it leaves imported items to
   route on a placeholder.
4. **Unknown Bash.** After a week, read `unclassified-bash.ndjson` and decide whether unknown
   commands should ask.
5. **Token strictness.** Any change of a goal's cadence, deadline, planner model or the budget
   warning thresholds needs the token (stricter than "widening"). Relax in `goal-widening.ts` /
   `budget.controller.ts` if it gets in the way.
6. **Initiative.** To turn I1 on: mode `semi` or higher and `initiative: semi` on any cell
   (operator token), then create `wiki/meta/watchlist.md` from the example in
   `docs/api/initiative.md`. It sends dependency names and versions of registered projects to
   `api.osv.dev` (private scoped names included); the first run reports every existing
   vulnerability as new. Decide the daily budget (chapter 15).
7. **Receipt anchor.** The chain detects a rewrite only against a copy of the latest hash kept
   elsewhere. Decide where (vault, remote).
8. **Expired goals.** The executor checks expiry at the tick's start, so a plan already running
   across `expiresAt` can still act until it ends. An approved `propose` whose follow-up verb
   is not in `verbs` is refused after the approval.
9. **Upgrade effects.** Old server-made tasks stay stored as `operator`; a client posting
   `source: automation|channel|goal` now gets a 400. An invalid rule in `gate-rules.json` now makes everything ask; an
   unknown key in `autopilot.json` boots paused. The live files were read through the new code
   and are fine.

## First thing in the morning

1. `git log --oneline 0885959cb..HEAD` and read this file.
2. Start the app, paste the operator token in Settings → General if it is not there (without
   it goals cannot be enabled or widened, gate rules and the mandate cannot be changed).
3. `curl -s localhost:3333/api/receipts/verify` after the first PR ZIBBY opens: `ok: true`.
4. Decide items 1, 2 and 6 above.
