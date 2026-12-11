# North Star night run — handoff (2026-12-10)

Plan and evidence: `docs/plans/north-star-gap-analysis.md`. All work is on `main`. The North Star run itself
ended local only; the audits that followed (second half of this file) end with a minor release, which
pushes `main`.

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

---

# Audits (same night, after the North Star run)

The operator asked for the findings of the security audit and the design audit in the mozek
(`projects/ZibbyOS/audits/`) to be worked in, then a minor release.

## Security audit `audits/security/run-1` (27 leads, none had been executed)

Each lead got a failing test at HEAD first; all reproduced except the three desktop leads, which
were fixed from the code reading and are **unsmoked**.

| Lead | Status | Commit |
| ---- | ------ | ------ |
| 1, 2, 7 run hook | fixed in the North Star run | `9e0b049fc` |
| 4 triage text as instruction | fixed in the North Star run | `3dea957a5` |
| 11 pause ignored by channels | reply `611edf03c`, dispatch `8b9e0186b` | |
| 13 push of any branch | fixed in the North Star run | `93e15956a` |
| 23, 24 engine / budget without the operator token | fixed in the North Star run | `79f03936d` |
| 8, 9 secrets and chat bearers readable by runs | hook denies the secret dirs (text matching: a ceiling until the OS sandbox) | `8b9e0186b` |
| 10 persona via chat | denied in the self-API | `8b9e0186b` |
| 12 auto-reply on a sender-picked project | parks for approval | `8b9e0186b` |
| 16 attachments inline | `CSP: sandbox`, `nosniff`, only png/jpeg/gif/webp inline | `8b9e0186b` |
| 18 open-folder launches `.app` | refused | `8b9e0186b` |
| 25 secret files world-readable | 0600 files, 0700 dirs | `8b9e0186b` |
| 27 KB bearer tracked in git | untracked and ignored (still in history; it matches no live token) | `cf29ee94b` |
| 5 raw HTML in Markdown | `escapeHtml` defaults to true | `569e1ffe9` |
| 6 cookie write from a foreign origin | Origin check on cookie-authenticated writes, form parser removed | `a4d18eabc` |
| 14 chat MCP bearer not bound | per-turn token bound to the conversation | `a4d18eabc` |
| 15 run identity from a header | run id signed with a server-only key | `a4d18eabc` |
| 20 plugin hooks / MCP servers | such plugins are dropped from runs | `a4d18eabc` |
| 21 silent skill replacement | weekly sync only records "update available" | `a4d18eabc` |
| 17 desktop token cookie | header for the exact API origin (unsmoked) | `9362f2ac3` |
| 19 Finder alias files | refused (unsmoked) | `9362f2ac3` |
| 26 updater signer check | refuses an unreadable or ad-hoc signer (unsmoked) | `9362f2ac3` |
| 3 operator token readable by agents | **parked**: needs the OS sandbox or a separate OS user | |
| 22 release workflow signing key | **parked**: GitHub environment / repo settings, operator's to change | |

Hardening notes done: API binds `127.0.0.1` + `::1` (`ZIBBY_API_HOST` overrides), `/docs` needs
the instance token, `@playwright/mcp` pinned, attachment set ids `.`/`..` refused. Not done: CSP
for the web app, tokens in `localStorage`, Chrome debugging port, GitHub Actions pinned by SHA.

What changes for the operator:

- Accounts without routing rules no longer auto-reply (the reply parks). Add a routing rule.
- Raw HTML in chat and vault notes shows as text (`details`, `kbd`, `br`).
- Non-image attachments download instead of opening.
- A direct `http://100.x` remote stops working; use `tailscale serve` (already the documented way).
- The weekly external-skills job no longer installs updates; sync a skill by hand.
- Runs started before the upgrade lose their KB / director tools until they end.

## Design audit `audits/design-audit-2026-12-10.md`

