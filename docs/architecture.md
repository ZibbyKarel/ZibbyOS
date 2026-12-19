# Z.I.B.B.Y Architecture

## Monorepo structure

```
z.i.b.b.y/
├── apps/
│   ├── api/          NestJS backend — port 3333
│   └── web/          Next.js 15 frontend — port 3000
├── libs/
│   ├── contracts/    @zibby/contracts — Zod schemas + ts-rest router (source of truth)
│   ├── design-system/ @zibby/design-system — UI primitives, theme, tokens
│   └── forms/        @zibby/forms — React Hook Form + Zod adapter over DS
├── e2e/              Playwright end-to-end tests
├── ops/              launchd plists, backup script, newsyslog config
└── docs/             this documentation
```

Package manager: **pnpm** (workspace: protocol, pnpm-lock.yaml v9). Never `npm` or `yarn`.

`apps/api/src` today holds ~37 feature modules (agents, workflows, loops, tasks,
channels, chat, machine, approvals, gates, gate-rules, mandate, budget, limits,
limits-resume, integrations, credentials via integrations, memory, activity,
activity-view, automations, monitors, discovery, briefing, artifacts, projects, system,
health, events, commands, hooks, mcp, skills, gaps, research, ideas, patterns, pins,
runner, workspace, shared) alongside `app.module.ts`/`main.ts`. Each is a self-contained
NestJS module (own `.module.ts`, controller, storage/service, tests); see `docs/api/`
for a page per module.

## Layers and dependencies

```
apps/web  ─── @zibby/contracts (ts-rest client, types)
          ─── @zibby/design-system (UI components)
          ─── @zibby/forms (forms)

apps/api  ─── @zibby/contracts (ts-rest server implementation)
          ─── NestJS (DI, modules, controllers)

libs/contracts ─── zod (schemas and validation)
               ─── @ts-rest/core (contract definitions)

libs/design-system ─── Tailwind v4 (CSS-first @theme)
                   ─── CVA (variant composition)
```

`libs/contracts` is the single source of truth for types and API shape — both server
and client import it, and there is no code generation step.

## Data flow (typical request)

```
Operator clicks in the UI
  → Next.js page component
  → TanStack Query hook (useXxxMutation / useXxxQuery)
  → ts-rest client (apiClient from apps/web/state/api.ts)
  → HTTP to apps/api :3333
  → NestJS controller (@TsRestHandler)
  → Service layer (business logic)
  → File-based storage (`<data>` / `<recipes>` / vault)
  → Response back through the ts-rest contract
  → TanStack Query cache invalidation
  → React re-render
```

## Persistence — files are the source of truth

All data is files on disk. There is no SQL database. Every file-backed store resolves
its base directory from `resolveDataRoot()` (`apps/api/src/shared/data-dir.ts`), which
defaults to `~/Library/Application Support/ZibbyOS/data` and is fully repointed by the
`ZIBBY_DATA_DIR` env var (used by tests and worktrees to isolate their data root).

**Recipes vs runtime.** Operator-authored definitions — agents, workflows, skills,
automations, departments, teams, commands, hooks, mcp-servers, companies — resolve
through `recipesDir()` instead: `ZIBBY_RECIPES_DIR` wins; an explicit `ZIBBY_DATA_DIR`
or the test runner keeps them in the data root; otherwise
`~/Documents/AI/ZibbyOS/recipes` is used **if that directory resolves**. It should be a
RELATIVE symlink to the zibby-recipes clone so it works on every Mac
(`ln -sfn ../../../Workspace/zibby-recipes ~/Documents/AI/ZibbyOS/recipes`); the legacy
`~/AI/ZibbyOS/recipes` is the fallback, with a boot WARN. Runtime state (runs, findings, activity,
approvals, locks, credentials, gate rules) always stays in the local data root. Entity
listings skip iCloud conflict copies (`<id> 2.md`) with a warning. Only one machine
should run as `primary` — the instance lock is local and does not span machines.

