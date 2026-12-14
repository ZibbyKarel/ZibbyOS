# ZIBBY's autonomy (levels)

ZIBBY's autonomy has two parts: a **mode** (the header switch) and a **table** of cells (one level per
capability, per company, team and project). A capability acts at a place at the **lower of the mode and the
cell**; the table has no default row, and a place without a cell is `manual`.

- `manual` — ZIBBY doesn't do it; the operator handles it.
- `semi` (Poloautomat) — ZIBBY picks the work up and prepares it; the outcome waits for the
  operator's approval.
- `auto` (Automat) — ZIBBY also approves its own outcome and reports it (Tier 2), provided the
  autonomy action table allows the underlying action (see _What it covers_). A capability level
  never changes a gate decision; never-rules and merge are action rows, see _Autonomy actions_.

**UI naming.** The web UI never shows "Tier 1/2/3": it shows the autonomy level name in that level's colour
(`AutonomyLevelLabel`, `TierLevelLabel`; colours match the levels table headers, Ručně grey). Display only, tiers
stay in the gate, contracts and stored data. Mapping: Tier 1 (act silently) = Automat, Tier 2 (act, then report) =
Poloautomat, Tier 3 (surface and wait) = Ručně / Manual. Goal ceilings keep their own labels (`tier1`..`tier3`): a ceiling is an upper bound, not an action's tier,
so renaming it would invert its meaning.

- **Mode** (`mode`, `Ručně` / `Poloautomat` / `Automat`) is the master switch: `manual` = nothing acts on its
  own whatever the cells say (the cells stay stored and apply again once the mode is raised), `semi` = at
  most `semi` anywhere, `auto` = the cells as stored.
- **Table** (`automation`: `companies` / `teams` / `projects`) says up to which level a capability may
  run at that place. Only the table sets per-place levels; the mode never rewrites it.

ZIBBY itself is always on and cannot be switched off. What can be paused is its autonomy: while **paused** nothing new starts and nothing is sent.
Pending approvals and unfinished work wait. Resuming, and raising the mode or any cell (manual <
semi < auto), needs the operator token. Pausing and lowering never do, so the operator chat can pause.

