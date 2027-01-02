# Environment & configuration

## Environment variables

Set in the plist's `EnvironmentVariables` (see `docs/ops/deployment.md`), or in a
`.env` the API loads (`ConfigModule.forRoot({ isGlobal: true })`). Every variable production code
reads is listed here, in one group; `pnpm check:env-docs` enforces it. Test and demo switches
(`TEST_*`) are in [`test-environment.md`](test-environment.md).

### Data roots

| Variable              | Default                                              | Purpose                                                                                                                              |
| --------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `ZIBBY_DATA_DIR`      | `~/Library/Application Support/ZibbyOS/data`         | The one data-root switch: every store lives at a fixed place under it. No store has an override of its own                           |
| `ZIBBY_RECIPES_DIR`   | `~/Documents/AI/ZibbyOS/recipes`, else the data root | Recipes clone (agents, skills, workflows, …); the Settings `recipesPath` wins                                                        |
| `ZIBBY_RECIPES_REPO`  | `git@github.com:ZibbyKarel/zibby-recipes.git`        | Clone source for a missing checkout when Settings has no recipes remote (ignored when `ZIBBY_RECIPES_DIR` / `ZIBBY_DATA_DIR` is set) |
| `ZIBBY_WORKTREE_ROOT` | `$TMPDIR/zibby-worktrees`                            | Root for run worktrees, outside the repo and data tree                                                                               |
| `ZIBBY_BACKUP_DIR`    | _(unset)_                                            | rsync destination root of `apps/api/scripts/backup.sh`                                                                               |
| `ZIBBY_SOURCE_ROOT`   | the checkout the API runs from                       | The install root ZIBBY develops itself in; the packaged app sets it                                                                  |
| `GRAPH_REPORT_PATH`   | `graphify-out/GRAPH_REPORT.md` of the checkout       | Code-graph report read by self-knowledge                                                                                             |
| `CLAUDE_CONFIG_DIR`   | `~/.claude`                                          | The `claude` CLI's own config and usage-limit files                                                                                  |

### Network & ports

| Variable                                                                                        | Default                  | Purpose                                                                                           |
| ----------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------- |
| `PORT`                                                                                          | `3333`                   | API listen port                                                                                   |
| `ZIBBY_API_HOST`                                                                                | `127.0.0.1` (+ `::1`)    | API listen address; e.g. `0.0.0.0` for the LAN or a tailnet address (`docs/api/instance-auth.md`) |
| `CANVAS_PORT`                                                                                   | see `main.ts`            | Port of the separate canvas origin                                                                |
| `CANVAS_HOST`                                                                                   | loopback                 | Listen address of the canvas origin                                                               |
| `CORS_ORIGIN`                                                                                   | `http://localhost:3000`  | Allowed origins, comma-separated                                                                  |
| `ZIBBY_API_BASE`                                                                                | `http://localhost:$PORT` | Base URL the chat session's MCP client calls the API on                                           |
| `NEXT_PUBLIC_API_URL` / `NEXT_PUBLIC_CANVAS_URL`                                                | localhost                | API and canvas URLs the web app uses                                                              |
| `NEXT_PUBLIC_REMOTE_API_URL` / `NEXT_PUBLIC_REMOTE_CANVAS_URL` / `ZIBBY_DESKTOP_REMOTE_API_URL` | _(unset)_                | The same for a client of a remote instance                                                        |
| `HTTP_SHUTDOWN_GRACE_MS`                                                                        | `250`                    | How long an open connection may drain on SIGTERM (see _Shutdown_ below)                           |

### Secrets & identity

