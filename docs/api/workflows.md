# Workflow Orchestration

## Workflow — definition

A workflow is a Markdown file with YAML frontmatter at
`<recipes>/zibbyos/workflows/<id>.workflow.md` (the `<recipes>` root is the `zibby-recipes` clone, see [overview.md](./overview.md)).

> **Authoring convention:** agent = generic role, skill = site/domain know-how, workflow = wiring (an agent phase attaches a `skills:` list, injected in order). See the `recipe-authoring` skill (`~/Documents/AI/ZibbyOS/recipes/skills/recipe-authoring/SKILL.md`).

### Frontmatter fields

```yaml
id: delivery-loop
name: Delivery Loop
desc: "Architekt → Kodér ⇄ Code-Review → Tester → Dokumentátor"
department: dev # required on create (422 without it) — see below
complexity: deep # the ladder rung: light | standard | deep
project: my-app # optional default project binding (see below)
requires: [web] # optional precondition on the run's project (see "Preconditions")
budget: # optional per-run spend cap (see "Budget")
  maxCostUsd: 5
  warnAtPct: 70 # default 70
advisor: # optional phase advisor default for ask_advisor (see "Phase advisor")
  model: opus
phases:
  - id: architekt
    type: agent
    agent: architekt
    model: opus # overrides the agent's default model for this phase
    thinking: high
    produces: spec.md # handoff file for the next phase
    approval: ask # operator checkpoint once this phase lands green (see "Approval gate")

  - id: render
    type: tool # deterministic transform in the stage sandbox, no tokens
    consumes: spec.md
    produces: assets.zip
    commands:
      - product-factory render spec.md assets.zip

  - id: kodér
    type: agent
    agent: kodér
    consumes: spec.md # input from the previous phase
    produces: diff.patch
    loop:
      to: code-review # back-edge on failure
      maxRetries: 3
      escalation:
        - rung: 1
          model: sonnet
          thinking: medium
        - rung: 2
          model: opus
          thinking: high

  - id: code-review
    type: agent
    agent: code-reviewer
    consumes: diff.patch
    then:
      pass: dokumentátor # on OK → go to dokumentátor
      fail: kodér # on FAIL → back to kodér

  - id: dokumentátor
    type: agent
    agent: dokumentátor
    produces: docs.md

outputs: # what happens to the finished work (delivery sinks)
  - type: pr # opens a PR from docs.md (gated — "the PR is the gate")
    from: docs.md
  - type: folder # copies <run dir>/book/ to <generated root>/coloring-books/<date>-<title-slug>/
    from: book
    to: coloring-books # relative → under the generated root (Settings → Machine)
  - type: file # writes review.md into the project (on a zibby/* branch)
    from: review.md
    dest: project
    to: reports/review.md
```

The body of the `.md` file is the instructions for the whole workflow
(context hint).

**Default project (`project`).** Optional project id a run binds to when the caller
names none (an automation, a manual start); the runner resolves
`projectRef ?? workflow.project`. The project supplies the stage env + secrets (for
example which image provider a `tool` phase uses) and its checkout as the agent cwd.
An explicit project on the start request still wins.

**Project binding.** When a workflow's own `project:` is not registered on this machine (and the
caller named no other project), the run ends `failed` with that reason before any stage.

**Phase types.** `type` is `agent` (default), `tool`, `workflow` or `system`. Schema rules: an
`agent` phase requires `agent`/`model`/`thinking`/`consumes`/`produces`; a `tool` phase requires `commands` and `produces` and must
not set `agent`/`model`/`thinking`; a `system` phase requires `action` and must not set
`agent`/`model`/`thinking`/`commands`/`prompt`/`skills`/`reviewPacks`/`engine`/`engineModel`/`openaiModel`/`include`/`qualify`/`workflow`
(`action` is forbidden on every other type; `reviewPacks` is rejected on `tool`/`workflow` phases too).

### Ownership (`department`) and the ladder rung (`complexity`)

Since NS2 F9 these two fields decide whether a workflow is reachable at all.

`department` names the department that owns this workflow. It is **required on
create** — `POST /api/workflows` returns **422 `"department is required"`**
without it, mirroring the same guard on `POST /api/agents`. The field is still
`.optional()` in the schema on purpose: the entity store's listing is tolerant (a
file failing validation is skipped, never fatal), so a required field would turn a
hand-edited file that lost its owner into a _silent disappearance_ from the catalog
instead of something `GET /api/departments/unowned` can report.

The real enforcement is structural rather than schema-level: the task classifier's
stage 1 routes **only to departments**, and a department offers only the units it
owns — so an unowned workflow is unroutable by construction. Nothing has to reject
it; no path reaches it. See `docs/api/tasks.md` → _Classification_.

`complexity` places the workflow on its department's **complexity ladder**, ordered
cheapest first:

| rung            | shape                         | when                                                     |
| --------------- | ----------------------------- | -------------------------------------------------------- |
| _(no workflow)_ | a single owned agent          | single-surface: one file, a rename, a copy fix, a lookup |
| `light`         | 2–3 phases, cheap models      | narrow, but wants a second pair of eyes or a check       |
| `standard`      | 3–4 phases                    | ordinary work with review + verification                 |
| `deep`          | 4–6 phases, loops, escalation | multi-surface, or needs design + review + tests + docs   |

It defaults to `"standard"`, so every workflow written before F9 parses unchanged.
`WORKFLOW_COMPLEXITY_ORDER` (exported beside `WorkflowComplexitySchema`) is the
canonical cheapest-first sort key — consumers use it rather than re-deriving an
order from the enum's declaration order.

The rung is data rather than file order because the stage-2 routing fallback
resolves a low-confidence verdict to the department's **cheapest owned workflow**;
file order would silently change that meaning the first time a directory listing
reordered.

> Note: `complexity` is round-tripped explicitly by `WorkflowsStorageService`
> (`fromFrontmatter` reads it, `toFrontmatter` always writes it). Because the
> schema defaults the field, a missing copy would not fail — every workflow would
> just read as `"standard"` and the ladder would collapse to a constant.

### Preconditions (`requires`)

`requires: [web]` (the only value today) makes the workflow **web-only**: the run's
project must carry `web: { url }` (an http(s) base URL, see `docs/api/projects.md`).
`WorkflowRunnerService.start()` checks it right after the run aggregate is first
written — before any worktree, stage or agent. An unmet requirement (no project,
an unresolvable project ref, or a project without `web.url`) ends the run
immediately as `failed` with `failedReason` recorded on `run.json`. A failed
worktree setup (or unresolvable local clone) is recorded the same way, with the
error message as `failedReason`. For a project
with `web.url`, every agent stage of a workflow that declares `requires: ["web"]`
names that base URL in its task; other workflows on the same project never see it.

> `requires` is round-tripped explicitly by `WorkflowsStorageService`
> (`fromFrontmatter` / `toFrontmatter`); a missing copy would silently drop the gate.

### Outputs (`outputs`) — delivery sinks

What happens to finished work is **not done by any agent** (it used to be a
`pr-autor` agent), but is workflow-level configuration instead. `outputs` is
an array of terminal sinks the runner processes after the phase loop goes
green — deterministic, system-owned (no agent, no model, no tokens; the
output-side counterpart of the `tool` phase). A workflow can have more than
one (open a PR _and_ write a report). Each sink draws from `from` — a
relative path some phase `produces`. The `pr` sink pushes and opens the PR through the broker
(`docs/api/broker.md`): it is refused while ZIBBY is paused and leaves receipts stamped with the
workflow run id.

