# Run extensibility — Commands, MCP, Hooks, Project env/secrets

Four catalogs the operator uses from the UI to extend the environment of every
`claude -p` run. Shared pattern: **files are the source of truth** (a file-backed
store), and enabled entries are injected into the run at spawn time. The command
builder is `apps/api/src/runner/claude-run-command.service.ts`; the spawn engine
is `runner-core.ts`.

## Commands (`/api/commands`)

Custom Claude Code slash commands (`/<id>`) that downloaded skills/agents rely on
(e.g. `prompt-optimizer` references `/plan`). Claude Code discovers
commands only from files, and runs spawn with `--setting-sources ""`, so ZIBBY
ships them as a plugin.

- **Store:** `commands.storage.service.ts` (Markdown `<id>.md`, kebab-case
  frontmatter `description`/`argument-hint`/`allowed-tools`/`model`/
  `disable-model-invocation` + body).
- **Injection:** `command-materializer.service.ts` writes enabled commands as a
  ZIBBY-owned plugin at `<run sandbox>/zibby-commands/` (manifest
  `.claude-plugin/plugin.json`, name `zibby`), passed via `--plugin-dir`. They
  appear as `/zibby:<id>` and the Skill tool resolves a bare `/<id>`. Nothing is
  written into the client worktree. Per-run isolation. Fail-open.
- **allowedTools:** `Skill` is in the base allow-list so the model can invoke
  materialized commands. Confirmed in `claude-run-command.service.ts` —
  `Skill` (not `SlashCommand`) is the tool name the model uses to call a
  filesystem command, alongside its normal role of invoking catalog skills.