| Variable                      | Default                          | Purpose                                                                                                                       |
| ----------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `ZIBBY_OPERATOR_TOKEN`        | _(unset)_                        | Token guarding approval decisions; unset = read or create the file below                                                      |
| `ZIBBY_OPERATOR_TOKEN_FILE`   | `~/.config/zibby/operator-token` | 0600 file of the operator token; absolute path                                                                                |
| `ZIBBY_INSTANCE_TOKEN`        | _(unset)_                        | The token every `/api` route needs; set it for both the packaged and the dev API or for neither (`docs/api/instance-auth.md`) |
| `ZIBBY_INSTANCE_TOKEN_FILE`   | `~/.config/zibby/instance-token` | 0600 file of the instance token, created on first boot                                                                        |
| `ZIBBY_ROLE`                  | `auto`                           | `primary` / `secondary` instance role (below)                                                                                 |
| `ZIBBY_INSTANCE_LABEL`        | derived                          | Label of this process in the instance lock                                                                                    |
| `ZIBBY_APP_VERSION`           | the package version              | Version shown in the top bar; the packaged app sets it                                                                        |
| `ZIBBY_CLIPBOARD_INGEST_HASH` | _(unset)_                        | Set by the desktop app for its clipboard link ingest                                                                          |
| `WEB_PUSH_SUBJECT`            | built-in `mailto:`               | VAPID subject of web push                                                                                                     |
| `OPENAI_API_KEY` / `FAL_KEY`  | _(unset)_                        | Provider keys of image and text tool stages                                                                                   |

### External tools

| Variable                      | Default                             | Purpose                                                       |
| ----------------------------- | ----------------------------------- | ------------------------------------------------------------- |
| `CLAUDE_BIN`                  | `claude` on `PATH`                  | The `claude` binary (tests point it at a fake)                |
| `OPENCODE_BIN`                | `opencode` on `PATH`                | The `opencode` binary (`docs/api/ai-engines.md`)              |
| `OPENCODE_CLAUDE_PATH`        | `CLAUDE_BIN`, else `claude`         | The `claude` binary opencode's `claude-agent/*` provider runs |
| `OPENCODE_CONFIG`             | set per run                         | opencode config file of a run                                 |
| `ZIBBY_OPENCODE_IDLE_MINUTES` | `10`                                | An opencode run with no output this long is killed as hung    |
| `ZIBBY_CHAT_MODEL`            | `sonnet`                            | Model of the chat session                                     |
| `OPENAI_BASE_URL`             | OpenAI                              | Base URL of the OpenAI tool stage                             |
| `SPEAKD_URL`                  | `http://127.0.0.1:8899`             | Local `speakd` text-to-speech daemon (`docs/api/speech.md`)   |
| `SPEAKD_TIMEOUT_MS`           | `30000`                             | Request timeout of the daemon                                 |
| `SPEAKD_TOKEN`                | _(unset)_                           | Bearer token of the daemon, if it requires one                |
| `HEX_MODEL`                   | Hex's selection, else `parakeet_v3` | Dictation model of the running Hex app                        |
| `HEX_APPLICATION_SUPPORT_DIR` | `~/Library/Application Support/hex` | Hex data dir                                                  |
| `ZIBBY_UPDATE_RELEASES_URL`   | GitHub releases                     | Where the desktop app looks for updates                       |

### Sandbox

| Variable                                                                                                                            | Default       | Purpose                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------- |
| `ZIBBY_INTENT_DIR`                                                                                                                  | the run's cwd | Directory the approval hook resolves relative paths against         |
| `ZIBBY_STAGE_DIR` / `ZIBBY_RUN_DIR`                                                                                                 | set per run   | Stage and run directory of a tool stage                             |
| `ZIBBY_SECRET_DIRS` / `ZIBBY_FREE_DIRS` / `ZIBBY_GRANT_DIRS`                                                                        | set per run   | Directories the approval hook denies, allows freely, or has granted |
| `ZIBBY_AGENT_SANDBOX`                                                                                                               | on (macOS)    | Switch of the agent sandbox                                         |
| `ZIBBY_DENY_TOOLS` / `ZIBBY_SHELL_PREFIXES` / `ZIBBY_MCP_SERVERS` / `ZIBBY_MCP_REGISTRY`                                            | set per run   | What the opencode gate plugin enforces                              |
| `ZIBBY_GATE_HOOK` / `ZIBBY_GATE_NODE` / `ZIBBY_GATE_CWD` / `ZIBBY_GATE_DEADLINE_S`                                                  | set per run   | How the opencode gate plugin calls the approval hook                |
| `ZIBBY_CHAT_GATE_URL` / `ZIBBY_CHAT_GATE_TOKEN` / `ZIBBY_CHAT_GATE_DEADLINE_S` / `ZIBBY_CHAT_DENY_TOOLS` / `ZIBBY_CHAT_MCP_SERVERS` | set per turn  | The chat gate plugin's endpoint and limits                          |

