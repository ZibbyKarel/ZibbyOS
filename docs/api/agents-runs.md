# Agents & Runs

## Agent — definition

An agent is a Markdown file with YAML frontmatter at `<recipes>/agents/<id>.md`. Ownership is `departments:` (a list of department ids; a legacy on-disk `department: d` still reads as `departments: [d, …]`, prepended and deduped). Attribution-only consumers (memory shelf, approvals, activity/notification owner) use the first entry; roster/classifier membership uses `departments.includes(id)`; gate checks do not look at departments at all: every decision comes from the autonomy table at the run's place (see `gates.md`).

An agent task target (`TaskTarget` kind `agent`) may carry `skills: [id, …]` (max 8): `AgentRunnerService.start` resolves them with the shared `resolveSkills` (unknown id → `SkillNotFoundError` before anything spawns) and appends them to the run's task as `## Skill /<name>` blocks, in order — the same shape as a workflow phase; an external skill's folder is added to the run's `--add-dir` grants. The stored run `prompt` stays the operator's own text. It may also carry `model` / `thinking` (over the agent's own) and `report`, a bare file name: the task then names its absolute path in the run sandbox (granted, with `Write`), and a git project whose worktree cannot be created fails instead of running without it. All four are stored on the run record and re-applied by a re-run.

### Frontmatter fields

```yaml
id: kodér # filesystem-safe identifier
name: Kodér # display name
description: | # description for the task classifier
  Implements features against a spec.
glyph: "💻" # emoji icon (optional)
model: opus # model tier: haiku | sonnet | opus | fable
thinking: high # high | medium | low  (extended thinking)
tools: # tools allowed for the claude CLI
  - bash
  - edit
  - read
risk: medium # low | medium | high (display hint)
plugins: # Claude Code plugin dirs (optional), one --plugin-dir each
  - /abs/path/to/pinned-plugin
engine: opencode # claude | opencode (optional; absent = global SystemConfig.aiEngine)
engineModel: opencode/big-pickle # opencode provider/model (optional; absent = SystemConfig.opencodeModel)
```

`model` is an engine-independent tier (A19): the claude engine passes it as `--model`;
on opencode it picks `SystemConfig.opencodeTierModels[model]` (nearest lower, then higher
mapped tier, then `opencodeModel`) unless the agent sets `engineModel` (A20). `thinking`
is `--effort` on claude; on opencode it selects the model's variant of the same id when
the model lists one and has no explicit `#variant` (A26).
`engine` / `engineModel` pick the run engine per agent. The claude engine ignores
`engineModel` (it keeps using `model`). In `PUT /api/agents/:id`, `engine: null` /
`engineModel: null` clears the override. Setting or changing either (on create or
update) needs the operator token (401 without it). The resolved engine is recorded on every run:
`AgentRun.engine` and, for opencode, `AgentRun.engineModel` (both absent on claude runs
and on runs from before engines). A re-run resumes the captured session only when the
engine is the same; otherwise it starts fresh. An opencode run that can't start (no
binary, no model, model not in `opencode models`) is refused with a 503 before any run
record exists. It never falls back to claude. An errored run is reclassified as
`paused-limit` on an exhausted Claude window only when it spent the Claude subscription:
claude, or opencode on a `claude-agent/*` model (A18). See [ai-engines.md](./ai-engines.md).

`plugins` is how a run gets a plugin at all: runs spawn with
`--setting-sources ""`, so nothing from `~/.claude/plugins` loads ambiently
(see `docs/api/runner.md`). Merged with the project's `plugins` (agent's first).

The body of the `.md` file is the system prompt passed to the claude CLI.

### CRUD API

```
GET    /api/agents              list every agent
POST   /api/agents              create an agent
GET    /api/agents/:id          agent detail
PATCH  /api/agents/:id          update an agent (partial merge)
DELETE /api/agents/:id          delete an agent
GET    /api/agents/search?q=    full-text search (id / name / description / category)
GET    /api/agents/categories   list categories
```