| `type`   | Fields               | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pr`     | `from`               | Composes a PR from `from` (Markdown `# title` + body) and opens it via `git push && gh pr create` (`glab mr create` on GitLab), targeting the project's `baseBranch` when set (the run's worktree is cut from the freshly fetched `origin/<baseBranch>`; fallback: the remote default branch). **Tier-2 (act-then-report): opened immediately** when the phases finish (`runOutputs` → `openPrOutput`), recorded in `WorkflowRun.prOutput`; `pr.open` is a notify rule, so it shows in the briefing. The gate is the operator's review and merge of the opened PR (`pr.merge` is a locked deny); a project's `prOpenMode` can open it as a draft.            |
| `folder` | `from`, `to`         | Copies the run folder `<run dir>/<from>` (relative, no `..`; **not** a handoff file, so no phase has to `produce` it) recursively into `<to>/<YYYY-MM-DD>-<title-slug>/` (title from the folder's `publish.json` / `model/publish.json`, else the README `# ` heading, else the run id; a name taken by another run gets `-<runId ms>`). `to` is a relative subfolder of the **generated root** (no `..`; Settings → Machine, default `~/Documents/AI/Generated`) or an explicit absolute / `~/…` override; parents are created. A missing source is logged and skipped. Recorded as a `project-file` run artifact whose locator is the delivered directory. |
| `file`   | `from`, `dest`, `to` | Copies `from` to `to` — into the project worktree (`dest: project`, on a `zibby/*` branch) as a file under the generated root (`dest: generated`), or as a vault note (`dest: vault`, a durable second-brain record for workflows whose result is information, not code; the source's own YAML frontmatter, e.g. `domain: personal`, becomes the note's frontmatter).                                                                                                                                                                                                                                                                                        |

A `pr` sink opens the PR immediately (Tier-2) and the run finishes `done`. If no PR
opens and the worktree holds work (dirty, or `commitsAhead > 0`), the run parks
`parked` + `parkedReason: "retries"` with `pr-undelivered.md`, and the operator resumes
or opens the PR by hand; with no work it ends `done` without a PR. `workflow-output` /
`task-output` approvals and `parkedReason: "output"` are **legacy**: nothing produces
them any more; they remain so runs parked before the change can still be approved
(which opens the PR) or rejected (the work stays on the branch). `file` and `folder`
sinks are Tier-1 and run immediately.

**Per-run override.** When the workflow is the target of a directed task that
carries its own `output` (the New Task dialog — see
[tasks.md](./tasks.md)), that choice **overrides** the declared `outputs:`
for that run: it's stored as `WorkflowRun.outputsOverride` (`void` → `[]`,
which suppresses even a declared PR) and the runner reads
`outputsOverride ?? outputs`. `from` is derived from the workflow's last
`produces` (a task carries no `from`).

### Artifact registry (N2a) — provenance records

Every successful delivery writes a **durable provenance record** to the
artifact registry — one plain-JSON file under `ZIBBY_DATA_DIR/artifacts`, owned by `ArtifactsStorageService` (the
`artifacts/` module — see `docs/api/artifacts.md`). A record carries `kind`
(`vault-note` | `project-file` | `pr`), `locator` (note id / project path /
PR URL), `from` (the handoff name), and `producedBy` (`runRef`,
`workflowId`, `taskId?`, `projectId?`). The record id is the stable
`<runRef>_<kind>_<slug(from)>` — an idempotent re-delivery replaces the
record rather than duplicating it. The write is best-effort: a registry
failure never fails an (already green) delivery. A failed delivery writes no
record — provenance is never faked. The registry is read-only over HTTP:

```
GET /api/artifacts                    list records (newest-first; ?projectId= &workflowId=)
GET /api/artifacts/:id                one record
```

The registry backed workflow chaining (N2b): a downstream workflow anchored its
input on an upstream output's record, so a chain survived a restart or the source
run being evicted from memory. That chains feature has since been retired; the
provenance registry itself remains for delivery-source answerability.

### CRUD API

```
GET    /api/workflows           list every workflow
POST   /api/workflows           create a workflow   (422 without department)
GET    /api/workflows/:id       workflow detail
PUT    /api/workflows/:id       update a workflow
DELETE /api/workflows/:id       delete a workflow
```

`POST` returns **422** for a body with no `department` (NS2 F9) as well as for
a dangling loop target; `409` on an id conflict; `404` for a missing/unsafe id.

## Starting a workflow run

> **A workflow only starts via a task.** No operator path starts it
> directly — a task is created (`POST /api/tasks`) with target
> `{ kind: "workflow", id }`; the scheduler internally calls
> `WorkflowRunnerService.start(...)`. The only per-kind run endpoint that
> remains is the catalog-liveness `GET /api/workflows/runs` (running +
> just-finished runs, for retry counters in the catalog).

### Workflow Run lifecycle

```
running → done       (every phase passed + outputs delivered)
        → failed     (a phase failed, retry/escalation were exhausted, and there's no then.fail)
        → parked     (the loop was exhausted → durable parking for human review;
                      or a `pr` output is waiting on the gate → parkedReason "output";
                      or a phase checkpoint / spend cap is waiting → parkedReason "gate" / "budget";
                      or the operator paused it at a stage boundary → parkedReason "paused")
```

Run fields added by the gates and the budget:

| Field                      | When                                               | Meaning                                                                                                                                    |
| -------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `pendingGate`              | `parkedReason` is `gate`, `budget` or `paused`     | `{ phaseId, cursor, handoffSource }` — where the driver re-enters on approve/resume (`cursor: null` = chain finished, deliver the outputs) |
| `pauseRequested`           | the operator asked to pause, not landed yet        | durable flag; `drive()` parks `paused` at the next loop top; cleared on any other park or terminal state                                   |
| `approvedFinalGate`        | the LAST phase's gate was approved                 | that phase's id; the chain's final output was signed off as-is (a PR-review run posts it on this sign-off, see `docs/api/inbox.md`)        |
| `approvedReviewEvent`      | that final gate was approved with a PR-review pick | todo-10 — the operator's `reviewEvent` (APPROVE / REQUEST_CHANGES / COMMENT); absent → COMMENT (see `docs/api/inbox.md`)                   |
| `approvedOwnReview`        | that final gate was approved with `ownReview`      | todo-36 — the artifact holds the operator's own review (possibly blank: approve without comment)                                           |
| `budget`                   | the workflow declares a `budget`                   | `{ maxCostUsd, warnAtPct, spentUsd, warned? }` — snapshot of the cap plus spend so far                                                     |
| `StageRun.externalCostUsd` | a stage reported non-model spend                   | sum of `costUsd` over the lines of `<stageDir>/costs.jsonl`; absent when none                                                              |
| `failedReason`             | the run was refused before any work                | e.g. `requires a web project, but the run has no project` — set with `status: "failed"`                                                    |