### Logging

| Variable                                | Default       | Purpose                              |
| --------------------------------------- | ------------- | ------------------------------------ |
| `LOG_LEVEL`                             | `info`        | `debug` / `info` / `warn` / `error`  |
| `LOG_JSON`                              | _(unset)_     | `1`/`true` = JSON log lines          |
| `HEAP_SNAPSHOT_ON_SIGUSR2`              | _(unset)_     | `1` = heap snapshot on `SIGUSR2`     |
| `ZIBBY_GH_AUDIT` / `ZIBBY_GH_AUDIT_DIR` | `<data>/logs` | GitHub API call audit of agent runs  |
| `ZIBBY_GATE_LOG`                        | _(unset)_     | Log file of the opencode gate plugin |

### Build

| Variable                                              | Default      | Purpose                                |
| ----------------------------------------------------- | ------------ | -------------------------------------- |
| `NEXT_DIST_DIR`                                       | `.next`      | Next.js output dir                     |
| `ZIBBY_BUILD_SOURCE_ROOT`                             | the checkout | Source root baked into a desktop build |
| `ZIBBY_MAC_SIGN_IDENTITY` / `ZIBBY_MAC_SIGN_KEYCHAIN` | _(unset)_    | macOS code signing                     |

### Other

| Variable                                                                                                            | Default                     | Purpose                                         |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------- |
| `INITIATIVE_TICK_MS`                                                                                                | see `initiative.service.ts` | Initiative watcher interval                     |
| `ZIBBY_CSP_REPORT_ONLY`                                                                                             | _(unset)_                   | `1` = the web CSP only reports                  |
| `SPEND_HOUSEHOLD_ACCOUNTS`                                                                                          | _(unset)_                   | Household accounts of the spend audit           |
| `PF_BOOK_DIR` / `PF_AUTHOR` / `PF_CREATED_AT`                                                                       | set by the workflow         | Product factory: book folder and metadata       |
| `PF_IMAGE_PROVIDER` / `PF_IMAGE_MODEL` / `PF_IMAGE_LORA` / `PF_IMAGE_SIZE` / `PF_CONCURRENCY` / `PF_SINGLE_SIDED`   | see `libs/product-factory`  | Product factory: image generation and rendering |
| `PF_MFLUX_PYTHON` / `PF_MFLUX_QUANTIZE` / `PF_MFLUX_STEPS`                                                          | see `providers/mflux.ts`    | Product factory: local mflux provider           |
| `PF_OPENAI_IMAGE_MODEL` / `PF_OPENAI_QUALITY` / `PF_OPENAI_SIZE` / `PF_OPENAI_PRICE_USD` / `PF_FAL_PRICE_USD`       | see `providers/`            | Product factory: paid providers                 |
| `PF_VISION_PROVIDER` / `PF_VISION_MODEL` / `PF_HAIKU_TIMEOUT_MS` / `PF_ROUNDS` / `PF_COVER_ROUNDS` / `PF_THRESHOLD` | see `model-cover.ts`        | Product factory: vision review                  |
| `PF_MIN_INK` / `PF_MAX_INK` / `PF_MAX_GRAY` / `PF_MAX_BUSY` / `PF_MAX_MARGIN_INK` / `PF_MAX_WHITE` / `PF_MIN_COLOR` | see `libs/product-factory`  | Product factory: page QA limits                 |
| `PF_MOCK_FAIL_PAGES`                                                                                                | _(unset)_                   | Pages the mock image provider fails             |

The `PATH` used to launch the API **must** include the dir holding `claude`:
agent and workflow runs shell out to it.

### Shutdown

`main.ts` calls `app.enableShutdownHooks()`, so SIGTERM/SIGINT run `app.close()`.
That sequence ends in Node's `server.close()`, which closes the listening socket and
then **waits for every open connection to end on its own**. This API serves SSE
(`/api/events`, run/stage log streams, chat), and an SSE stream never ends — so the
process used to hang forever on every restart. The signature was distinctive and worth
recognising: **process alive, sockets `ESTABLISHED`, no `LISTEN` socket**, every
request failing to connect (`curl` exits 7 / writes nothing), and under
`ts-node-dev --respawn` no new server could take over.