Source of the target look: the shared design artifact (read by the orchestrator only; condensed into specs
for the implementing agents). Presentational work only. Nothing was checked in a browser: every pass was
verified with `tsc` (DS + web) and the scoped vitest projects, where the only reds are the ones that were red
before (`PrSheet.test.tsx`, DS `density` / `darkTheme`). **Look at the screens before trusting them.**

| Commit | What |
| --- | --- |
| `413c70081` | DS part 1: retired `NeedsYouCard`, `ActivityDock`, `Rail`, `MergeQueueCard`, `EntityFormModal`, `PinnedRail`, `TasksDockPanel` and the unused `features/release`; `Tag` is neutral by default (`tone/size/mono/icon`, no `solid`/`uppercase`/`accent`); sentence-case captions |
| `db2d1369e` | DS part 2: `Card` without edge/corners/glow, `Panel` without tone, `Alert` is the one state banner (info is sky now, restyles every Alert), neutral `AgentBadge` / `Monogram` / `PortraitCard`, `MetricStrip` is the one metric row; `KpiTile`, `KpiStrip`, `StatCells`, `LivingGlow` deleted |
| `b72eb11ff` | Inbox: overview panels, PR list rows with CI glyph and the amber "waiting for you" pill, PR detail header + reviewers + conversation, issue detail; on a phone the PR list and detail are two screens |
| `b69336b7e` | Run detail / output / task pages, live log (now newest first), incoming messages with a read-only detail sheet, PR table |
| `3d7d05665` | Budgets / spend / patterns, department detail and new-department dialog without colour, marketplace plugins as one table |

### Behaviour-adjacent changes worth a look

- Approval banner on the run page: **Reject is a ghost button** now (hold-to-approve is the single primary).
  The reject confirm dialog is unchanged.