- **Usage (`usage` on `GET` list/detail):** `{ count, lastUsedAt?, since }` — the runs
  whose task has `/<id>` or `/zibby:<id>` at the start of a line (an agent run's prompt, a
  workflow phase's brief) while that command was materialized into the run's plugin. Counted in `ClaudeRunCommandService.buildClaudeCommand` (every
  agent run and workflow stage on claude builds there; an approval→resume replays the
  stored args and is not counted again). Not seen: a command the model invokes mid-run
  through the `Skill` tool (its `zibby:` namespace is shared with the operator's plugin
  of that name, so a name match would be unfaithful), and chat turns (the chat composer
  offers `~/.claude/commands` and the project's, not this registry). An unused command
  gets `{ count: 0, since }`. Deleting a command drops its counter.

## MCP servers (`/api/mcp-servers`)

> Restart durability: the bearer token the runs use for the loopback `zibby-kb` / `zibby-run`
> servers is persisted (`<dataDir>/.secrets/kb-run-token`, 0600; delete to rotate), and the
> approval hook / opencode plugin wait on a decision **file**, so runs and their pending
> approvals survive an API restart. MCP calls made while the API is down fail. See
> [runner.md](./runner.md).

<!-- 2026-11-17: built-in server descriptions now call the vault "mozek" (the operator's brain); no API change. -->

Connected MCP servers injected into **every** run (except `grantOnly` servers, which ride only runs that grant them; the root `.mcp.json` is NOT
wired in).

- **Operator token:** every write (`POST`, `PATCH`, `DELETE /api/mcp-servers/:id`, `PUT` /
  `DELETE …/credentials`) needs `x-zibby-operator-token` (`OperatorTokenGuard`, `401 { message }`
  otherwise); a stdio server's command runs inside every run. `GET`s stay open. In-process callers
  (system-row seeding, the runner) use the services and are not affected. See
  [approvals.md](./approvals.md#operator-token).

- **Store:** `mcp.storage.service.ts` (`{ id, type: stdio|http|sse, command?/args?/url?/headers?, enabled }`)
- **Per machine:** `enabled` is kept in `<data>/mcp-enabled.json`, never in the recipe file (a
  value there is ignored). A server without an entry is off; `POST` records the requested value.
  Migration: [automations.md](automations.md#persistence).
- **Built-ins** (`zibby-entities`, `zibby-kb`, `zibby-run`) need no recipe file and nothing writes
  one at boot; they are on by default, their URL always follows this process's `PORT`, and `DELETE`
  only resets them.
- `$HOME` / `${HOME}` in `command` and `args` is expanded at launch; recipes must not hold absolute
  user home paths (`pnpm check:recipes` rejects them).
- **Secrets:** gitignored `mcp-credentials.store.ts` (write-only `{ env?, headers?, authToken? }`,
  never read back or logged; the entity carries only the `hasCredentials` flag). Files are
  written `0600` in a `0700` directory; a write tightens an existing wider one.
- **Injection:** `buildMcpConfig()` merges enabled servers + secrets into
  `--mcp-config <json>`. A `grantOnly: true` server is injected only into runs whose
  `tools`/`toolGrants` reference it (heavy servers such as Playwright).
- **Exclusive servers:** a stdio server whose `args` carry `--user-data-dir` (and not
  `--isolated`) — a persistent browser profile allows ONE browser — is **exclusive**
  (`isExclusiveMcpServer` in `@zibby/contracts`); an explicit optional `exclusive: boolean`
  on the server overrides the detection either way. A stage or run whose agent `tools` name
  an exclusive server holds its in-memory lock (`McpExclusiveLocksService`) for its
  lifetime; the rest wait FIFO. See [workflows.md](./workflows.md) and [tasks.md](./tasks.md).
- **allowedTools:** each enabled server adds `mcp__<id>__*` (otherwise `dontAsk`
  would deny the MCP tool call; the bare `mcp__<id>` does not match).
- **Operator's own servers (A27):** a run whose `tools`/`toolGrants` name one of the
  operator's Claude Code servers (user scope or an enabled plugin, `docs/api/inventory.md`)
  gets it mounted like a `grantOnly` row; a registry row with the same id wins. See
  `docs/api/runner.md` (_Operator MCP servers in runs_).
- **Gate (A28):** calls to a registry server (a row here, enabled and granted) are not
  classified — registering it is the trust decision. Every call to any other server (A27
  inventory, unknown) goes through the approval hook as `mcp.read` (notify) or `mcp.write`
  (ask) — see `docs/api/approvals.md`.

**Health probe.** `POST /api/mcp-servers/:id/probe` (no body) is an explicit operator action — never
automatic, on page load or on a schedule — and needs the operator token like every other MCP write
(`401 { message }`); it starts the server's command. `McpProbeService` (`mcp-probe.service.ts`):

- **Response:** `200` `McpProbeResultSchema`:
  `{ ok, checkedAt, latencyMs?, serverInfo?: { name?, version? }, tools?: { name, description? }[], error? }`.
  A failed check is still `200` with `ok: false` and a short `error`; `latencyMs` (handshake only,
  not teardown) is set on success. Unknown id → `404`.
- **Resolution:** the same launch entry a run gets — `mcpLaunchConfig(server, creds)` from
  `mcp-launch-config.ts`, shared with the runner's `buildMcpConfig`, credentials from
  `McpCredentialsStore`.
- **stdio:** `spawn(command, args, { shell: false, detached: true })` in its own process group, env
  `agentBaseEnv(creds.env)` (operator/instance tokens stripped, as for a run), cwd a throwaway temp dir
  (a run uses its sandbox; a probe has none). The SDK `Client` does initialize →
  `notifications/initialized` → `tools/list` (first page) over a small own stdio transport. Stdout
  is capped at 4 MiB, stderr at 16 KiB. The child's group always gets `SIGTERM`, then `SIGKILL` after
  1 s, in a `finally`, on success, crash or timeout.
- **http / sse:** the SDK streamable-HTTP / SSE transport to the configured URL only, with the
  configured + secret headers; `redirect: "manual"` and any 3xx fails the check (a followed redirect
  would carry the secret headers), and a request to another origin is refused.
- **Bounds:** one 10 s wall-clock budget for the whole check.
- **Eligibility:** only what a run could use. A disabled server returns `ok: false` (recorded) and
  starts nothing. An exclusive server whose lock a run holds returns `ok: false` without recording it,
  so a busy server keeps its last good result. The built-in loopback rows (`zibby-entities`,
  `zibby-kb`, `zibby-run`) are probed like any http row with their stored run bearer; the probe
  sends no run id, so it lists their tools but never acts as a run.
- **Secrets:** every server-originated string (error, stderr excerpt ≤ 300 chars, tool names and
  descriptions, `serverInfo`) has the stored secret values (`env` / `headers` values, `authToken`)
  replaced with `***` before it is returned or persisted. Nothing is logged.
- **Persistence:** the last result goes to a gitignored runtime sidecar
  `<data>/mcp-state/<id>.json` (like the integrations sync sidecar),
  returned as optional `lastProbe` on `GET /api/mcp-servers/:id` only (not the list), and removed by
  the server's delete cascade.
- **UI:** the MCP detail page's _Health_ block (state dot + word, "checked …", latency, error,
  ghost _Check now_) and _Tools_ table read `lastProbe`.

## Hooks (`/api/hooks`)

Custom Claude Code lifecycle hooks (PreToolUse/PostToolUse/Stop/…) merged into
`--settings`.

- **Operator token:** every write (`POST`, `PATCH`, `DELETE`) needs `x-zibby-operator-token`
  (`OperatorTokenGuard`, `401 { message }` otherwise); a hook's command runs inside every run.
  `GET`s stay open; the runner reads the catalog through the service.

- **Store:** `hooks.storage.service.ts` (JSON `{ id, event, matcher?, command, timeout?, enabled }`).
- **Merge (Law 1 — approval-first is structural):** `buildSettings()` always
  inserts the locked approval hook **first** in `PreToolUse`, with a `Bash|Task`
  matcher (Fáze 2a: `Task` is delegation via the Agent tool — every handoff goes
  through the same intent-request protocol as destructive Bash, classified as
  `agent.delegate`). A custom hook with `event=PreToolUse` and a matcher on
  `Bash`/`Task`/an MCP tool (`mcp` in the matcher, or an empty matcher) is **dropped**. No stored hook can bypass
  or weaken the gate this way. Other events are added normally. Fail-open onto
  approval-only.
- **Usage (`usage` on `GET` list/detail):** `{ count, lastUsedAt?, since }` — the claude runs
  started with this hook in their `--settings` (enabled and not dropped by the gate check),
  counted in `ClaudeRunCommandService.buildClaudeCommand`. The engine fires hooks, ZibbyOS
  never sees a firing, so this is "runs with this hook", not "fired". opencode and
  read-only runs carry no custom hooks and are not counted. Deleting a hook drops its counter.

### Usage counters (hooks + commands)

`apps/api/src/shared/registry-usage.store.ts` — one JSON file per registry in the RUNTIME
data dir, `data/registry-usage/{hooks,commands}.json`, never the
recipe files: `{ since, entries: { <id>: { count, lastUsedAt, since } } }`. `since` is
stamped once (first read or write) and is the date counting began. Read-modify-writes are
serialized per file (shared by every store instance) and written atomically; a failing
write is logged and swallowed, so it never fails a run. No write route — `usage` is
response-only (`HookWithUsageSchema`, `CommandWithUsageSchema`) and never lands in a
recipe file.

## Per-project env/secrets (`/api/projects/:id/secrets`)

Env vars and secrets injected into a given project's runs (API keys, DB URLs).

- **Non-secret `env`** lives on the committed entity (`project.env`); **secrets**
  live in the gitignored `project-secrets.store.ts` (write-only, the entity
  carries only `hasSecrets`).
- **Injection:** the runner merges `project.env` + secrets (secrets win) into
  `RunSpec.env`; `runner-core.ts` spreads it into the child's `env` on both spawn
  and resume. ZIBBY's own keys (`ZIBBY_INTENT_DIR`) are applied **after** project
  env, so a project can't override them. Secrets are never logged (the core logs
  `command`/`cwd`, never `env`).

## Registry bindings (`/api/registries/bindings`) — ZB-11

Read-only, derived "Bound in" data for the `/system/registries/[kind]` screens
(skills, mcp, hooks, commands) and the department detail tabs (O-09 — no new FK,
no stored binding). `RegistriesService` computes, per kind, a `Record<id,
DepartmentId[]>`:

- **mcp:** read off each active agent's `tools`/`optionalTools` — an entry equal
  to the server id, `mcp__<id>`, or prefixed `mcp__<id>__` counts as a grant; the
  bound departments are the distinct `departments` entries of every such agent.
- **skills / hooks / commands:** these three carry no per-agent reference at
  all — every enabled one is materialized into **every** run (see the Commands
  and Hooks sections above, and `claude-run-command.service.ts`'s `buildCatalog`
  for skills). Their honestly-derived binding is therefore "every department with
  at least one active employee", not a per-item subset.

A single cross-cutting endpoint (rather than a computed field added to each of
the four entity schemas) — see `registry-bindings.schema.ts`'s docblock.

### Department usage (`GET /api/departments/:id/usage`)

Served by `RegistriesController` (`registriesContract.getDepartmentUsage`). A pure read
of what one department's agents and workflows reference, with who uses each:

```ts
{
  skills: { id: string; agentIds: string[]; workflowIds: string[] }[];
  mcp: { id: string; agentIds: string[]; workflowIds: string[] }[]; // workflowIds always []
  automations: {
    id: string; name?: string; enabled: boolean;
    via: "agent" | "workflow" | "department"; targetId: string;
  }[];
}
```

- **skills:** the `phases[].skills` of the department's workflows (`Workflow.department`);
  `agentIds` are those phases' `agent`s. Skills materialized into every run are not
  listed (use the bindings above).
- **mcp:** servers granted to the department's active agents (same grant rule as the
  bindings); `agentIds` are the granting agents.
- **automations:** automations whose target is a department agent or workflow, or a
  `task` automation whose @-target is one of those or the department itself.

Hooks and commands have no per-agent reference, so they are not part of it.
Integrations stay on `GET /api/departments/:id/roster`. An unknown id returns empty
lists (no 404).

## External skills (`/api/skills/external`)

Skills installed from a public GitHub repo (`apps/api/src/external-skills/`).
Only `https://github.com/<owner>/<repo>` URLs are accepted (optionally `.git` or
`/tree/<ref>/<path>`). A `/tree/<ref>` URL clones that branch/tag (stored as
`source.ref`) and scans only `<path>`; a raw commit sha is rejected by git → 502.

- `POST /api/skills/external/scan` `{ url }` — shallow-clones the repo into a temp
  dir (always deleted), lists every folder holding a `SKILL.md` with
  `conflict: true` when its id is already taken or repeats an earlier candidate
  in the same repo (only the first of a repeated id is installable).
- `POST /api/skills/external` `{ url, paths }` — installs the chosen folders into
  `data/skills-external/<id>/` (never copied, at any depth and in any letter case: symlinks, `.git`,
  `node_modules/`, `.claude/`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`) and
  records provenance (`owner`, `repo`, `path`, pinned `sha`, folder `treeSha`) in
  `data/external-skills.json`.
- Errors: 400 bad URL, 409 id taken (own or external), 422 no `SKILL.md` / unknown
  path, 502 git failed.

- `POST /api/skills/external/:id/sync` — checks one skill: `git ls-remote` of its
  repo/ref sets `checkedAt` + `latestSha`; same sha → done. Otherwise it clones and
  compares the folder's tree: same tree → only `sha` moves; new tree → the folder
  is replaced (temp + rename), `sha`/`treeSha`/`updatedAt` move and a
  `skill-updated` activity entry is recorded (shown in the briefing's "did for
  you"). Folder gone upstream, a new `SKILL.md` that no longer parses or a failed
  copy → previous copy kept, not reported as updated, 200 with `source.lastError`
  (`"skill folder missing upstream"` / `"invalid SKILL.md upstream: …"` /
  `"copy failed: …"`). A sync re-copies with the current filter, so a copy from
  before the filter is cleaned on its next tree change.
  Unreachable repo → copy kept, `lastError` set, 502. 404 = not an installed
  external skill. `latestSha !== sha` means an update is pending.
- `POST /api/skills/external/sync` — the same for every external skill, one clone
  per repo + ref; a failing repo never stops the rest. Returns
  `{ checked, updated: id[], failed: id[] }`. A record whose stored URL no longer
  parses is listed in `failed` with `lastError`.
- The system automation `external-deps-update` ("Aktualizace externích
  závislostí", target `external-skills-sync`, cron `0 4 * * 1`, enabled) runs the
  the check weekly, but it never installs changed content: a skill whose upstream tree
  changed keeps its installed copy (`sha`/`treeSha` unchanged), gets `latestSha` set to
  the new commit (so the UI shows the update as pending) and one
  `skill-update-available` activity entry naming both shas per new upstream commit.
  The operator applies it with the per-skill sync or the "sync all" route, both of which
  install. Its ref is `external-skills:<updated count>`, always 0.
- `GET /api/skills/external/:id/usages` — workflows whose phases name the skill
  (`phase.skill`): `[{ workflowId, name, phaseIds }]`.
- `POST /api/skills/external/:id/uninstall` `{ workflows }` — a map
  `workflowId → "workflow" | "step"`. Every using workflow needs a decision
  (missing → 409, message lists them). `"workflow"` deletes it; `"step"` drops the using phases
  (`removePhase`: the next phase inherits `consumes`, a loop whose `to` was the
  phase is dropped with its `qualify`, a `then` falls back to `"fail"`, a
  `driftTo` is removed). Every edit is validated first: an invalid result (no
  phases left, a dangling output sink, …) → 422 naming the workflow, nothing
  changed. Then the folder and the `external-skills.json` record are removed →
  `{ id }`. Own skill / unknown id → 404. Runs under the external-skills lock.

`GET /api/skills` / `GET /api/skills/:id` return external skills next to own
ones, with a `source` field. They are read-only: `PATCH`/`DELETE` → 409. A broken
external folder is logged and left out of the list. `SKILL.md` frontmatter is
parsed YAML-only (gray-matter's JS engine is disabled — repo content is untrusted).

UI (`/system/registries/skills`): the header has "Přidat z repozitáře" (paste a
URL, "Načíst" scans, tick candidates; a conflicting id is disabled with the
reason) and "Synchronizovat vše" (toast with checked/updated/failed counts). An
external row shows the owner, last update and an "update available" badge. Its
detail page is read-only: "Zkontrolovat aktualizace" runs the single sync and
"Odinstalovat" opens a dialog that asks per using workflow "Smazat celý workflow"
/ "Odebrat jen krok" before it submits.

## Skill storage layout

Own skills live at `<recipes>/skills/<id>/SKILL.md` (Claude Code skill layout; the folder may hold references/scripts, and deleting a skill removes the folder). On-disk frontmatter: `name` = the id, `title` = display name, `description`, plus `glyph`/`category`/`requires_approval`/`risk`; the API `Skill` keeps `name` (display) and `desc`, mapped on read/write. The old flat `skills/<id>.md` is no longer read. All skill injection (workflow phases, agent task targets, chat `skillIds`) goes through `apps/api/src/skills/resolve-skills.ts` (own + external, unknown id = `SkillNotFoundError`, a repeated id is injected once at its first position).

## Data directories / env knobs

| Store           | Dir (env override)                                  | Git        |
| --------------- | --------------------------------------------------- | ---------- |
| Commands        | `data/commands`                                     | committed  |
| MCP servers     | `data/mcp-servers`                                  | committed  |
| MCP credentials | `data/mcp-credentials`                              | gitignored |
| MCP last probe  | `data/mcp-state`                                    | gitignored |
| Registry usage  | `data/registry-usage`                               | gitignored |
| Hooks           | `data/hooks`                                        | committed  |
| Project secrets | `data/project-secrets`                              | gitignored |
| External skills | `data/skills-external`, `data/external-skills.json` | committed  |