Code: `apps/api/src/autonomy/`. Contract: `libs/contracts/src/autonomy/`.
Web: the header's Zibby pill shows what ZIBBY may do on its own (`Ručně` / `Poloautomat` /
`Automat` / `Smíšené`, or `Autonomie pozastavena`) and opens a menu with the mode switch (it sets `mode` only) and,
while paused, the "Obnovit autonomii" button (needs the operator token). The page at
`/governance/autonomy` (tab „Úrovně autonomie“) is a company › team › project tree on the left
(search, a badge with each node's own override count) and the selected node's settings on the
right: the 19 actions in five groups (`money`: payment; `agents`: delegate, new agent, question to the operator, ...) plus, below the root, the six capabilities („Práce“), each
Dědit / Ručně / Poloautomat / Automat (the root has no Dědit) with the inherited source shown,
a „Jen přepsané“ filter, the push branches on the root's push row and the Běží / Pozastaveno
switch in the header. Every change saves at once (toast with undo); a raise without the operator
token is refused (401). A project nests under its team when that team is in its company; a
project on another company's team still resolves its actions and capabilities through that team,
as the engine does. The result column („Platí“) is the rightmost set value, not capped by the mode
(the header pill shows the mode). The Gates page is a read-only overview of the computed rules. `ApprovalNotifier`
pops a system notification for every new approval (`approval-requested` activity event).

## State

`autopilot.json` in the data dir (`AUTONOMY_DIR` overrides it; the legacy `AUTOPILOT_DIR` still works) holds the state:

```json
{
  "paused": false,
  "mode": "semi",
  "since": "2026-11-19T12:00:00.000Z",
  "by": "operator",
  "automation": {
    "companies": { "acme": { "autoCommunicate": "auto", "autoImplement": "semi" } },
    "teams": { "frontend": { "autoReview": "manual" } },
    "projects": { "eshop": { "autoFixCi": "semi" } }
  }
}
```

`by` is `operator` or `chat`. A missing or malformed file counts as not paused, mode `manual`, no cells.
`mode` defaults to `manual`. A file written while the table had a default row
(`automation.global`, which the old switch rewrote as a whole) is migrated on read
(`migrateGlobalRowAutonomyState`): the row becomes the `mode` (a uniform row is that level, a mixed
one its lowest, so nothing gains autonomy) and is dropped; a state that already has a `mode` only drops
the row. A pre-redesign file A pre-redesign file (`level: off|full` with boolean toggles) goes through
`migrateLegacyAutonomyState` first, then the row migration: `false` -> `manual`; `true` -> `auto` when the level was
`full`, else `semi`; a tree without `autoCommunicate` takes it from the stored
`scope.communication`. A legacy state without a tree starts nothing. A tree written before the
project layer reads with `projects: {}`. The file is rewritten in
the new shape on the next change.

## The seven capabilities

| Key                   | `semi` or `auto` starts                                                                                                                                                                                | `auto` lifts (gate class)                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `autoReview`          | PR-inbox code reviews (`PrAutomationService`)                                                                                                                                                          | `reviews`: `pr-review` and the pr-review `workflow-gate` sign-off                        |
| `autoAddressComments` | addressing review comments (`PrAutomationService`)                                                                                                                                                     | `comments`: `pr-address-comments` (fix push, thread replies), and a hook `gh.pr_comment` |
| `autoImplement`       | roadmap pickup (roadmap tick)                                                                                                                                                                          | none (opening a PR is Tier 2 anyway)                                                     |
| `autoCommunicate`     | none (channel items arrive on their own)                                                                                                                                                               | `communication`: `channel` replies (GitHub, GitLab, Jira, Slack, …)                      |
| `autoFixCi`           | PR CI triage + fix on the operator's own PRs (`PrAutomationService`)                                                                                                                                   | `ci`: the `pr-fix-ci` push, and a flaky-CI rerun instead of a `pr-ci-rerun` approval     |
| `autoDecideGoals`     | "starting and deciding goals": the goal engine reads it per instance — `manual` = held, `semi` = plans and starts tasks and loops, PR actions/merges and messages wait for the operator, `auto` = acts | none (no gate class)                                                                     |
| `initiative`          | the Initiative engine's read-only watchlist ([initiative.md](./initiative.md)): `semi` and `auto` both = observe and report findings                                                                   | none (no gate class)                                                                     |

The goal engine's use of `autoDecideGoals` and `autoCommunicate`, and the one sanctioned autonomous
merge (the operator-token merge grant on a goal), are in [goals.md](./goals.md).

`initiative` (Initiative engine I1) is global in meaning: the engine has no place of its own and
reads `levelsAnywhere().initiative`, the highest cell anywhere, capped by the mode (the root place
`{}` always resolves to `manual`). Turning it on = mode `semi`+ and `initiative: semi` on any
company, team or project cell, both with the operator token. Pause stops it. Like
`autoDecideGoals`, it never turns `isOn()` true (`OVERLAY_KEYS` excludes both). A stored tree
written before it reads as `manual` (the schema default; override nodes are partial).

`companies` / `teams` / `projects` are keyed by id and hold only the cells the node overrides.
Precedence is project > team > company (`resolveAutonomyCells` merges them, a missing cell is
`manual`). `resolveAutonomyLevels` is the effective level: the **lower of `state.mode` and that
cell**; `resolveAutonomyAutomation` / `AutonomyService.automationFor` turn it into "starts" flags,
all false while paused. Mode `manual` is the master off (it replaces the old all-manual global row,
`isGlobalManual`): every cell resolves to `manual`, project ones included, so nothing is picked up or
auto-approved and `isOn()` is false. A place with no cell stays `manual` even in `auto` mode.
`AutonomyService.isOn()` = not paused AND mode `auto` AND some node has an `auto` cell of a capability
other than `autoDecideGoals` and `initiative`.
`autoDecideGoals` ("starting and deciding goals") obeys the same rule as every other capability.
It never turns `isOn()` true (no gate class, so a goals-only `auto` cell never counts). The pause stops goals too (see [goals.md](./goals.md)).
**Raising:** `PUT /autonomy` needs the operator token to raise the `mode` (manual < semi < auto)
or any cell; lowering and pausing are open. `automationRaises` compares the stored _cells_
(`resolveAutonomyCells`), not the mode-capped levels, so the table cannot be raised tokenless while
the mode is `manual`. `AutonomyService.set` takes `paused`, `mode` and `automation` (each omitted =
keep), writes nothing when none changed, and its `autopilot-changed` activity names the mode.
Configured automations don't go through this tree and keep running. The pill is greyed (muted
tone, sleeping orb) in `Ručně` as while paused. The auto-approve
class follows the same tree (`AUTONOMY_SCOPE_TOGGLE`, `AutonomyService.scope(at)`;
`levelsAt(at)` returns the stored levels at a place without the pause, e.g. the goal engine's
`message` reads `autoCommunicate` there and checks `isPaused()` itself, and nothing else (a goal
message is outbound communication like any other; the goal pass's `autoDecideGoals` does not
matter); its `goal-message`
approvals sit under the `communication` scope and are never auto-approved; `autoDecideGoals` is read the same way by the goal engine (`GoalMessageService.goalStartLevel`, fail closed), and no Autonomy level approves its `goal-decision` approvals): a
`channel` reply resolves at the item's project (with its company), or the integration's company.
A personal account's item that is only text-matched to a project it does not serve has no place
(manual): inbound text borrows neither the company's nor the project's cells.
A project place carries its company and its own `Project.teamId`, so the roadmap tick, channel
replies and the goal engine resolve at project > team > company, as the `/governance/autonomy`
cascade shows it. The PR automation instead uses the PR's own teams (`docs/api/inbox.md`): a PR
matching none of the operator's teams gets no team cell, and for a PR of several teams there is one
place per team, each with the same `projectId`: a project `manual` beats every team `auto`. A review or address-comments task the PR
automation starts is stamped with the places it resolved at (`prReview.autonomyAt` /
`prAddressComments.autonomyAt`: one `{ companyId, teamId, projectId }` per team of the PR, or
just the company and project). Stamps written before `projectId` resolve as before. Its approvals, the pr-review workflow sign-off and the table check behind them
resolve there, auto when any of the places is `auto` (the table check takes the strictest). Other
approvals from tasks and workflow gates (a review the operator started, say) have no place and
resolve as `manual`. A CI fix the heartbeat starts is stamped too (`prFixCi.autonomyAt`).
A flaky-CI rerun carries no place, so `auto` CI anywhere covers it (`scopeAnywhere`).

