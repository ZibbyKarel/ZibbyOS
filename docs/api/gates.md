# Gate policy engine

The gate system is a **structural** safety layer — every agent intent is evaluated
before it executes. It is not config, and it cannot be turned off by conversation.

**One rule source.** Gate decisions come only from the autonomy table on the „Úrovně
autonomie“ page (`autonomy-actions.json`: the 19 actions plus `pushBranches`, compiled into the
`floor-*` system rules and the push-branch rules below). There are no other layers: no
department tier default, no department-tagged rules, no agent `gates` / `requires_approval`, no
operator rules. Approval flows that are not an agent intent follow their table row too: a goal's `message` the
`autoCommunicate` capability, `propose` `autoDecideGoals`, a Jira issue `jiraIssue`, a proposed
agent `newAgent`; none has a second, hidden gate. What always waits for the operator
without a row is listed in `docs/api/autonomy.md` ("Outside the table"). The evaluation of any intent is: the floor at the run's place, the strictest
matching rule wins, no match fails closed to `ask`.

## The rules (computed, read-only)

```
GET    /api/gate-rules           list every rule (all flagged `system: true`), at the root place
```

There is no create/update/delete: the list is computed on every read by
`GateRulesStorageService.list(at?)` from the autonomy actions and nothing is stored.
`gate-rules.json` is **no longer read at runtime**; only the autonomy service's one-shot
migration reads it, once, when `autonomy-actions.json` is missing (`docs/api/autonomy.md`).
A leftover file (it may hold the old operator rules) is ignored; remove it by hand if you like.
A rule (`GlobalGateRule`) is `id`, an optional `name`/`desc`, `match`, `decision`, `resolve` and
the `system` flag.

- **System rules are computed from the autonomy actions** (todo-32). `SYSTEM_RULES`
  (`libs/contracts/src/gates/system-rules.ts`, ids `floor-*`, kept stable because approvals
  and activity reference them) supplies id, name, desc and match. The decision is that of
  the rule's action (`ACTION_OF_RULE`) at the place, `actionDecision(resolveActionLevel(…))`:
  `manual` → `deny`, `semi` → `ask` (human), `auto` → `allow`. `notify` is no longer
  produced. In runs, `allow` and `notify` behave the same: both proceed, and both record a
  `gate-decision` when a rule fired. The stored `SYSTEM_RULES.decision` is only the fallback
  when no `AutonomyService` is injected (bare unit tests). See `docs/api/autonomy.md`
  (_Autonomy actions_) for the actions, the resolution and the raise check.
- **Push branches.** Each `pushBranches` entry compiles to one more floor rule,
  `floor-git.push.branch-<branch>` with every character outside `[a-zA-Z0-9._-]` turned
  into `_` (cut to 120 characters). When two branches sanitize alike (`a/b`, `a_b`), the
  later one gets a `-2`, `-3`, … suffix, so neither entry is lost. Its match is
  `{ action: git.push, branch }` and its decision is the entry's level. It sits in the floor
  next to `floor-git.push`, where the strictest match wins, so a branch entry can only
  tighten a push. `push: manual` with `main: auto` still denies a push to main.