`HttpConnectionReaper`
(`apps/api/src/shared/http/http-connection-reaper.service.ts`) fixes this from a
`beforeApplicationShutdown` hook — the last point that still runs before
`server.close()`. It drops idle keep-alive sockets, waits `HTTP_SHUTDOWN_GRACE_MS`
(default 250 ms) for anything genuinely in flight to finish, then destroys whatever is
left. Raise the grace only if a legitimately slow request needs to survive a restart;
the streams themselves never drain, so a longer wait costs every restart and buys
nothing for them.

To verify by hand: start the API, `curl -sN http://localhost:3333/api/events &`, then
`kill -TERM <api-pid>` — it should exit within a couple of seconds, not hang.

## Budgets & caps

Per-engagement budgets live on the project record (`PATCH /projects/:id`, or the
project editor in the dashboard): `dailyRuns` / `weeklyRuns` / `monthlyRuns`
(run-count caps per Europe/Prague window), plus (Phase 12)
`dailyCostCapUsd` / `weeklyCostCapUsd` / `monthlyCostCapUsd` — the same windows,
priced off finished runs' `costUsd` instead of a run count. Over either kind of cap, a
new task is **held** behind a Tier-3 `spend-past-cap` approval (Law 3: no autonomous
spend past budget); with no free run slot it is **queued** (no approval; see
`docs/api/tasks.md`). The global account ceiling (`data/budget.json` →
`pauseAtRollingPct` / `pauseAtWeeklyPct`) holds **every** dispatch once account
utilization crosses it. See `docs/api/budget.md` for the full check/ledger flow.

The same record carries the roadmap ticket limits `wipLimit`, `ticketMaxAttempts` and
`ticketCostCapUsd` (`docs/api/roadmap.md`); over one of those a ticket waits in the
queue until the limit is raised or removed.

**If everything is suddenly held**, the budget guard is failing closed (by design:
an unreadable ledger or limits snapshot ⇒ hold, never auto-spend). **Check disk** —
the ledger dir (`budget-ledger/`) must be writable and `data/budget.json` readable.
Each held task carries its own approval; rejecting them clears the queue.

## Runtime system config (`data/system-config.json`)

Behavioral knobs that used to be start-only environment variables are now
**file-backed** and editable from `/settings` (Law: files are the source of truth).
There is no env override — the file is the only source; a missing file reads as the
schema defaults (reproducing the historical "env unset" behavior). Endpoint:
`GET/PUT /api/system/config`.

Changes to interval and adapter-mode knobs take effect **immediately** (the
schedulers live-rearm via `SystemConfigStore.onChange`); `goalAutoResume` only
applies on the next boot.

