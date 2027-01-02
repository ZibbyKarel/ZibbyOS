# API — Overview

**Stack:** NestJS + ts-rest + Zod
**Port:** 3333 (default, overridable via `PORT`)
**Entry point:** `apps/api/src/main.ts`
**Root module:** `apps/api/src/app.module.ts`
**OpenAPI docs:** `http://localhost:3333/docs` (swagger-ui-express, generated from the contracts)

## Bootstrap

`main.ts` does the following on startup:

1. Creates the NestJS app from `AppModule` with `bodyParser: false`, then registers only the JSON parser (5 MB); form-encoded bodies are never parsed.
2. Enables CORS — allowed origins come from `CORS_ORIGIN` (comma-separated, default `http://localhost:3000`).
3. Generates an OpenAPI document from the ts-rest contracts (served at `/docs` only — not a source of truth).
4. Arms `app.enableShutdownHooks()` so every service's `onModuleDestroy` fires on `SIGTERM` (run runners only stop their tailers and let go of their children — shutdown never kills a run) — under `ts-node-dev --respawn` and launchd a restart is a signal, not an `app.close()`.
5. Installs a process-level `unhandledRejection` logger — a long-running channel daemon (IMAP/Slack/…) can reject a promise outside any `await` the app controls, so this is the floor that keeps the process from dying silently on a stray library rejection (Law 5: always answerable).
6. Optionally arms a `SIGUSR2` heap-snapshot trigger (`HEAP_SNAPSHOT_ON_SIGUSR2=1`) for diagnosing memory leaks on the compiled production process.
7. Listens on `process.env.PORT ?? 3333`, on `127.0.0.1` and `::1` unless `ZIBBY_API_HOST` names another address (`docs/api/instance-auth.md`).

## Modules (41 feature modules)

Imports in `AppModule`, in the order they're registered:

| Module                    | File                                   | Responsible for                                                                                                                                                                                                          |
| ------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LoggingModule`           | `shared/logging/`                      | `LoggerService`, `TraceContextService`                                                                                                                                                                                   |
| `SystemModule`            | `system/system.module`                 | File-backed runtime system config (`system-config.json`) + policy floor                                                                                                                                                  |
| `DownloadsModule`         | `downloads/downloads.module`           | File hoster downloads: proposals, queue, transfers                                                                                                                                                                       |
| `PinsModule`              | `pins/pins.module`                     | Quick-launch pins (`pins.json`)                                                                                                                                                                                          |
| `ActivityLogModule`       | `activity/activity-log.module`         | Append-only audit log                                                                                                                                                                                                    |
| `ActivityViewModule`      | `activity-view/activity-view.module`   | RightRail live-log display config (which activity groups show/group/hide)                                                                                                                                                |
| `AgentsModule`            | `agents/agents.module`                 | Agent CRUD + run dispatch                                                                                                                                                                                                |
| `SkillsModule`            | `skills/skills.module`                 | Skill CRUD                                                                                                                                                                                                               |
| `ProjectsModule`          | `projects/projects.module`             | Projects, categories, matching                                                                                                                                                                                           |
| `CompaniesModule`         | `companies/companies.module`           | Company registry CRUD (client/org records)                                                                                                                                                                               |
| `WorkflowsModule`         | `workflows/workflows.module`           | Workflow CRUD + orchestration                                                                                                                                                                                            |
| `LoopsModule`             | `loops/loops.module`                   | Loop engine (maker/verifier cycle)                                                                                                                                                                                       |
| `ApprovalsModule`         | `approvals/approvals.module`           | Approvals (all kinds)                                                                                                                                                                                                    |
| `ArtifactsModule`         | `artifacts/artifacts.module`           | Durable artifact provenance registry                                                                                                                                                                                     |
| `GateRulesModule`         | `gate-rules/gate-rules.module`         | Global gate-rule catalog                                                                                                                                                                                                 |
| `MemoryModule`            | `memory/memory.module`                 | Vault CRUD, grounding, search                                                                                                                                                                                            |
| `RunRecorderModule`       | `memory/run-recorder.module`           | Records run outcomes into the vault                                                                                                                                                                                      |
| `ActivityRecorderModule`  | `activity/activity-recorder.module`    | Maps business events → activity entries                                                                                                                                                                                  |
| `BriefingModule`          | `briefing/briefing.module`             | Briefing generation                                                                                                                                                                                                      |
| `AutomationsModule`       | `automations/automations.module`       | Cron/event triggers                                                                                                                                                                                                      |
| `IntegrationsModule`      | `integrations/integrations.module`     | Channel adapters, credentials                                                                                                                                                                                            |
| `HooksModule`             | `hooks/hooks.module`                   | Custom Claude Code hook catalog, merged into every run's `--settings`                                                                                                                                                    |
| `McpModule`               | `mcp/mcp.module`                       | MCP server catalog + credentials                                                                                                                                                                                         |
| `CommandsModule`          | `commands/commands.module`             | Custom slash-command catalog, materialized into a run's working tree                                                                                                                                                     |
| `MandateModule`           | `mandate/mandate.module`               | The operator's autonomy scope                                                                                                                                                                                            |
| `ChannelsModule`          | `channels/channels.module`             | Heartbeat watcher, triage, channel item store                                                                                                                                                                            |
| `MachineModule`           | `machine/machine.module`               | Controlling the machine directly (file ops), gated behind the approval floor                                                                                                                                             |
| `MonitorsModule`          | `monitors/monitors.module`             | CI/CD monitor adapters (GitHub CI) + alert dispatch                                                                                                                                                                      |
| `HealthModule`            | `health/health.module`                 | Health check endpoint                                                                                                                                                                                                    |
| `DepartmentsModule`       | `departments/departments.module`       | Department-federation registry (Dev/Ops/Security/Release/Incident/Research/Comms/Arch) + status                                                                                                                          |
| `SelfModule`              | `self/self.module`                     | Is the ZIBBY install repo itself up to date (top-bar freshness)                                                                                                                                                          |
| `SelfKnowledgeModule`     | `self-knowledge/self-knowledge.module` | Composes the self-knowledge note from agents, workflows, gate rules, the vault, and graphify's `GRAPH_REPORT.md`                                                                                                         |
| `LimitsModule`            | `limits/limits.module`                 | Rate-limit reading, budget display                                                                                                                                                                                       |
| `LimitResumeModule`       | `limits-resume/limit-resume.module`    | Resumes runs paused on a rate limit                                                                                                                                                                                      |
| `EventsModule`            | `events/events.module`                 | Single multiplexed SSE endpoint (`GET /api/events`)                                                                                                                                                                      |
| `BudgetModule`            | `budget/budget.module`                 | Budget ledger, spend tracking                                                                                                                                                                                            |
| `ChatModule`              | `chat/chat.module`                     | Chat-first conversation (streaming claude session, SSE, MCP tools)                                                                                                                                                       |
| `SpeechModule`            | `speech/speech.module`                 | Thin HTTP proxy to the local `speakd` TTS daemon                                                                                                                                                                         |
| `TasksModule`             | `tasks/tasks.module`                   | Task creation, scheduling, and the unified `/api/tasks/runs/*` run surface                                                                                                                                               |
| `AttachmentSetRefsModule` | `tasks/attachment-set-refs.module`     | Phase 116b: no-cycle contributor registry for `TaskSchedulerService`'s 24h attachment orphan sweep — the seam that lets it read `AutomationsStorageService` without `TasksModule` importing `AutomationsModule` directly |

`ConfigModule.forRoot({ isGlobal: true })` (from `@nestjs/config`) loads `.env` and is registered first, ahead of these 41.

Two smaller modules are not registered at the app root because they're shared submodules imported by their consumers instead of standalone features: `GatesModule` (`gates/gates.module` — the pure gate-evaluation engine + locked `POLICY.md` floor, imported by `AgentsModule`, `ChannelsModule`, `WorkflowsModule`, `TasksModule`) and `ClaudeRunModule` (`runner/claude-run.module` — the `claude -p` command builder shared by all three runners).

## Shared infrastructure (shared/)

### LoggerService + TraceContextService

- `LoggerService` provides `child(name)` → a `ScopedLogger` prefixed with the module name.
- `TraceContextService` keeps `traceId` and `runId` in `AsyncLocalStorage` — every log line and activity entry is automatically correlated.
- Log level: `LOG_LEVEL` env var (debug / info / warn / error).

### FileStorage

- `file-storage/file-utils.ts` — `resolveSafeFile`, `writeFileAtomic`, `ensureDir`, `safeJson`.
- `file-storage/file-lock.ts` — `withPathLock(path, fn)` for a per-file mutex (in-process). Reentrant via `AsyncLocalStorage`: a nested call on the same key from the same async chain runs inline instead of deadlocking, so a caller-level lock can safely wrap a store method that locks the same key underneath.
- `file-storage/entity-file-store.ts` — `EntityFileStore` subclasses get `updateEntity(id, mutate)` (atomic get→mutate→write, keyed on the resolved file path) and `createEntity(id, factory)` (atomic create-if-absent, returns `null` on conflict) on top of the locked `writeEntity`.
- `data-dir.ts` — resolves the four roots (`<data>`, `<recipes>`, vault, generated); a lock file prevents a second instance (in-process only — launchd guarantees a single instance via its Label).

### SSE (Server-Sent Events)

- `shared/sse/` — streams log chunks to the client without a WebSocket.
- `events/events.controller.ts` exposes the single multiplexed `GET /api/events` endpoint (see `docs/api/events.md`), the concrete implementation of the "SSE for live streams, polling for state" DNA rule.

## Data directory

Four roots, resolved in `apps/api/src/shared/data-dir.ts`. See `docs/architecture.md` → Persistence for the full table.

- `<data>` = `~/Library/Application Support/ZibbyOS/data` (runs, approvals, locks, credentials; local only)
- `<recipes>` = the machine config's `recipesPath` (Settings → Runtime → Recipes repository; fixed at first read, a change needs a restart; not inside the data or install root) → `ZIBBY_RECIPES_DIR` → `~/Documents/AI/ZibbyOS/recipes` (a symlink to the `zibby-recipes` clone, if it is a directory) → legacy `~/AI/ZibbyOS/recipes` (boot WARN) → `<data>`. Layout: `agents/` and `skills/` at the root (Claude Code plugin layout), every other kind under `zibbyos/<kind>/` (`recipesDir()`); the iCloud fallback is gone; boot logs an ERROR (`shared/legacy-recipes-layout.ts`, read-only) when the root still has the old flat layout. With no checkout, primary boot clones the configured remote (else `ZIBBY_RECIPES_REPO`, default `git@github.com:ZibbyKarel/zibby-recipes.git`) before the app is created: into a configured `recipesPath` when it holds no file, otherwise (default layout only) into `~/Workspace/zibby-recipes` with `~/Documents/AI/ZibbyOS/recipes` symlinked to it when that path is missing (never replaces anything; a failed clone leaves nothing; status `cloned`, restart to load). See "Recipes sync" below.
- vault = `~/Documents/AI/Vault`
- generated = `~/Documents/AI/Generated`

Test isolation: `ZIBBY_DATA_DIR` repoints `<data>` (and `<recipes>`, unless `ZIBBY_RECIPES_DIR` is set).

### Recipes sync

Two-way sync of the recipes checkout with `origin/main` (`recipes-sync/`): at primary boot, every 5 minutes and via `POST /api/system/recipes-sync` (operator token); one shared run at a time, never in an isolated root or on a secondary instance, only when the checkout is its own repo root on `main`.

1. An unfinished rebase/merge → `conflict`, nothing touched.
2. Local changes (untracked included, never `worktrees/`, `.DS_Store`, `__pycache__`) are committed unless a file changed in the last 60 s (`pending`), `check:recipes` (in-process, `recipes-sync/check-recipes.ts`) reports problems, or an added line looks like a secret (`blocked`; the value is never echoed).
3. Fetch, then rebase on `origin/main` (conflict → `rebase --abort`, local commits kept) or fast-forward; the check runs again.
4. When shipped files changed and the version was not already bumped, a separate commit bumps the patch version in `.claude-plugin/plugin.json` and `marketplace.json`; then `push origin HEAD:main` (no force). A rejected push drops the bump and retries (3 attempts).

With a blocked or pending tree the run still fetches and does a fast-forward git accepts. `GET /api/system/recipes-status` (local only) returns path, remote, branch, head, uncommitted / unpushed / behind, `state` (`clean|pending|dirty|unpushed|behind|conflict|blocked|error|not-configured`), problems, last sync and error; the last result is kept in `<data>/recipes-sync.json`. `PUT /api/machine/config` takes `recipesPath` / `recipesRemote` only with the operator token; the remote must be `https://` or ssh without embedded credentials and is applied with `git remote set-url origin` at the next sync. Guards: `docs/ops/security-posture.md`.

Layout of `<data>` (runtime state):

```
data/
├── agents/              agent run records + runs/<agentId>/<runId>/  (definitions live in <recipes>)
├── workflows/           workflow run records (definitions live in <recipes>)
├── skills/              skill definitions (`<id>/SKILL.md`)
├── projects/            project JSON records
├── approvals/           approval JSON records
├── automations/         automation JSON records
├── tasks/                scheduled-task JSON records
├── activity/            per-day JSONL files (YYYY-MM-DD.jsonl)
├── activity-view.json   RightRail activity-group display config
├── vault/               memory vault files kept in <data> (operator vault: ~/Documents/AI/Vault)
├── integrations/        integration JSON config
├── integration-state/   per-integration adapter state (cursors, watcher liveness)
├── credentials/         API keys (kept separate from integrations)
├── project-secrets/     per-project credentials (Jira/GitHub tokens, etc.)
├── budget-ledger/       spend-ledger JSON records
├── gate-rules.json      global gate-rule catalog (single file, not a directory)
├── channels/            channel-item JSON state
├── loops/               loop definitions + run state
├── artifacts/            durable artifact provenance registry
├── hooks/                custom Claude Code hook catalog
├── mcp-servers/          MCP server catalog (committed config)
├── mcp-credentials/      MCP credentials (gitignored)
├── commands/             custom slash-command catalog
├── machine/              machine (file-op) action proposals
├── monitors/             CI/CD monitor state
├── mandate.json          operator autonomy scope
├── downloads/            download batches, one JSON each
├── download-credentials/ logins of download providers (secret)
├── pins.json             quick-launch pins
├── system-config.json   file-backed runtime system config
└── POLICY.md             locked system policy floor (data root, not under gates/)
```

## Dev vs. production

|           | Dev                      | Production                |
| --------- | ------------------------ | ------------------------- |
| Command   | `pnpm api:dev`           | `pnpm api:start`          |
| Compiler  | ts-node-dev (hot reload) | ts-node (no compile step) |
| Log level | `debug`                  | `info`                    |
| Data dir  | `<data>`                 | `<data>`                  |
| Test data | `pnpm api:dev:test`      | —                         |

`pnpm api:build` (`tsc`) additionally produces a real compiled `dist/main.js` —
not used by `api:start`/the launchd daemon, but the artifact the ZIBBY.app
desktop package (`apps/desktop`) runs instead of ts-node. `pnpm api:stage`
wraps it with a production-only, fully-hoisted `node_modules` and a compiled
`@zibby/contracts` (which otherwise ships raw `.ts` source, unrunnable by
plain `node`) — see `apps/api/scripts/stage-prod.mjs`.

## Smoke test

```bash
pnpm api:smoke
```

Runs `apps/api/scripts/claude-smoke.mjs` — verifies the API is live and the claude CLI is available.

## Seed

```bash
pnpm seed           # seed data/
pnpm seed:test      # seed data-test/
```

The `apps/api/scripts/seed.mjs` script creates baseline agents, workflows, and projects.