**A department is required at every write.** Create returns 422
(`department is required`) without `departments` (or with an empty list). `PATCH /api/agents/:id` is a
merge, so an update that omits `departments` keeps the stored ones. An explicit empty
`departments` list is rejected by the schema (400) before the handler runs; the controller
guard (422, same message) is defence-in-depth for explicit falsy values that reach it
in-process, on an agent that has a department. An unknown agent id is a 404, checked
before the department. An agent with no department (pre-backfill) can still be updated.
Both create and update return the unknown-department 422 for an id not in the
departments registry. The web Agents page groups agents into department
sections (a trailing "No department" section catches any without one) and its
create dialog requires a department.

## Agent Run — dispatch

An automation-fired task may carry an engine override (`Automation.engine` / `engineModel`,
see [automations.md](./automations.md)): `AgentRunnerService.start(..., baseBranch?, engineOverride?)`
overlays it on the stored agent before `launch`, so precedence is
`automation ?? agent ?? SystemConfig.aiEngine`. Without it the agent's own engine applies.

> **A run only starts via a task.** There is no operator path that starts an
> agent directly — the only entry point is creating a task
> (`POST /api/tasks`) with target `{ kind: "agent", id }` (or letting the
> classifier pick one). The scheduler then internally calls
> `AgentRunnerService.start(...)`. Run detail, logs, stop, and delete all live
> on the unified surface `/api/tasks/runs/*` — see [tasks.md](./tasks.md). The
> only per-kind run endpoint that remains is the catalog-liveness
> `GET /api/agents/running` (running + just-finished runs, for the catalog
> badge and the Overview panel).

### Run lifecycle

```
running → done
       → error
       → interrupted        (kill / crash / child died while the API was down)
       → awaiting-approval  (a gate stopped the run, waiting on approval)
```