| Key                      | Default       | Purpose                                                                                                                                                                                                  |
| ------------------------ | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `taskTickMs`             | `30000`       | Task scheduler heartbeat interval (`0` = disabled; the test default)                                                                                                                                     |
| `channelTickMs`          | `30000`       | Channel watcher poll interval (`0` = disabled)                                                                                                                                                           |
| `monitorTickMs`          | `60000`       | Monitor watcher poll interval (`0` = disabled) — CI status alerts (Phase N3)                                                                                                                             |
| `projectHealthTickMs`    | `30000`       | Project-health watcher tick (`0` = disabled) — each tick checks the projects whose own `healthCheck.intervalSec` has elapsed (TODO 11, see `docs/api/project-health.md`)                                 |
| `automationTickMs`       | `0`           | Automation scheduler loop interval (`0` = disabled; the historical default)                                                                                                                              |
| `limitResumeTickMs`      | `60000`       | Limit-resume daemon scan interval (`0` = disabled)                                                                                                                                                       |
| `limitResumeMax`         | `3`           | Max resume cycles before a limit-paused run is parked/failed                                                                                                                                             |
| `goalAutoResume`         | `false`       | **Phase 12.4** — `true` = on boot, auto-re-drive `running`/`paused-limit` loops (the unattended launchd daemon). Default: park `awaiting-resume` (Law 3)                                                 |
| `chatPersona`            | `jarvis`      | The chat butler's personality (`jarvis`/`concise`/`formal` or a `customPersonas` id) — changes tone only, never the dispatch governor. Read per turn, set in `/settings`                                 |
| `maxConcurrentRuns`      | `3`           | Global run-slot cap — most task runs (single-agent, orchestrator, whole workflow, loop) in flight at once; over it → `queued`. Read live. The interim key `maxWorkingAgents` migrates to it on read      |
| `maxConcurrentDownloads` | `3`           | Most file downloads at once over all providers, read live (see `docs/api/downloads.md`)                                                                                                                  |
| `defaultDownloadDir`     | `~/Downloads` | Folder of a download batch that names none                                                                                                                                                               |
| `downloadClipboardWatch` | `false`       | The desktop app puts links of supported download services from the clipboard into the link collector (operator token to change; see `docs/api/downloads.md`)                                             |
| `roadmapTickMs`          | `60000`       | **Phase 125h** — roadmap gate-poll heartbeat (`0` = disabled). Polls `awaiting-merge` items' PR state for every project (the release-signal poll); then auto-picks-up work for `autoPlay: true` projects |
| `goalEngineTickMs`       | `60000`       | Goal engine heartbeat (`0` = disabled; primary only) — each tick plans the enabled goals whose next cycle is due, see `docs/api/goals.md`                                                                |

In tests, `freshDataRoot()` / `vitest.setup.ts` seed this file (ticks at `0`) in the temp data root;
a suite that needs a different knob calls `writeSystemConfig()`
(`apps/api/src/system/system-config.fixture.ts`) before booting the app.

Channel adapters are always real in production (per integration type). The fake
adapter is a test-only seam — `AdapterRegistry` selects it for every type as soon as
the env var `TEST_CHANNEL_FAKE_DIR` is set (seeded by `vitest.setup.ts`); it is not an
operator-facing config.

## The `.env` file

`apps/api/.env` or a root `.env` (both supported via NestJS `ConfigModule`).

```bash
# Example .env for local development
PORT=3333
LOG_LEVEL=debug
CORS_ORIGIN=http://localhost:3000
```

`.env` is in `.gitignore` — never commit it.

## Data directories

### Default (`~/Library/Application Support/ZibbyOS/data/`)

The live data root lives **outside** the repo, shared by `pnpm api:dev`,
`pnpm api:start` and the packaged ZibbyOS.app (see `apps/desktop/README.md`). The
vault defaults to `~/Documents/AI/Vault` and the recipes (agents, workflows, skills, …)
to `~/Documents/AI/ZibbyOS/recipes` when that folder exists (`ZIBBY_RECIPES_DIR`
overrides) — both iCloud-synced via Desktop & Documents. The repo has no `.zibby/data/`.
The recipes path and git remote are set in Settings → Runtime → Recipes repository
(machine config); that setting replaces the LaunchAgent that exported `ZIBBY_RECIPES_DIR`.

### Instance roles (`ZIBBY_ROLE`)

Several API processes may share the data root. Exactly one **primary** owns the
autonomous work: every `TickingWatcherBase` heartbeat, the Slack Socket Mode
listener, task recovery on boot, and boot-time run reconciliation in
`RunnerCore.init` / workflow + loop `reconstruct`. A **secondary** serves the
API/UI over the same files and runs what it is asked to run, but mirrors the
primary's runs read-only and never relabels, resumes or sweeps them — so a dev
server respawning on every source edit can't kill or fail the app's runs.

Ownership is `<data root>/.instance.lock` (`{ pid, role, port, label, startedAt }`),
resolved once in `main.ts` (`shared/instance-role.ts`):

| Value            | Behaviour                                                                  |
| ---------------- | -------------------------------------------------------------------------- |
| `auto` (default) | Takes the lock when free or stale (dead pid), else boots as secondary      |
| `primary`        | Must own the lock; boot fails when another live process holds it (the app) |
| `secondary`      | Never takes the lock                                                       |

