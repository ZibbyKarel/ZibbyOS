# System config

The runtime system config replaces a set of knobs that used to be start-only
environment variables (`TASK_TICK_MS`, the old `GOAL_AUTO_RESUME` flag, and friends) with a
single file the operator can edit live from `/settings` — in keeping with the
"files are the source of truth" law. This page covers the store and its two
endpoints; the full key-by-key table (what each knob does, its default, and
which scheduler it arms) lives in `docs/ops/environment.md`'s runtime
system-config section — link there rather than duplicating the table here.

## Pieces

| Piece      | File                                           | Role                                                          |
| ---------- | ---------------------------------------------- | ------------------------------------------------------------- |
| Schema     | `libs/contracts/src/system/system.schema.ts`   | `SystemConfigSchema` (`.strict()`) — every knob has a default |
| Contract   | `libs/contracts/src/system/system.contract.ts` | `systemContract` — `GET`/`PUT /api/system/config`             |
| Store      | `apps/api/src/system/system-config.store.ts`   | `SystemConfigStore` — in-memory + file-backed, `@Global`      |
| Controller | `apps/api/src/system/system.controller.ts`     | Implements the contract                                       |

## Flow

1. `SystemConfigStore` loads `data/system-config.json` **synchronously** in
   its constructor (`readFileSync`, not the usual async pattern). A missing or
   garbage file parses as `SystemConfigSchema.parse({})` — every field has a
   default, so `{}` reproduces the historical "env var unset" behavior
   exactly.
2. The store is `@Global` and holds the config in memory, exposed
   synchronously via `current()`. This matters because its consumers are
   synchronous hot paths that can't await a read: `AdapterRegistry.resolve()`
   (per-integration, on every channel tick), `LoopRunnerService`'s shell
   timeout lookup, and the various schedulers' arm logic. `@Global` gives
   every module visibility into the store but not init-order guarantees, so a
   consumer's `onModuleInit` could in principle run before an async load
   resolved — the synchronous constructor load sidesteps that for this one
   small file.
