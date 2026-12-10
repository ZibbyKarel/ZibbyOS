# North Star gap analysis (2026-12-10)

Source of truth: `~/Documents/AI/Vault/projects/ZibbyOS/NORTH-STAR.md`. Where code and North
Star disagree, the code is fixed. Evidence comes from five read-only code sweeps at `fb6b54f3e`
plus the vault security audit `audits/security/run-1` (source review at `b907b7e80`, nothing
executed; no relevant runner/gate change since, so its leads still apply).

Status legend: DONE, PARTIAL, MISSING. `(unverified)` = based on grep only, not a full read.
Paths are relative to `apps/api/src/` unless they start with `libs/` or `apps/`.

## Chapter 14 — the road, in binding order

### Step 1 — fail-closed gate, prompt provenance, broker basics for git/gh

| Item                                                  | Status  | Evidence                                                                                                                                                                                                                                                                                                                                             | Gap                                                                                                                              |
| ----------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Gate evaluator defaults to ask                        | DONE    | `gates/gate-evaluator.service.ts` `matchOnce` ends in `ask:human`; strictest-wins; computed system rules cannot be edited or removed (`gate-rules/gate-rules.storage.service.ts`)                                                                                                                                                                      | —                                                                                                                                |
| Run hook fails closed                                 | PARTIAL | `runner/claude-approval-hook.mjs`: a Bash command whose first token is not literally `git`/`gh`/`glab` is not classified (`X=1 git push`, `/usr/bin/git push`, `env gh pr merge`, `bash -c`); classifier exceptions and unparseable events allow (audit lead 1)                                                                                         | Normalise argv0 and wrappers; exception → ask. "Every unknown Bash asks" would flood the inbox: ship as shadow log, operator decides |
| Decision file bound to the request                    | MISSING | hook reads `intent-decision.json` without a nonce; a stale or planted file approves the next action (audit lead 2)                                                                                                                                                                                                                                    | Delete before request + per-request nonce                                                                                        |
| Merge stays locked through `gh api`                   | PARTIAL | `libs/contracts/src/gates/system-rules.ts`: `gh api -X PUT …/pulls/N/merge` is an approvable API write, not `pr.merge` (audit lead 7)                                                                                                                                                                                                                  | Classify REST and GraphQL merges as `pr.merge`                                                                                   |
| Unreadable rule files fail closed                     | PARTIAL | `gate-rules.storage.service.ts` `readFile` returns `[]` on any error: the operator's own deny/ask rules vanish; department lookups swallow errors                                                                                                                                                                                                     | Absent file = no rules; unreadable/corrupt = ask                                                                                 |
| Only the operator key changes gate rules              | PARTIAL | autonomy raise/resume is token-gated (`autopilot/autopilot.controller.ts`); `gate-rules.controller.ts` create/update/delete are not                                                                                                                                                                                                                    | Operator token on any change that loosens                                                                                        |
| Budget fails closed                                   | PARTIAL | `budget/budget.service.ts` holds on unreadable ledger/limits; but `loops/loop-runner.service.ts:444` `.catch(() => ({ ok: true }))`, corrupt `budget.json` → no caps, project lookup failure drops project caps, thresholds writable without the operator token (audit lead 24)                                                                          | Close those four paths                                                                                                           |
| PAUSE is a broker-level kill switch                   | PARTIAL | `isPaused()` checked only in goals and chat gate; not in `workspace/workspace.service.ts` `openPr`, `tasks/task-output.service.ts`, channel `adapter.send`, limit-resume (audit lead 11) (call-site list unverified)                                                                                                                                    | One choke point for outward actions                                                                                              |
| One prompt composer, world text only in an envelope   | PARTIAL | `shared/text/untrusted-envelope.ts` `envelopeInbound` at ~8 call sites; ad-hoc `<untrusted-data>` with fixed delimiters in `goals/goal-planner`, `goal-verifier`, `goal-director-brief`; prose-only in six `inbox/inbox-*.service.ts`; raw in `roadmap/*-task-text.ts`                                                                                   | One composer; migrate call sites                                                                                                 |
| World text never drives routing                       | MISSING | `tasks/claude-cli-router.ts:256` puts raw task text into the router prompt (channel-sourced tasks included); triage `suggestedTaskText` becomes the run instruction outside the envelope (`channels/channel-triage-flow.service.ts:~490`, audit lead 4)                                                                                                | Fixed operator template as instruction, suggested text inside the envelope; channel-sourced tasks skip the model router          |
| Broker holds git/gh credentials                       | MISSING | `shared/agent-env.ts` passes the full env; agents run `git push`/`gh` themselves; central write paths exist (`projects/project-pr.service.ts`, `goals/goal-merge.service.ts`, `workspace.service.ts`, adapters) but share no check                                                                                                                      | Broker service over the central sites (pause + gate + receipt). Stripping agent credentials breaks inbox agents: flagged off     |
| Workflow PR output never pushes the default branch    | MISSING | `workspace/workspace.service.ts:452` pushes whatever branch the worktree is on (audit lead 13)                                                                                                                                                                                                                                                        | Refuse default/shared branch                                                                                                     |