- Budgets page: bars turn **amber at 85 %** (the Bridge's `HOT_PCT`) and never rose; before, the page went amber
  at 60 % and rose at 85 %. Display only, no limit changed. The 80 vs 85 question stays open.
- Budgets rollup: an uncapped project no longer pushes the summed ratio towards "exhausted" (display bug,
  covered by a test).
- Incoming-message detail sheet shows the full sanitized message as inert plain text (no Markdown).
- Message state colours: ignored = idle ring (was rose), triaged = amber, needs-draft = violet.
- Marketplace table shows counts only; the per-plugin lists of skill / agent / command / MCP names are gone.
- New department dialog has no colour field; the contract still gets the default colour silently.

### Parked from the design audit

Superseded: the second audit round closed most of this list. The current status of every finding is in
the table under "Second audit round" at the end of this file.

### Last design pass (feedback parts and registry details)

- One renderer for empty / error / loading states (DS `EmptyState`, new `size="inline"` and `tone`); no dashed
  card, no mono prose; page loading is a skeleton. Page-size `LoadError` now has `role="alert"`.
- Toaster: bottom-centre stack (max three), ink pill for success/info (5 s), rose-outlined card for errors
  (10 s, pauses on hover and focus) with the trace link. No retry button (the toast bus has no callback).
- Notification bell: rows grouped by severity (unreachable projects, integration tokens, failed runs);
  "Mark all as read" is always shown and disabled when nothing is unread.
- Command palette: icon, bold match, kind on the right, key hints, a real "no results" text.
- Registry details (skill, MCP, hook, command), integration account, machine inventory and automation detail
  share one template (hero + main column + side cards "Connected to" / "Origin"). Automation detail lists the
  next seven runs. Forms, switches, confirmations and the autonomy control are the existing ones.
- What was parked here is tracked in the "Second audit round" table.

## Final verification (2026-12-11, before the release)

- `pnpm check:types` and `pnpm web:build`: clean.
- vitest: desktop 107/107; DS 1551/1553 (the 2 density tests + `darkTheme` file, red before the run);
  web-components 3550/3591 (all 41 in `PrSheet.test.tsx`, red before the run); web 44/44.
- API suite: nondeterministic under the parallel run — one run had 1 failure, the next 5 different ones
  (scheduler, canvas-server, runner-core, hooks.e2e, skill-categories.e2e) plus the known `workflows.e2e`
  fixture; those five files pass 142/142 when run alone.
- Browser smoke (Playwright, isolated `.e2e-data`, fake engines): 24 screens + a department detail rendered
  with **no instance cookie and the token only as a header on API-origin requests** — the desktop's new auth
  path (lead 17). About 900 API calls incl. the live stream, no 401/403, no page errors; the only 5xx is
  `GET /api/briefing/day` 503 in the fixture data. Screenshots:
  `mozek projects/ZibbyOS/audits/design-smoke-2026-12-11/`.
- **Not done:** the Electron app itself was not launched (it always runs as primary on the live data with
  Slack connected, which the night run must not start). So the header injection in Electron's session, the
  alias-file refusal (19) and the updater signer check (26) are covered by unit tests and the emulation above
  only. If the dashboard shows the Unlock screen after the update, paste the instance token there
  (`~/.config/zibby/instance-token`); if a later update is refused by the signer check, install the DMG by hand.
- The smoke ran on fixture data, so screens that need real PRs, runs or budgets were seen mostly in their
  empty states.

## Second audit round (2026-12-11, after the 1.15.0 release)

**desktop-v1.15.0 does not contain this round.** It is on `main`, local only, not pushed, not released
(`git log --oneline b61a71583..HEAD`). The next release is `pnpm release:minor` (or `:patch`) by the operator.

The first round left audit findings parked. This round re-read both audits against the code and closed
everything that needed no operator decision. Status of every finding that was still open:

| Finding | Status | Commit / reason |
| --- | --- | --- |
| Dead code: inbox `IssueRow`/`ChainLinks`, DS `BudgetMeter`, glow keyframes, `WorkflowStageTimeline` | done | `1c033206e`, `8404d3db5` |
| Tests that never ran (`features/**/screens`, `features/*/queries`), `PrSheet.test.tsx` 41 reds | done | `1c033206e` |
| Brain graph zone labels in caps | done | `1c033206e` |
| Run page: 5-cell summary, one banner slot, todos in the rail, one timeline | done | `8404d3db5`, `ae4af0bed` |
| Task page: shared header, tabs, subtask table | done | `8404d3db5` |
| Run output: download, Markdown preview / source, list of all outputs (chips on phone) | done; the list exists for workflow runs only, and files the artifact route does not serve open in the folder | `8404d3db5`, `577037d53` |
| Rose stripe on the retry block | done (component removed) | `8404d3db5` |
| `/activity/runs` row language | done | `8404d3db5` |
| Remaining caps labels (app + DS), `SectionLabel` caps variant | done | `9b9f8b76b` |
| Live log filter pills | done | `9b9f8b76b` |
| Approvals history: raw ids, untranslated kinds | done | `9b9f8b76b` |
| Hold-to-confirm on deletes (tightens) | done, incl. project delete; clicked through in Chromium | `9b9f8b76b`, `89ba4c325` |
| Palette "Go to" group | done | `9b9f8b76b` |
| Palette "Ask Zibby" row | done: prefills the chat, never sends | `577037d53` |
| Error toast Retry | done, opt-in (`meta.retryable`): MCP update, hook update, skill sync; never on delete / approve / merge | `577037d53` |
| Unsaved / Saved indicator | done on all six registry details | `9b9f8b76b`, `577037d53` |
| Bell as bottom sheet on phone | done | `9b9f8b76b` |
| Stale DS docs, `GAPS.md` rows | done | `9b9f8b76b` |
| `CLAUDE.md` "HUD and Chat-UI share one visual language" | operator: the charter is the operator's text | — |
| Project detail parity, integrations by origin | done (company / personal only; the data has no other origin) | `bd153b8b4` |
| `/projects/new` wizard | done (same fields, validation and mutation) | `bd153b8b4` |
| PR detail "Changes" list with Viewed | done | `bd153b8b4` |
| Pattern rows, filter chips, evidence links | done | `bd153b8b4`, `d3868dc3e` |
| Row actions on hover | done for inbox PR rows; department and registry rows have no row actions | `bd153b8b4` |
| Phone layouts | done: run page, activity tables (secondary columns hidden), output chips | `bd153b8b4`, `577037d53` |
| Desktop splash, find bar, fatal error texts | done, never seen running | `816634057` |
| Desktop in-app update flow | not done: needs a desktop-to-web contract and cannot be tried unattended | — |
| Department tabs with real rows, runs / spend today, activity panel | done; Hooks tab stays a stub: the runner applies every hook to every run, so no hook belongs to a department | `e62fcc513`, `d3868dc3e` |
| Held tasks card, window reset captions | done, read-only | `d3868dc3e` |
| Spend ledger, series, breakdown by engine / project | done, computed in the browser | `d3868dc3e` |
| Run Log tab, engine marks, plugin update tag, token expiry, engines table | done | `d3868dc3e`, `c1e49478b` |
| MCP health / tools, hook and command usage counts, token scopes, Claude per-model usage, CLI update state | no data: nothing records it | — |
| Security: recipes in `protectedDirs` | done | `3a140cb60` |
| Security: web security headers, CSP | headers enforced, CSP report-only (enforce = rename one header, see `docs/ops/security-posture.md`) | `3a140cb60` |
| Security: Actions pinned by SHA | done | `e27af9dd1` |
| Security lead 3 (OS sandbox / separate OS user) | handed to the operator at their request: `audit-remaining-operator-handoff.md` | — |
| Security lead 22 (GitHub environment for the signing key) | handed to the operator at their request: `audit-remaining-operator-handoff.md` | — |
| Security: strength of the instance token, operator token in `localStorage`, Chrome debug port in remote turns | operator: the audit leaves these as decisions | — |
| Release of held tasks, limit editing on the budgets page, undo instead of confirm | done in the fifth round, after the operator approved it | `3c634a11c` |
| Audit's open questions (amber at 80 or 85 %, navigation language, merging approvals / PRs / messages into Inbox, where Patterns and the inventory live, department Overview tab, registry create as modal or page, Inbox view switch, dead redirects, project header extras, undesigned Zibby panels) | operator: the audit asks them as questions | — |
| Electron smoke of leads 17, 19, 26 and of the new splash / find bar | done in the fifth round on isolated data (lead 17, splash, find bar; 19 and 26 not exercised) | — |

Behaviour to look at:

- Real deletes need a held button now; stop-run and similar confirmations stay one click.
- The run page and the Bridge run sheet no longer show Confidence. From a loop run the maker's stages are a link.
- The task page opens on the Task tab; the run is on Live / Log / Input / Output.
- The project health panel moved from Overview to Environment. A new project is created in four steps.
- Gated (remote) chat turns: a shell call that names the recipes directory is denied (reads through the
  read tool still work).
- Mutations marked retryable show Retry on their error toast. A new project is created in four steps.
- `X-Frame-Options` is `SAMEORIGIN`, not `DENY`: the app frames its own pages.

Verification of this round (my own runs): `pnpm check:types` and `pnpm web:build` clean at `577037d53`;
web-components 3630/3630; DS 1552/1554 (the same 2 density tests + `darkTheme` file); desktop 107/107 and
contracts 1118/1118 (run before the last web-only batch); the touched API suites green. The full API suite
was not rerun. en and cs catalogs have the same 5005 keys.

Browser, isolated fixture data: 17 screens rendered with no page errors and no CSP report in the console,
security headers present; the only failed requests are `GET /api/briefing/day` 503 and `GET …/changes` 404
for a run without a worktree. Clicked through: the new-project wizard creates a project (201), a plain
click on the delete confirm does nothing, a held press deletes it (200), and the "Ask Zibby" row opens the
chat with the text prefilled and unsent. Not seen: phone widths, the app in Czech, real PRs / budgets /
patterns (fixtures are mostly empty), the Electron shell. The SHA-pinned workflows have not run in CI yet.
Screenshots: mozek `projects/ZibbyOS/audits/design-smoke-2026-12-11/round-2/`.

While this round ran, another session committed `a051d2282` (static halo for the Automat Zibby section)
on the same `main`; it is not part of this round.

## Third audit round (2026-12-11): what the second round had left to the operator

The operator's instruction for the night was to resolve everything without asking. So the rows the second
round marked "operator" were taken one by one: done where the change only tightens or tidies, decided
where the charter or the design language already answers the question, and left blocked only where a
hard limit of the run applies.

Done:

| Finding | What changed | Commit |
| --- | --- | --- |
| Security §5: hooks, MCP servers and marketplaces can be changed with the instance token alone | Every write on those three controllers needs the operator token (same guard and 401 as gate rules); the web shows the existing operator-token notice | `7821200a5` |
| Dead redirects and the duplicate department-workflows page | Removed; links go straight to `/knowledge/brain?note=…` | `763a859cc` |
| Token scopes on the integration account | Recorded at the connection test and shown as tags | `1eca36584` |

Decided (no code change; the reason is the decision):

| Question from the audit | Decision | Why |
| --- | --- | --- |
| Budget amber at 80 % or 85 % | 85 % | The design language rule says 85 %; the app now follows the rule on budgets and spend alike. Limits are untouched. |
| Navigation language differs between design files | Nothing to change in the app | The app has one navigation, translated through the en / cs catalogs (5005 keys each). The mismatch is between mock-ups. |
| Merge approvals, PRs and messages into Inbox | Not merged; Activity stays | It moves the approval queue, which is the Tier-3 surface. The audit itself calls Activity an intermediate step; nothing is lost by keeping it. |
| Patterns as a fourth governance tab or folded elsewhere | Stays a governance tab | A promoted pattern becomes a rule for every project, so it belongs with rules. |
| Machine inventory under `/workforce/capabilities/machine` | Stays under System | No page mock exists for the new place, and it describes the machine, not the workforce. |
| Department tabs: drop the stubs or show rows; Overview tab | Rows are shown (second round). Hooks stays a stub; no Overview tab | Hooks apply to every run, so none belongs to a department. An Overview tab would repeat the header and KPI row. |
| Registry create as modal or page | Stays a dialog | The charter: "dialogs are for creating and confirming only". |
| Inbox view switch as a segmented control | Not applicable | The Inbox header has no view switch; the three views are separate screens in the navigation. |
| Project header extras not in the design (run pulse, CI chip, PR count) | Kept | They are state the operator reads at a glance; removing them loses information. |
| Undesigned Zibby panels and floating forms | Left as they are | There is no design to implement; they already use DS primitives. |
| `CLAUDE.md` line "HUD and Chat-UI share one visual language" | Left | It is the operator's charter and still true in substance (one visual language). |
| Operator token kept in `localStorage` | Left | Moving it to session storage means typing it after every restart; with the new guard it now protects more, so this is worth a deliberate decision, not a silent change. |

Blocked at the end of the third round (status as of the fifth round in the right column):

| Finding | Limit |
| --- | --- |
| Lead 3: agents can read the operator token (OS sandbox or a separate OS user) | Permission change on the operator's machine; handed to the operator at their request: `audit-remaining-operator-handoff.md`. |
| Lead 22: protected GitHub environment for the signing key | GitHub settings and secrets; handed to the operator at their request: `audit-remaining-operator-handoff.md`. |
| Release of held tasks, editing limits on the budgets page, undo instead of confirm | Done in the fifth round (`3c634a11c`). |
| Electron smoke (leads 17, 19, 26, splash, find bar) | Done in the fifth round on isolated data. |
| Hook and command usage counts | Done in the fifth round (`3c634a11c`). |
| Connected-service sign-in also writes an MCP server file with the instance token alone | The command is fixed, not caller-chosen. Left unguarded so the sign-in widget keeps working; worth the operator's look. |

Verification after this round: `pnpm check:types` and `pnpm web:build` clean at `763a859cc`; web-components
3636/3636; hooks / MCP / marketplaces / gate-rules API suites 127/127; contracts 1118/1118. Browser:
`/workforce/departments/dev/workflows` renders through the tab route, `/workforce/positions` is a 404 as
intended, registry pages load.

**Operator, note:** adding, changing or removing a hook, an MCP server or a marketplace now needs the
operator token in Settings → General, like gate rules.

## Fourth audit round (2026-12-11): four blocked findings the operator approved

The operator was asked which of the still-blocked findings to do and chose: the browser out of remote
turns, enforcing the CSP, the in-app update flow and MCP health. All four are on `main` (local only).

| Finding | What changed | Commit |
| --- | --- | --- |
| Logged-in browser in remote chat turns (security §5) | Only an interactive operator session gets `zibby-browser` and the signed-in service browsers (`turnBrowsers` in `chat-session.service.ts`). Slack, inbox, handoff, briefing and run-watch turns get none; the Claude deny list, the opencode gate plugin and `ChatGateService` refuse browser tools there. Workflow runs are untouched. | `8580c21dd` |
| MCP health and tools | `POST /api/mcp-servers/:id/probe` (operator token): starts the server the way a run would (`mcpLaunchConfig`, shared with the runner), handshake, tool list, kill, 10 s budget, secrets redacted. Last result in the `mcp-state` data dir, shown on the MCP detail ("Health", "Tools", "Check now"). Nothing probes on its own. | `932a65926` |
| Enforcing the CSP | The policy is built per request in `apps/web/middleware.ts` (`utils/csp.ts`) and sent as `Content-Security-Policy`. Desktop remote mode passes its API origin to the web server as `ZIBBY_DESKTOP_REMOTE_API_URL`. `ZIBBY_CSP_REPORT_ONLY=1` goes back to report-only without a rebuild. | `6a21842e0` |
| In-app update prompt | The updater publishes its state over IPC and the web shows a dialog (Update now / Later / Skip this version). No answer from the web within 3 s: the native dialog as before. `install.ts` (sha256, signer check) is unchanged; the web sends only one of three intents. | `6a21842e0` |

Verified: `pnpm check:types` and `pnpm web:build` clean; web-components 3653/3653; web 53/53; desktop
117/117; contracts 1118/1118; API chat + MCP + runner + MCP e2e 1261 passed, 2 skipped (the existing eval
skip), 0 failed.

Browser, on the isolated fixtures, both with the dev server and with the production build (the policy
without `'unsafe-eval'`): 15 screens rendered past the splash, one `content-security-policy` header, no
"Refused to" message, no page error; "Check now" on `zibby-entities` returned OK with its tools. The
production server reads `ZIBBY_DESKTOP_REMOTE_API_URL` at start (the origin is in the header) and
`ZIBBY_CSP_REPORT_ONLY=1` flips the header name; the desktop shell passes its whole environment to the web
server. The update dialog was driven through a fake `window.zibbyDesktop.update` in English and Czech
(offer, download, error, the three intents). That run showed the offer was acknowledged while the boot
splash still covered it, which would have switched off the native fallback for a dialog nobody could see;
the host now waits for the splash to leave (`useBootDone`) before it shows and acknowledges the offer.

Not verified: the main-process half of the update prompt and the remote-mode CSP inside Electron (the app
was never started); a probe of a real third-party MCP server; the SSE probe path (no test); how the real
`claude` binary treats a deny entry for a server that is not mounted.

**Operator, note:**

- The CSP now blocks images from other hosts in Markdown (chat, notes, PR comments), connected-service
  icons from other hosts and avatars from a self-hosted GitLab. GitHub, gitlab.com and Gravatar are allowed.
- A remote Claude turn still loads MCP servers from the operator's own user settings. The usual Playwright
  ids (`mcp__playwright`, `mcp__plugin_playwright_playwright`) are denied there; a browser server under
  another name would still be reachable on the Claude engine. On opencode every `*_browser_*` tool is
  refused whatever the server is called.
- "Remote" means every turn that is not typed into the operator's chat, including run-watch continuations
  of the operator's own conversations.
- The update dialog's error text and the native follow-up boxes (runs question, install failure) are
  English.
- Leads 3 and 22 went to the operator (`audit-remaining-operator-handoff.md`); the rest of what was blocked
  here was done in the fifth round.

## Fifth audit round (2026-12-11): the last findings the operator approved

Asked again, the operator approved the limit-loosening items, the usage counts and the Electron smoke, and
asked for a handoff of what is left: `docs/plans/audit-remaining-operator-handoff.md`.

| Finding | What changed | Commit |
| --- | --- | --- |
| Release of held tasks | `POST /api/budget/held/:taskId/release`: operator token, one task per call, refused while paused, no cap changes, `task-released` in the activity log. It approves the task's own spend-past-cap approval, so the existing resume path runs. "Release" and "Release all" on the Budgets page, each behind a confirmation. | `3c634a11c` |
| Limit editing on the Budgets page | Inline edit of a project's caps through the same `PATCH /api/projects/:id` as the detail. Raising or removing a cap now needs the operator token on projects and companies (it did not before) and asks once with "old → new". | `3c634a11c` |
| Undo instead of confirm | MCP server, hook, custom skill, command and automation deletes: no dialog, the row hides, a 5 s toast with Undo (and ⌘Z). The DELETE is sent at expiry, on page hide or when the next delete starts; Undo sends nothing. Projects, goals, marketplaces and integration accounts keep hold-to-confirm. | `3c634a11c` |
| Hook and command usage | Counted when a run's command line is built, into the `registry-usage` data dir. Hooks: "Runs with this hook". Commands: "Used N×" for runs whose task calls `/<id>`. The UI always says since when. | `3c634a11c` |
| Electron smoke | Done on a local build of `3c634a11c`, on throwaway data (`--user-data-dir` and `ZIBBY_DATA_DIR`), with a local update feed. | — |

Verified: `pnpm check:types` clean; web-components 3677/3677; web 53/53; contracts 1119/1119; API budget,
runner, shared, hooks, commands, projects, companies and their e2e files 1259/1259. Browser on the isolated
fixtures: Undo sent no request and the hook stayed; expiry sent one DELETE; closing the page sent the DELETE;
raising a cap in the Budgets table opened the confirmation.

Electron (ZibbyOS 1.15.0 built from `3c634a11c`, packaged, isolated data; nothing under
`~/Library/Application Support/ZibbyOS` was touched, the app quit cleanly): native splash, main window after
5.7 s, the enforced `content-security-policy` header, no "Refused to" message, no page error and no failed API
call on six screens (so the desktop auth header works, lead 17); the update offer from the local feed appeared
as the in-app dialog in Czech 10 s after start and "Later" closed it; the find bar opened from the menu;
`openPath` refused a path outside the home directory. Not exercised: "Update now" and the signer check (lead
26), a Finder alias (lead 19), remote mode.

The smoke also found that quitting the app while an Undo toast was up lost the delete: the toast said
"Deleted", the command file was still there after the quit (the shell killed the API before the page
unloaded). Fixed in the shell: before it stops the API it fires `pagehide` in the page and waits 0.7 s
(`flushWebBeforeQuit` in `apps/desktop/src/main.ts`); rerun on a rebuilt app, the deleted command was gone
and the other one stayed.

Isolation check after the runs: nothing newer than the first launch under `~/.config/zibby`, the recipes
folders, `~/.claude/settings.json` or `~/.claude/commands`. Under `~/Library/Application Support/ZibbyOS`
nothing was touched during the first two launches; three files in `data/mcp-credentials/` carry the time
12:21:51, between two launches (the second ended 12:20:26, the third started 12:24), when no smoke app was
running, and each smoke run wrote its own copies into its scratch data dir. What touched them is not known.

## Leads 3 and 22: the repository side (2026-12-11)

- **Lead 3.** On macOS agent processes start under `sandbox-exec` with a profile that denies the token
  directories (`apps/api/src/shared/agent-sandbox.ts`; wired into `RunnerCore`, remote chat turns and
  `spawnClaudeCli`). On by default by the operator's decision; `ZIBBY_AGENT_SANDBOX=0` switches it off.
  Tested against the kernel: the token is refused by absolute path, after `cd`, through a glob, from a
  grandchild and for writes; the real operator token is unreadable under the real profile; a real
  `claude -p` turn ran a Bash tool call under it; headless Chromium and system Chrome start under it. Not
  exercised: a whole publishing workflow and a Slack-driven turn.
- **Lead 22.** The release job runs in the environment `release` and a manual run only from `main`. With the
  operator's approval the environment was created on GitHub with the operator as required reviewer, limited
  to `main` and `desktop-v*`. Moving the two signing secrets into it needs their values and is the
  operator's.

What the operator still does for both is in `audit-remaining-operator-handoff.md`. API shared + runner +
chat suites: 1463 passed, 2 skipped (the existing eval skip), 0 failed.


## Sixth audit round (2026-12-11): reconciliation of every finding

An independent read-only pass compared every finding of both audits with these records and with the
code. All 27 security leads and about 30 design items had their fix in the code; 13 items were partly
done, stale or had no record. What happened to each:

| Finding | Outcome |
| --- | --- |
| Leads 8, 9: secret directories and chat bearers readable by runs | Done. The agent sandbox now denies the stored-secret directories too (`credentials`, `mcp-credentials`, `ai-providers`, `project-secrets`, `.secrets`, `chat`), from the one list the approval hook also gets (`storedSecretDirs()` in `apps/api/src/shared/agent-sandbox.ts`). A remote chat turn's own config file in the chat directory is let back in, read-only. `opencode serve` for remote opencode turns ran outside the sandbox and now runs inside it. |
| `/api/health` without the instance token | Done. A caller without the token gets a fixed liveness stub; the Claude version, department and watcher notes, the machine id and name need the token. The unlock screen therefore no longer shows the machine name. |
| Lead 22, second half: key present only around signing | Done in the workflow: install and compile run before the key is imported, and the keychain is removed right after packaging, before the checks and the upload. Not run yet; the first release proves it. |
| Lead 3 stale rows ("parked") | Superseded: the sandbox is on by default on macOS. |
| `CellStrip` | Removed (no usages). |
| `InfoRow` | Removed (no importers). |
| `Tag` pill shape | Decided: stays `rounded-sm`. `Chip` uses the same radius, so a pill would make the two differ. |
| GAPS G-005 | Marked obsolete (the app loads Geist and Geist Mono). |
| Last mono caps label (`FolderView` list header) | Done. |
| Settings sections flagged for a visual check | `RuntimePanels`, `AccountsSection`, `MachineSection` clean; `SystemAutomationRow` run labels no longer mono. Read against the rules, not looked at in a browser. |
| Open question 4 (invented copy and sample data in the design pages) | No change: informational, the design pages are references, not shipped screens. |
| Strength of the instance token (report section 5) | Operator's decision, now listed in the operator handoff. |
| Chrome debugging port on signed-in profiles | Open. Remote chat turns have no browser; workflow runs still reach the port. Listed in the operator handoff. |
| Units the audit itself deferred (report section 7) | Not audited, listed in the operator handoff as the scope of a second audit run. |

Checks: `pnpm check:types` 0; API shared/runner/chat/instance-auth/health + e2e 1503 tests, one
pid-liveness test failed under load and passed alone (137/137); web components 3677/3677; DS Tag,
FolderView, StatePill 36/36. Real checks by the implementing agent: the seven real directories are
refused under the real profile (exit codes only), `claude --version` and one real Haiku turn with a Bash
call and a carved-out `--mcp-config` ran under it.

Not verified: a remote opencode chat turn under the sandbox (whether opencode reads the carved config),
a whole run with the approval hook under the extended profile, a remote Claude chat turn end to end
through the API, the release workflow with the split build.