- **Place.** `list(at)`, `PolicyStorageService.floor(at)` and the evaluator's
  `floor` / `evaluateAt` take an optional `at` (one place or several). No place is the root, and several places take the
  strictest. `AutonomyService.actionAt(ref,
project, companyId?)` builds the place for the callers:
  - No project ref (the chat, an agent proposal, a projectless run) is the root, by design.
  - A ref that does not resolve (or the runners' `"unregistered"` stand-in) is the strictest
    of the root and every node (`allActionPlaces()`), so a lookup error never lifts a node
    that sits below the root.
  - Otherwise it is the project's `{ companyId, teamId, projectId }`. The company is
    `project.companyId ?? team.companyId` (the effective company), and a team lookup that
    fails is the strictest of every node too.

  The callers:
  - the agent runner, from `rec.project`;
  - the workflow stage gate, from `run.projectPath` via `projectForRun`. A ref that did not
    resolve at start, caller-named or the workflow's binding, is kept on the run as
    `unresolvedProject`, so the stage resolves at the strictest place, never the root;
  - channel triage, whose `evaluateReply` evaluates the floor at the item's place. An unreadable account or project gives the strictest. A personal
    account's item attributed to a project it does not serve gets the stricter of the root
    and that project;
  - the budget guard (`spend-past-cap`, record-only), at the task's project via
    `AutonomyService.actionAt`, so a team's company counts too.

- **The floor is the only bucket.** `PolicyStorageService.floor(at)` serves the computed rules
  as locked `source: "system"` `GateRule`s. The **strictest** matching rule wins, so order
  doesn't matter.
- **Computed rules are not editable here.** The decision is set in the autonomy levels, whose
  raise needs the operator token.
- `/governance/gates` (tab „Přehled pravidel“) is a **read-only overview**. Every rule is a
  badge (name + glyph) in a decision column of a matrix (deny / ask / notify / allow); the single
  „Výchozí“ row holds the system rules at their computed root decisions. Badges only explain
  (tooltip). A line and a top-right link („Nastavit v Úrovních autonomie“) send the operator to
  `/governance/autonomy`, where the action levels behind the rules are set.
- File effects from the approval hook: `floor-delete` (ask), `floor-overwrite` (**allow**
  by default, since agents mostly rewrite files they made themselves; this also covers a
  Write/Edit outside the free zone, which is classified as `overwrite`) and `floor-move`
  (ask). Before these rules existed, `overwrite`/`move` had no rule and fell through to
  the fail-closed `ask`.
- `floor-gh.pr_comment` (ask) covers the hook's `gh.pr_comment` intent: a `gh api` POST
  of a PR review comment, a comment reply, or an issue/PR comment, with its fields given
  inline (an `--input` body stays `gh.api_write`). Every review POST (`/pulls/<n>/reviews`)
  and every other write stays `gh.api_write`. `gh.pr_comment` is a subclass of
  `gh.api_write`: any rule matching action `gh.api_write` also matches a comment.
- GitLab (`glab`): the hook classifies `glab` like `gh`, onto the same actions, so every
  rule above applies unchanged. Global `-R/--repo` is skipped. `glab mr create|new|for` →
  `pr.open`; `glab mr merge|accept` and a write on `…/merge_requests/<iid>/merge` →
  `pr.merge`; `glab mr note|comment`, `glab issue note|comment` and a write on `…/notes`,
  `…/discussions…` → `gh.pr_comment`; approvals (`glab mr approve|revoke|unapprove`, a write
  on `…/approve|unapprove`) carry a verdict like a GitHub review and stay `gh.api_write`.
  `glab mr create|update --auto-merge` (other than `=false`) → `pr.merge`. A value-taking
  flag before the group/verb (`glab -m x mr merge 1`) makes the parse ambiguous: every later
  word (and every `api` word) is checked and the highest-ranked match wins; the only read it
  can return is a clean `glab api <path>` GET. `--hostname v` and `-R/--repo` are skipped as
  known value flags. Any other `glab api` write (`-X/--method` other than GET/HEAD, or a
  field flag `-f/-F/--field/--raw-field/--form/--input` implying POST) → `gh.api_write`;
  `glab api graphql` is a write with any field flag (like gh), a bare one is a read.
  Every other glab verb is **fail-closed**: only the read-only verbs stay ungated —
  `mr view|show|list|ls|diff|checkout|approvers|issues`, `issue view|show|list|ls`,
  `ci status|view|trace|list|ls|get|lint|config|artifact`, `release list|view|download`,
  `repo view|clone|list|search|contributors`, `variable get|list|export`, `auth status`,
  `config get|path`, `alias list`, a bare group with no verb (`glab mr`), the verb-less
  `version|check-update|whatsnew|completion|help`, and `-h/--help` before any other flag.
  The aliases `merge-request` (= `mr`), `incident|issues` (= `issue`) and `pipe|pipeline`
  (= `ci`) map onto the same lists. Two reads that print a credential are writes:
  `glab auth status -t/--show-token` and `glab config get` of any key containing `token` →
  `gh.api_write`. Update/close/reopen/rebase/delete, `ci run|retry|cancel|delete`,
  `release create|delete`, `repo delete|archive|fork|create`, `variable set|update|delete`
  and any unknown command or group (e.g. `glab label list`) raise `gh.api_write`. The chat
  gate refuses all of them.
- Git push options (GitLab reads them as instructions): `git push -o <opt>`,
  `--push-option <opt>`, `--push-option=<opt>`, `-o<opt>`, abbreviated `--push-o…` and bundled `-uo <opt>` forms, and `git -c push.pushOption=<opt>
… push` (key case-insensitive) are collected. `merge_request.merge_when_pipeline_succeeds`
  or `merge_request.auto_merge` (bare or with any value other than `=false`) → `pr.merge`,
  and so does `git --config-env=push.pushOption=<ENV> push` (the value is hidden). Any other
  push option keeps `git.push`/`git.force_push` but leaves `branch`/`branches` unset, so a
  branch-scoped allow rule can never cover it.
  `git config … push.pushOption …` that writes (set/add/unset, any scope, also
  `git config set`) → `gh.api_write`; reads (`--get*`, `get`, `--list`/`-l`, `list`) stay
  ungated. A push option hand-written into `.git/config` is not seen.
- Opaque shell in the chat: `floor-shell.opaque` (**ask**) covers `shell.opaque`. The
  opencode chat gate emits it for an opaque form (a nested shell, `eval`, `$(…)`, a wrapper prefix,
  inline interpreter code, a mutating `curl`/`wget`) and always cards it, even under `allow`; `deny`
  refuses it. The run hook emits it for a Bash/Task call it could not classify (a classifier
  exception, an unlexable `bash -c` string), where it asks like any other floor rule. See `docs/api/chat.md`.
- MCP / connector calls in runs (A28): `floor-mcp.read` (**allow**, its action's `auto` default) covers the hook's
  `mcp.read` (a read-only tool name) and `floor-mcp.write` (**ask**) its `mcp.write` (every
  other MCP tool outside ZibbyOS's own servers and the run's registry servers, and any MCP
  call the hook can't classify). Servers the operator registered and enabled in the ZibbyOS
  MCP registry keep the pre-A28 behaviour (not classified) — the registration is the trust
  decision (A28 amendment); the rules apply to A27 inventory servers and anything unknown.
  A Never-rule-like MCP tool name raises that rule's action instead (`pr.merge`, `payment`,
  `purchase`, `delete`, `deploy`, `send_email`). The intent carries `tool` and `scope` (the
  server id). See `docs/api/approvals.md` (_MCP / connector calls_) for the per-server
  exemption recipe.
- Publish / destroy CLIs in Bash (A28 amendment): `npm|pnpm|yarn publish`, `cargo publish`,
  `gem push`, `twine upload`, `docker|podman push` raise `deploy` (system rule
  `floor-deploy`, default **ask**; nothing auto-approves it, the ownership ledger never
  lifts it); `kubectl … delete`,
  `aws … delete-*|terminate-*|remove-*`, `aws s3 rb` raise `delete`; `jira issue create` /
  `jira create` raise `jira.create_issue`. A raw `curl -X POST|DELETE` is not caught.
- **No overlay.** No capability cell, mode or pause changes a decision: `push`, `githubWrite` and
  the other action rows decide, and a `pushBranches` entry only tightens. (ZIBBY approving its own
  parked approval is a separate rule, `autoApproves`, see `docs/api/autonomy.md`.)

**Removed layers.** Agents carry no `gates`, `requires_approval` or `gateRuleIds` (old agent
files that still have them load fine: the keys are ignored and dropped on the next write;
`PUT /api/agents/:id/gates` is gone). Departments carry no `tierDefault` (old department files
load fine, the key is dropped). The `POLICY.md` migration and `POLICY_DIR` are gone too.

## Rule schema (GateRule)

### MatchCondition (discriminated union)

```typescript
// A specific tool (MCP / bash / edit / ...)
{ type: "tool", tool: "bash" }

// An action with an optional branch qualifier
{ type: "action", action: "git.push", branch?: "main" }

// A numeric metric with a comparison operator
{ type: "threshold", metric: "purchase.amount", op: "gt", value: 1000 }

// A scope (e.g. files under a given directory)
{ type: "scope", scope: "apps/web/**" }

// A context (a free-form text pattern)
{ type: "context", context: "production" }
```

The `match` array is **AND**-ed — every condition must hold.

### Decision

| Value    | Behavior                                                       |
| -------- | -------------------------------------------------------------- |
| `allow`  | Silent allow, no record                                        |
| `notify` | Allowed, but recorded to the activity log                      |
| `ask`    | The run pauses, an `Approval` is created, waits for a decision |
| `deny`   | The run is terminated immediately (`interrupted`)              |

### Resolve (only for `ask`)

A resolver tree — `ask` without `resolve` is a validation error.

```typescript
{ type: "human" }                        // waits for the operator
{ type: "check", check: "ci-green" }     // waits for an automated check
{ type: "agent", agent: "reviewer" }     // waits for a reviewing agent
{ type: "all", all: [Resolve, ...] }     // ALL must say yes
{ type: "any", any: [Resolve, ...] }     // ANY one is enough
```

## GateEvaluatorService

**File:** `apps/api/src/gates/gate-evaluator.service.ts`

The only rule source is the floor (`PolicyStorageService.floor(at)`): the system rules computed
from the autonomy actions at the place plus the compiled push-branch rules. It knows nothing
about agents or departments.

### Rule priority

```
evaluateAt(action, at?)   = evaluate(floor(at), action)
evaluate(rules, action)   strictest matching rule wins (deny > ask > notify > allow; first on a tie)
```

`autoApproves(scope, at, intent?, gateAt?)` is the park sites' one question: not paused, the
capability `scope` is `auto` at `at`, and `intent` resolves `allow`/`notify` on the floor at
`gateAt` (silent, no activity record). The gate itself never reads a capability cell.

### Default decision

If no rule in any bucket matches → fail closed to `ask` (`resolve: human`).

### Fail closed

- No rule matches → `ask` (`resolve: human`), never `allow`.
- An unreadable `autonomy-actions.json` makes every action `manual` (deny), see
  `docs/api/autonomy.md`.
- A floor lookup that throws makes `evaluateAt` reject; every runner then fails safe to a deny.

### Evaluation

```typescript
evaluate(rules: GateRule[], action: IntendedAction): GateEvaluation
```

Returns `{ decision, ruleId?, resolve? }`. Every rule that actually fires (a real
decision, not the silent default allow) is recorded to the activity log as a
`gate-decision` entry, scoped to the active run via `AsyncLocalStorage`.

## Orchestrator delegation

Delegation (a subagent via the `Task`/Agent tool) runs inside one spawned `claude -p` process,
so the backend sees it only through the `PreToolUse` hook (matcher `Bash|Task`, see
`docs/api/extensibility.md`). The hook classifies a `Task` call as `{ action: "agent.delegate",
scope: <subagent_type>, context: <truncated prompt> }` and sends it through the same
`intent-request.json` protocol as Bash. The system rule `floor-agent.delegate` is computed from
the autonomy action `delegate` (default Automat = `allow`); the operator sets it on
`/governance/autonomy` (root, company, team or project). Agents carry no rules of their own, so
there is nothing to union over the delegation catalog: the orchestrator evaluates on the floor
alone, exactly like any other run.

## IntendedAction

What an agent/runner declares before every action:

```typescript
{
  action: string           // e.g. "git.push", "bash.execute", "file.edit"
  tool?: string            // MCP tool
  scope?: string           // path / namespace
  branch?: string          // git branch (for git actions); a push sets it only for one plain refspec
  branches?: string[]      // every destination of a push with no single branch; a branch rule matches any
  context?: string         // free-form context
  metrics?: Record<string, number>  // for a threshold match
}
```

## Gate API endpoints

```
GET  /api/gates/policy          the floor (root place) as locked rules
POST /api/gates/evaluate        one-off dry-run evaluation at the root place (body: { action })
```

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->