### Step 2 — goal = mandate, one backbone, one decision inbox

| Item                                           | Status  | Evidence                                                                                                                                                                                                                        | Gap                                                                              |
| ---------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Goal carries outcome, ceiling, budget          | DONE    | `libs/contracts/src/goals/goal.schema.ts` (`ceiling` default `tier2`, `budget` per cycle, engine parks on budget)                                                                                                               | —                                                                                |
| Allowed verbs                                  | MISSING | closed global action set, filtered only by ceiling (`goals/goal-action-executor.ts:332`)                                                                                                                                         | Optional per-goal `verbs` that can only restrict                                 |
| Expiry                                         | MISSING | only `deadline`/cycle; a cadence goal never expires                                                                                                                                                                             | Optional `expiresAt`, enforced by the engine                                     |
| Trigger: event / signal / now                  | PARTIAL | cadence + deadline + manual wake; signals live in `automations/`                                                                                                                                                               | Parked: needs the automation merge                                               |
| Scope: branch, channels                        | PARTIAL | `GoalScopeSchema` none/projects/company/all                                                                                                                                                                                     | Parked with the mandate merge                                                    |
| Only the operator key creates or widens        | MISSING | `goals/goals.controller.ts` create/update have no token check; `/api/mandate` PUT needs only the instance token (audit lead 11)                                                                                                 | Token on create-enabled, enable and widening patches; narrowing/pausing open     |
| Mandate, automations, roadmap pickup merged    | MISSING | `/api/mandate` (per-channel booleans), automations, roadmap tick, loops are separate stores; `docs/plans/2026-12-09-consolidation-proposal.md` is design only                                                                    | Parked: operator-visible rework, needs a decision                                |
| One intent queue with origin/owner/tier/budget | MISSING | nine independent tickers; ~18 `createTask` callers; origin only implied                                                                                                                                                         | Minimum: stamp origin at `createTask`. Queue rewrite parked                      |
| One decision inbox                             | MISSING | approvals (~24 kinds), `proposals.json`, gaps, channel items; briefing `needsYou` is a read view                                                                                                                                | Minimum: one read-only decisions endpoint over the stores                        |
| Subsystem ownership on disk                    | MISSING | no `ownerSubsystem` in code; departments are the nearest concept                                                                                                                                                                | Parked: needs the subsystem-vs-department decision                               |
| Review comments return to the same task        | MISSING | `inbox/inbox-address-comments.service.ts` creates a new task per pass                                                                                                                                                           | Later                                                                            |
| One briefing                                   | PARTIAL | `briefing/briefing.service.ts`; second renderer `slack-digest`                                                                                                                                                                  | Later                                                                            |

### Step 3 — I1, Confluence KB, email + calendar in shadow