| Data                   | Format                      | Root        | Location (relative to root)                             |
| ---------------------- | --------------------------- | ----------- | ------------------------------------------------------- |
| Agent definitions      | Markdown + YAML frontmatter | `<recipes>` | `agents/<id>.md`                                        |
| Workflow definitions   | Markdown + YAML frontmatter | `<recipes>` | `workflows/<id>.workflow.md`                            |
| Automations            | JSON                        | `<recipes>` | `automations/<id>.json`                                 |
| Run records (sidecar)  | JSON                        | `<data>`    | `agents/<id>/runs/<runId>/sidecar.json`                 |
| Run logs               | plaintext                   | `<data>`    | `agents/<id>/runs/<runId>/run.log`                      |
| Approvals              | JSON                        | `<data>`    | `approvals/<id>.json`                                   |
| Projects               | JSON                        | `<data>`    | `projects/<id>.json`                                    |
| Scheduled tasks        | JSON                        | `<data>`    | `tasks/<id>.json`                                       |
| Activity log           | JSONL (append-only)         | `<data>`    | `activity/YYYY-MM-DD.jsonl`                             |
| Memory vault           | Markdown + frontmatter      | vault       | `~/Documents/AI/Vault/{memory,daily,knowledge}/<id>.md` |
| Integrations           | JSON                        | `<data>`    | `integrations/<id>.json`                                |
| Credentials            | JSON (separate)             | `<data>`    | `credentials/<integrationId>.json`                      |
| Budget ledger          | JSON                        | `<data>`    | `budget-ledger/`                                        |
| Gate floor (POLICY.md) | Markdown                    | `<data>`    | `gates/POLICY.md`                                       |
| Global gate rules      | JSON                        | `<data>`    | `gate-rules/<id>.json`                                  |
| Loop definitions       | Markdown + YAML frontmatter | `<data>`    | `loops/<id>.loop.md`                                    |
| Artifact provenance    | JSON                        | `<data>`    | `artifacts/<id>.json`                                   |

`<data>` = `~/Library/Application Support/ZibbyOS/data`; `<recipes>` = see "Recipes vs runtime" above. The repo contains no `.zibby/` folder.

## Running processors (the abstraction)

```
TaskSchedulerService   ← a scheduled / immediate task
AgentRunnerService     ← runs a single agent
WorkflowRunnerService  ← orchestrates workflow phases
LoopRunnerService      ← maker/verifier iteration loop, built on Agent+WorkflowRunner
    ↓ agent + workflow runs
RunnerCore             ← universal spawn engine
    ↓
child_process.spawn()  ← claude CLI (or another command)
    ↓
Log file + sidecar JSON
```

`RunnerCore` (`apps/api/src/runner/runner-core.ts`) is the central spawn engine — the
agent runner, skill runner, and workflow stage runner are thin wrappers around it with
their own `KindStrategy` (how to build the sidecar record and how to validate it on
restart). `LoopRunnerService` sits one layer above: a loop
iterates a maker (agent or workflow) followed by a verifier workflow. Task dispatch can
route to any of the three processor kinds — `agent`, `workflow`, `loop`.

## The autonomous loop (two modes)

### Directed

```
Operator submits a task (UI / API)
  → TaskSchedulerService.createTask()
  → Classification (TaskClassifierService) → routing target
  → Dispatch → AgentRunnerService, WorkflowRunnerService, or LoopRunnerService
  → Gate evaluation (before every intended action)
  → Result written back to the task record
  → Activity log
```

An explicit target (operator names a specific agent/workflow/loop) skips
classification entirely — naming is a hard override.

### Autonomous

```
ChannelWatcherService heartbeat (systemConfig.channelTickMs, default 30s)
  → adapter.poll() → new items from email / Slack
  → Sanitize → persist (ChannelItemStore)
  → ChannelTriageFlowService.handle()
  → Classification and tier decision (mandate)
  → Tier 1: act silently | Tier 2: act + report | Tier 3: prepare + wait
  → Activity log
```

## Gate policy (structural protection)

Every intended action of an agent (tool call, action) passes through
`GateEvaluatorService` **before** it runs:

```
IntendedAction (action, tool, scope, branch, context, metrics)
  → GateEvaluatorService.evaluate(rules, action)
  → Iterate rules (agent's own → system floor)
  → First match → decision (allow | notify | ask | deny)
  → ask → RunnerCore.pause() → ApprovalsService.create() → waiting
  → deny → RunnerCore.kill() → status: interrupted
```

The system floor (`POLICY.md`) is locked — an agent can only tighten it, never weaken it.

## TypeScript configuration

- `strict: true` + `noUncheckedIndexedAccess`
- No `any` — use `unknown`, `satisfies`, or generics
- Path aliases in `tsconfig.base.json`:
  - `@zibby/contracts` → `libs/contracts/src/index.ts`
  - `@zibby/design-system` → `libs/design-system/src/index.ts`
  - `@zibby/forms` → `libs/forms/src/index.ts`

## Testing

| Layer                  | Framework                    | Command         |
| ---------------------- | ---------------------------- | --------------- |
| API unit + integration | Vitest (project: api)        | `pnpm api:test` |
| Web components         | Vitest (project: web, jsdom) | `pnpm web:test` |
| E2E                    | Playwright                   | `pnpm e2e`      |
| Design system          | Vitest + Storybook           | `pnpm test`     |

`pnpm check:types` runs `tsc --noEmit` for `tsconfig.base.json` + `apps/web/tsconfig.json`.
Note: `rtk pnpm check:types` filters the output and can mask errors — always use direct
`tsc` when in doubt.