In `auto` the boot waits up to 8 s for a live holder to exit (a `ts-node-dev`
respawn's old process). The role is fixed for the process lifetime — a secondary
is not promoted when the primary quits; restart it. Start order matters: start
ZibbyOS.app first, then the dev server (a dev server started first takes the lock,
and the app then refuses to start).

Known limits of a secondary: its view of the primary's runs is the snapshot read at
boot (restart it to refresh); it refuses (409) to decide approvals it didn't request
itself, since the gated child lives in the primary; and the lock is released at the
end of a graceful shutdown (`InstanceLockReleaser`) — a lock left by a crash is
detected as stale by its dead (or reused) pid.

### Test (`.zibby/data-test/`)

Switch with `ZIBBY_DATA_DIR=<a temp directory>`; it moves every store and the recipes. Vitest
seeds a temp root per test file (`freshDataRoot()`), and refuses a root outside the temp dir.

Commands:

```bash
pnpm api:dev:test        # dev server against test data
pnpm api:start:test      # production server against test data
pnpm seed:test           # seed test data
```

Playwright e2e starts its own API and web dev server (`:3333` / `:3000`, Chromium only) on the
`.e2e-data` root, with demo workflow stages and a fake `claude`. It refuses to reuse a running API.

## Monorepo scripts (root `package.json`)

```bash
# Development
pnpm web:dev             # Next.js → http://localhost:3000
pnpm api:dev             # NestJS (LOG_LEVEL=debug) → http://localhost:3333
pnpm api:dev:test        # NestJS against data-test/
pnpm storybook           # Storybook → http://localhost:6006

# Build
pnpm web:build           # Next.js production build
pnpm web:start           # run the production build
pnpm api:start           # run the API from source (no build step — see docs/ops/deployment.md)

# Tests
pnpm test                # all vitest projects
pnpm web:test            # web vitest project only (jsdom)
pnpm api:test            # api vitest project only
pnpm e2e                 # Playwright E2E

# Code quality
pnpm check:lint          # ESLint --fix (acts as the formatter)
pnpm check:types         # tsc --noEmit for tsconfig.base + apps/web/tsconfig
                         # NOTE: rtk pnpm check:types masks errors — always call tsc directly

# Utilities
pnpm seed                # seed data/
pnpm seed:test           # seed data-test/
pnpm api:smoke           # Claude smoke test
pnpm e2e:report          # Playwright HTML report
```

## Test environment

### Vitest projects (`vitest.workspace.ts`)

```typescript
export default defineWorkspace([
  { project: "api",  ... },  // apps/api unit tests
  { project: "web",  ... },  // apps/web component tests (jsdom)
])
```

Note: `apps/web` is not in the workspace for the global `pnpm test` — use `pnpm
web:test` instead.

### Playwright (`playwright.config.ts`)

- Chromium + Firefox + WebKit
- A test API server on a separate port with `ZIBBY_DATA_DIR` pointing at a temp directory
- `TASK_TICK_MS=0` for deterministic tests (the tick is driven manually)
- `.playwright-mcp/` output dir is gitignored (it would otherwise break Next.js Fast
  Refresh)

## TypeScript path aliases

Defined in `tsconfig.base.json`, used across the monorepo:

```json
{
  "paths": {
    "@zibby/contracts": ["libs/contracts/src/index.ts"],
    "@zibby/contracts/*": ["libs/contracts/src/*"],
    "@zibby/design-system": ["libs/design-system/src/index.ts"],
    "@zibby/design-system/*": ["libs/design-system/src/*"],
    "@zibby/forms": ["libs/forms/src/index.ts"],
    "@zibby/forms/*": ["libs/forms/src/*"]
  }
}
```

## NX configuration (`nx.json`)

4 projects: `design-system`, `contracts`, `web`, `api`.

- Caching: build, test, and lint outputs are cached
- Named inputs: `default` (all files), `production` (excludes tests)
- Affected: NX detects changes and runs only the affected projects

## Playwright MCP output

`.playwright-mcp/` — screenshots and trace output from the Playwright MCP tool.
Must stay outside the tree watched by the Next.js dev server (otherwise it breaks
Fast Refresh). It is gitignored.