3. `write()` re-validates the whole document against `SystemConfigSchema`
   (`.strict()`, so a stale or renamed key can't silently smuggle in a knob
   the server no longer honors), persists it atomically, updates the
   in-memory copy, and calls every subscriber registered via `onChange()`.
   The schedulers use this to re-arm their interval timers immediately —
   most knobs (tick intervals, `limitResumeMax`,
   `maxConcurrentRuns`, `chatPersona`) take effect live, with one exception:
   `goalAutoResume` (the key keeps its name; it now governs the loop's resume, see [loops.md](./loops.md)) is only read at boot, so it applies on the _next_ start,
   not immediately.
   - `maxConcurrentRuns` is the global run-slot cap: the most task runs (a single-agent
     run, an orchestrator run, a whole workflow run, a loop run) in flight at once. It
     defaults to **`3`** and is always set (never `null`). A project can add its own lower
     cap via `budget.maxConcurrent`. It reads live, so a save (or a raised cap) admits
     queued tasks immediately. The interim key `maxWorkingAgents` migrates to it on read
     (the file is rewritten in the new shape on the next save). See
     [tasks.md](./tasks.md) → _Run slots_.
   - `maxConcurrentDownloads` (default `3`) caps file downloads over all providers; it reads live, and
     lowering it never stops a running transfer. `defaultDownloadDir` (default `~/Downloads`) is the folder
     of a download batch that names none. `downloadClipboardWatch` (default `false`) lets the desktop app collect links of
     supported download services from the clipboard; switching it needs the operator token and the self-API denies it. See
     [downloads.md](./downloads.md) -> _Link collector and clipboard watch_.
   - `aiEngine` (`"claude"` | `"opencode"`, default `"opencode"` since A31) is the global
     run engine for agent runs and workflow agent stages. An agent's own `engine`
     overrides it. `modelFamily` (`"claude"` | `"openai"` | `"opencode"`, default
     `"claude"`) is the family last picked in Settings (A31). `opencodeModel` (default
     `claude-agent/sonnet`) is the opencode `provider/model` used when the agent
     has no `engineModel`. An empty model makes opencode runs fail fast; there is no
     paid default. Both are read per run, so a change takes effect on the next run.
   - `opencodeTierModels` (default: the Claude family's four `claude-agent/*` aliases) maps each model tier (`haiku` / `sonnet` /
     `opus` / `fable`) to an opencode `provider/model[#variant]`. An opencode run without
     an explicit `engineModel` takes its tier's model, else the nearest mapped lower
     tier, else the nearest mapped higher one, else `opencodeModel` (A20). Changing
     `modelFamily`, `opencodeModel` or any tier mapping needs the operator token (401
     without it); the rest of the config stays open. See [ai-engines.md](./ai-engines.md).
   - `dockDoneTasksLimit` (1–100, default `20`) is UI-only: how many of the
     newest archived runs the web shell's activity dock lists under "Hotové"
     (read via `GET /tasks/runs/archive?limit=N`). The API stores it, nothing
     server-side reads it; a stored file without the key reads back as `20`.
   - `roadmapTickMs` (Phase 125h) is `RoadmapTickService`'s heartbeat —
     `900_000` (15 min) by default, `0` disables, re-arms live via `onChange()` like the
     other `*TickMs` knobs. Each tick drives
     `RoadmapGateService.reconcileRunning`/`reconcileAwaitingMerge` for every
     project with a roadmap (this is the **poll**
     half of the roadmap's two release signals, the one that catches a PR
     merged directly on GitHub, where the eager `recordMerge` hook never
     fires), then runs auto-pickup for every project with `autoPlay: true`.
     See [roadmap.md](./roadmap.md).
   - `projectHealthTickMs` (TODO 11) is `ProjectHealthWatcherService`'s heartbeat —
     `30_000` by default, `0` disables, re-arms live. Each tick checks every project
     whose own `healthCheck.intervalSec` has elapsed since its last check. Its
     `/api/health` watcher id is `project-health`. See
     [project-health.md](./project-health.md).
   - `goalEngineTickMs` (goals-mandates) is `GoalEngineService`'s heartbeat — `60_000` by
     default, `0` disables, re-arms live, primary instance only. Its `/api/health` watcher
     id is `goal-engine`. See [goals.md](./goals.md).
4. `GET /system/config` / `PUT /system/config` are the only two endpoints;
   `putConfig` replaces the entire document (not a partial patch).
5. **`operatorName`/`companyName`** (ZB-01, O-21) are additive `.optional()`
   fields, deliberately with no schema default — the header's fallback
   (`operatorName ?? "CEO"`, `companyName ?? "ZibbyOS"`) lives in the web app,
   not the schema. Nothing seeds `operatorName` automatically; the operator
   sets it from `/system/settings/general` (ZB-11 builds that screen — until
   then, `PUT /system/config` is the only way to set it).
6. **`ui`** holds operator UI preferences that must follow the operator across
   browsers: `density` (system-wide DS spacing, default `airy`) and `bridge`
   (the `/dashboard` Bridge board's layout, active preset, saved presets,
   `arranged` — which layouts sit in the header vs. its dropdown, `removed` —
   deleted built-in layouts (REVIEW), collapsed widgets, closed epics, `designRev` — revision of the built-in layouts the saved
   DEFAULT was reconciled with, default `1` — and `sheetWidths` — detail-sheet width per kind in %,
   default `{}`); widget `type` is one of `briefing` (label "Today"/"Dnešek"), `indicators` (the counters, "Ukazatele"), `issues`, `prs`, `runs`, `pins`, `todo`, `quickActions`, `teamKb`, `proposals`, `budgets`, `mentions`, `automationRuns`, `projectStatus`, `notes`, `goals` ("Cíle", the picked goals as status rows; picks in `scope.goalIds`, see [goals.md](./goals.md)). Every writer must pass `ui` through —
   the PUT replaces the whole document. See
   [bridge-dashboard-design.md](../plans/bridge-dashboard-design.md).

## Not the same thing: the locked policy floor

`system.controller.ts` does **not** expose the locked `POLICY.md` autonomy
floor shown on the web `/gates` page — that document and its
`GET /api/gates/policy` endpoint live in `apps/api/src/gates`
(`policy.storage.service.ts`, `gates.controller.ts`) and are covered in
`docs/api/gates.md`. The two are easy to conflate since both are
"operator-owned config files edited from a settings-like screen," but they
are separate stores with separate endpoints: `system-config.json` is editable
runtime tuning, `POLICY.md` is the locked, non-negotiable gate floor.

## Switching the AI engine (`apps/api/src/ai-engine-switch/`)

`PUT /system/config` always keeps the stored `aiEngine` / `pendingAiEngine`; the engine is switched
through `PUT /system/ai-engine-switch` (`{ engine }`, operator token unless it is a no-op) and read
through `GET /system/ai-engine-switch` (`{ engine, pending, activeRuns }`). `AiEngineSwitchService`
applies the request at once when nothing is `running` (agent runs, workflow runs, chat turns:
`paused-limit`, `parked`, `awaiting-approval` do not count); otherwise it persists
`pendingAiEngine` and applies it when the last active unit ends (re-checked on every run-status
change, chat `done`/`error`, `ChatSessionService.onTurnSettled`, and at boot). Requesting the current
engine cancels a pending switch. New runs meanwhile start on the current engine. Each change emits
the `ai-engine-switch` scope on `/api/events`.

## Endpoints (`/api/system`)

- `GET /system/config` — the effective config (schema defaults for any key
  the file doesn't set).
- `PUT /system/config` — replace the whole config. `.strict()` validation
  rejects an unknown key outright rather than accepting and ignoring it.

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->