On every terminal state (`done`, `error`, `interrupted`) the run gets `output/summary.md` in its sandbox:
the agent's own `run-summary.md` prose (shared `run-summary` skill), or an engine fallback built from the
blocked or failure reason and the final assistant message. The task outcome and the Output tab read it. See
[runner.md](./runner.md#run-summary-run-summarymd). The agent is required to end that prose with the Done / Decided / Learned / Open / How verified handoff block. Prose over 8 KB is cut in the middle with a `[truncated]` marker.

### Log polling and streaming (unified surface)

```
GET  /api/tasks/runs                       unified feed (agent/workflow/loop/scheduled)
GET  /api/tasks/runs/:runId                run detail (status, pct, …)
GET  /api/tasks/runs/:runId/logs?offset=   log chunk from an offset (bytes)
GET  /api/tasks/runs/:runId/logs/stream    SSE tail (falls back to the offset-poll above)
POST /api/tasks/runs/:runId/stop           stop a running run
DELETE /api/tasks/runs/:runId              delete a run + its artifacts
```

The client prefers the SSE stream (`…/logs/stream`); when a proxy/browser can't
sustain it, it falls back to a pull model — repeated GET requests with
`?offset=nextOffset` until `done: true`. The resolver dispatches by `runId` to
the owning runner.

## RunnerCore — spawn engine

**File:** `apps/api/src/runner/runner-core.ts` (~51 KB)

`RunnerCore` is the universal spawn engine shared by agents, skills, and
workflow stages.

### What RunnerCore does

1. Creates a sandbox directory (`cwd`) for the run.
2. Spawns `child_process.spawn(command, args, { cwd: spawnCwd ?? cwd })`.
3. Writes stdout/stderr to a per-run output file (`<runId>.out`, not a pipe), tails it into the log file.
4. Writes a sidecar JSON file (`sidecar.json`) — runId, pid, pgid, status, startedAt, cwd, workspace.
5. Parses the log for `PROGRESS <n>` lines → `pct` (0–100).
6. Parses intent markers (the agent's stated intent before each action).
7. Updates the sidecar status (done / error / interrupted) when the process exits.

### KindStrategy

Each run kind implements `KindStrategy<R extends BaseRun>`:

```typescript
interface KindStrategy<R extends BaseRun> {
  assemble(base: BaseRun, spec: RunSpec): R; // assembles the sidecar from base + extra fields
  schema: ZodType<R, unknown>; // validates the sidecar during restart reconciliation
}
```

Kinds: `"agent"` | `"skill"` | `"workflow-stage"`

### spawnCwd vs. cwd

- `cwd` — the run's sandbox directory; this is where the log file, sidecar, and intent coordination live.
- `spawnCwd` — the directory where the process actually runs (for project-targeted runs: the project checkout, so its `CLAUDE.md` and `.claude/` context load).

### Restart reconciliation

On API startup (`OnApplicationBootstrap`), `RunnerCore.init()` walks every
sidecar file. A `running` run whose child is still alive is **reattached** (same run id and
pid, the log continues from the persisted offset, no event applied twice); one whose child
died while the API was down is **settled from its output file** — `done` only when the
stream shows a successful `result` (opencode: final `stop`), otherwise `interrupted`. The API
shutting down never signals a child, so an API restart no longer interrupts runs. A run
parked on a mid-run approval stays `awaiting-approval` and its approval stays answerable.
Details: [runner.md](./runner.md#restart-survival-init).

### Git worktree integration

For project-targeted runs, a git worktree is created:

- Branch: `zibby/<runId>-<slug>`
- Cut from the freshly fetched `origin/<project.baseBranch>` (fallback: the remote default branch); a PR/MR opened from the run targets `project.baseBranch` too.
- Namespace `apps/api/src/workspace/` manages the lifecycle (create / cleanup) — see `docs/api/workspace.md`.
- When the worktree cannot be created the run continues sandbox-only, unless its target sets `report`: then it fails.

## AgentRunnerService

**File:** `apps/api/src/agents/agent-runner.service.ts` (~27 KB)

A thin wrapper over `RunnerCore` for agent-kind runs:

1. Loads the agent definition from disk.
2. Builds the `claude` command with args (model, thinking, tools, system prompt, dontAsk flags).
3. Applies the agent's gate rules via `GateEvaluatorService`.
4. Calls `RunnerCore.spawn(spec)`.
5. Exposes `listRuns`, `getRun`, `getLogChunk`, `killRun`.

## ClaudeRunCommandService

**File:** `apps/api/src/runner/claude-run-command.service.ts` — lives in the
shared `ClaudeRunModule` (`runner/claude-run.module.ts`), which the three
runners (agents, skills, workflow stages) all import, rather than being nested
under the agents module. Assembles the `claude` CLI command line:

```bash
claude -p "<prompt>" \
  --model claude-opus-4-8 \
  --thinking high \
  --allowedTools bash,edit,read \
  --system-prompt "<agent body>" \
  --agents "<catalog>" \
  --dontAsk \
  --append-system-prompt "<grounding context>"
```

The flags are resolved by type — `dontAsk` + `--agents catalog` +
`--append-system-prompt` (verified with a spike test; see
`project_claude_runner_flags.md`).

The grounding context is a short brief plus the learned review rules; the run pulls everything
else from memory with `recall_memory` (see [memory.md](./memory.md#groundingservice)). The brief
names a memory tool only when `ClaudeRunCommandService.memoryTools` says the run has it.

Two neighboring services in the same module round out the run-assembly seam:

- **`ClaudePreflightService`** (`runner/claude-preflight.service.ts`) — probes
  `claude --version` with a short timeout and caches the verdict (30s ok / 5s
  failure). Health reports `degraded` from it, and the runners refuse to start
  a claude-shaped run while it fails (503 `ClaudeUnavailableError`), so a typed
  task never produces a dead run record when the CLI is missing or broken.
- **`CommandMaterializerService`** (`runner/command-materializer.service.ts`) —
  writes the enabled custom-command catalog as a ZIBBY-owned plugin at
  `<run sandbox>/zibby-commands/` (manifest `.claude-plugin/plugin.json`, name
  `zibby`) before a run starts; it is passed via `--plugin-dir` and nothing is
  written into the client worktree. Best-effort and fail-open; a materialization hiccup never blocks the run.

### argv limits (spawn E2BIG)

Both `--agents` and `--append-system-prompt` go on argv, whose total size
(argv + env) is bounded by the OS `ARG_MAX` limit. Two safeguards keep runs
under it:

- **Curated catalog.** The full agent library isn't serialized into
  `--agents` (ZIBBY seeds 160+ of them — that alone overflows `ARG_MAX` →
  `spawn E2BIG`). `buildCatalog` selects the relevant subset: the caller's
  `delegates` (a workflow sends its phases' agents) + ZIBBY's operational core
  (`CORE_DELEGATE_IDS`), deduplicated and capped at `MAX_CATALOG_AGENTS` (16).
  A small library (≤ cap, no `delegates`) passes through unchanged.
  `--allowedTools` narrows to this subset's tools (correctly — there's no
  point delegating to an agent that was dropped).
- **System prompt to a file.** When the runner gets a `systemPromptDir`
  (sandbox cwd), the composed system prompt is written to
  `<sandbox>/.zibby-system-prompt.md` and passed via
  `--append-system-prompt-file` instead of an inline
  `--append-system-prompt`. The file survives in the sandbox, so
  approval→resume (replaying the same args) still finds it.

## Orchestrator agent

A synthetic fallback agent — it has no stored definition under `data/agents/`.
Used as the routing target when no concrete agent matches the classification.
Runs directly as the `claude` CLI with generic instructions.

<!-- Last reviewed 2026-09-24 (ZibbyOS rename): module code changed only by the subsystem → department rename; this doc has no subsystem references. -->

<!-- Last reviewed 2026-10-21 (gates unified): only agent-runner.service.test.ts changed (PolicyStorageService now wraps GateRulesStorageService); no runtime behavior described here changed. -->

<!-- Last reviewed 2026-11-16: documented the automation engine override in dispatch. -->

<!-- Last reviewed 2026-11-27: `resolveForRun` returns `path: null` for an abstract project (no path, no gitRemote); runs go sandbox-only instead of failing. -->

## Synthetic read-only runs

`AgentRunnerService.startSynthetic(agent, prompt, project, title, matchedTerms?, opts?)`
launches an unstored agent (the goal planner, the goal verifier) as a read-only command: no
tools, no catalog, no MCP and no plugins. `opts.model` / `opts.thinking` override the
agent's tier and effort for that run (`--model` / `--effort` on claude, and the tier's
model and effort variant on opencode). They are applied to a shallow copy, so the shared
agent constant is never mutated.

## Goal director runs

`AgentRunnerService.startDirector(prompt, project, title, { model, thinking, resumeSessionId,
onRunId })` launches one turn of the unstored `goal-director` agent (`GOAL_DIRECTOR_AGENT`). It is
NOT read-only: like the orchestrator it gets the `--agents` catalog with `Agent`, the `zibby-run`
MCP (which adds the director tools for it, see `goals.md`) and the approval hook. `model` /
`thinking` apply to a copy, `resumeSessionId` continues a stored claude session (`--resume`), and
`onRunId` receives the MCP header id (`goal-director_<startedMs>`) before the process spawns.
The director process is launched with `--disallowedTools Write Edit MultiEdit NotebookEdit Bash`
(`GOAL_DIRECTOR_DISALLOWED_TOOLS`, claude engine): it decides and delegates, real work goes through
`goal_act`. The `Agent` tool is for research and analysis sub-agents only; the deny list is
session-wide, so those sub-agents cannot edit files or run a shell either. Other runs are unchanged. Mid-run intents are evaluated like the orchestrator's (strictest union with the catalog); `rerun`
resolves the agent through the same built-in lookup.

<!-- 2026-12-14: reviewed after the autopilot → autonomy rename (code identifiers only); no change needed. -->

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->