Hook intents carry no project (nor company or team) and are decided by the table at the root
(or the strictest place); capability cells play no part in them. The file is read once at boot and
cached, because the gate evaluator is synchronous. Use the API to change it: a hand edit only takes
effect after a restart.

## Autonomy actions

`autonomy-actions.json` (next to `autopilot.json`, never inside it: an older desktop build sharing
the data dir parses `autopilot.json` strictly and would overwrite it) holds the mode of the 19
autonomy actions (`AUTONOMY_ACTIONS` in `libs/contracts/src/autonomy/autonomy-actions.ts`, built
from the 22 system gate rules): `{ defaults, companies, teams, projects, pushBranches }`, each node a
partial action → level map, `pushBranches` (root only) a branch → level map.

- **Resolution:** `resolveActionLevel(actions, id, at)`: the nearest explicit value on built-in
  default ← `defaults` ← company ← team ← project wins, then the action's ceiling caps it
  (`payment` and `operatorQuestion` never pass `semi`). Several places give the strictest.
- **Place:** `actionPlace(project, companyId?)` is `{ companyId, teamId: project.teamId, projectId }`;
  no project (or the runners' `"unregistered"` stand-in) is the root `{}`.
  `AutonomyService.allActionPlaces()` is the root plus every company, team and project the tree
  names, for a project ref that fails to resolve (the strictest anywhere).
  `AutonomyService.actionAt(ref, project, companyId?)` (async) is what every gate caller uses:
  - no ref is the root;
  - a ref that did not resolve (or `"unregistered"`) is `allActionPlaces()`;
  - otherwise `actionPlace`, with the company `companyId ?? project.companyId ?? team.companyId`
    (it reads the team through `TeamsStorageService`). A failed team lookup is `allActionPlaces()`.
- **Reported:** a chat (remote-profile) turn whose `pr.open` runs without a card at Automat records
  an `autopilot-action` entry. `autopilot-action` is a briefing "did for you" kind, so every
  action let through without a click shows in the next briefing (Tier 2).
- **Gate:** the engine compiles the actions into the floor at the intent's place. Each system
  rule's decision is its action's level mapped (`manual` → `deny`, `semi` → `ask`, `auto` →
  `allow`), and each `pushBranches` entry adds a `floor-git.push.branch-*` rule that can only
  tighten a push. See `docs/api/gates.md` (_The rules_). The mode and the pause do not cap
  action levels.
- **Migration:** at boot, when the file is missing (and only then), `actionsFromGateRules` turns the
  raw `<GATE_RULES_DIR>/gate-rules.json` into actions and writes the file, so it runs once. No
  `gate-rules.json` (ENOENT) means empty actions and no file. A `gate-rules.json` that cannot be
  read or is not a rule list fails closed (every action `manual`), writes nothing and is logged,
  so the next boot migrates once it is fixed. `autopilot.json` is never rewritten by it.
- **Read:** the strict schema first; otherwise a salvage that drops unknown action ids, reads a bad
  level as `manual` and a non-object node as all `manual`. A file that is not an action tree at all
  fails closed (every action `manual`), is logged and left on disk for the operator to fix.
- **Raise:** `actionsRaise(prev, next)` compares the effective (ceiling-capped) level of every action
  at every combination of the two trees' nodes, root included, plus every `pushBranches` entry (an
  absent entry counts as `auto`, so removing one is a raise). Any rise needs the operator token; a
  stored `auto` on a locked action is inert, not a raise. Past `AUTOMATION_RAISE_MAX_PLACES` it
  fails closed.
