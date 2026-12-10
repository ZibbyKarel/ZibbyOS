# Gate policy engine

The gate system is a **structural** safety layer — every agent intent is evaluated
before it executes. It is not config, and it cannot be turned off by conversation.

## One list of global rules, plus an agent's own

### 1. Global rules (`gate-rules.json`)

```
GET    /api/gate-rules           list every rule (computed rules flagged `system: true`)
POST   /api/gate-rules           add a rule
PUT    /api/gate-rules/:id       edit a rule in place (409 for a computed rule)
DELETE /api/gate-rules/:id       remove a rule (409 for a computed rule)
```

Every write (`POST`/`PUT`/`DELETE`) needs the operator token (`OperatorTokenGuard`, 401
otherwise); in-process writers of `GateRulesStorageService` (e.g. an approved pattern
proposal) are not affected.

File: `gate-rules.json` at the API data root (`GATE_RULES_DIR` overrides it). It holds
only the **operator's own rules** (custom and department-tagged). `list(at?)` puts the
**computed rules** in front of them. A rule (`GlobalGateRule`) is a `GateRuleInput` plus
`id`, an optional `name`/`desc`, an optional `department` and the derived `system` flag.

- **System rules are computed from the autonomy actions** (todo-32). `SYSTEM_RULES`
  (`libs/contracts/src/gates/system-rules.ts`, ids `floor-*`, kept stable because approvals
  and activity reference them) supplies id, name, desc and match. The decision is that of
  the rule's action (`ACTION_OF_RULE`) at the place, `actionDecision(resolveActionLevel(…))`:
  `manual` → `deny`, `semi` → `ask` (human), `auto` → `allow`. `notify` is no longer
  produced. In runs, `allow` and `notify` behave the same: both proceed, and both record a
  `gate-decision` when a rule fired. The stored `SYSTEM_RULES.decision` is only the fallback
  when no `AutopilotService` is injected (bare unit tests). See `docs/api/autopilot.md`
  (_Autonomy actions_) for the actions, the resolution and the raise check.
- **Push branches.** Each `pushBranches` entry compiles to one more floor rule,
  `floor-git.push.branch-<branch>` with every character outside `[a-zA-Z0-9._-]` turned
  into `_` (cut to 120 characters). When two branches sanitize alike (`a/b`, `a_b`), the
  later one gets a `-2`, `-3`, … suffix, so neither entry is lost. Its match is
  `{ action: git.push, branch }` and its decision is the entry's level. It sits in the floor
  next to `floor-git.push`, where the strictest match wins, so a branch entry can only
  tighten a push. `push: manual` with `main: auto` still denies a push to main.