Approving a budget park re-enters with the resume context a limit resume gets (progress, commits and a
pending retry's failure), because the park can sit between a rejection and its retry.

### Log polling (unified surface)

Detail, stage logs, artifacts, resume, and delete for a workflow run all live
on the unified `/api/tasks/runs/*` (see [tasks.md](./tasks.md)):

```
GET  /api/tasks/runs/:runId                              run state (+ stageRuns[])
GET  /api/tasks/runs/:runId/stages/:phaseId/logs?offset=&stageRunId= a single phase's log (per phase)
GET  /api/tasks/runs/:runId/stages/:phaseId/logs/stream  SSE tail of the currently running phase's log
GET  /api/tasks/runs/:runId/artifacts/:name              a whitelisted artifact (pr-draft.md, …)
GET  /api/tasks/runs/:runId/files                        the run root as a read-only tree (`listRunFiles`)
GET  /api/tasks/runs/:runId/file?path=<rel>               one previewable file of the run folder (`runFilePath`; images, pdf, stl, 3mf)
POST /api/tasks/runs/:runId/pause                        pause at the next stage boundary
POST /api/tasks/runs/:runId/messages                     queue an operator message for the next agent stage
POST /api/tasks/runs/:runId/resume                       resume a parked/paused run (or withdraw a pending pause); `mode: "fresh"` re-runs it
POST /api/tasks/runs/:runId/skip-parked                  skip the phase a run is parked on (retries/limit): continue at the next phase as if it passed
```

**Run summary (`output/summary.md`).** When a workflow run reaches a terminal
state (`done`, `failed`, `interrupted`) or parks on exhausted retries the engine itself writes `output/summary.md`;
workflow definitions declare nothing. The YAML frontmatter (`outcome`, `pr`,
`needsDecision`, `project`, plus `workflow`, `status`, `commitsAhead`, `durationMs`,
`costUsd`) is built only from engine facts, never from agent text. `outcome` is the
`RunOutcome` enum (`pr-opened`, `no-change-needed`, `needs-decision`, `failed`) and is
also persisted as `runOutcome` on the aggregate. It differs from `status`: a `done`
run with a `pr` output and 0 commits ahead of base is `no-change-needed`. The body
carries a stage table and the prose the last agent phase wrote to `run-summary.md` in
its stage folder. Text over 8 KB (that prose, the failure reason, the last handoff) is cut in
the middle with a `[truncated]` marker, so the first line and the handoff survive. That phase is told how to write it by the shared `run-summary` recipe skill
(`runSummaryInstruction`, the same text top-level agent runs get, including the required
Done / Decided / Learned / Open / How verified handoff block, see
[runner.md](./runner.md#run-summary-run-summarymd)). Without that file the engine falls back to facts plus the
last handoff, so there is never a gap. It is written once per terminal landing; a resume clears
`runOutcome`, so the next landing rewrites it. `needs-decision` comes from a run that parked after exhausting its retries
(`parked` + `parkedReason: "retries"`, which also gets a summary), or from a `pr`
output that has commits (or an unknown commit count) but no PR url. The pure logic lives in
`apps/api/src/workflows/run-summary.ts`. Writing the summary never changes the run's
status, and a failure is only logged. The content is data, not instructions: it can
quote untrusted CI logs, so automations must not execute anything from it. It is
served as the `summary.md` artifact.

The two places where the runner feeds earlier output back into a prompt (the failure log of
a retried phase and a consumed phase file) use a data envelope (`dataEnvelope`, see
`docs/api/channels.md`, "Prompt provenance"), with the same size limits as before.

**Operator todos (`operatorTodos`).** Agents list what only the operator can do under a
heading `## Musíš udělat ty`, `## ✋ Na tobě`, `## Čeká na tebe` or `## Waiting on you`
(any level, optional ✋). `extractOperatorTodos` (`apps/api/src/workflows/operator-todos.ts`)
takes the top-level bullets of that section (ticked `- [x]` lines and "nic …" skipped,
indented lines joined, max 50). `WorkflowRunnerService.operatorTodos(id)` reads the
`produces` file of the newest `done` phase that has such a section and returns
`{ phase, artifact, items }`. It is persisted on the aggregate at terminal landing, rendered
as `## Waiting on you` in `summary.md`, served on the single-run `TaskRun` read, shown on
the run detail and in the next stage-approval sheet of the same run, used as the task's
outcome summary fallback, and surfaced in the briefing as a `todo` needs-you item.

**Run folder tree.** `WorkflowRunnerService.listRunFiles(id)` walks the run root
(realpath) for the detail's output panel: no dotfiles, depth <= 4, <= 500 entries
(`truncated` past that), dirs before files, alphabetical. A symlink lists only when
its realpath stays inside the root (the `output/` links do; anything pointing out is
skipped). It never returns file contents; `null` for an unknown run.

**Pause (D-PAUSE).** `requestPause(id)` sets a durable `pauseRequested` on a running
run (or one parked on a mid-stage `approval`); anything else throws
`WorkflowRunNotPausableError` (→ 409). Nothing is killed: the current stage finishes,
and at the top of the next `drive()` iteration (before the usage-limit/budget checks,
and before the next stage starts) the run parks
`parkedReason: "paused"` with `pendingGate = { cursor, handoffSource }`, so a pause
that lands on a loop back-edge keeps the failure handoff. A just-settled sub-run stage
is recorded first. `writeAggregate` drops the flag whenever the run parks for any
other reason or ends, so a later resume never pauses instantly. `resumeParked`
re-enters a paused run in place (cursor from
`pendingGate`, retry map kept, resume-context with the note). `cancelPause` withdraws
a pause that has not landed. STOP on a paused run lands it `interrupted`.

**Operator messages (D-MSG).** `addOperatorMessage(id, { text, to })` appends to
`run.operatorMessages[]` (refused with `WorkflowRunNotMessageableError` on a
`done`/`failed`/`interrupted` run or a `to` that is not one of the workflow's agent
phases). When `drive()` starts an agent stage it takes the undelivered messages
addressed to `all` or to that phase, appends them as a `### Messages from the
operator` block (`buildOperatorMessagesBlock`) to the stage's resume context, and
stamps `deliveredAt` / `deliveredPhaseId` before the stage spawns. Tool and
sub-run phases read no context, so their messages wait for the next agent phase; a
loop back-edge never re-delivers a message. A sub-run settle re-entry delivers
nothing (no stage starts).

**Rejecting a stage approval.** The `workflow-stage` runner's `cancel(stageRunId)`
marks the owning run (`core.get(stageRunId).workflowRunId`) in `stopRequested` before
it kills the held stage, so `drive()` lands the run `interrupted` exactly like an
operator STOP: partial `stageRuns` kept, no retry, no park. The mark is only set while
the stage is live (`awaiting-approval` / `running`) — a stale approval rejected after
a restart (stage already terminal) or an unknown stage leaves none behind — and
`continueFailed` / `resumeParked` / the in-place resume clear any leftover mark before
they re-drive.

**Stopping a parked run.** `stop()` on a parked run lands it `interrupted`. When it is
parked on a stage approval (`parkedReason: "approval"`) the stage child is still alive
and `drive()` is still waiting on it, so `stop()` does what a reject does — marks
`stopRequested`, `core.cancel(currentStageRunId)` — and rejects the stage's pending
approval (`cancelPendingForRun`), so a later approve can't release the old child.

**Resume modes (D-RESUME).** `continueFailed(id, note?)` re-enters a failed/interrupted
run at the phase it stopped on; the note joins that stage's resume context and is
recorded as a message delivered to the re-entered phase. `resume { mode: "fresh" }`
never re-enters the run: the task layer stops a parked/paused run (→ `interrupted`) and
re-runs the original task as a new run (see `docs/api/tasks.md`).

**Live log of the running phase.** A stage is only written into `stageRuns`
once it reaches a terminal state, so a still-running phase can't be found
there. While it runs, the runner exposes it via `currentStageRunId` (the
RunnerCore run id of the currently running child), and `readStageLog` tries
this live pointer first — so the frontend can tail a running phase's log as
it grows, instead of only seeing it once the phase finishes. On retry this
returns the log of the _current_ attempt, not an older terminal one.
`currentStageRunId` is cleared once the phase ends (its log is then
reachable from `stageRuns`).

## WorkflowRunnerService

**File:** `apps/api/src/workflows/workflow-runner.service.ts` (~84 KB)

### Phase: agent

1. Loads the handoff file (`consumes`) from the previous phase (if any).
2. Builds the prompt = workflow prompt + phase instructions + the handoff file's content.
   The stage task (`buildStageTask`, `build-stage-task.ts`) also names the run folder
   (`$ZIBBY_RUN_DIR`, via the `runDirAbs` option) so an agent without Bash can still
   reach earlier phases' artifacts in its subfolders. When the run has a non-blank
   `context/input.md`, the task also names it (`inputAbs`) as this run's task (in a
   sub-run that is the parent's handoff), which the phase should judge its work
   against, not only the previous phase's output.
   An agent phase may carry a custom `prompt` (≤ 20 000 chars, appended as
   `## Zadání kroku`) and a `skills: [id, …]` list (max 8; each appended after it as `## Skill /<name>` with
   the skill's body, in list order — resolved by the shared `resolveSkills`, a repeated id once). A
   legacy on-disk `skill: X` reads as `skills: [X, …]` (prepended, deduped), and a non-string one makes
   the file unreadable rather than silently dropping the skill. An external skill's body points at its installed folder, which is
   added to the stage's `grantDirs`. An unknown id in `skills` fails the stage with
   `Skill "<id>" not found` (recorded as the run's `failedReason`) — it never runs
   without it. A stage that cannot be built (unknown skill, missing agent) is
   deterministic, so it fails the run outright and never takes the `loop` back-edge.
   Any other skill lookup error fails the stage with its own message. Both fields are rejected on `tool` / `workflow` phases.
3. Calls `RunnerCore.spawn()` for a `workflow-stage` kind.
4. Waits for it to finish (polling the sidecar status).
5. Reads the output from the `produces` file (or the log's last N lines).
6. Evaluates the result (success / failure).

### Wiring: workflow stage dispatch

A stage takes **no slot of its own**. The whole workflow run holds exactly one run slot,
taken by the task scheduler at dispatch and released when the run reaches a terminal status
(`done` / `failed` / `interrupted`) **or parks** (`parked`, any reason — it is not working;
`paused-limit` still keeps it) — however many stages, loop iterations or sub-workflows it
runs. A decided approval / operator resume re-takes a slot first (waiting in the scheduler
queue when none is free); sub-runs take none of their own. See [tasks.md](./tasks.md) →
_Run slots_. There is no per-stage employee lease, no `no-employee` park, and stage runs
carry no `employeeId` / `employeeName`.

**Exclusive MCP servers.** A stage whose agent's `tools` name an exclusive MCP server (a
Playwright server on a persistent `--user-data-dir` profile allows ONE browser — a second
stage crashes with "Browser is already in use") takes that server's lock
(`McpExclusiveLocksService`) before it spawns and frees it in `finally` when the stage ends
(done, error or interrupted — a crashed holder never leaks it). Other stages needing the
same server wait **FIFO, queued not failed**. A waiting stage **keeps the run's slot**
(simplest: the holder is a working stage that ends; releasing and re-taking a slot per
stage would churn the queue). Locks are per stage, so a run parked _between_ stages holds
none; a stage held at a mid-stage approval keeps its lock, because its live child still owns
the browser. Locks are in-memory — an API restart clears them.

### Agent phase engine (claude / opencode)

A phase's `model` (and an escalation rung's) is an engine-independent **model tier**:
`haiku` < `sonnet` < `opus` < `fable` (A19). An agent phase may also pin its own engine
and model (A21):

```yaml
- id: review
  agent: code-review
  model: opus # the tier
  engine: opencode # optional: claude | opencode, over agent.engine and SystemConfig.aiEngine
  engineModel: opencode/big-pickle # optional, needs engine: opencode
```

A claude-mode agent phase resolves (`stageEngineTarget` + `resolveAiEngine` in
`runner/ai-engine.ts`):

- engine = `phase.engine ?? agent.engine ?? SystemConfig.aiEngine`;
- tier = `escalationRung.model ?? phase.model ?? agent.model`;
- on claude the tier rides `--model` as before (`phase.engine: claude` forces the native
  CLI);
- on opencode the model = `phase.engineModel ?? agent.engineModel ??
SystemConfig.opencodeTierModels[tier]` → nearest mapped lower tier → nearest mapped
  higher tier → `SystemConfig.opencodeModel` (A20). So the Kodér ⇄ Review escalation
  ladder really escalates on opencode when the tiers are mapped.

Only agent phases may set `engine` / `engineModel`; neither combines with `openaiModel`
(422 at the schema). Creating or updating a workflow whose phases' `engine` /
`engineModel` differ from the stored ones (per phase id; a new phase counts as unpinned)
needs the operator token (401 without it); other workflow edits stay open. The chat
self-API never sets or changes a phase's `engine`, `engineModel` or `openaiModel`; it writes
`phases` under the rules in `docs/api/chat.md` ("The chat self-API").

A run's start preflights each engine its agent phases resolve to, every escalation rung
included (claude once, each distinct opencode model once). An opencode stage is
preflighted again while it is built. If opencode is missing, has no model, or the model
is unknown, the stage fails as a `StageBuildError` and never runs on claude. The stage
gets the same system prompt, MCP servers and approval gate. The `--agents` catalog
applies only to claude. `thinking` runs as the model's variant of the same id when the
model has one and no explicit `#variant` (A26, see ai-engines.md); an opencode stage logs
one `ℹ opencode stage: tier <tier> → <model>[#variant]` line, noting when the thinking
level was not applied. The
boundary pause on an exhausted Claude window is skipped before a stage none of whose
attempts (first run and every escalation rung) spends the Claude subscription; a
`claude-agent/*` model does (A18). The resulting `StageRun` carries `engine` /
`engineModel`. The phase advisor runs on the stage's engine (A32, see below). The
text-only `openaiModel` stage below is unchanged and takes precedence. See
[ai-engines.md](./ai-engines.md).

### Agent phase on OpenAI (`openaiModel`)

An agent phase with `openaiModel` (one of `OPENAI_TEXT_MODELS` in
`libs/contracts/src/ai-providers/ai-providers.schema.ts`) runs on the OpenAI Responses API
instead of the local `claude` CLI. The operator picks it per step in the workflow editor
("Kde běží"). It is **text in, text out**: no tools, no shell, no MCP.

- The runner writes `<stageDir>/openai-request.json` and spawns
  `apps/api/src/workflows/openai-stage.mjs`. `instructions` is the agent's
  instructions plus its skill. `input` is the task plus the inlined `consumes` file and each
  `include` path (run-relative, must stay inside the run folder, max 200 KB each).
- The reply is written to `produces`. `qualify` still reads its `<verdict>` from it.
- `thinking` (incl. an escalation rung) becomes `reasoning.effort`; `model` is ignored.
- No memory grounding — vault content never leaves the machine.
- The stage child gets `OPENAI_API_KEY`. It is ZIBBY's own script, not a model-driven
  shell, so Law 4 still holds. The cost (from `usage` × the model's list price) goes to
  `costs.jsonl` and counts toward the run's budget.

### Review packs (`reviewPacks`)

An agent phase with `reviewPacks: true` gets the hand-curated review rule packs that
apply to its run's project. The reviewer agent stays generic: company-specific rules
live only in the vault.

- **Pack notes:** `<vault>/wiki/review-packs/*.md` (non-recursive; falls back to legacy `knowledge/review-packs/` when `wiki/review-packs` is absent). Frontmatter:
  `type: review-pack`, `lane` (e.g. `TEST`), and optional `company`, `project`, `title`,
  `order`, `paths` (globs), `runs`, `source`, `snapshot`. The body has one bullet per rule,
  starting `- **TEST-01** · …`.
- **Scoping:** a pack applies only when it declares `company` and/or `project` and every
  declared key equals the run's value. That is, the project's `companyId` and the project
  `id`. A company-only pack covers all of that company's projects. A company+project pack
  covers that one project. A run with no project gets nothing.
- **Staging** (`apps/api/src/workflows/review-packs.ts`): the matching packs are copied
  into `<stageDir>/review-rules/`. Any previous copy is removed first, so a retry starts
  clean. The folder holds:
  - `<lane>.md`: the pack body only. Two packs on one lane are appended into one file.
  - `INDEX.md`: lane, title, file, rule count, `paths` and `runs` for each pack.
  - `offered.json`: the audit manifest. It records `stagedAt`, `projectId`, `companyId`,
    and for each pack its `lane`, `title`, `file`, `source`, `snapshot`, `paths` and
    `ruleIds`.

  Staging is fail-open: no folder, no match or any error means nothing is staged and
  there is no rider.

- **Rider:** `buildStageTask` adds a `## Review rule packs` section before
  `## Zadání kroku`. It tells the agent to read `INDEX.md` and list the changed files.
  The agent then reads only the lanes that match those files, starts each rule
  finding's description with the rule id (`[TEST-01] …`, never inside the severity
  label or a heading, which other parsers read) and adds `Rule packs read: <lanes>`.
- **Audit trail:** `offered.json` says which rules were offered. The
  `● read …/review-rules/<lane>.md` lines in the stage log show which lanes were read.
  The `[RULE-ID]` tags in `review.md` show which rules produced findings.
- **Privacy:** packs are never staged on an `openaiModel` step, because vault content
  never leaves the machine. `VaultService.index()`/`search()` leave every
  `type: review-pack` note out, so a company-only pack can't reach another company's
  run through grounding or `recall_memory`. `note()` still opens them.

### Phase: tool

A deterministic **transform** between agents — no model, no tokens, no intents.
A `tool` phase runs its own explicit `commands` (joined with `&&` via `/bin/sh`) **in the stage
sandbox** (`consumes` → `commands` → `produces`): the `consumes` symlink and the
`produces` file live there, never in the project checkout. A project's own verification
lives in its repo (CLAUDE.md / AGENTS.md / README / package scripts), not in ZIBBY.

- Requires `commands` (max 50) and `produces`; `agent`/`model`/`thinking` are rejected.
- Supports `consumes`, `loop` (back-edge on failure, same retry/escalation machinery
  as any phase), and `approval: ask`.
- Exit code 0 = pass, anything else = fail. The `produces` file becomes the next
  phase's handoff.
- Env: the global AI provider keys (`OPENAI_API_KEY`, see `ai-providers.md`; tool
  and OpenAI agent phases only, lowest precedence), the project's env + secrets, plus `ZIBBY_RUN_DIR` (the run root) and
  `ZIBBY_STAGE_DIR` (this stage's sandbox) so a tool can write run-wide artifacts
  (e.g. a `book/` folder) that survive a loop re-dispatch.
- **PATH:** the repo's `node_modules/.bin` goes **first** for a tool stage, so workspace
  CLIs (`product-factory`) resolve however the API was started. Agent stages get it
  appended **last**, so a project checkout's own toolchain is never shadowed.
- A tool that pays for something outside the model (a cloud image API) appends
  `{"costUsd": n}` lines to `<stageDir>/costs.jsonl`; see _Budget_.

### Phase: system (in-process action)

A `system` phase runs a registered **action** inside the API process — no child process, no tokens,
no usage-window or budget check (it spends nothing). Fields: `action` (required, e.g.
`pr-address-comments.deliver`), optional `produces` (the action's `output`, written read-only 444 like
any produces), and `consumes` / `when` / `loop` / `approval` as for other phases.

```ts
// WorkflowRunnerService
registerSystemAction(id: string, fn: SystemAction): void;
type SystemAction = (ctx: { run: WorkflowRun; workflow: Workflow; phase: WorkflowPhase; stageDir: string }) =>
  Promise<{ ok: true; output?: string } | { ok: false; error: string }>;
```

Execution (`runSystemStage`): after the `when` / pause checks and before the usage-window and budget
checks, the stage dir is prepared like a tool phase's (so `consumes` is readable in `stageDir`), the
action runs, and a `StageRun` is recorded (`runId` `<run>.<phase>.system.<attempt>`, `done` / `error`,
`startedAt` / `finishedAt`). `{ ok: false }`, a throw, or an unknown action id (`unknown system action "x"`)
make the stage `error`: the message is saved to `<stageDir>/system.error.txt` and is what
the failure handoff (`<NN_phaseId>.failure.txt`) / the resume-context carry, so `loop` (`to`, `maxRetries`, `then`, `park`) behaves
exactly as for a failed tool or agent stage. A system stage has no core log, so the run detail's log
view for it is empty; its report is the `produces` file.

### Loop `then` values

When a phase's loop has spent its `maxRetries`, `then` decides what happens next: a phase id (jump
there with the failure context), `"fail"` (fail the run), `"park"` (durable parking for an operator
note, `parkedReason: "retries"`) or `"continue"` — "close to perfect is good enough": the run goes on
to the next phase in order. The failed stage stays in `stageRuns` (its status and verdict unchanged,
plus `steppedPast: true`) and the run's status is untouched, so it can still finish `done` (after the
last phase, outputs are delivered as usual). The same step is available on an already parked run via
`POST /api/tasks/runs/:runId/skip-parked` (`WorkflowRunnerService.skipParked`, 409 unless the run is
parked on `retries` / `limit`, or on a sub-run parked that way — the skip then happens in the child,
in every parked branch for `parallel`): it clears the parking and continues at the phase after the
parked one. `gate`, `ask` and budget parkings are not skippable. Both share `continuePast`. The run
detail's parked banner shows a "Skip phase" button; the workflow editor's loop fields have a checkbox
that sets `then: "continue"`. "Continue" on a failed or interrupted run does not re-run a phase
already stepped past.

**Partial output.** Stepping past a phase guarantees its `produces` file exists in that phase's latest
stage folder (`partial-artifact.ts`, no model call). A non-empty file the phase wrote is left
untouched. Otherwise it is built from, in order: an earlier attempt's file, the agent's last text in
the stage log, the input the phase was given, a stub heading. A built text file (`.md`, `.markdown`,
`.txt`, no extension) carries a `Neúplný výstup` notice after its first line (or frontmatter) and has
any `<verdict>pass</verdict>` removed. A structured file (`.json`, …) is only ever copied from an
earlier attempt; with none it stays missing and the next phase receives the previous phase's output.
Agents are also told to save `produces` even when their work is incomplete.

### Phase: workflow (sub-run)

Runs another workflow as one step: `workflow: <id>`, with `consumes` and `produces`
required and `agent`/`model`/`thinking`/`commands` rejected. A phase cannot name its
own workflow.

- The child starts with the handoff file's content as its `input`, the parent's
  workspace, no task, and `parentRunId` set. The parent records `pendingChild` and
  waits durably.
- **Budget:** the child shares the parent's cap — it gets at most the parent's remaining
  spend (`min(own cap, remaining)`), and its total spend becomes the stage's `costUsd`.
- **Settling:** child `done` → its latest artifact is written to `<stage>/<produces>`
  and the parent continues; child `failed`/`interrupted` (or done without an artifact)
  → the stage errors and the normal loop/park/fail rules apply. A child that skipped a phase
  and left no artifact does not error the stage: it is stepped past like the skipped phase
  (partial `produces`, `steppedPast`).
- **Parking:** a child parked (or paused on a limit) parks the parent with
  `parkedReason: "child"`; the parent un-parks when the child runs again.
- **Guards:** a cycle in the ancestor chain or a depth over 3 refuses the stage with an
  error (`sub-run.error.txt` in the stage dir).
- **Stop:** stopping the parent stops the child; the parent then lands `interrupted`.
- **Restart:** a parent with `pendingChild` is never failed on boot; it re-settles from
  the child's persisted state (a missing child counts as failed).
- Child runs are hidden from the task feed; the parent's stage links to them via
  `childRunId`.
- **Acting from the parent:** a run view carries `blockedBy` — the parked sub-runs it waits
  on (`workflow` child or `parallel` branches, leaves only, any depth, derived on read). The
  run detail shows each one with its own continue / skip phase / approval controls, acting on
  the sub-run's id. A sub-run offers no fresh re-run: it has no task, and a new run would not
  re-attach to the parent. `resume` on the parent still forwards to its parked sub-runs.

### Phase: parallel (fan-out)

`type: parallel` starts one child run per `branches` entry (`{ id, workflow, produces? }`
or an inline branch, see below; min 2, `produces` defaults to `<id>.md`), waits for all
of them and joins the results. Needs `consumes` and `produces`; `approval` and `when`
work as for any phase; no `loop` may target it. `drive()` stays serial — concurrency
lives only in the child runs, and branches may themselves contain parallel phases (same
depth/cycle guards as sub-runs).

- **Branch `type`:** `workflow` (default, absent; needs `workflow: <id>`), `agent` (inline
  agent phase: `agent`, `model`, `thinking`, `prompt`, `skills`, …) or `tool` (inline
  `commands`). An inline branch runs as a child run of a synthetic one-phase workflow
  `<workflow>.branch-<phaseIndex>-<branchIndex>`, resolved from the parent by
  `WorkflowsStorageService.get` (never stored: not updatable/deletable, so restart-safe).
  The synthetic phase consumes the parallel phase's `consumes` and inherits the parent's
  instructions, complexity, department and advisor. Cycle check applies to workflow
  branches only; the depth check to all. The workflow id must leave room for the suffix:
  a synthetic id over 128 characters is rejected at validation. Join section header:
  `## <id> — <target> (<status>)` with `<target>` = `agent <agentId>`, `tool` or the
  child `<workflow>`.
- **Index-based ids:** the synthetic id names the branch by phase and branch _position_.
  Reordering, inserting or deleting phases or branches of the parent while a branch child
  is running or parked re-points that child to a different definition (or to none — it
  then fails as not found). Don't restructure a parallel phase mid-run; let the run finish
  (or stop it) first.
- **Start:** `pendingBranches` (all branches) is persisted before any child starts; each
  child gets the handoff as input and an even share (`remaining / N`) of the parent's cap.
  A branch that cannot start (cycle, depth, missing workflow) is `failed` at once
  (`<branch id>.error.txt` in the stage dir).
- **Settle:** branch events are applied per parent on a promise chain, so only the last
  terminal branch joins and re-enters `drive()` (exactly once). Each done branch's latest
  artifact is copied to `<stage>/<branch produces>`; the joined `produces` is Markdown
  (`# <phase>`, then `## <branch> — <target> (<status>)` + run id + artifact content,
  `<target>` being the child `<workflow>`, `agent <id>` or `tool`).
  One `StageRun` carries `branches[]` and the summed `costUsd`; it is `done` iff every
  branch is `done`. A failed branch never cancels its siblings — they finish, then the
  stage and run fail.
- **Parking:** the parent is `parked` (`child`) only when no branch is running and at
  least one is parked; it un-parks when a parked branch resumes. Resuming the parent
  resumes every parked branch.
- **Stop / restart:** stopping the parent stops every non-terminal branch, then it lands
  `interrupted`. On boot a parent with `pendingBranches` is never failed; every branch
  child is replayed (a vanished or never-started branch counts as `failed`).
- The task view exposes the live branches as `pendingBranches`.

### Approval gate (`approval: ask`)

Any phase type may carry `approval: ask` — an operator checkpoint, absent (the default)
meaning fully autonomous. Once the phase lands green (`produces` written):

1. the run parks: `status: "parked"`, `parkedReason: "gate"`, `pendingGate` set, and
   `currentStage` points at the next phase;
2. an approval of `kind: "workflow-gate"`, `action: "stage-approval"` (risk `low`,
   `runId` = workflowRunId, carrying the workflow's department) tells the operator to
   review the produced file;
3. **approve** re-enters the driver at the next phase (or delivers the outputs when the
   chain is finished); **reject** fails the run (`status: "failed"`); **request changes**
   (`POST /api/approvals/:id/revise` with a note) re-runs the gated phase itself with the
   note as its resume-context ("Operator note"), resets that phase's retry counter, and
   appends the note to `<phaseId>.note.md` in the run folder — the phase lands green and
   parks at the same gate again for another review. Approving the gate of the LAST
   phase also stamps `WorkflowRun.approvedFinalGate`. When that phase produces
   `zibby-pr-review.md`, the gate approval carries `suggestedReviewEvent` (findings → REQUEST_CHANGES, none → APPROVE) and approving it with a `reviewEvent` stamps `WorkflowRun.approvedReviewEvent`, the event the review is posted with (when Code review is `auto` there, ZIBBY may sign this gate off itself as `COMMENT` when the table allows a PR comment there, resolved at the run's task's `prReview.autonomyAt`, see `docs/api/autopilot.md`); an approve body's `reviewDocument` (operator-edited text) is written over the phase's `PR_REVIEW_ARTIFACT` file by `resumeGate` before the park step reads it.
   The shipped `pr-rebase` workflow (todo-11, agent `rebase-resolver`) has no gate: it
   writes `zibby-pr-rebase.md` and the task output parks a `pr-rebase` approval instead
   (see `./inbox.md`); the agent never pushes.

#### Gate presenter seam

`WorkflowRunnerService.setGatePresenter(fn: GatePresenter)` (type exported from
`workflows/workflow-runner.service.ts`; single registrant) lets a domain present a
`gate`-reason park itself. `parkAtGate` calls it after the parked aggregate is persisted
with `{ run, workflow, phaseId, cursor }`: `"default"` raises the generic `workflow-gate`
approval; `"handled"` means the presenter raised its own approval and will call
`decideGate(workflowRunId, "approved" | "rejected")` (it may do so synchronously — the
run is already parked); `"fail"` ends the run exactly like a rejected gate. A throwing
presenter is logged and treated as `"default"`. Budget parks never go through it.
`replaceArtifact(workflowRunId, name, content)` rewrites the latest finished stage copy of
a produced file (chmod 644, write, back to 444) so an operator edit at the gate is what
later phases and their `when` see.
Approving a stage checkpoint with `checkpointArtifact` (`POST /api/approvals/:id/approve`)
goes through it for the gated phase's `produces`: the approval sheet renders GFM task lines
(`- [x] …`) of the output as a checklist, and the unticked result is what downstream phases consume.

### Conditional phases (`when`)

A phase may carry `when: { phase, exists?, match?, verdict?, negate? }`. Whenever the
cursor reaches the phase (after the operator-pause check, before the usage-window and
budget checks) the runner reads the latest output of the EARLIER phase `phase` (its
`produces`; a missing or skipped phase reads as empty): `exists` (default true) tests
non-blank, `exists: false` tests blank, `match` is a JS regex (flag `m`) on the text,
`verdict` compares its `<verdict>` token, `negate` flips the result. False means the phase
is **skipped**: no stage spawns, a `StageRun` with `status: "skipped"` (no `dir`, no cost)
is recorded, an activity record `stage-skipped` is written, `handoffSource` is untouched
and the cursor moves to the next phase — a skipped `approval: ask` phase does not park, and
a skipped last phase just lets the run finish. "A or B" is two consecutive phases with
mutually exclusive `when`s (one with `negate`). The contract rejects (`refineWorkflow`) a
`when.phase` that is not earlier or has no `produces`, an invalid `match` regex, `match`
together with `verdict`, and `match`/`verdict` with `exists: false`. `skipped` exists on
`StageRunStatus` only, not on the shared `RunStatus`.

### `consumes` resolves by name

When advancing forward (after a green phase or a skip) — and in `recomputeHandoff` on a
limit/park resume — the next phase's handoff is the latest output of the nearest earlier
phase whose `produces` equals the next phase's `consumes` and that has a `done` stage;
without such a phase it falls back to the last produced output. Back-edges still pass
the failure handoff (a retry brief or the log, see "Loop and escalation"), and a resume
that cuts a retry short passes its brief again.

### Budget (`budget`)

An optional per-run spend cap: `budget: { maxCostUsd, warnAtPct }` (`maxCostUsd > 0`,
`warnAtPct` 1–100, default 70). Absent = uncapped. The run carries a snapshot as
`WorkflowRun.budget` with `spentUsd`.

- **Spend** = the sum over every finished stage of `costUsd` (model) +
  `externalCostUsd` (the `costUsd` of each line of `<stageDir>/costs.jsonl`; a missing
  file is zero, a malformed line is skipped with a warning).
- **Warn:** the first time spend reaches `warnAtPct` of the cap, a warning is logged and
  `budget.warned` is set.
- **Cap:** the check runs at the **next phase boundary** — after the stage that crossed
  the cap, before the next one spends more. Over the cap the run parks with
  `parkedReason: "budget"` and a `workflow-gate` approval with
  `action: "spend-past-cap"` (risk `medium`).
- **Approve** raises the cap by another `maxCostUsd` (new cap = spend so far +
  `maxCostUsd`, `warned` reset) and continues; **reject** fails the run.

### Phase advisor (`advisor`, `ask_advisor`) — TODO 9

An agent phase that wants to deviate from its plan asks a stronger model with the
planner's context first, not the operator. Spec: `plans/phase-advisor.md`.

```yaml
advisor: # workflow-level default (absent = no advisor)
  model: opus # default opus
  thinking: high # default high
  maxCalls: 3 # per phase run, default 3 (1–20)
phases:
  - id: koder
    advisor: # field-by-field override, or `advisor: false` to turn it off
      from: architekt
```

- `resolvePhaseAdvisor(workflow, phaseId)` (`@zibby/contracts`) merges
  `ADVISOR_DEFAULTS` ← workflow ← phase. `advisor` is for agent phases only; `from`
  must name an existing phase.
- **Ladder** (in `OPERATING_CONTRACT`): decide mechanical adjustments alone and note
  them in the handoff → `ask_advisor` for any outcome-changing deviation →
  `ask_operator` only when the advisor says it changes scope or acceptance criteria,
  or when there is no advisor.
- **Tool:** `mcp__zibby-run__ask_advisor({ question })` on the `zibby-run` server
  (`RunMcpController` → `PhaseAdvisorService`, resolved by the `PHASE_ADVISOR` token).
  It is **not** gated by the approval hook (no `operator.question` floor).
- **Source session:** `from`, else the phase that produced the handoff this phase
  consumes, read from the `consumes` symlink (`<NN>-<phase>/<produces>` → that stage;
  `<NN_phase>.failure.txt` on a loop retry → the failing phase, e.g. the review). Only a
  settled stage of that phase is used, never a running one. The advisor runs
  `claude -p --resume <sessionId> --fork-session`, so the original session is untouched.
  On an opencode stage (A32) it runs `opencode run --session <id> --fork` through
  `spawnOneShot` (`read-guarded` profile: read/list/glob/grep anywhere, everything else
  denied, the gate plugin refuses the operator-token dir; see
  [ai-engines.md](./ai-engines.md#one-shot-calls-a32)). A session forks only on its own
  engine; a claude source with an opencode stage (or the reverse) starts fresh.
  No captured session, or a resume the CLI rejects → a fresh session. The stage record
  now keeps `sessionId` across a restart.
- **Read-only:** `--permission-mode dontAsk`, `--allowedTools Read Grep Glob`, Bash /
  Edit / Write / NotebookEdit / Task / Agent disallowed, no MCP servers, the approval
  hook on `Read|Grep|Glob` only (operator-token dir stays denied). cwd = the run
  worktree (else the project checkout, else the source stage's sandbox so `--resume` finds the session, else the asking stage's), `--add-dir <run dir>`.
  Bash is left out on purpose (stricter than the spec): `git diff --no-index` reads any
  file and the token guard can't cover Bash without the intent protocol.
- **Prompt:** the question, the asking phase id, its handoff (capped at 20k chars) and
  the advisor contract: approve, reject or propose another way within scope; reply
  `ESCALATE: <why>` and nothing else when the answer would change scope or acceptance
  criteria.
- **Falls back to the operator, never around it:** no advisor configured / not a
  workflow run, `maxCalls` reached, the run's spend (finished stages + this stage's
  `costs.jsonl`) at or over its `budget` cap (checked before spawning), a failed call and an `ESCALATE:` line anywhere in the reply return text
  that tells the agent to call `ask_operator`.
- **Audit:** every call writes `<stageDir>/advisor/NN.md` (question, answer or error,
  model, thinking, source phase + forked session, cost, duration). The slot is claimed
  with an exclusive create, so `maxCalls` is counted from these files. A note left at
  `pending` by a crash mid-call still counts against `maxCalls`.
- **Cost:** appended as `{"costUsd", "source": "advisor"}` to `<stageDir>/costs.jsonl`,
  so it lands in the stage's `externalCostUsd`, the run's `costUsd` and the budget. On
  `claude-agent/*` the cost is 0 (subscription; it counts in the Claude window instead).
- **Review:** the contract tells a reviewer to read the reviewed stages'
  `advisor/*.md`; an advisor-approved deviation is declared and not a `gap` by itself.
- **Timeout:** measured on claude 2.1.322 — a 150 s MCP tool call completes with the
  default timeout. Stages still pin `MCP_TOOL_TIMEOUT` to 30 min
  (`STAGE_MCP_TOOL_TIMEOUT_MS`); the advisor's own spawn timeout is 2 min below it, so
  the tool always answers first. No async `get_advice` variant was needed.

### Phase: qualify (an agent's verdict drives the loop, Phase 45)

An agent phase with `qualify: true` is a _subjective_ gate (a complement to
the repo's own checks, which the agents run themselves). When the phase finishes `done`, the runner parses
the last `<verdict>pass|gap|drift</verdict>` tag (case-insensitive) out of
its `produces` artifact and drives an **existing** back-edge from it:

- `pass` → the cursor moves on (no behavior change).
- `gap` → back-edge to `loop.to` (Kodér fills in the missing part of the spec).
- `drift` → back-edge to `loop.driftTo` (Architekt replans; defaults to `loop.to`).
- missing/unreadable verdict → treated as `gap` (**fail-closed** — a gated
  phase never silently passes).

Schema rules (superRefine): `qualify` is only valid on `agent` phases and
requires `loop`; `loop.driftTo` must be an existing phase id. The parsed
verdict is stored on `StageRun.verdict` (an optional field, no migration
needed), a `stage-verdict` entry is written to the activity log, and it's
folded into the failure-context handoff so Kodér/Architekt know why they
were re-run. `qualify` doesn't apply to a phase's error path (only to
`done`) — a crashed phase takes the ordinary failure route.

**Who actually opts in.** The mechanism above is only as good as the definitions
that use it. The shipped `delivery` workflow gates **both** of its judging
phases — `review` (code-reviewer) and `n-9` (test-automator) — each with
`driftTo: architekt`, so a `gap` returns the work to Kodér while a `drift`
goes back for a replan. Before that, neither was gated: the phases wrote a
verdict into their artifact and the runner threw it away, leaving the claude
process's exit code as the only pass/fail signal — a reviewer could write
"this is broken" and the run would still advance to the PR. `qualify` is
absent from a definition by default, and absence is invisible at runtime,
so `apps/api/src/workflows/shipped-workflows.test.ts` parses every shipped
`<recipes>/workflows/*.workflow.md` against `WorkflowSchema` and pins which
phases are gates.

### Demo stage (tests)

Without an LLM, stages run `demo-stage.mjs`. Besides its fail/gap/drift knobs,
`TEST_WORKFLOW_DEMO_FIXTURE_DIR` lets a demo run feed real artifacts to downstream `tool`
phases: when `<dir>/<phaseId>/<produces>` exists it is copied as the work product (the
verdict tag, if any, is appended); otherwise the usual placeholder text is written.

### Loop and escalation

```
Phase failed (or qualify: gap/drift/missing) and has loop.to
  → retry count < loop.maxRetries?
      Yes → find the escalation rung for the current retry count
            add failure context to the prompt (including the verdict, for qualify)
            re-run the phase with a (possibly higher) model/thinking
            (drift goes to loop.driftTo, gap/error to loop.to)
      No  → PARKED, or then.fail if it exists
```

**Retry brief.** When the retried phase is an agent phase (not `openaiModel`), its
handoff is a brief of file paths, not the log (`retry-brief.ts`): what was rejected (the
failed stage's `produces` file), the retried phase's usual input, the task of this run (`context/input.md`,
when non-blank), the outputs of earlier rejections in the run, and the failed stage's
full log. The log is "only if needed" after a qualify verdict; it is must-read after an
error or when the stage left no output. The retry's resume context carries the brief's
text when the stage left an output, otherwise the log tail.

`tool`, `system`, `workflow`, `parallel` and `openaiModel` targets cannot follow paths,
and a `then: <phase>` jump is not a retry: they get the log text itself. So does a retried
phase with no `consumes` in a run with no non-blank `context/input.md`, which may not be
granted the files a brief would name. A brief never names a file outside the run folder.

A pause (usage limit, operator) or a crash of the retried phase keeps the brief: the
resume hands it over again, and after a pause its text is also in the resume context (a continued
failed run gets the log tail there). Skipping the rejecting phase drops it.

**Escalation ladder** — successive "rungs":

- rung 1 after the first failure: e.g. `sonnet` + `medium`
- rung 2 after the second failure: e.g. `opus` + `high`

Rung definitions are optional — if missing, the phase retries with the same
model.

### Handoff files (consumes / produces)

Files shared between a workflow run's phases:

- Stored in the workflow run's sandbox directory.
- Each phase dispatch gets its own numbered folder `NN_<phaseId>` (e.g.
  `01_developer`, `02_code-review`, `03_developer`) in call order — a repeated
  run of the same phase via `loop` doesn't overwrite the previous output. The
  folder name is stored on `StageRun.dir`; older runs without numbers
  (`developer/`) stay readable (the lookup falls back to the bare `phaseId`).
- `produces: spec.md` → this phase writes `spec.md`.
- `consumes: spec.md` → this phase reads `spec.md` as input.
- A failed dispatch that is handed on leaves `<NN_phaseId>.failure.txt` in the run root
  (the handoff: a retry brief, or the enveloped log) and, beside a brief,
  `<NN_phaseId>.failure.log` (the enveloped full log).
- **P1-T2:** a `consumes` handoff is a RELATIVE symlink to the source
  `produces` file of the previous phase (`placeHandoff()`), not a copy — so
  the agent reads the real artifact, not an independent duplicate that could
  (say, through an accidental edit) become a source of drift. The relative
  target (`path.relative` from the symlink's directory) survives moving the
  whole run folder. Once a phase finishes `done`, its `produces` file is
  `chmod`ed to `0o444` (read-only) — a later phase can't accidentally
  overwrite it through the symlink; this has no effect on `checkpointPhase`
  (the git checkpoint worktree), which only reads that file (for the commit
  summary) and commits a different directory (the worktree, not the
  sandbox). Deleting the whole run folder (`fs.rm`) is unaffected by
  read-only files — deletion goes through the parent directory's
  permissions, not the file's own. The sandbox grant (`--add-dir`) is
  widened to the whole run's root (not just the phase's own sandbox) on a
  `consumes` handoff, since the symlink may point into a sibling phase's
  folder, and on any agent phase of a run that has a non-blank `context/input.md`
  (the task names it). A phase with neither keeps the narrow grant.

### `context/` and `output/` (P1-T3)

Besides the per-phase sandboxes (`NN_<phaseId>`), a run's root has two shared
folders, created in `start()`:

- **`context/`** — workflow-level inputs, shared across the whole run (not a
  handoff between phases). Every phase sees it through a relative symlink
  `<sandbox>/context -> ../context` (the same style as the P1-T2 handoff).
  Files are `chmod`ed to `0o444` once written — they're input to the whole
  run, not owned by one phase. The only content today: `context/input.md` —
  the operator/task input (formerly `<run>/input.md`; once also chain-fed, before
  chains were retired); it's the only "workflow-level input" concept in the
  code (no other file plays this role). `start()` writes it for every non-blank
  input (and for any input, even blank, when the first phase `consumes`, which
  then receives it as its handoff; only then does a failed write fail the start,
  otherwise it is logged and the run goes on). Every `agent` phase task names it
  unless it is blank, except an `openaiModel` phase; tool phases get no task at all. A resumed or re-driven
  phase with nothing produced upstream receives it as its handoff
  (`recomputeHandoff`).
  A task created with `fromRunRef` gets that run's latest artifact copied read-only into
  `context/from-run/<name>`, listed under a `## Výstup běhu <runRef>` section of
  `context/input.md` with its registered deliveries; an unknown run or one with no artifact
  adds nothing and never fails the new run.
  A task's attachment set (when the task targets a workflow) is copied into `context/attachments/<name>` and listed
  under a `## Přílohy` section appended to `context/input.md`; unsafe names
  (separator or `..`) are skipped with a warning.
- **`output/`** — the canonical source for output delivery
  (`resolveOutputSource`). Instead of searching for a phase where
  `produces === from`, `deliverFileOutput` / `parkOnPrOutput` /
  `openPrOutput` read `output/<from>` directly — on first read, a relative
  symlink to the producing phase's current `produces` file is lazily
  (idempotently) created there (the same style as the handoff). Older runs
  on disk without an `output/` folder (pre-P1-T3) fall back to the original
  by-phase search.

### Active work (`active-work.md`)

At the start of an `agent` phase (not `openaiModel`, not `tool`; agent and loop
runs are listed but not told) the engine writes `active-work.md` into the stage
folder when other work is live on the same project: every other task with status
`dispatched` and no outcome, with its title (the tracker label when it has one),
run id and, when its worktree exists, branch and touched files. The phase task
names the file. It is a snapshot from the start of the phase and data, not
instructions.

"Touched" means commits on no remote and not in this run's base, uncommitted
edits and untracked files (`WorkspaceService.liveChanges`). When one of those
files is also touched by this run, the file ends with `## Overlap warning`, the
phase task says so, the stage log gets `⚠ overlap with "<title>": <files>` and
the API logs a warning. It only warns: nothing is blocked or rescheduled.

Limits:

- A snapshot: work started during the phase is not reported.
- Commits already pushed are missed (an open PR's older commits do not count).
  Commits on a base branch that are on no remote and newer than this run's base
  can show up as the other run's files.
- The first phase of a run has touched nothing yet, so it lists but cannot overlap.
- Lists are cut at 50 files; best effort, a failure means no file.
- The list comes from the task store's live-task index ([tasks.md](./tasks.md#task-lifecycle)).
- A task counts as live while it is `dispatched` with no outcome. A workflow run that is `done`,
  `failed` or `interrupted` is skipped (an interrupted one writes no outcome), and so is an agent or
  loop run that is `done`, `error`, `failed` or `interrupted`. A run the scheduler does not know
  stays listed, as does a workflow task whose run folder is gone (no files, so no warning).

### Parking

A run parks when:

- the `loop` is exhausted (`maxRetries` reached) and there's no `then.fail`,
- or explicitly via `then: { fail: park }`,
- or a phase with `approval: ask` finished (`parkedReason: "gate"`),
- or the run's spend passed its `budget` cap (`parkedReason: "budget"`),
- or the operator paused it (`parkedReason: "paused"`, at the next stage boundary).

A parked workflow run:

- Is durable (survives an API restart) for the parks that have no live child:
  `retries`, `output`, `gate`, `budget`, `child` and `paused`. An `approval` park (a live stage child
  blocking on a gate decision) **survives** too: the stage child keeps running and its
  file-based approval wait stays answerable.
- Shows up in the UI with a human-review option.
- Can be manually decided by the operator (resume / abandon).
- Writes a `workflow-parked` event to the activity log.

## Consistency after a restart

Stage runs are durable (see [runner.md](./runner.md)), so a restart no longer kills a
stage. `WorkflowRunnerService` reconstructs each aggregate and looks at its current stage:

- stage `running` / `awaiting-approval` (child reattached) → the aggregate **stays
  `running`** and adopts the surviving stage; it advances when the stage settles;
- stage `done` (it finished while the API was down) → the aggregate advances and spawns
  the **next phase at boot**;
- stage `interrupted` / `error` (the child died while the API was down) → the aggregate
  still fails and nothing is spawned; the operator continues it manually
  (`continueFailed`). The dead stage is appended to `stageRuns` as `interrupted`, so
  `continueFailed` re-enters the phase that was running: a loop retry that a restart killed
  resumes at the loop target with its retry brief, not at the qualify phase that sent it there.

Runs parked `retries`, `output`, `gate`, `budget`, `child` or `paused` are **left parked** on reconstruct:
their `pendingGate` / `pendingOutput` / `parked` detail is in the persisted aggregate,
and the matching `workflow-gate` / `workflow-output` approval resumes them after the
restart.

A restart also drops every in-memory run slot — a stage whose child died while the API
was down settles `interrupted`. A reattached run that is still `running` (or `paused-limit`)
is counted again: at boot the task scheduler re-takes a slot for every dispatched task whose
run is still working, before it drains the queues, and releases it when the run settles.

<!-- ZibbyOS ZB-05a (2026-09-25): recordArtifact gains the chain-step emitter (fail-soft, like the scout emission). -->

<!-- Publishing factory P1/P4 (2026-10-01): tool phase, approval: ask, budget, default project, run-folder line in the stage task, TEST_WORKFLOW_DEMO_FIXTURE_DIR. -->

## Rename from "pipeline" (2026-10-02)

"Pipeline" is now "Workflow" everywhere (API `/api/workflows`, `workflowId` /
`workflowRunId`, `.workflow.md`, `<recipes>/workflows/`). On boot `main.ts` runs the
idempotent `migrateWorkflowRename` (`apps/api/src/shared/migrations/workflow-rename.ts`)
**before** any module reads the data root: it moves `pipelines/` → `workflows/`, renames
`*.pipeline.md`, and rewrites only the known persisted keys/values (`pipelineId`,
`pipelineRunId`, `kind|type|targetKind|makerKind|actorKind: "pipeline"`, `pipeline-stage`,
`pipeline-started|finished|parked`, a phase's `pipeline:` field, `AUTO:PIPELINES` markers) in
JSON/JSONL and in workflow/loop frontmatter. Free text is never rewritten. A per-machine
marker (`<data>/.workflow-rename.done`, git-ignored) makes it run once; an interrupted
run is simply re-run. Old web URLs (`/pipelines…`) redirect.

`WorkflowRunnerService.runFolder(runId)` returns the folder shown to the operator for a run
(`<run dir>/book` when present, else the run root; `null` if unknown) — used by
`POST /api/tasks/runs/:runId/open-folder` (see `docs/api/tasks.md`).
`artifactPath(runId, name)` is `readArtifact`'s lookup without the read (same allowlist and
candidate dirs, absolute path of the first existing file, else `null`) — the same route's
`{ artifact }` body opens that file.

The terminal `pr` output of a GitLab-linked project opens a merge request via `glab mr create` (see `workspace.md`).

<!-- Last reviewed 2026-11-27: `resolveForRun` returns `path: null` for an abstract project (no path, no gitRemote); runs go sandbox-only instead of failing. -->

## Mid-run gate

A phase's announced intent is evaluated with `GateEvaluatorService.evaluateAt(action, at)`:
the system rules computed from the autonomy table at the run's place, nothing else. Phase
agents and the workflow's department add no rules of their own (removed 2026-12-14).

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->
