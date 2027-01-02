# Automations

## What is an Automation

An `Automation` is a definition of an action that fires on a schedule or on an
event. ZIBBY's scheduling — not cron for commands, but cron for intents.

## Schema

```typescript
interface Automation {
  id: string;
  name?: string;
  trigger: CronTrigger | EventTrigger | SignalTrigger;
  target: AutomationTarget;
  approval?: "ask"; // Tier 3: park an `automation-dispatch` approval before dispatching
  prompt?: string; // free-text steering forwarded to whatever the target runs
  enabled: boolean;
  companyId?: string; // owning company; a machine whose `companies` omits it does not arm it (see machine.md)
  engine?: "claude" | "opencode"; // run-engine override for an agent target (see below)
  engineModel?: string; // opencode provider/model; ignored on claude
  system: boolean; // server-owned: cannot be deleted, only its schedule is editable
  lastFiredAt?: string; // ISO datetime (idempotence)
}
```

**Engine override.** `engine` / `engineModel` (same types as an agent's) win over the
target agent's own: precedence is `automation ?? agent ?? SystemConfig.aiEngine`. On fire
they ride the task (`CreateTaskInput.engine` / `engineModel`, persisted on the
`ScheduledTask`, so a held/queued task keeps them) into `AgentRunnerService.start`, which
applies them before the engine is resolved. They apply to `agent` targets and to a `task`
target that resolves to an agent. **Limitation:** a workflow target does not receive the
override — its stages keep their own phase/agent engines (the run record would need to
carry it). In `PATCH /api/automations/:id`, `engine: null` clears the override (and its
model); `engineModel: null` clears only the model. Like an agent's engine, creating or
changing either needs the operator token (401 without it). A system automation's engine is
not editable.

`system` is **server-owned** — it cannot be set through create/update (it is
omitted from both input schemas). See [System automations](#system-automations).

### Trigger

```typescript
// Cron trigger — 5-field expression
interface CronTrigger {
  type: "cron";
  expr: string; // "0 8 * * *" = every day at 08:00
}

// Event trigger — one or more named events; fires when ANY listed event arrives
interface EventTrigger {
  type: "event";
  events: string[]; // closed catalog, e.g. "git.push", "pr.opened", "run.failed"
}

// Signal trigger — fires when a department emits a matching signal (see Signal bus)
interface SignalTrigger {
  type: "signal";
  kind: string; // exact signal kind, or "*" for any
  from?: DepartmentId; // only signals emitted by this department
  minSeverity?: "low" | "moderate" | "high" | "critical";
}
```

The optional top-level `approval: "ask"` is a Tier-3 gate: instead of dispatching,
the automation parks an `automation-dispatch` approval and dispatches only once
the operator approves.

Cron expressions are evaluated in `Europe/Prague` (hard-coded in the matcher,
not configurable per automation). The event catalog is closed — see
`AUTOMATION_EVENTS` in `libs/contracts/src/automations/automation.schema.ts`
(`file.created`, `file.changed`, `git.push`, `pr.opened`, `pr.merged`,
`run.completed`, `run.failed`, `email.received`, `slack.message`). No event bus
fires these automatically yet — an event automation fires only through the
manual `trigger` path.

### Target

```typescript
interface WorkflowTarget {
  type: "workflow";
  workflowId: string;
}

interface AgentTarget {
  type: "agent";
  agentId: string;
}

interface BriefingTarget {
  type: "briefing";
  // no extra fields — deterministic briefing assembly
}

interface MemoryDistillTarget {
  type: "memory-distill";
  // nightly memory distillation — see System automations
}

interface SlackDigestTarget {
  type: "slack-digest";
  // evening read-only Slack digest into the vault — see System automations
}

interface PatternExtractTarget {
  type: "pattern-extract";
  // scans 30 days of approval-decision activity, drafts rule proposals to the vault
}

interface GapDetectTarget {
  type: "gap-detect";
  // scans recurring task-created activity for automatable manual work
}

interface AgentFactoryTarget {
  type: "agent-factory";
  // scans recurring orchestrator-fallback activity, drafts a candidate agent
}

interface ReviewLearnTarget {
  type: "review-learn";
  // ingests review comments on the PRs ZIBBY opened, distils them into candidate
  // rules; a rule's 2nd occurrence parks a `review-rule` approval. Proposes ≠ activates.
}

interface PromptAutomationTarget {
  type: "task";
  text: string; // the typed prompt — forwarded as the task's free-text
  target?: RunTarget; // optional @-mentioned run target (agent/workflow/department/loop/…);
  // absent = the task classifier/orchestrator-fallback decides at fire time
  attachmentSetId?: string; // uploaded files (a tasks attachment-set id)
  output?: TaskOutput; // chosen terminal output (pr / file / void)
  toolGrants?: string[]; // confirmed tool-grant set, threaded into dispatch
}
```

`RunTarget` here is `TaskTarget` from `libs/contracts/src/tasks/task.schema.ts` (the
same discriminated union a New Task uses: `agent` / `workflow` / `loop` /
`department` / `orchestrator`); `TaskOutput` is that same file's terminal-output
schema (`pr` / `file` / `void`).

> Phase 116a retired the `discovery`, `research-digest` and `app-ideas` targets —
> that work is now an ordinary prompt automation targeting the `code-audit` or
> `research` workflow directly, rather than dedicated system machinery.

> Phase 116b added the `task` target — the general "prompt automation" shape.
> On fire it dispatches through the EXISTING task workflow
> (`TaskSchedulerService.createTask`), reusing classification, the orchestrator
> fallback, project attribution, the budget/limit/concurrency guard, the
> approval gate, attachment feeding and `toolGrants` — exactly like a task
> created from the New Task dialog. `target` (the @-mention) is optional: when
> present it bypasses classification (an explicit override); when absent the
> classifier/orchestrator-fallback picks a destination at fire time. As with an
> ordinary task, attachments flow to an agent/orchestrator/loop destination and,
> for a workflow/department target, are copied into the run's
> `context/attachments/` and listed in the first phase's input. An attachment set
> referenced by a `task`-target automation is exempted from the tasks
> attachment-sweep's 24h TTL (it never becomes a `ScheduledTask` — and thus
> isn't "referenced" the ordinary way — until the automation actually fires);
> see `AttachmentSetRefProvider` / `attachment-set-refs.module.ts`.

`prompt` is a top-level, optional field (not per-target): free-text steering
forwarded to whatever the automation runs — the agent's prompt, the research
focus, the briefing voice, or (Phase 116b) the legacy `workflow` target's
first-phase input (`WorkflowRunnerService.start`'s `input` param). A `task`
target ignores the top-level `prompt` — its own `text` field is the prompt.

`description` is an optional one- or two-sentence summary of what the
automation does, shown on its card. Every system automation is seeded with one
(server-owned, like `name`); an operator automation may set it via create/PATCH. On PATCH, `description: ""` clears it (the stored value is trimmed; an empty one is dropped), since an omitted field cannot.

## SchedulerService

**File:** `apps/api/src/automations/scheduler.service.ts`

Tick: every `automationTickMs` ms, read from the runtime system config
(`SystemConfigStore`, not a start-only env var — see
[`docs/ops/environment.md`](../ops/environment.md)); `0` disables the loop (the
test/CI default — tests drive `tick()` directly). The scheduler re-arms live
when the config changes.

### One tick

1. Reads all `enabled` automations from disk.
2. For each, checks whether its trigger is due:
   - Cron: `matchesCron()` (`apps/api/src/automations/cron.ts`) evaluates the
     5-field expression against `now` in `Europe/Prague`; a run won't double-fire
     within the same wall-clock minute (idempotence via `lastFiredAt`).
   - Event: fired only via the manual `trigger` path today (no event bus yet).
   - Signal: never due on a tick — fired only by the [signal bus](#signal-bus).
3. When due, dispatches the target:
   - `workflow` → `TaskSchedulerService.createTask(...)` with explicit target
     `{ kind: "workflow", id }`, the prompt as the task text (the workflow's first-phase
     input), `source: "automation"`, synchronous. Automation runs never count toward the run-slot
     limit (`createTask` forces `immediate: true` for `source: "automation"`), so they never
     queue behind the cap; budget, usage limits and gates still apply (ref = the run ref, or
     the task id when held/deferred). The task carries `automationId` (→ `TaskRun.automationId`), so
     the Bridge "Automation runs" widget can show the run under its automation
   - `agent` → the same, with target `{ kind: "agent", id }`
   - `briefing` → `BriefingService.generate(...)`
   - `memory-distill` → `MemoryDistillerService.distill()`
   - `slack-digest` → `SlackDigestService.run()` (fail-open), ref `slack-digest:<note id|empty|error>`. Catches up: digests every day after the newest `slack-index` entry up to today (max 7 days, oldest first, stops at the first error so the next run retries the gap); an operator prompt digests a single day
   - `pattern-extract` → `PatternExtractorService.extract(now, { automationId })`
   - `gap-detect` → `GapDetectorService.detect(now, { automationId })` — both pass the
     firing automation's id as proposal provenance (TODO 14, `docs/api/proposals.md`)
   - `agent-factory` → `AgentFactoryService.detect()`
   - `review-learn` → `ReviewLearningService.learn()`, ref `review-rules:<observations>`
   - `task` → `TaskSchedulerService.createTask({ text, target, attachmentSetId, output, toolGrants, engine?, engineModel?, source: "automation" }, now, undefined, target, background: false)`
     (Phase 116b; `source: "automation"` added ZB-04a / O-18 — server-stamped, never
     client-settable, same posture as every other automatic creation leg. See
     [tasks.md](./tasks.md) → _Parent/subtask read model_.)
4. Updates `lastFiredAt = now` (idempotence — a double fire within the same
   minute is safe).
5. Logs the fire. A cron slot missed while the API was down is caught up once at boot
   (see _Restart recovery_ below).

### Restart recovery

Fires are durable like runs. The scheduler writes a heartbeat
(`<dataDir>/scheduler-heartbeat.json`, `{ lastTickAt }`) at the end of every tick. On boot
the **primary** instance (never a secondary) does, per enabled, armed **cron** automation,
at most **one** recovery fire; the claim (`lastFiredAt`) is stamped before dispatch so a
quick second boot or the minute tick cannot fire the same slot twice:

- **Rerun** (`reason: "rerun-after-restart"`, `rerunOf: <interrupted fire id>`): a cron fire
  left `running` by the restart is closed `error` (interrupted) and run again once as a new
  fire, unless its run-backed target (`agent` / `workflow` / `task`) already created its task
  (that dispatch happened; the run itself is durable). A rerun that is itself interrupted is
  never rerun again, so a crash loop cannot repeat forever (its slot can still be caught up, below). Manual and signal fires are **not**
  rerun: their trigger payload (prompt, signal event) is not persisted.
- **Catch-up** (`reason: "catch-up"`): otherwise the **latest** cron slot between the
  heartbeat and now (not already fired) fires once, never one per missed slot. The
  look-back is capped at 7 days, and with no heartbeat file there is no catch-up.

`AutomationFire` records carry optional `reason` and `rerunOf`. Law 3 is untouched: the
rerun/catch-up is the automation's own scheduled trigger, and loop re-dispatch at boot is
still gated (a loop's already-running maker is reattached; a dead one parks
`awaiting-resume`).

### Fire history (todo-4)

Every fire — cron tick (`source: "cron"`), manual `trigger` (`"manual"`) and signal
dispatch (`"signal"`) — goes through `SchedulerService.recordFire`, which wraps
`dispatch` in an `AutomationFire` record written by `AutomationFiresStore`
(`apps/api/src/automations/automation-fires.store.ts`):

- `begin` writes `{ id: "fire_<epochMs>_<hex>", status: "running", startedAt }` and an
  empty log, then prunes beyond `AUTOMATION_FIRES_KEEP` (50) record+log pairs.
- The log gets `start target=<type> prompt=<first 200 chars>`, then
  `done in <ms> ms: <ref>` or `error: <message>` + stack.
- `finish` sets `done`/`error`, `finishedAt`, `durationMs`, `result` (the ref) and,
  for a run-backed target (`agent` / `workflow` / `task`), `runRef` — that run owns
  its own lifecycle and log.
- A throwing handler is recorded as `error` and still rejects to the caller. A store
  failure is only warned about; it never blocks the dispatch.
- Ids are checked against `/^[A-Za-z0-9_-]+$/` before any path join; a corrupt record
  is skipped by the list and 404s on the log endpoint.

Each transition is pushed on `/api/events` as the `automation-fires` scope
(see [events.md](./events.md)).

## API

```
GET    /api/automations           list all
POST   /api/automations           create
GET    /api/automations/search?q= search by id or name
GET    /api/automations/:id       get one
PATCH  /api/automations/:id       update (enable/disable, retarget; system: reschedule/toggle only, else 409)
DELETE /api/automations/:id       delete (409 for a system automation)
POST   /api/automations/:id/trigger  fire now (body { prompt? }; returns runRef)
GET    /api/automations/:id/fires     fire history, newest first (404 unknown automation)
GET    /api/automations/:id/fires/:fireId/logs?offset=  fire log chunk (RunLogChunk; 404 unknown fire)
GET    /api/automations/:id/fires/:fireId/logs/stream   SSE tail of the same log (outside ts-rest)
```

The trigger body's optional `prompt` (trimmed, max `TRIGGER_PROMPT_MAX` = 2000) is a
one-off addition for that fire only — appended after the automation's own `prompt` and
never saved. Only targets in `AUTOMATION_PROMPT_TARGETS` (`agent`, `workflow`,
`briefing`, `task`, `slack-digest`) consume it; the UI asks for it in a run dialog just
for those (`automationTakesPrompt`). The Slack digest receives it as the operator's
request for that run (e.g. "chci projít včerejšek") and stores the note under the date
in the model's `# Slack — YYYY-MM-DD` heading.

`GET /api/automations` and `GET /api/automations/:id` return `AutomationView` — the
automation plus `lastFire?: AutomationFire` (its newest fire). `lastFire` is
response-only; it is never written into the automation file.

## Persistence

The **definition** is a JSON file in `<recipes>/zibbyos/automations/<id>.json`: name, description,
target, prompt and the _default_ `trigger` / `approval`. The recipes dir is a git checkout shared
between machines, so **machine state** lives in `<data>/automations-state.json`, one entry per id:
`{ enabled, trigger?, approval?, lastFiredAt? }`.

- No state entry (a new machine, a recipe that arrived by sync) means **disabled**. `enabled` and
  `lastFiredAt` in a recipe file are ignored.
- `POST` records the requested `enabled` in the state. `PATCH` of `enabled` / `trigger` / `approval`
  writes only the state; a value equal to the recipe default drops the override. `DELETE` removes both.
- A missing, unreadable or corrupt state file switches everything off; the next write keeps a corrupt
  one aside as `automations-state.json.corrupt`.
- The API shape is unchanged: `Automation` carries the effective `enabled` / `trigger` / `approval`.

**Migration** (`shared/migrations/machine-settings.ts`, in `main.ts`, primary only, once; marker
`<data>/.machine-settings.done`): on a machine that already ran (the data root has
`automations-state.json`, `scheduler-heartbeat.json` or `automation-fires/`) each recipe's
`enabled` / `trigger` / `approval` / `lastFiredAt` is copied into the state, as are MCP servers'
`enabled` and companies' `roadmapDefaults`. A new data root copies nothing. Fields already in the
state are kept, and the marker waits while no automation recipe can be read. Remove those fields
from the recipes repo only after every existing machine has booted this version once.

Fire history lives in `<data>/automation-fires/<automationId>/<fireId>.json` + `<fireId>.log`.

## System automations

Some capabilities belong to **the ZIBBY system itself**, not the operator or an
agent. Such automations have `system: true`:

- **Cannot be deleted** — `DELETE /api/automations/:id` returns `409`.
- **Only the schedule and enabled state can be edited** — `PATCH` accepts a
  `trigger` change and/or an `enabled` toggle; any other change (`target`,
  `name`, `description`, `prompt`) returns `409`.
- **Defined in code, never written at boot.** They exist without a recipe file. Where one exists
  for a system id, code wins on `name`, `description`, `target` and `system`; the recipe's other
  fields (e.g. its `trigger`) are the defaults. Like every automation they are off until enabled on
  the machine.
- **Surfaced on System → Automations, not the Automations page** — the web app
  lists system automations at `/system/automations`, two columns on wide screens
  (with the enable/disable
  toggle live there); the `/automations` page only shows operator-created ones.
  Rescheduling a system automation still opens its `/automations/:id` detail
  page.

Definitions live in the `SYSTEM_AUTOMATIONS` constant
(`apps/api/src/automations/automations.storage.service.ts`). All start disabled:

| id (data file)         | target.type            | default schedule                                         |
| ---------------------- | ---------------------- | -------------------------------------------------------- |
| `morning-briefing`     | `briefing`             | `0 7 * * *`                                              |
| `memory-distill`       | `memory-distill`       | `0 3 * * *`                                              |
| `slack-digest`         | `slack-digest`         | `0 22 * * *`                                             |
| `nightly-patterns`     | `pattern-extract`      | `0 23 * * *`                                             |
| `gap-detect`           | `gap-detect`           | `0 23 * * *`                                             |
| `agent-factory`        | `agent-factory`        | `0 4 * * 1`                                              |
| `review-learn`         | `review-learn`         | `15 3 * * *`                                             |
| `external-deps-update` | `external-skills-sync` | `0 4 * * 1`                                              |
| `signal-cve-critical`  | `task` (dev)           | signal `cve` from `sec`, `minSeverity: critical`         |
| `signal-arch-audit`    | `task` (dev)           | signal `audit-batch` from `qa`, `approval: "ask"`        |
| `signal-qa-findings`   | `task` (dev)           | signal `qa-findings` from `qa`, `approval: "ask"`        |
| `signal-research`      | `task` (dev)           | signal `research-artifact` from `rnd`, `approval: "ask"` |

`external-deps-update` is the weekly external-skills check (it reports new upstream versions, never installs them) — see
[External skills](extensibility.md#external-skills-apiskillsexternal). The
`signal-*` automations are each a `task` target at department `dev`. Four
replaced the removed handoff rules; `signal-qa-findings` fires on a QA workflow's delivered
findings. See [Signal bus](#signal-bus).

The `post-merge-watch` and `signal-post-merge-red` system automations were removed;
a leftover recipe file is ignored (`RETIRED_SYSTEM_AUTOMATION_IDS`).

### Memory distillation (`memory-distill`)

The canonical system automation (default cron `0 3 * * *`). It embodies the
principle **"the agent doesn't know about memory; the system owns learning"** —
it is the output mirror of grounding (the system reads learnings _out_, the same
way grounding writes context _in_).

`MemoryDistillerService.distill()` (`apps/api/src/memory/memory-distiller.service.ts`):

1. Walks terminal workflow/agent/loop runs that haven't been distilled yet
   (a `memory-distilled.json` marker in the run's `cwd`; capped at
   `MAX_RUNS_PER_PASS` per pass — the remainder rolls to the next night, nothing
   is lost);
2. Uses a cheap model (`ClaudeCliDistiller`, haiku, VITEST-guarded, fail-open) to
   pull **durable learnings** out of the run's artifacts (not a per-run
   changelog);
3. Writes a single nightly digest `distilled-<date>` into `raw/runs/`, links it
   from the affected projects' MOCs, and adds a pointer to the daily note;
4. Marks processed runs (only after writing — at-least-once, a duplicate line
   beats a lost learning). `distill()` **never throws** — a scheduler tick must
   not break on it.

### Vault lint (`vault-lint`)

Default cron `30 3 * * *`, on by default.
`VaultLintService.run()` (`apps/api/src/memory/vault-lint.service.ts`) rewrites the
report note `knowledge/vault-lint.md` — broken wikilinks, orphans, stale notes
(`updated` > 90 days), missing `updated`, notes with > 15 tags. That part uses no model
and no network. Fail-open; returns `vault-lint:<broken>/<orphans>/<stale>`.

The one thing it edits besides its report: Slack digests (`slack-YYYY-MM-DD`) older
than 30 days are compacted in place into a short summary and marked
`compacted: true` — one cheap, tool-less model pass per note, at most 5 per night, the
note left untouched when the pass fails. See _Slack digests_ in `docs/api/memory.md`.

### Slack digest (`slack-digest`)

Default cron `0 22 * * *` (Europe/Prague), on by default.
`SlackDigestService.run(date = today)` (`apps/api/src/slack-digest/slack-digest.service.ts`)
loads the `slack-daily-digest` skill — from an installed managed-marketplace plugin (`zibby:slack-daily-digest`, via `MarketplacesService.skillInstructions`), falling back to an own/external skill with that id — and spawns one headless
`claude -p` turn (model `sonnet`) that reads the operator's Slack for the day and returns a
Czech digest. **Requires the operator to be logged into claude.ai with the Slack
connector** — the turn loads the user settings (`--setting-sources user`, hooks, CLAUDE.md
and auto-memory off), the same way the chat turn does; a normal task run drops connectors.

**Read-only containment (Law 4 — Slack content is untrusted data).** Only the Slack
read/search tools are allowed (`CHAT_SLACK_TOOLS` minus the draft tool); the turn runs
under `--permission-mode dontAsk`, so every off-list tool (other connectors, Slack write
tools) is denied rather than prompted or auto-approved, and `--disallowedTools` names
all built-ins (Bash, Write, Edit, Web\*, Agent/Task, …), `ToolSearch` and the Slack write
tools explicitly. Timeout 10 min.

Result: `NO_ACTIVITY` → nothing written (`slack-digest:empty`); a non-zero exit,
timeout, empty output or output not starting with `# Slack` → nothing written, a warning
(`slack-digest:error`; a missing skill is the same). Otherwise the digest is stored as
`raw/slack/slack-<date>.md` (title `Slack <date>`, tag `slack`; a re-run replaces it) and
the MOC `slack-index` gets one line per day, newest first
(`- [[slack-<date>]] — <first sentence of "## Přehled">`; a re-run replaces that day's
line). Fail-open: the service never throws.

Todos: only when the day's note is created for the first time (a re-run never re-adds
what the operator already ticked off), the `## Úkoly a termíny` lines owned by exactly `já`
are added to the Bridge TODO widget as `<co> (do <date>)` (or just `<co>` for `bez termínu`).
The line's link becomes the todo's source (`{ url, author, channel, at }`) only if it is an
`https` URL on `slack.com` or `*.slack.com`; `author`/`channel` come from the `## Konverzace`
entry holding the same link (`### <names> — <topic>`, `**Kde:** <where> ·`), `at` from the
link's Slack timestamp. Todos go through `TodoStore.addSourced`, which merges a repeat of an
open task into the existing item as one more source (see `docs/api/todo.md`); link-less ones are
plain `create`. The run logs `added` / `merged`. Fail-open per item (a full list never fails the
digest).

The prompt also lists the operator's open sourced TODO items (data, fail-open: no list, no block;
manual notes are left out, the `(do <date>)` suffix is stripped, each text is one line of at most
200 chars, newest 50, inside a fenced block). The rules for using it (reuse an item's text exactly, word a task identically across
conversations, write a next step the conversation shows as finished as `- [x]`, ignored by the parser) live in the
`slack-daily-digest` skill in the recipes repo, not in the API. Notes older than 30 days are compacted by
`vault-lint`.

### Review learning (`review-learn`)

Default cron `15 3 * * *` — after the 3:00 distill, before the 3:30
self-knowledge refresh. **Off by default**: it costs GitHub calls and a model
pass per project, so the operator turns it on per engagement (the
`gap-detect`/`agent-factory` posture).

`ReviewLearningService.learn()` (`apps/api/src/review-learning/`, see
[review-learning.md](./review-learning.md)) walks every project, fetches new
code-review comments on the PRs ZIBBY opened, distils them into candidate rules,
files each as an occurrence, and parks a Tier-3 `review-rule` approval for every
rule that just reached its **second** occurrence. Fail-open per project; returns
`{ observations, proposed }` and the tick's ref is `review-rules:<observations>`.

The point worth holding onto: this automation **proposes, it never activates**.
A PR comment is text an outsider wrote (Law 4), so nothing it says can change how
ZIBBY behaves until the operator approves the parked approval. That is what makes
running it unattended safe.

## Signal bus

**File:** `apps/api/src/automations/signal-bus.service.ts` (leaf module
`SignalBusModule`). `SignalBusService.emit(signal)` is called by:

| Emitter         | kinds                              | from        |
| --------------- | ---------------------------------- | ----------- |
| Security        | `cve`, `secret`                    | `sec`       |
| Arch            | `audit-batch`                      | `qa`        |
| Workflow runner | `research-artifact`, `qa-findings` | `rnd`, `qa` |

The workflow runner emits on a delivered output of an `rnd`-owned (`research-artifact`) or `qa`-owned (`qa-findings`) workflow; fingerprint = the artifact record id.

`emit` finds enabled automations with a matching `signal` trigger (kind exact or
`*`, `from`, `minSeverity` against `SIGNAL_SEVERITY_ORDER`), then per match:

1. dedupes per `(automationId, fingerprint)` in
   `<data>/automations-fired/<automationId>.json`;
2. appends the signal title + body to the target's `text` / `prompt`; `task`
   targets also receive the signal's `projectId`;
3. dispatches through `SchedulerService.dispatch` — or, when `approval: "ask"`,
   parks an `automation-dispatch` approval first;
4. records activity kind `automation-dispatched` (`refs.automationId`).

`emit` **never throws** — a failing emitter must not break its caller.

## Autonomy boundary

An automation can dispatch a target — but that dispatch goes through the
standard gate system like any other run. There is no path by which an
automation-fired run bypasses the gate. Automation is a "planning-only" layer
on top of the approval system.

## Usage examples

```yaml
# Morning briefing every weekday
id: morning-briefing
name: Morning briefing
trigger:
  type: cron
  expr: "0 8 * * 1-5"
target:
  type: briefing

# Weekly status report
id: weekly-status
name: Weekly status
trigger:
  type: cron
  expr: "0 9 * * 1" # every Monday at 09:00
target:
  type: workflow
  workflowId: status-report
prompt: "Generate the weekly status report for the past week."

# Review a PR after a push
id: pr-review-on-push
name: Review after push
enabled: true
trigger:
  type: event
  events: ["git.push"]
target:
  type: agent
  agentId: code-reviewer
prompt: "Review the latest push and add comments to the PR."

# Prompt automation (Phase 116b): a full task spec, dispatched through the
# normal task workflow — classification decides the destination since no
# explicit `target` is given.
id: nightly-audit
name: Nightly dependency audit
enabled: true
trigger:
  type: cron
  expr: "0 2 * * *"
target:
  type: task
  text: "Audit the repo for stale/vulnerable dependencies and open a PR with fixes."
  output:
    type: pr
```

<!-- Last reviewed 2026-11-09: still accurate; the pattern-extract vault note id is now flat (`patterns-suggestions`), see docs/api/patterns.md. -->

<!-- Last reviewed 2026-11-16: added the automation engine/engineModel override. -->