- **Write:** `set` is serialized; the route's token check runs inside it, against the state it
  then writes over, so a tokenless change never lands on top of a concurrent lowering.
  `set({ actions })` replaces the whole tree (the actions file is written first), writes only `autonomy-actions.json` (an
  actions-only change leaves `autopilot.json` and its `since`/`by` alone), and is a no-op when
  nothing changed. Its `autopilot-changed` activity names each change as
  `<action> @ <node> → <level>` (e.g. `merge @ project:sit-and-park → auto`; `inherit` when an
  override is cleared, `push @ branch:main → removed` for a dropped branch).

## Endpoints

| Route                | Auth                                                  | Notes                                                                             |
| -------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| `GET /api/autopilot` | none                                                  | The state, `actions` and `pendingApprovals` (the count waiting now)               |
| `PUT /api/autopilot` | operator token to resume or raise a cell or an action | `{ paused?, mode?, automation?, actions? }`; omitted fields keep the stored value |

`automationRaises(prev, next)` compares every cell at every combination of company, team and
project the two trees know (each also absent), so an override that only shows under another node
is never missed, and asks for the token when any rises (raising a project cell included); pausing and lowering return `200` without it.
Setting the same state again is a no-op (the file isn't written). Slack notifications are only
sent while `isOn()` (mode `auto`, some cell `auto`); changing the table is never pushed to Slack. The per-project
`_config.json` toggles and `Company.roadmapDefaults` are deprecated and no longer read.

The chat MCP tool `autopilot_off` pauses ZIBBY (`by: "chat"`). There is no tool that resumes it
or raises a level. The self-API also denies the `autonomy` router, so `api_call` can't reach
it either.

## What it covers

There is **no gate overlay**: the gate is the autonomy action table only (`push`, `githubWrite`,
`channelReply`, ... at the place, plus `pushBranches`). No capability cell changes a gate decision,
and a hook intent is never lifted. What a capability at `auto` does is let ZIBBY approve its own
freshly parked outcome. The single rule is `GateEvaluatorService.autoApproves(scope, at, intent?,
gateAt?)` (`gate-evaluator.service.ts`). It is true iff ALL hold:

1. ZIBBY is not paused;
2. the capability of the approval's class (`scope`: `reviews`, `comments`, `communication`, `ci`
   per `AUTONOMY_SCOPE_TOGGLE`) is effectively `auto` at the task's stamped place(s) (the lower of
   mode and cell, any of several places; `AutonomyService.scope(at)`);
3. the gate evaluation of the intent the approval stands for at that place is `allow` or
   `notify`, i.e. the table allows the action (strictest of several places; `ask` and `deny`
   leave the approval pending). No intent means there is no table question to ask.

Every park site calls it right after raising an approval, then adds only conditions about the
content, never about permissions. A match approves with `decidedBy: "autopilot"` (the value stays
for stored approvals and activity). Approvals already pending are never touched.