- **Place.** `list(at)`, `PolicyStorageService.floor(at)` and the evaluator's
  `floor` / `rulesForAgent` / `rulesForAgentInDepartment` / `evaluateForOrchestrator` take an
  optional `at` (one place or several). No place is the root, and several places take the
  strictest. `autopilotDecides` reads the floor at `context.at`. `AutopilotService.actionAt(ref,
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
  - channel triage, whose `evaluateReply` passes the same place to `gateRules.list(at)`
    and `floor(at)`. Otherwise the root copy in its non-floor bucket would beat a
    project's raise. An unreadable account or project gives the strictest. A personal
    account's item attributed to a project it does not serve gets the stricter of the root
    and that project;
  - the budget guard (`spend-past-cap`, record-only), at the task's project via
    `AutopilotService.actionAt`, so a team's company counts too.

- **Untagged rules apply to every run.** `PolicyStorageService.floor(at)` serves them as
  the locked `source: "system"` bucket the evaluator has always called "the floor".
  Within that bucket the **strictest** matching rule wins, so their order doesn't matter.
- **Computed rules are read-only here.** `update`/`remove` of a system id or a
  `floor-git.push.branch-*` id throws `SystemGateRuleError`, which is a 409 over HTTP. That
  closes the tokenless `PUT /api/gate-rules/floor-pr.merge` loosening: the decision is
  set in the autonomy levels, whose raise needs the operator token. A stored copy of a
  computed id, or of a retired starter id (`RETIRED_RULE_IDS`: `gr-merge`, `gr-deploy-work`,
  `gr-big-purchase`, `gr-feature-push`, `gr-push-main`), is ignored on every read and dropped
  on the next write. An older build that re-adds them changes nothing, and
  `autonomy-actions.json` stays the truth. Nothing is seeded: a fresh install starts with
  an empty operator list, and the starter catalog is gone.
- **Department-tagged rules** form the department bucket (see _Per-department bucket_
  below) and are not part of the global bucket. Order matters there (first match wins).
- `/governance/gates` (tab „Přehled pravidel“) is a **read-only overview**. Every rule is a
  badge (name + glyph) in a decision column of a matrix (deny / ask / notify / allow); the
  "Global rules" row holds them all with the system rules at their computed root decisions,
  and project rows inherit them (plus the project's `autonomy_policy.always_ask` verbs in the
  ask column). Badges only explain (tooltip); there is no editor, add or delete on the page.
  A line and a top-right link („Nastavit v Úrovních autonomie“) send the operator to
  `/governance/autonomy`, where the action levels behind the system rules are set. The
  `/api/gate-rules` CRUD for operator (custom and department) rules stays for API callers;
  the web no longer has mutations for it. On an operator rule, a decision of **allow** is how
  it is switched off: it still matches, so the fail-closed `ask` never kicks in, and own or
  department rules can still harden it.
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
  branch-scoped allow rule (autopilot's own-branch push included) can never cover it.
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
  `floor-deploy`, default **ask**; autopilot never covers it, the ownership ledger never
  lifts it); `kubectl … delete`,
  `aws … delete-*|terminate-*|remove-*`, `aws s3 rb` raise `delete`; `jira issue create` /
  `jira create` raise `jira.create_issue`. A raw `curl -X POST|DELETE` is not caught.
- **Autopilot overlay** (`docs/api/autopilot.md`). While ZIBBY isn't paused and its mode is
  `auto`, a matching `ask` from `floor-gh.pr_comment` (when its class's capability cell is `auto`
  at that place), or from `floor-git.push`
  onto a `zibby/*` branch (or, approval side only, the operator's own PR head), resolves as `notify` with `via: "autopilot"`. The overlay applies only to these locked
  system rules and never touches the stored file. Own and department rules, and every
  other global `ask`/`deny`, still win through the strictest-bucket pick.
- Agents and skills can carry `gateRuleIds: [...]` naming rules by id. This is
  **composed on the client** only, and the evaluator never reads `gateRuleIds`.

**Migration.** The legacy `POLICY.md` migration and `POLICY_DIR` are gone. The decisions it
carried over long ago already sit in `gate-rules.json`, which the one-shot autonomy-actions
migration reads (`docs/api/autopilot.md`).

### 2. An agent's own rules

Defined in the agent's frontmatter (`gates: [...]`):

```yaml
gates:
  - match:
      - type: action
        action: git.push
        branch: main
    decision: ask
    resolve:
      type: human
```

An agent's own rules are their own bucket (first match wins inside it). They can
harden the global rules, never weaken them: the strictest bucket decides. If an own
rule would weaken a **system** rule for the same action, the write fails with
`PolicyViolation` (422).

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

Pure with respect to entities — it reads only the global rules (the "floor" bucket,
via `PolicyStorageService`), the department-tagged rules (NS2 F3a, via
`GateRulesStorageService`, read-only) and whatever rules a caller hands it, so it
has no dependency on the agents store.

### Rule priority

```
rulesForAgent(input, at?)                        = [...ownRules(input), ...floor(at)]
rulesForAgentInDepartment(input, department?, at?) = [...ownRules(input), ...departmentRules(department), ...floor(at)]
```

Matching buckets the list into own / department / floor. Own and department take the
first match inside the bucket, and the floor (the global rules) takes its strictest
match. Then the **strictest** bucket winner decides (`deny > ask > notify > allow`), so
an agent or a department rule can harden the global rules, never weaken them.
`departmentId` absent degrades to exactly the two-bucket `rulesForAgent` result.

An agent sits in several departments (`agent.departments`, e.g. `builder` = dev, rel, ops,
inc, sec). `evaluateInDepartments(input, departmentIds, action, at?)` evaluates the intent
once per department (own + that department's bucket + floor, exactly as a single-department
agent was) and keeps the **strictest** result; no departments = own + floor. Every
department's catalog rules and `tierDefault` therefore still apply to a shared agent — one
department's catch-all can never shadow another's stricter rule, and the result is never
looser than for any single department it sits in. `autopilotDecides(action, agents,
departmentIds, context)` likewise requires the overlay to win for every agent in every
department.

### Per-department bucket (NS2 F3a)

`departmentRules(id)` = every catalog rule tagged `department === id`
(re-sourced `source: "department"`, never locked), plus the department's static
tier-default catch-all from `DEPARTMENT_TIER_DEFAULT` (contracts): all `null`
except `incident → ask` (its mandate IS Tier-3 surface-and-wait), appended as a
`{type: "context", context: "*"}` rule. The bucket applies **only** to runs of
units owned by that department — the acting department derives from the owned unit
(every entry of `agent.departments` for a non-orchestrator agent run, strictest across them,
`workflow.department` for a workflow stage), never from the task
classification. Out of scope by decision: `evaluateForOrchestrator` (the
orchestrator is synthetic/unowned) and the floor-only call sites
(agent-proposal, task-scheduler budget guard). There is no write-time 422 for a
weakening department-tagged catalog rule (the evaluator sits downstream of the
gate-rules module; injecting it back would cycle) — `matchOnce`'s
strictest-of-buckets makes a weakening rule inert at eval time, which is the
actual security boundary.

### Default decision

If no rule in any bucket matches → fail closed to `ask` (`resolve: human`).

### Unreadable rules fail closed

A missing `gate-rules.json` is a fresh install: no operator rules, the computed system
rules only. A file that exists but can't be read, isn't a JSON array, or holds a single
invalid rule is **corrupt**: `GateRulesStorageService.list()` serves the computed rules plus
one computed catch-all `floor-gate-rules-unreadable` (`context: "*"`, `ask`, `resolve:
human`) in place of the stored rules, and logs the reason once per failure state. It sits
in the strictest-wins global bucket, so every action asks unless a system rule already
denies it; the Autopilot overlay never lifts it (not on its allowlist), and the chat gate,
channel replies and `autopilotDecides` all see it. `create`/`update`/`remove` throw
(`GateRulesUnreadableError`, a 500 on the gates page) so the corrupt file is never
overwritten; fix or delete it by hand. The list endpoint still answers, showing the
catch-all with the reason in `desc`.

A department lookup that **errors** (the catalog or the department store, not a
department that doesn't exist) also fails closed: `departmentRules` returns a single
locked catch-all `ask` (`department-unreadable-<id>`) for that department. Caveat: a
department file that exists but doesn't parse still reads as "no such department" (the
entity store maps corrupt to not-found), so its `tierDefault` is skipped.

`evaluateForOrchestrator` seeds its strictest-of fold with `allow`; that seed never decides
anything (the loop always runs for the orchestrator, `matchOnce` never returns below `ask`
on no match, and only a strictly stricter result replaces it), it only drops the `ruleId`
when every agent's result is a matched `allow`.

### Evaluation

```typescript
evaluate(rules: GateRule[], action: IntendedAction): GateEvaluation
```

Returns `{ decision, ruleId?, resolve? }`. Every rule that actually fires (a real
decision, not the silent default allow) is recorded to the activity log as a
`gate-decision` entry, scoped to the active run via `AsyncLocalStorage`.

### `validateHardenOnly`

Called on `PUT /api/agents/:id/gates` (replacing an agent's own rules):

- Walks every proposed rule against the built-in system rules (not the operator's
  own global rules: a broad scope-only `notify` would otherwise reject every unrelated
  agent `allow`; the runtime strictest-of-buckets still covers all of them)
- If a rule would weaken a system rule for the same action → `PolicyViolation`

## Orchestrátorská delegace — strictest union (Fáze 2)

Delegace (subagent přes `Task`/Agent tool) probíhá uvnitř jednoho spawnutého
`claude -p` procesu — backend nevidí jednotlivé handoffy jinak než přes
`PreToolUse` hook s matcherem `Bash|Task` (viz `docs/api/extensibility.md`).
Hook klasifikuje `Task` volání na intent `{ action: "agent.delegate", scope:
<subagent_type>, context: <zkrácený prompt> }` a pošle ho stejným
`intent-request.json` protokolem jako Bash. Systémové pravidlo
`floor-agent.delegate` se počítá z autonomní akce `delegate` (výchozí Automat =
`allow`); operátor ji nastavuje na stránce `/governance/autonomy` (na kořeni, firmě,
týmu nebo projektu), nebo přidá přísnější globální pravidlo (`gate-rules.json`,
`action: agent.delegate`), které se okamžitě uplatní.

Protože delegovaný subagent běží pod identitou orchestrátoru (`AgentRunnerService.
evaluateIntent` resolvuje pravidla podle `rec.agentId`, což je `ORCHESTRATOR_ID`),
subagentovo vlastní zpřísnění (`gates`/`requires_approval`) by se jinak ztratilo.
Mitigace: `ClaudeRunCommandService.buildClaudeCommand` vrací `catalogAgentIds` —
id všech agentů v kurátorovaném `--agents` katalogu (bez skillů) — persistované
na run recordu (`AgentRunRecord.catalogAgentIds`, interní pole, není v HTTP
kontraktu). Pro orchestrátorský běh `evaluateIntent` vyhodnotí akci přes
`GateEvaluatorService.evaluateForOrchestrator(orchestrator, catalogAgents, action)`:
zvlášť pro orchestrátora a pro KAŽDÉHO katalogového agenta (vlastní pravidla +
floor), a vrátí **nejpřísnější** rozhodnutí napříč množinou (`deny > ask > notify

> allow`). Zaloguje/zaznamená se jen výsledné rozhodnutí (ne jedno per agenta).
Neorchestrátorský běh je beze změny (`rulesForAgent`+`evaluate`, jako dřív).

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
GET  /api/gates/policy          the global (untagged) rules as the locked floor bucket
POST /api/gates/evaluate        one-off dry-run evaluation (for testing/debugging)
GET  /api/agents/:id/gates      an agent's inherited (floor) + own rules
PUT  /api/agents/:id/gates      replace an agent's own rules (validateHardenOnly)
```

## Legacy backwards compatibility

`requires_approval: true` in frontmatter with no `gates` deserializes to a single
catch-all rule:

```typescript
{
  id: "legacy-requires-approval",
  source: "agent",
  locked: false,
  match: [{ type: "context", context: "*" }],
  decision: "ask",
  resolve: { type: "human" }
}
```