| Item                                   | Status  | Evidence                                                                                                                                                | Gap                                                              |
| -------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Watchlist → findings → briefing (I1)   | MISSING | nothing named watchlist/advisory/initiative; monitors cover CI and Sentry only                                                                          | Watchlist note, OSV reader, findings to vault, briefing section  |
| Curiosity budget + `initiative` capability | MISSING | ledger and daily USD caps exist per project (`budget/`); six capabilities in `libs/contracts/src/autopilot/autopilot.schema.ts`, none for initiative | Daily pool, fail closed; capability default `manual`             |
| Confluence as team KB                  | MISSING | registry supports filesystem/git KBs only (`memory/kb-registry.service.ts`)                                                                             | Parked: needs a live Atlassian credential                        |
| Email shadow mode                      | PARTIAL | IMAP ingest, notify-only, send is a locked `ask:human`; no draft-acceptance measurement                                                                 | Parked: live mailbox                                             |
| Calendar                               | PARTIAL | Google read-only adapter; no prep/notes/capacity guard                                                                                                  | Parked                                                           |
| DMs never reach wiki                   | MISSING | `memory/vault-ingest.service.ts` `isIngestSource` has no DM exclusion (unverified)                                                                      | Later                                                            |

### Step 4 — receipts with undo, then OS sandbox

| Item        | Status  | Evidence                                                                                             | Gap                                                              |
| ----------- | ------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Receipts    | MISSING | `activity/activity-log.service.ts` is an append-only jsonl with no hash, mandate, result or undo     | Hash-chained receipt log written by the broker, verify endpoint  |
| Undo        | MISSING | —                                                                                                    | Record the undo recipe; never auto-execute                       |
| OS sandbox  | MISSING | per-run temp cwd and a path allow-list in the hook only; agents run as the operator's OS user       | Parked: chapter 15 decision (scope, machine)                     |

### Step 5 — raising autonomy

Not started by design (I2-I4, more integrations, personal domain, machine control).

## Chapters 3-13, what is not already covered above

| Chapter                     | Status  | Note                                                                                                                                         |
| --------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 4 Directed / autonomous     | DONE    | explicit target overrides the classifier; heartbeat is `channels/channel-watcher.service.ts` + monitors + PR automation                      |
| 5 Delivery loop             | PARTIAL | bounded back-edge with `maxRetries` and parking in `libs/contracts/src/workflows/workflow.schema.ts`; plan → recipe promotion missing (unverified) |
| 6 Tiers and levels          | PARTIAL | levels per company/team/project exist; deploy and delete default to ask, not Never; operator key is a pasted string, not a passkey           |
| 6 Operator session vs remote | DONE   | `chat/chat.controller.ts` hardcodes `interactive`; everything else defaults to `remote`                                                      |
| 9 Memory                    | PARTIAL | raw/wiki, nightly ingest, monthly prune exist; no provenance field, no path grants                                                           |
| 10 Engagement isolation     | PARTIAL | project and domain walls in `memory/grounding.service.ts`; no company wall                                                                   |
| 11 Supply chain             | PARTIAL | external skills record sha, replaced without diff (audit lead 21); unpinned MCP (unverified)                                                 |
| 12 Usefulness metrics       | MISSING | raw signals only (`comms/reply-ledger.store.ts`)                                                                                             |

## Plan for this run

Order follows the North Star; nothing is re-ordered. Each slice only tightens or adds, and new
behaviour that could surprise the operator ships off or in shadow.

1. **L1a hook**: argv0/wrapper normalisation, exception → ask, decision nonce, merge via `gh api`,
   unknown-Bash shadow log.
2. **L1b fail-closed config and budget**: corrupt rules/budget files, loop runner catch, project
   lookup, default-branch push guard.
3. **L1c operator token on widening**: gate rules, goal create/widen, mandate raise, budget loosening.
4. **L1d provenance**: one prompt composer; triage instruction template; channel tasks skip the
   model router; migrate ad-hoc envelopes.
5. **L1e broker basics**: one outward-action service (pause, gate, receipt hook) over the central
   push / PR-open / send sites.
6. **L2**: goal `verbs` + `expiresAt` (restrict only), task origin stamp, read-only decisions endpoint.
7. **L4a receipts**: hash-chained log + verify, written by the broker (moved before L3 only if L3
   is blocked on credentials; otherwise after it).
8. **L3 I1**: watchlist note, OSV reader, findings, curiosity pool, `initiative` capability (`manual`).

Parked up front (reason): passkey operator key and OS sandbox (chapter 15, hardware and machine
decisions); Confluence, live email/calendar shadow (credentials cannot be entered); intent-queue
rewrite and the mandate/automation merge (operator-visible rework); stripping git/gh credentials
from agent runs (breaks inbox agents until the broker covers their verbs).