| Approval kind         | Scope           | Intent asked of the table           | Content conditions (park site)                                                                                          |
| --------------------- | --------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `pr-review`           | `reviews`       | `gh.pr_comment`                     | Posted as `COMMENT`; ZIBBY never picks a review event                                                                   |
| `workflow-gate`       | `reviews`       | `gh.pr_comment`                     | carries `suggestedReviewEvent` and the run's task carries `prReview` (artifact name alone is not enough)                |
| `pr-address-comments` | `comments`      | `gh.pr_comment` (replies)           | no follow-up issue to file                                                                                              |
| `pr-address-comments` | `comments`      | `git.push` onto the head            | the PR is the operator's own (`ownPr`); no open `question` or `followup`                                                |
| `pr-fix-ci`           | `ci`            | `git.push` onto the head            | the PR is the operator's own (`prFixCi.ownPr`)                                                                          |
| `channel`             | `communication` | none (the reply gate was evaluated) | actionable verdict, confidence floor, mandate allows, not forced to Tier 3, reply gate `allow`/`notify`, concrete draft |

`ownPr` is a content guard, kept because the table says nothing about whose code is pushed: ZIBBY
never auto-pushes onto a colleague's PR. ZIBBY opens its PRs with the operator's token, so its own
count as the operator's.

**Channel replies.** `parkOrSurface` computes the eligibility flag from the content conditions
above; the reply gate (`channel-reply`, plus `send_email` for email) is part of it. A parked reply
always has a concrete draft; no draft means no approval.

With the built-in defaults `push` and `githubWrite` are `semi` (`ask`), so a capability at `auto`
alone no longer auto-approves a push or a comment: raise those rows (the operator's table has
them `auto`) to get that. Merge, deploy, payments, spend past cap, deletes, force push, rebase,
email, operator questions, PR opening sign-off, Jira creates and graduations have no auto-approve
path.

## Guarantees

- **Gate untouched.** Stored rules and gate decisions never depend on a capability cell, the mode
  or the pause (`gate-evaluator.autonomy.test.ts`).
- **Never-rules hold.** A `deny` (merge, a `manual` row) stays `deny` and an `ask` stays `ask`.
- **Pending stays pending.** Only park sites that raise a new approval call `approve`.
  Approvals already waiting when a cell is raised to `auto` are left alone, and the change
  notice reports how many there are.
- **Fail closed.** No evaluator, an unreadable policy or an unresolved place is "not approved".
- **Comms graduation isn't fed.** A channel reply that ZIBBY sends is not recorded as an
  operator decision in the graduation ledger.

## Accountability

- Every approval ZIBBY decides itself records an `autopilot-action` activity entry (action and
  approval id) and `decidedBy: "autopilot"` on the record. Older entries may name a gate rule.
- Every change (pause, resume, levels) records `autopilot-changed`. The summary names the
  classes now on `auto` and the pending count.
- Only `autopilot-action` maps to the operator-channel event `autopilot-action` (Tier 2, on by
  default, toggled in `notify.events`). A change of the table (`autopilot-changed`) stays in the
  activity log and is not pushed to Slack. An approval that autonomy decided does not also send an
  `approval-waiting` ping.

## Outside the table

A few approvals always wait for the operator and are not table rows; the autonomy page lists
them in one note (`autonomy.gov.alwaysAskNote`): a rule learned from a review
(`review-rule`), an unclear roadmap routing (`routing-proposal`), actions on the operator's
computer (`machine`: rename a file, open a URL or a map) and promoting a channel to automatic
replies (`comms-graduation`). Goals add their own anti-nagging limits (`MESSAGES_PER_PERSON` = 2
per person per cycle, working hours). There is no per-project policy any more: the removed
`autonomy_policy` (`respond_as`, `vip_escalation`, `always_ask`, `can_do_alone`) is dropped on
read; a VIP sender is only flagged (`vip: true`) on the channel item. `autoDecideGoals` is the
only gate on a goal's `propose` (plus the goal's own `maxDecisionsPerMonth`, ceiling and pause),
and `jiraIssue` / `newAgent` decide Jira issues and proposed agents directly: `ask` parks,
`allow`/`notify` act at once and are recorded (`autopilot-action`), `deny` discards.
