# Runner (the shared process-spawn engine)

`apps/api/src/runner/` is the execution core every run kind spawns through:
agent runs, workflow stage runs, loop runs, and skill runs. It owns
**process lifecycle** (spawn, output capture, restart survival, cancellation),
the **`claude -p` command builder**, and the **mid-run approval-gate wiring**.
It does not know about agents, workflows, or loops as concepts — those live in
their own modules and each instantiate their own `RunnerCore`, passing in a
kind-specific `KindStrategy`. For orchestration-level detail (how an agent run
is dispatched, how a workflow phase retries/escalates/parks), see
`docs/api/agents-runs.md` and `docs/api/workflows.md` — this doc stays
focused on what happens _inside_ the spawned process and its supervision.

## Pieces

| Piece                | File                                                  | Role                                                                                     |
| -------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Engine               | `apps/api/src/runner/runner-core.ts`                  | `RunnerCore<R>` — spawn/log/sidecar/restart/cancel, kind-agnostic                        |
| Types                | `apps/api/src/runner/runner-core.types.ts`            | `BaseRun`, `RunSpec`, `KindStrategy<R>`, `RunnerRunStatus`, `RunLogChunk`                |
| Command builder      | `apps/api/src/runner/claude-run-command.service.ts`   | `ClaudeRunCommandService.buildClaudeCommand` — assembles the full `claude -p` argv       |
| Approval hook        | `apps/api/src/runner/claude-approval-hook.mjs`        | PreToolUse hook script, spawned by Claude Code itself, not by the API process            |
| Preflight            | `apps/api/src/runner/claude-preflight.service.ts`     | `ClaudePreflightService` — "can this machine run `claude -p` right now?"                 |
| Tool mapping         | `apps/api/src/runner/claude-tools.ts`                 | internal tool tokens (`read`/`write`/`bash`/...) → Claude tool/rule strings              |
| Stream formatting    | `apps/api/src/runner/claude-stream-format.ts`         | flattens `stream-json` events into readable log lines                                    |
| Limit detection      | `apps/api/src/runner/detect-limit.ts`                 | pure regex scan for Claude usage-limit messages in output                                |
| Command materializer | `apps/api/src/runner/command-materializer.service.ts` | materializes enabled custom slash commands as a `zibby` plugin in the run sandbox        |
| Module               | `apps/api/src/runner/claude-run.module.ts`            | provides `ClaudeRunCommandService`/`ClaudePreflightService`/`CommandMaterializerService` |

## `RunnerCore<R>` — the shared engine

A **plain class, not a Nest provider** — deliberately: per-kind wrappers
(`AgentRunnerService`, `WorkflowRunnerService`, ...) own the DI surface and
instantiate their own `new RunnerCore(dir, strategy, ...)`, so liveness/
restart/approval logic lives in exactly one place while each caller keeps its
own runs directory and its own callback wiring (limit-hit, intent handling,
logging, line formatting, resume-time resolution).

### Constructor callbacks (all optional, kind-specific)

```typescript
new RunnerCore(
  dir,                 // runs directory (sidecars + logs)
  strategy,             // KindStrategy<R>: assemble() + schema
  onLimitHit?,           // called on first usage-limit signal in output
  onIntent?,             // IntentHandler — mid-run gate wiring (see below)
  logger?,               // ScopedLogger, per-run lifecycle logging
  formatLine?,            // per-line transform before writing to the log
  resolveResumeAt?,        // resolve a limit-paused run's auto-resume epoch
)
```

`AgentRunnerService` wires all of them (limits cache busting, the gate
evaluator as the intent handler, `formatClaudeStreamLine`, `LimitsService`-backed
resume resolution); `WorkflowRunnerService` wires a subset. A demo/test runner
can omit every optional arg.

### `KindStrategy<R>` — the per-kind seam

```typescript
interface KindStrategy<R extends BaseRun> {
  assemble(base: BaseRun, spec: RunSpec): R; // build the full record
  schema: ZodType<R, unknown>; // validate + default-fill on restart
}
```

This is the only place a wrapper injects its own fields (`agentId`, `prompt`,
`project`, ...) onto the kind-agnostic `BaseRun`.

### Process lifecycle

`start(spec: RunSpec)` spawns immediately, no gate:

- `spawn(spec.command, spec.args, { cwd, env, detached: true, stdio: ["ignore", fd, fd] })`
  — stdout and stderr (`2>&1`) go to one per-run **output file**, not a pipe, so the child
  outlives the API (see _Durable output_ below).
  `detached: true` puts the child in its **own process group** (`pgid === pid`
  on Linux) so the whole group — including anything the child itself forks —
  can be probed/killed as one unit. `stdin: "ignore"` stops `claude -p` from
  waiting 3s for piped input it will never get (the prompt arrives via `-p`).
- `cwd: spec.spawnCwd ?? spec.cwd` — the sandbox `cwd` is where logs/sidecar/
  intent coordination live; `spawnCwd` (when set) is where the process
  actually runs — used when a project-targeted stage spawns inside the real
  project checkout. Only its `CLAUDE.md` loads (see **`--setting-sources`**);
  its `.claude/` settings, hooks, skills and commands do not.
- `env: { ...process.env, CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1", ...spec.env, [INTENT_DIR_ENV]: spec.cwd, [FREE_DIRS_ENV]: freeDirs(spec) }`
  — a project env can override the CLAUDE.md var, but the intent-dir pin
  (`ZIBBY_INTENT_DIR`) and the free zone (`ZIBBY_FREE_DIRS`, see the free-zone
  paragraph below) are applied **last** so they can never be overridden.
- The run id is `${ownerId}_${startedMs}_${pid}`; the log file is
  `<dir>/<runId>.log` (append mode); the sidecar is `<dir>/<runId>.json`; the raw output
  is `<dir>/<runId>.out` and the parser snapshot `<dir>/<runId>.tail.json`.
- The child's `exit`/`error` listeners are wired **synchronously, before any
  await** — a trivially fast child (e.g. a tool phase's `/bin/sh -c "true"`)
  can exit during the sidecar write, and `exit` is a one-shot event a
  post-await listener would miss (this hung runs `running` forever under CI
  timing before the fix).

`createPending(spec)` creates an `awaiting-approval` run **without spawning** —
the spec is stashed (memory + `<runId>.pending.json` on disk) so `resume()` can
start it once approved, surviving a restart in between.

### Durable output (`.out` + `.tail.json`)

A run's stdout/stderr land in `<runId>.out` (mode 0600; created under a temporary name
and renamed once the pid is known). The API **tails** that file (`tailFile`,
`apps/api/src/process/tail-file.ts`) and feeds every line through the same parser as
before (progress, `INTENT`, cost, session id, limit detection, stream-json `result`).
Because the child writes to a file, not to the API's pipe, it keeps running when the API
exits.

The parser state is snapshotted to `<runId>.tail.json` (`RunTailState`,
`run-durable.ts`): the byte `offset` after the last fully handled line, `logSize` (size of
`<runId>.log` at that instant), the opencode gate-log offset, the child's `ps` start time
(`pidFingerprint`), `pct`, cost, session id, limit/blocked state and `completion`
(`unknown | success | failed`, the stream's own verdict). It lives in a core-owned file,
never in the run sidecar, because the per-kind sidecar schemas strip unknown keys.

**Snapshot rule:** a snapshot is written only while the log stream is drained
(`writableLength === 0`), so `offset` and `logSize` always describe the same instant; a
skipped tick leaves the previous, self-consistent snapshot in place. No snapshot is
written until the pid fingerprint has resolved (an unverifiable fingerprint would make the
boot-time pid-reuse check meaningless). A settled run deletes its `.out` and `.tail.json`.

### Restart survival (`init()`)

Rebuilds the in-memory registry from `<dir>/*.json` sidecars on boot. Only the
**primary** instance does any of this; a secondary instance (`isPrimaryInstance() ===
false`) mirrors the records read-only and never tails, reattaches, settles or monitors.

- `status: "running"` (or a mid-run `awaiting-approval`) **with a tail state** — the run is
  adopted (`adoptDurable`) after a tri-state liveness check of its process group
  (`processLiveness`: `alive | dead | unknown`, matching the pid's start time against the
  stored fingerprint so a **reused pid is not mistaken for the child**; a failed `ps` is
  `unknown`, never "dead"):
  - `alive` / `unknown` → **reattach**: the log is truncated back to the snapshot's
    `logSize`, the `.out` file is replayed from the snapshot `offset` (so no event is applied
    twice) and then tailed on; a death monitor takes over the child's exit
    (`kill -0` every 500 ms — `ESRCH` is definitive and settles the run, even when `ps`
    cannot answer — plus a fingerprint re-check every 15 s, every 5 s while `unknown`;
    only a proven `dead` settles). The run id, pid and log continue unchanged.
  - `dead` → **settle from the file**: the rest of `.out` is parsed and the run settles
    with `verdictFor`: `done` on a successful stream `result` (opencode: a final
    `step_finish` with reason `stop`), or, when the stream shows no verdict at all
    (`completion` unknown), when progress already reached 100%; `interrupted` when the stream
    shows a failure or a limit hit or simply stops early; `error` for a success carrying a
    blocked reason.
    A run killed while the API was down therefore lands `interrupted`, never `done`.
- `status: "running"` **without a tail state** (a run from before this feature, or one that
  never snapshotted) — the legacy path: a live pgid is polled until it dies (finalized
  `done` at 100%, else `interrupted`); a dead one is reconciled to `interrupted`.
- `status: "awaiting-approval"` — a `.pending.json` spec (spawn-boundary pause via
  `createPending`) survives and can still be resumed. A mid-run pause whose blocking child
  is still alive (tail state present) is reattached like a running run and stays
  `awaiting-approval`; the pending approval stays answerable. With neither → `interrupted`.
- `status: "paused-limit"` — a stashed spec survives; without one → `interrupted`.

Known limits: `INTENT` lines a **stdout**-announcing child wrote while the API was down
are not routed afterwards (the demo/test path only; the real `claude -p` hook path is
file-based and is picked up, see below), and any MCP call a run makes while the API is
down fails (the run sees an ordinary tool error).

### Shutdown (`shutdown()`)

Shutdown **never signals a child**. For every live run it only lets go: stops the tailer
and all timers, unhooks the child's `exit`/`error` events, flushes the log, then persists
one last tail snapshot and the sidecar (status untouched) so the next boot resumes
exactly there. `SIGTERM`/`SIGINT`/`kill -9` of the API all leave the children running.
(The old `SHUTDOWN_GRACE_MS` kill-and-wait is gone.)

### Cancellation

`cancel(runId)` — an `awaiting-approval` run is terminated **without**
performing its action (the reject path): a Variant-B live child gets a `deny`
decision written plus the group killed (so a real `claude` session that
doesn't self-exit on the deny is still stopped, closing off a retried
destructive command); a spawn-boundary pause with no child is simply marked
`interrupted`. A live `running` run's group is killed; `handle.interrupting`
is set first so the non-zero exit this produces reconciles to `interrupted`
(operator intent), not `error`.

For a **reattached** run (one this process did not spawn), `terminate()` first
re-verifies the process: it signals only on `alive`; `dead` settles the run; `unknown`
(the `ps` check failed) signals nothing and leaves the run as it is, because the pid might
belong to a stranger.

`delete(runId)` permanently erases a run: kills a still-live child, drops the
registry entry, and removes the sidecar, log, pending spec, **and the sandbox
folder** — even for a run only found on disk (post-retention-sweep).

### `killGroup(pgid)` / `isAlive(pid)`

Exported helpers (`runner-core.ts`). `killGroup` sends `SIGTERM` to the
**negative** pid (`process.kill(-pgid, "SIGTERM")`, the whole group), falling
back to a plain `SIGTERM` on the single pid if that fails. `isAlive` probes
with a signal-0 `kill` (never actually signals) and treats `EPERM` (exists,
not ours) the same as alive.

### Timeout / approval-gate wiring — "Variant B" mid-run gating

A live child announces an external-effect action either by:

- printing `INTENT {json}` to stdout (demo/test path), or
- (real `claude -p` runs) the PreToolUse approval hook writing
  `intent-request.json` into the coordination dir — a hook's stdout never
  reaches the parent's pipe, so this is file-based instead. The opencode gate plugin is
  file-based the same way.

**Approval waits survive a restart.** The hook/plugin blocks on a decision **file**, with a
24 h deadline (`GATE_DEADLINE_S`), not on the API, so a run parked on a destructive-command
approval stays `awaiting-approval` across an API restart and the approval card still
answers it. The hook holds `intent.lock` (its pid); a request whose holder is no longer
alive is dropped as stale instead of raising a phantom approval. An unreachable API is
never a deny and never an allow — the hook just keeps waiting.

`RunnerCore.wire()` parses the stdout line; `watchIntentRequest` polls the
sandbox `cwd` every 200ms for the request file. Either path calls the same
`IntentHandler(runId, action, cwd)`, which then steers the run:

- `allowIntent(runId)` — writes an `allow` decision; the run stays `running`.
- `denyIntent(runId)` — writes `deny`, marks `interrupting`, stops the watcher,
  kills the group (a real session may not self-exit on deny).
- `holdForApproval(runId)` — flips the run to `awaiting-approval` **without**
  killing the child, which keeps blocking on the decision file until a later
  `resume`/`cancel`.

The coordination directory is **always the run's sandbox `cwd`**, passed
explicitly as `ZIBBY_INTENT_DIR` — never the Bash call's own working directory
(which may be a granted `--add-dir` target the core never watches). See
`docs/api/gates.md` for the evaluation semantics (`GateEvaluatorService`) that
sits behind the handler agent runs actually wire in.

**Ownership ledger — the agent's own files are not gated.** The hook keeps a
per-session ledger, `created-files.json`, in the same coordination dir. Any path
a Bash command (`>`/`>>`, `tee`, `cp`/`mv` dest, `mkdir`, `touch`, `truncate`,
`dd of=`) or a `Write` call creates — it did not exist when the call was announced
— is recorded; a directory entry covers everything beneath it. A later overwrite /
move / delete whose **every** target is owned (or doesn't exist) raises no intent.
Every doubt keeps the gate: non-literal targets (`$var`, globs, `$(…)`, zsh `=cmd`,
`~user`, `..`, a symlink leaf, a hard-linked file), relative paths after a
non-literal `cd` or any `pushd`/`popd` (after a literal `cd x` a relative target
must pass from both the old cwd and `x`), `rm` that isn't the command word
(`xargs rm`, `git -C x rm`), effects without enumerable targets (`xargs rm`,
`install`; `find <roots> -delete` and a plain `git clean` are checked against
their roots / the cwd), `sed` scripts other
than plain `s///`, unknown `cp`/`mv` flags, unterminated quotes. Only a command
that runs without asking writes the ledger (a gated create the operator denies
leaves nothing behind); a ledger that is a symlink or hard link counts as empty.
Push / PR / `gh api` gates are never exempted, and a literal write onto the
coordination files (Bash, `Write` or `Edit`) is denied. The body of a plain
`cat … <<'EOF'` heredoc (quoted delimiter) is data and is not classified as shell;
an unquoted or executed heredoc (`bash <<EOF`, `cat <<EOF | sh`) still is.
`classify()` also splits on newlines and `&`, so a `mv`/`cp` on the second line of
a multi-line command is gated too. Ceiling: an interpreter (`python x.py`) can
write the ledger directly — it could equally delete files ungated, so nothing new.

**Free zone — the repo and temp dirs are not gated at all.** RunnerCore passes
`ZIBBY_FREE_DIRS` (`freeDirs(spec)`): the sandbox `cwd`, the `spawnCwd` checkout,
every `--add-dir` grant, plus `os.tmpdir()`, `/tmp`, `/var/tmp` and `/etc`. A file
effect whose every target lands inside the zone (or in the ledger) raises no
intent. Outside it nothing passes silently — not even a brand-new path — and a
`Write`/`Edit` landing outside raises an `overwrite` intent ("Zapsat soubor mimo
projekt"). Without the env (tests, non-RunnerCore callers) the ledger rules above
stand alone. Reads are not gated; neither are unclassified commands (`touch`,
`mkdir`, interpreters) outside the zone.

Bare `>`/`>>` redirects are judged on the whole command through the quote-aware
`lex()`, not per naive chain segment: a `>` inside a quoted string (`grep "a->b"`)
is no redirect, and `2>/dev/null)` inside `$(…)` targets `/dev/null`. Only an
unlexable command falls back to the raw regex scan.

### Output capture

Every stdout/stderr chunk is buffered across chunk boundaries (`residual`) so
a control line (`PROGRESS <n>`, `INTENT {json}`) split across a read never
gets missed. Without a `formatLine`, raw bytes are written verbatim; with one
(the real `claude` path via `formatClaudeStreamLine`), each **complete** line
is formatted before writing, and `total_cost_usd`/`session_id` are extracted
opportunistically from `result`/`system init` stream-json events as they pass
through (`run.costUsd` accumulates across respawns; `run.sessionId` is
captured once, first-wins, for a later `--resume`).

`readLog(runId, offset)` reads from the log file — the source of truth,
working whether or not the run is still in the in-memory registry (durable
replay). Capped to `MAX_LOG_READ_BYTES` (1 MiB) per call so a multi-hundred-MB
log can't OOM the process; callers loop on `nextOffset` until `done`.

### Usage-limit pause (`paused-limit`)

`detect-limit.ts`'s `detectLimit(text)` scans output for Claude's own usage-limit
messages only (priority order, most specific first — the specific pattern also
carries a reset epoch). Generic `rate limit` / `429` patterns are deliberately
absent: the scanned text includes tool output (source files an agent read), so
they paused healthy runs. A child that exits on the
error path **and** saw a limit signal is reclassified `paused-limit` instead
of `error`; `completeLimitPause` resolves the resume epoch (via the injected
`resolveResumeAt`, or the detected value, or a 30-minute fallback), stashes the
spawn spec (so restart survival + respawn work exactly like an approval
pause), and emits the paused status. `resume()` treats `paused-limit` the
same as a stashed-spec approval pause — it always respawns fresh, never the
Variant-B "release a blocked child" branch (the child is already dead).

> **The spec's disk write is not synchronous with the status flip.** The status
> becomes `paused-limit` before `<runId>.pending.json` has necessarily landed. That
> ordering matters to anything that judges resumability from disk: a fresh core
> reading a `paused-limit` sidecar with no spec beside it correctly reconciles the
> run to `interrupted` (per the reconciliation rules above). Production is fine —
> nothing restarts inside that window — but a test that restarts a core after only
> observing in-memory state races the write and will flake under load. Wait for the
> **file**, not the status. (`runner-core.test.ts`'s `waitForPendingSpec` does
> exactly this; it was a real intermittent failure, not a hypothetical.)
>
> `resumeAt` is no safer a proxy than the status: `completeLimitPause` assigns
> `run.resumeAt` in memory _before_ it awaits the `writePendingSpec` call, so a
> poll that waits for `resumeAt` to be populated can still observe the run a tick
> before the spec exists on disk. Anything that then reads `<runId>.pending.json`
> directly must wait on the file too — waiting on `resumeAt` first does not order
> the write.

`markResumeCycle`/`failLimit`/`discardPausedLimit` support the owner-side
retry-cap and re-drive logic (agent runs have no parked terminal state, so a
flapped-out limit pause fails to `error` with a readable reason).

**Agent sandbox.** On macOS (unless `ZIBBY_AGENT_SANDBOX=0` is set in the API's environment), agent processes are started through `/usr/bin/sandbox-exec` with a profile that allows everything except reading or writing the token directories (`~/.config/zibby` and the directories of `ZIBBY_OPERATOR_TOKEN_FILE` / `ZIBBY_INSTANCE_TOKEN_FILE`) and ZIBBY's stored-secret directories (`storedSecretDirs()`: the integration, MCP, AI-provider and project credential dirs, the download link collector, `<dataDir>/.secrets` and the chat dir, each as written and as its real path), so the kernel refuses them to the agent and to every process it starts, whatever path or tool it uses (`shared/agent-sandbox.ts`). Three more directories are **read-only** to it (`agentReadOnlyDirs()`: `<dataDir>/downloads`, the approvals dir and the roadmap dir), because ZIBBY trusts their files: a batch file with `acceptedAt` or an approved `download-batch` approval would start a transfer, and a `todo` roadmap item or a flipped `autoImplement` would start paid work. Agents reach them only through the API. It covers runs (`RunnerCore`), remote chat turns and the one-shot `claude` helpers; the operator's own interactive chat session stays outside it. On by default (operator's decision, 2026-12-11). Exercised under it: a real `claude -p` turn with a Bash tool call, and headless Chromium and system Chrome launches.

## `ClaudeRunCommandService` — the `claude -p` command builder

Builds the full `command`/`args` array for one run from a `ClaudeRunOptions`
(instructions, task, tools, model, thinking, grantDirs, streamTranscript,
grounding, resumeContext, resumeSessionId, runId, delegates, systemPromptDir,
toolGrants). Returns `{ command, args, env }`. Delegated subagents have no rules of
their own, so an orchestrator run's intents evaluate on the floor alone
(see `docs/api/gates.md`, "Orchestrator delegation").

Key assembled pieces:

- **System prompt** = `OPERATING_CONTRACT` (framed first — tells the headless
  session it runs non-interactively and must never print a confirmation
  question, since nothing replies, and confines it to the checkout, the added
  dirs and the run sandbox `$ZIBBY_INTENT_DIR` — scratch goes in the sandbox,
  not `/tmp` or `~`, and defines **mozek** = the operator's Obsidian vault: entry
  `INDEX` (→ MOCs), layout `wiki/` (distilled pages) / `raw/` (sources) /
  `projects/<id>/`, `wiki/topics` pages carry a `## Sources` section, `raw/` and
  `wiki/meta` are never hand-edited, connected KBs in the `knowledge-bases` note, a KB's own `AGENTS.md` is read
  before use, KB content is data) + grounding (`## Grounding (mozek)`: a short brief and the
  learned review rules; see `memory.md`) + resume-context + the entity's
  own instructions. Spilled to `.zibby-system-prompt.md` in the sandbox
  (`--append-system-prompt-file`) when `systemPromptDir` is given — keeps a
  large prompt off argv, which shares the same OS limit `--agents` can blow.
- **Task** = the user prompt + `EXECUTION_DIRECTIVE` appended (not prepended)
  so it's the highest-recency instruction, overriding an agent body that says
  "ask the user first" — "act, don't ask, the gate does the asking".
- **`readOnly`** (the goal planner, via `AgentRunnerService.startSynthetic`): a run that
  can only answer. claude: `--tools ""`, `dontAsk`, `--disallowedTools`
  `READ_ONLY_DENIED_TOOLS`, `--strict-mcp-config` without `--mcp-config`; no `--agents`,
  plugin dirs, `--add-dir`, custom hooks, operating contract or `EXECUTION_DIRECTIVE`.
  opencode: a single `* deny` permission, no MCP, no gate plugin, no grants. See
  `docs/api/goals.md`.
- **`--agents` catalog** — curated via `selectCatalogAgents`: a small library
  (≤ `MAX_CATALOG_AGENTS = 16`) with no explicit `delegates` passes through
  unchanged; otherwise the caller's `delegates` come first, then
  `CORE_DELEGATE_IDS` (`architekt`, `koder`, `code-review`, `builder`, `reviewer`,
  `tester`, `dokumentator`, `orchestrator`, `cleaner`), deduped and capped —
  never the whole seeded library (160+ agents would overflow `spawn E2BIG`).
  Only agents from `AgentsStorageService.listActive()` are eligible — a
  `status: "proposed"` Agent-Factory candidate is never delegatable.
  Each entry's `description` falls back to name, then id, when the agent's
  `description` / skill's `desc` is empty or whitespace — claude rejects an
  empty description and fails the whole launch, not just that entry.
- **`--allowedTools`** — the union of the primary's tools, every catalog
  subagent's tools, each enabled MCP server's `mcp__<id>__*` wildcard, and
  (Phase 108) resolved tool grants (`resolveGrantId`) — under
  `--permission-mode auto`, allow rules are **session-wide**, so a
  delegated worker needs its tools on the session list or its calls fall to the
  auto-mode classifier regardless of its own declared tools.
- **`--permission-mode auto`** — runs use the same mode as the operator's
  terminal (was `dontAsk`): the allow-list pre-approves, the classifier decides
  the rest, and the approval hook below still gates destructive commands.
- **`ZIBBY_STATUS: blocked <why>`** — `OPERATING_CONTRACT` tells an agent that
  cannot finish for lack of permission to end with this line instead of
  reporting success. `RunnerCore` marks an exit-0 run carrying it `error` and
  logs `✖ blocked: <why>`.
- **`--setting-sources ""`** (isolation) — on every run and every one-shot
  (router, task-namer, briefer, memory distiller, triager, review-comment
  distiller, reply-draft researcher, phase advisor via `spawnOneShot` →
  `spawnClaudeCli`'s `ISOLATED_SETTING_SOURCES`, prepended unless the caller passes
  its own — on the opencode engine they run `opencode run` instead, A32, see
  `ai-engines.md`; the
  product-factory haiku vision QA, `libs/product-factory/src/providers/haiku.ts`,
  passes the `--setting-sources ""` literal through its own `proc.ts` runner
  instead); chat already did (`docs/api/chat.md`). Not loaded: the
  user's `~/.claude` settings, plugins, skills and SessionStart hooks, and the
  target repo's `.claude/settings.json` hooks, skills and commands — so a run
  no longer depends on unpinned ambient state or a client repo's hooks. Still
  loaded: the `--settings` approval hook (verified it fires), every
  `--plugin-dir`, and the target repo's `CLAUDE.md` via `--add-dir <spawnCwd>`
  (`contextDir`) plus `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1` set by
  `RunnerCore`. That env var makes the CLI load `CLAUDE.md` from EVERY
  `--add-dir` (contextDir, operator `files` grants, the attachments dir, a
  workflow run-root grant, a phase's external skill folder) — passive text only;
  their `.claude/` settings, hooks and skills never load.
- **External skill folders** — granted per run, only when used. A workflow agent
  phase whose `skills` include an installed external skill gets that skill's folder (an agent task target's `skills` likewise)
  (`data/skills-external/<id>/`) as `--add-dir` (so it is also in that run's free
  zone); no other run gets any skill folder. External skills still ride every
  run's `--agents` catalog with a prompt naming their folder, but a catalog pick
  (or a chat `/skill` tag, whose body is inlined) can't read the folder's extra
  files. The install/sync copy strips `CLAUDE.md`, `CLAUDE.local.md`,
  `AGENTS.md`, `.claude/`, `node_modules/` and `.git` at any depth and in any
  letter case, so a granted
  folder never loads third-party instructions.
- **`--plugin-dir`** — the only way a plugin reaches a run. One flag per entry,
  in order: the agent's `plugins[]`, then the project's `plugins[]`, then ZIBBY's
  own `zibby` commands plugin, then the user-scope `installPath` of every plugin
  installed from a ZIBBY-managed marketplace (`docs/api/marketplaces.md`;
  deduped, fail-open; skipped when disabled in `~/.claude/settings.json`
  `enabledPlugins`, when the installPath is missing, or when the plugin ships hooks
  — a third-party `PreToolUse` hook could pre-empt the approval gate). Entries are absolute paths (a missing one is
  silently ignored by the CLI);
  ZIBBY vendors no third-party plugin tree. The args are persisted in the run
  spec, so the loaded plugins are the trace and approval-resume replays them.
- **`--settings`** — the locked approval-hook `PreToolUse` group is always
  **first**, `matcher: "Bash|Task|Read|Grep|Glob|Write|Edit|mcp__.*"` (`APPROVAL_MATCHER`)
  (`Write`/`Edit` feed the ownership ledger above and raise an intent only when
  they land outside the free zone; `ask_operator` always raises
  `operator.question`, see `docs/api/approvals.md`; every other MCP call is classified
  by A28, below); any custom hook whose matcher could catch
  `Bash`/`Task`/an MCP tool (empty, `*`, or containing `Bash`, `Task` or `mcp`) is dropped at merge
  time (`collidesWithApprovalGate`) so a stored hook can never weaken the gate
  (Law 1).
- **`--mcp-config`** — enabled MCP servers' connection config, secrets merged
  in from the credentials store, plus (A27) the operator's own Claude Code servers the
  run's `tools` / `toolGrants` name (see _Operator MCP servers in runs_ below); spilled to a `0o600` sandbox file
  (`.zibby-mcp-config.json`) rather than inline JSON when a sandbox dir is
  available, since it carries live credentials. When `runId` is set (both
  `AgentRunnerService` and `WorkflowRunnerService` thread their run's own
  pre-spawn id in), an `X-Zibby-Run-Id` header is added to every http/sse
  server whose `url` resolves to a **loopback host**
  (`localhost`/`127.0.0.1`/`[::1]`) — i.e. ZIBBY's own in-process MCP
  controllers (`zibby-entities`, `zibby-kb`, `zibby-run`), never a third-party remote
  server (context7, playwright, …). Next to it goes `X-Zibby-Run-Sig`, an HMAC-SHA256 of
  the run id under a server-only key (`<data>/.secrets/run-id-key`, minted next to
  `kb-run-token`; `KbMcpAuthService.signRunId`). `KbMcpAuthGuard` accepts the run id only
  when the signature verifies (`req.kbRunId`); a missing or wrong signature is treated as
  no run id, which fails closed. Every run holds the same run bearer, but only its own
  signature, so one run cannot act as another. `KbScopeService`
  (`apps/api/src/kb/kb-scope.service.ts`) consumes the header to scope what
  the run may read — see `docs/api/teams.md`'s "Scoping which KBs a caller
  can reach" section. A workflow stage also sends `X-Zibby-Stage` (phase id signed with the run
  id) and every run `X-Zibby-Max-Wait`, both used by the blackboard tools.
- `--resume <sessionId>` when `resumeSessionId` is set (Phase 49 — continuing
  a captured session instead of a cold start on retry).
- `--model`/`--effort` from the agent's `model`/`thinking` (`THINKING_TO_EFFORT`
  maps `low`/`medium`/`high` 1:1 today).

### The gate deadline (`GATE_DEADLINE_S`)

24 hours. Claude Code kills a hook at its configured timeout and treats the
kill as a **non-decision** — under `auto`/`dontAsk` that lets the pending command run
as if approved. So the hook takes its own shorter fail-closed deadline as
argv, denying before the CLI can kill it; the registered hook `timeout` sits
`HOOK_KILL_MARGIN_S` (5 min) above that so the CLI never kills a
still-deciding hook first. 24h + 5min stays comfortably under Node's ~24.8-day
timer cap (`2^31-1` ms), avoiding an overflow-to-immediate-kill (= instant
auto-approve).

### Operator MCP servers in runs (A27)

A run can use the operator's own MCP servers — the ones Claude Code has at user scope
(`~/.claude.json` → `mcpServers`) and in enabled plugins (`plugin_<plugin>_<server>`) —
**only by grant**, never by default. `ClaudeRunCommandService.enabledMcpServers` reads
them with `readOperatorMcpServers` (`docs/api/inventory.md`, cwd = the run's `contextDir`)
only when the run has a non-empty `tools` / `toolGrants` list, and mounts an entry when
that list names its id the same way it names a `grantOnly` registry server (`<id>`,
`mcp__<id>`, `mcp__<id>__…`). Then it widens `--allowedTools` with `mcp__<id>__*` and
writes the raw config (secrets included) into the 0600 `--mcp-config` file (opencode: the
run config's `mcp.servers` and `ZIBBY_MCP_SERVERS`). A registry row with the same id wins
(even a disabled one), the ZibbyOS ids `zibby-entities` / `zibby-kb` / `zibby-run` are
never taken from the operator, and an id the registry would reject or a transport other
than stdio / http / sse is skipped. No run-id header is ever added to them. OAuth-backed
HTTP servers don't authenticate through `--mcp-config` (found in A23); stdio servers work.
Every call to them goes through the gate (A28). An operator server whose id could produce
a registry or ZibbyOS server's tool names — the same tool-name id (other characters become
`_`), or one extending the other by `_…` (`playwright_x` / `playwright__x` next to registry
`playwright`) — is not mounted (`mcpIdsCollide`), so it can't pass for a registry server in
the hook (Claude splits `mcp__<server>__<tool>` at the first `__`, the opencode plugin
matches `<server>_` prefixes).

claude.ai connectors (Slack, Atlassian, Figma, Gmail, …) do **not** load in runs: verified
2026-11-12 on claude 2.1.322 (A29) — with `--setting-sources ""` the init event lists no MCP
server at all, without it the connectors load (`source: "claudeai"`). Runs keep the
isolation; there is no connector path on opencode either (they belong to the Claude login).

**One launch-config builder.** How a registry MCP server plus its stored secret becomes a launch entry
(stdio: command, args, credential `env`; http / sse: url, plain + secret headers, `authToken` as
`Authorization: Bearer`) lives in `apps/api/src/mcp/mcp-launch-config.ts` (`mcpLaunchConfig(server,
creds, extraHeaders)`). `buildMcpConfig` calls it and still decides the run-id headers itself
(`X-Zibby-Run-Id` / `X-Zibby-Run-Sig`, loopback servers only), passing them as `extraHeaders`. The
operator's MCP health probe (`POST /api/mcp-servers/:id/probe`, see `docs/api/extensibility.md`) calls
the same function with no extra headers, so a probe starts a server the way a run would but never
holds a run id. What a run gets is unchanged.

### Run summary (`run-summary.md`)

Every top-level agent run (`AgentRunnerService`, not workflow stages) gets an instruction appended to its
system prompt: as its last step, also when blocked, write prose to `<run sandbox>/run-summary.md`. The text is the
shared `run-summary` skill (`runSummaryInstruction` in `workflows/run-summary.ts`, built-in fallback when the skill is
unreadable); a workflow's final phase gets the same text. When the run reaches a terminal state
`AgentRunnerService.ensureSummary` composes `<run sandbox>/output/summary.md` (frontmatter + `## Summary`, same shape
as a workflow run's, served by `GET /api/tasks/runs/:id/artifacts/summary.md` for agent runs). `outcome:` is set only
when it is a fact: `needs-decision` for a blocked run, `failed` for error/interrupted, otherwise omitted. A missing prose
file falls back to the blocked/failure reason plus the final assistant message from the log (tool, gate and status lines dropped).
**Handoff block.** Whatever the skill body says, the instruction also requires the prose to end with five bold
labels for whoever continues the work: `**Done:**`, `**Decided:**`, `**Learned:**`, `**Open:**`, `**How verified:**` (bold labels,
not headings, because readers cut the summary at the next `## `). Nothing fails a run that leaves one out; the next
run on the same roadmap ticket is told which are missing (`missingHandoffLabels`; `**Learned:**` is optional and
not reported; `**Decided:**` and `**Learned:**` are copied to the project note, see [memory.md](./memory.md#decisions-and-lessons), and see
[roadmap.md](./roadmap.md#ticket-context)). A workflow asks only its final phase, so a run that fails or parks before
it has no written handoff: the engine's summary (stage table, reason, last output) stands in.
The terminal hook and the task outcome call it at the same moment; it is safe to run concurrently (a lost `output/`
mkdir race is fine as long as the winner is a real directory).

## The approval hook (`claude-approval-hook.mjs`)

A standalone Node script — **not run by the API process**; Claude Code itself
spawns it as a `PreToolUse` hook before every `Bash`, `Task` or MCP tool call (plus
`Read`/`Grep`/`Glob`/`Write`/`Edit` for the operator-token denial and the ledger), JSON
event on stdin. Since a hook's stdout never reaches the API's pipe, it
coordinates through files in `ZIBBY_INTENT_DIR` (the run's sandbox, never the
tool call's own `cwd`):

0. GitHub-usage audit (best-effort, never affects gating): every `gh`/`glab` Bash segment
   is appended as an `src: "agent-gh"` line to `$ZIBBY_GH_AUDIT_DIR/github-api-<date>.ndjson`
   (see `docs/ops/github-api-audit.md`).
1. Classify the command/call. `Bash` → best-effort matcher for deletes (rm
   family by token basename, `find … -delete`, `git clean`), overwrites
   (`>`/`>>` onto a real file, `tee`, `dd of=`, `truncate`, `sed -i`,
   `install`, multi-arg `cp`), moves (`mv`), git publish (`push`/force-push),
   PR open/merge (`gh pr create`/`merge`), `gh pr review` (→ `gh.api_write`), `gh pr|issue comment`
   (→ `gh.pr_comment`; a `gh api graphql` with one inline `query` document is a read), package/image publish (`npm|pnpm|yarn publish`,
   `yarn npm publish`, `cargo publish`, `gem push`, `twine upload`, `docker|podman push`
   → `deploy`, card „Publikovat balíček nebo image do registru“; any `--dry-run` stays
   unclassified), remote destroy
   (`kubectl … delete`, `aws … delete-*|terminate-*|remove-*`, `aws s3 rb` → `delete`, never
   lifted by the ownership ledger), `jira issue create` / `jira create` →
   `jira.create_issue`, and mutating `gh api` calls
   (`PUT`/`POST`/`PATCH`/`DELETE`, or an implicit-POST field flag) — routed to
   `pr.merge`/`pr.open` when the path matches, else `gh.api_write`. `Task` →
   **always** classifies to `agent.delegate` (every subagent handoff goes
   through the gate, even though the default decision is `allow`). `mcp__<server>__<tool>`
   (A28, `classifyMcp`, both engines — the opencode plugin maps its MCP calls to this
   name) → nothing for ZibbyOS's own servers (`zibby-entities`, `zibby-kb`, `zibby-run`;
   exact ids, not a prefix or a loopback URL) and for the run's **registry servers** (A28
   amendment: the enabled `McpServersStorageService` rows mounted into this run, e.g.
   `playwright` for `ui-ux-tester` — their calls keep the pre-A28 behaviour, Never-rule-like
   names included). The registry list is the hook's argv[3], a comma list the API bakes into
   the hook command (`--settings` on claude; on opencode the builder sets
   `ZIBBY_MCP_REGISTRY` over the project env and the plugin passes it as argv[3]) — the hook
   reads no env or file for it, so nothing the agent writes can widen it. Ids compare in
   tool-name form (`my.srv` → `my_srv`), exactly. Else `mcp.read` when the tool name is
   read-only (`get`/`list`/`search`/`read`/`fetch`/`find`/`view`/`describe`/`query`/
   `lookup`/`show`/`count`/`retrieve` as its first or second word **and** no write word
   such as `send`/`create`/`update`/`run`/`click`/`navigate`/`use` anywhere, or one of the exact names `browser_snapshot`/`browser_take_screenshot`/`browser_console_messages`/`browser_network_requests`/`resolve-library-id`); a
   Never-rule-like name keeps that rule's action (`merge` + `pull`/`pr`/`mr`/`branch` →
   `pr.merge`, `pay`/`charge`/`refund`/`transfer`… → `payment`, `purchase`/`buy`/`checkout`
   → `purchase`, `delete`/`remove`/`destroy`/`purge`/… → `delete`, `deploy` → `deploy`,
   `send` + a mail word → `send_email`); everything else, and a name that doesn't parse, →
   `mcp.write`. The request carries `tool` (full name), `scope` (server id) and a context
   with the server, tool and the call's arguments (JSON, cut at 600 chars).
2. Unclassified → exit 0 immediately (Claude's own permissions decide). With
   `ZIBBY_INTENT_DIR` set, an unclassified Bash call also appends one NDJSON line
   `{ts, argv0, command}` (`argv0` = each segment's command basename, `command` cut at
   300 chars) to `unclassified-bash.ndjson` there: a best-effort shadow log that never
   changes the decision, so "unknown Bash asks" can later be judged on real data.
3. Classified → delete any existing `intent-decision.json`, write `intent-request.json`
   carrying a fresh `nonce` (`crypto.randomUUID`), then **block**, polling
   `intent-decision.json` every 200ms. Only a decision whose `nonce` equals the request's
   counts; one with a missing/wrong nonce (stale, pre-planted) or an unreadable one is
   removed and ignored, and the hook keeps waiting until its deadline (→ deny). RunnerCore
   keeps the nonce in `<runsDir>/<runId>.intent-nonce` (so a decision after an API restart
   still matches) and writes every decision atomically. Ceiling: agents run as the same
   OS user, so this binds a decision to its request but does not authenticate the writer.
   **Lock.** Before writing a request the hook takes `intent.lock` in the coordination dir
   (its pid, `O_EXCL`); a second hook of the same run waits for it, a lock whose pid is dead
   is taken over, and waiting counts against the deadline. Parallel tool calls (several MCP
   reads, parallel `Task`s) used to overwrite each other's single request file and strand a
   hook until its deadline.
4. `RunnerCore.watchIntentRequest` picks up the request file and drives it
   through the same `IntentHandler` as a stdout `INTENT` line.
5. Emit the decision as `hookSpecificOutput` (`permissionDecision: "allow" |
"deny"`) — this overrides `--permission-mode`. Timeout → deny,
   fail-safe. An **allowed MCP call** exits 0 with no output instead, so Claude's own
   permission layer (allow-list / auto mode) still applies: the gate only adds a check.

Fails **closed** everywhere it can't judge: a classifier exception for Bash/Task raises
`shell.opaque` (ask, "could not be classified"), one for an `mcp__*` call raises
`mcp.write` (ask), an unparseable or shapeless stdin event is denied, and a decision
timeout denies. A Bash command the classifier reads cleanly but doesn't recognise is still
allowed (asking on every unknown command would flood the operator; see the shadow log).

**CLIs** (A28 check). Runs inherit the API's full env and PATH minus the operator token
(`agentBaseEnv`), so `gh`, `jira`, `aws`, `docker`, `kubectl`, `npm` work for an agent with
the `bash` tool exactly as in the terminal. The hook gates only the idioms it classifies:
deletes (incl. `aws s3 rm`, `docker rm`, by the `rm` token), overwrites, moves, `git push`,
`gh pr create|merge`, `gh api` writes, and (A28 amendment) the publish / remote-destroy /
`jira` CLIs above:

| Command                                                                                        | Action              |
| ---------------------------------------------------------------------------------------------- | ------------------- |
| `npm publish`, `pnpm publish`, `yarn publish`, `yarn npm publish`                              | `deploy`            |
| `cargo publish`, `gem push`, `twine upload`, `docker push`, `podman push`, `docker image push` | `deploy`            |
| `kubectl … delete …`                                                                           | `delete`            |
| `aws … delete-*` / `terminate-*` / `remove-*`, `aws s3 rb`, `aws s3 rm`                        | `delete`            |
| `jira issue create`, `jira issues create`, `jira create`                                       | `jira.create_issue` |

Unclassified on purpose: `kubectl get|apply`, `aws s3 ls`, `aws … describe-*`, `docker pull`,
`npm install`, `npm run publish`, any publish with `--dry-run`. Best-effort, not a sandbox:
the subcommand is the first non-flag word (`pnpm --filter x publish` and `docker -H h push`
slip). Every classifier sees one normalised argv (`commandForms`): leading `X=1`
assignments are dropped, a path-qualified binary (`/usr/bin/git`, `./node_modules/.bin/gh`)
is reduced to its name, after a wrapper word (`env`, `sudo`, `doas`, `command`, `builtin`,
`exec`, `nohup`, `time`, `nice`, `timeout`, `stdbuf`, `xargs`, `caffeinate`, `watch`, and
the compound keywords `if`/`then`/`do`/`{`/`!` …) flags,
`K=V` and numbers/durations are skipped and the next word is a command candidate (when a
flag directly precedes it, that word may be the flag's value, so the following word is a
candidate too: `sudo -u root git push`); candidates are unwrapped again and the most
severe match wins, and `bash|sh|zsh … -c '…'` /
`eval …` strings are lexed and classified recursively (an unlexable string asks as
`shell.opaque`; nesting deeper than 4 counts as a classifier exception). An
unwrapped segment with a file effect is never lifted by the ownership ledger. Still not caught: a command
built at runtime (`eval "$CMD"`, `echo … | sh`, `bash script.sh`), a runner it doesn't
know (`npx`, `env -S`), interpreter code (`python -c`, `node -e`) and a raw
`curl -X POST|DELETE` — those fall to Claude's auto-mode classifier (claude) or run ungated
(opencode, where only the shell-prefix limit and the nested-agent block apply).

A merge through the API stays `pr.merge`: `gh api` with PUT/POST/… on a `/merges` path or
`repos/<o>/<r>/pulls/<n>/merge` (leading `/` and the glued `-XPUT` included), `gh api graphql`
whose body names `mergePullRequest`, `enablePullRequestAutoMerge` or `mergeBranch`, and
`glab api -X PUT …/merge_requests/<iid>/merge`. A glued field flag (`-fkey=v`) implies a POST
like `-f key=v`.

### Operator-token denial

The hook also hard-denies (no intent classification) anything touching operator-only data:
Bash commands hitting `/api/approvals/:id/(approve|reject|revise|answer)` or `.config/zibby`,
Read/Grep/Glob/Write/Edit on that path (`file_path`/`path` resolved against the call's cwd
and through symlinks, `//` and `/./` collapsed — `pathTouchesOperatorOnly`), and Write/Edit
content containing a decision URL (`touchesOperatorOnly`). Spawned children (agents via
`agentSpawnEnv`, and every git/gh child via `shared/git-exec.ts`) get `agentBaseEnv()`, which
strips `ZIBBY_OPERATOR_TOKEN` and `ZIBBY_OPERATOR_TOKEN_FILE`. This is an early denial, not a
hard boundary — see _Known ceiling_ in `docs/api/approvals.md`.

The same early denial covers the stored secrets in the data dir (security audit leads 8/9):
`agentSpawnEnv` sets `ZIBBY_SECRET_DIRS` (`SECRET_DIRS_ENV`, after the project env, so a project
cannot clear it) to the credential, MCP-credential, AI-provider and project-secret dirs,
`<dataDir>/.secrets` and the chat dir; the hook (`pathTouchesStoredSecret`,
`touchesStoredSecret`) denies any call reaching them, with its own reason. Command-text
matching only, a ceiling; the boundary is the agent sandbox, which denies the same dirs — see
_Stored secrets in the data dir_ in `docs/api/approvals.md`.

## Two engines: claude and opencode

Agent runs and workflow agent stages run on `claude -p` (unchanged) or on
`opencode run`. The engine is `automation.engine ?? agent.engine ?? SystemConfig.aiEngine` (the automation
override is applied in `AgentRunnerService.start`, agent targets only; workflow stages use
`stageEngineTarget` as below and ignore it)
(`resolveAiEngine` in `runner/ai-engine.ts`, exposed as
`ClaudeRunCommandService.resolveEngine`). On opencode the model is the explicit
`engineModel`, else the model tier mapped through `SystemConfig.opencodeTierModels`
(`resolveTierModel` in `@zibby/contracts`), else `opencodeModel`. A tier whose mapped
model is unset or missing from the live `opencode models` catalog falls back to the
nearest lower tier, then the nearest higher one, then `opencodeModel`; an empty or
unreadable catalog trusts the mapping, and an explicit `engineModel` is never replaced
(todo-7). The preflight resolves through the same lookup. A workflow stage
passes `stageEngineTarget(phase, agent, rung)` (phase `engine`/`engineModel` over the
agent's, tier = rung ?? phase ?? agent); `stageSpendsClaude` checks every attempt. Both
runners then pass the resolved engine through `applyThinkingVariant(engine, thinking)`
(A26): an opencode model without an explicit `#variant` gets `#<thinking>` when the
cached catalog lists that variant id. The full picture is in
[ai-engines.md](./ai-engines.md).

- **Command.** `ClaudeRunCommandService.buildOpencodeCommand(opts, model)` builds
  `opencode run --standalone --format json -m <model> --agent zibby [--session <id>] -- <task>`.
  There is never an `--auto`. The binary is `OPENCODE_BIN ?? "opencode"`, the test seam
  that mirrors `CLAUDE_BIN`.
- **Config.** The system prompt (as agent `zibby`), the MCP servers (`mcp.servers`, local or
  remote, `codemode: false`), `permissions` (`ask *`, plus `deny` for `question`, `execute`,
  `skill` and every tool the agent's `tools` list lacks), the gate plugin and, when BlueCode is
  configured (A34), a `provider.bluecode` block (base URL, API key, model snapshot) go in one config. The
  builder returns it as a string (`RunSpec.opencodeConfig`, persisted with the pending
  spec); RunnerCore writes it to `<runsDir>/.opencode/<hash>.json` (0600, dir 0700),
  outside every run's free zone, before every spawn (start and resume), and passes it via
  `OPENCODE_CONFIG`. It is never written to `~/.config/opencode` or put in the env
  (`OPENCODE_CONFIG_CONTENT` would leak MCP secrets to every shell command). Inherited
  `OPENCODE_*` vars are stripped from the child env; `OPENCODE_DISABLE_PROJECT_CONFIG=1`
  keeps a repo's `opencode.json` from loading. opencode still merges the operator's global
  `~/.config/opencode/opencode.json` (`$XDG_CONFIG_HOME/opencode`) — no env var turns that
  off (verified 2.2.7) — so the builder copies every global MCP server the run does not mount
  into the per-run config with `disabled: true`. Without that, the operator's global servers
  (e.g. ms-365 `--org-mode`) inflated every prompt to ~920k tokens and opencode compacted after
  every step, so the agent kept re-reading files. The config also carries
  `compaction: { auto: true, buffer: "<100 - SystemConfig.autoCompactPct.opencode>%" }`; the
  claude engine gets `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = autoCompactPct.claude`. Both are set
  from the runtime settings sliders and read per run. `PWD` is pinned to the spawn dir (opencode
  takes its project dir from `$PWD`), and `OPENCODE_CLAUDE_PATH` is set from the API's
  `OPENCODE_CLAUDE_PATH ?? CLAUDE_BIN` for the `claude-agent/*` provider. `--standalone`
  is required, because the background service ignores per-run config.
- **Gate.** `opencode-gate-plugin/index.mjs` runs `tool.hook("execute.before")` on every
  tool call, default deny. It maps a known call to a Claude PreToolUse event (shell→Bash,
  write/edit/read/grep/glob, list→Glob, patch→per-file Write/Edit/`rm`, task→Task,
  `*ask_operator`, `<server>_<tool>` of the run's MCP servers) and spawns the existing
  `claude-approval-hook.mjs` on it, with paths judged against `ZIBBY_GATE_CWD` (the real
  spawn dir) and a tool input's `workdir`/`directory`. The hook applies the same
  classifier, ledger, free zone and intent-request/decision files. `webfetch`,
  `websearch` and the todo tools pass without the hook; everything else
  (`execute`, `skill`, `opencode_*`, `browser_*`, unknown) throws, as does a deny, a hook
  error, an unparsable patch, a shell command that starts a nested `opencode` / `claude`,
  and, under a `git` prefix, `git -c` / `--config-env` / `--exec-path` / `!` (see
  [ai-engines.md](ai-engines.md)). MCP server ids `opencode` and `browser` are never mounted. Calls are serialised, and every decision is appended to
  `ZIBBY_GATE_LOG`, which RunnerCore copies into the run log (subagent calls included).
  `permission.hook("evaluate")` then grants the call, never upgrading a config `deny`.
  Fail-closed: without the plugin, `ask *` auto-rejects every tool. Grants ride
  `ZIBBY_GRANT_DIRS` (there is no `--add-dir`); `freeDirs()` reads it only for
  `engine === "opencode"`.
- **RunnerCore.** `RunSpec.engine` / `engineModel` are copied onto the run. In `wire()`,
  `run.engine === "opencode"` swaps in `formatOpencodeStreamLine`, sums the cost over
  `step_finish.part.cost`, and takes the session id from `sessionID`. Every other run keeps
  the core's `formatLine` and the claude extractors. An opencode run is scanned for
  Claude limit lines only on a `claude-agent/*` model (`spendsClaudeSubscription`, A18),
  and has an idle watchdog: no output byte, gate log line or gate log
  mtime change for `ZIBBY_OPENCODE_IDLE_MINUTES` (default 10) kills the group and ends it
  as `error`. The plugin touches the gate log every 30 s while an allowed tool runs, so a
  long silent tool is not idle. The watchdog is suspended while the run awaits an
  approval. When the run ends (and when it is deleted) the config and gate log are removed.
- **Preflight.** `assertOpencodeReady(model)` refuses the run when there is no model, the
  `opencode models` call fails, or the model is not listed. It throws
  `OpencodeUnavailableError`, a `ClaudeUnavailableError` subclass, so the same 503 and
  failed-task mapping applies. It never falls back to claude.

A silent run of any engine is also restarted by the stuck-run watcher; see
[tasks.md → Stuck runs](./tasks.md#stuck-runs).

## `ClaudePreflightService`

Answers "can this machine run `claude -p` right now?" by spawning
`claude --version` then `claude auth status`, both under a 5s timeout, and
caching the verdict (30s TTL on success, 5s on failure so a fixed `PATH`
recovers quickly). `assertAvailable()` throws `ClaudeUnavailableError` (a
runner maps this to `503`) so a typed task never produces a dead run record
when the CLI is missing/unauthenticated. Backs the `claude` field of
`docs/api/health.md`'s payload.

## `CommandMaterializerService`

Writes every **enabled** custom slash command into a ZIBBY-owned Claude Code
plugin, `<sandbox>/zibby-commands/` (manifest name `zibby`, commands in
`commands/<id>.md`), which the run loads via `--plugin-dir`. Needed because
`--setting-sources ""` stops the CLI discovering `<cwd>/.claude/commands`.
Commands are namespaced `/zibby:<id>`; the Skill tool still resolves a bare
`/<id>`. Nothing is written into the worktree or the client repo. Returns
`null` (writes nothing) when no command is enabled. Fail-open throughout — a
materialization hiccup never blocks the run.

**Usage counters (B11).** At the end of `buildClaudeCommand` (not the read-only build) the
service bumps the registry usage counters: every enabled custom hook that made it into
`--settings` ("runs with this hook"), and every registry command the task invokes as
`/<id>` / `/zibby:<id>` at the start of a line when `commands/<id>.md` exists in the run's
`zibby-commands` plugin dir. The stores are optional constructor deps (absent in unit
tests) and swallow their own errors, so counting never fails a run. See
`docs/api/extensibility.md` → Usage counters.

## Wired into the rest of the system

Four callers each own their own `RunnerCore` instance and runs directory:

- **`agents`** (`apps/api/src/agents/agent-runner.service.ts`) — the primary
  consumer; wires every optional callback. See `docs/api/agents-runs.md`.
- **`workflows`** (`apps/api/src/workflows/workflow-runner.service.ts`) —
  one stage attempt per spawn. See `docs/api/workflows.md`.
- **`loops`** (`apps/api/src/loops/loop-runner.service.ts`) — imports
  `RunNotFoundError`/`isAlive`/`killGroup` directly rather than instantiating
  its own core (delegates the actual spawn to the workflow/agent runner it
  drives).
- **`tasks`** (`apps/api/src/tasks/task-runs.service.ts`) — references the
  shared process-governance guarantees (pgid kill, `interrupted` landing) in
  its own doc comments without holding a `RunnerCore` itself.

## Gotchas

- `RunnerCore` is generic over `R extends BaseRun`; a wrapper's `KindStrategy.schema`
  must use `.default()`s liberally for back-compat, since a sidecar written by
  an older schema version still has to parse on `init()`.
- `spec.env` merges **before** the `ZIBBY_INTENT_DIR` pin — a project-level env
  override can never smuggle in a different coordination directory.
- A run id follows `RUN_ID_REGEX` (`^[a-zA-Z0-9._-]+$`); `resolveLogFile`/
  `resolveInDir` additionally check the resolved path's dirname still equals
  the runs dir — defense-in-depth against a crafted id escaping the sandbox.
- `list()` (in-memory, retention-windowed, capped at 50, newest first) and
  `listAll()` (full on-disk history, no cap) serve different UI surfaces — the
  live panel vs. the all-runs history view. Don't conflate them.
- The stream-json cost/session-id extraction (`extractResultCost`,
  `extractSessionId`) only fires when `formatLine` is wired — demo/test runs
  without it never populate `costUsd`/`sessionId`.

<!-- Last reviewed 2026-11-16: engine precedence now includes the automation override. -->

### Run MCP token (`zibby-kb`, `zibby-run`)

The bearer token runs use to call the loopback `zibby-kb` and `zibby-run` MCP servers is
**persisted** at `<dataDir>/.secrets/kb-run-token` (64 hex chars, mode 0600; minted on
first boot, rewritten atomically if the file is missing or malformed). It is no longer
minted per boot, so a run that survives a restart keeps a valid token. There is no
automatic rotation: delete the file and restart the API to rotate (running children keep
the old token until they end, so their MCP calls fail until then). The chat token stays
per-boot and in memory.

`zibby-run` also offers `search_downloads`, `propose_downloads` and `list_downloads` to every run with a verified
run id (`docs/api/downloads.md`); proposing only parks an approval.

`zibby-run` offers `propose_ticket` to every run with a verified run id: it files work found
outside the task as a `triage` ticket in the run's own project and starts nothing
(`docs/api/roadmap.md`, Tickets filed by agents). The operating contract tells every run to use it
instead of doing or only mentioning such work.

`zibby-run` also hosts the agent blackboard (`board_post`, `board_reply`, `board_read`; see
`docs/api/blackboard.md`). A run that mounts the server gets a short "Agent board" block next to
the operating contract (`BOARD_BRIEF`).

`request_ticket_change` records what the run asks for the ticket it works on (`wont-do`,
`duplicate`, or `done` from a review or testing gate phase only). It never changes the ticket's
lifecycle (`docs/api/roadmap.md`, Requested changes). The verified run id names the run, not the
phase, so the gate check reads the run's current phase when the call arrives.

`zibby-run` also hosts the goal director's tools (`goal_get` … `finish_turn`, see
`docs/api/goals.md` — Director tools). They appear only for a run whose `X-Zibby-Run-Id` the
goal engine's `GoalDirectorRunRegistry` knows. `AgentRunnerService.startDirector(prompt, project,
title, { model, thinking, resumeSessionId, onRunId })` launches that run (the non-stored
`goal-director` agent, not read-only, same catalog/MCP/approval hook as the orchestrator);
`onRunId` is called with the header id (`goal-director_<startedMs>`) before the process spawns.
`ClaudeRunOptions.disallowedTools` adds `--disallowedTools <names…>` to a normal (non-read-only) claude
run (omitted/empty = no flag); the goal director uses it to deny Write, Edit, MultiEdit, NotebookEdit
and Bash. The director's `request_verification` tool returns at once (the verification runs in the
background and wakes the instance when done).

**Agent sandbox and secret directories.** The sandbox a run starts under denies the token directories and the stored-secret dirs — the same `storedSecretDirs()` list `agentSpawnEnv` pins in `ZIBBY_SECRET_DIRS` for the hook (one list, now in `shared/agent-sandbox.ts`). Nothing in a run's process tree reads them: a run's `--mcp-config` and system prompt sit in the run sandbox, an opencode run's config and gate log under `<runs dir>/.opencode/`, the hook's ledger/request/decision files in `ZIBBY_INTENT_DIR` (the run sandbox), the GitHub audit in `<dataDir>/logs`, stdio MCP servers get their credentials as env in the config, and browser MCP configs sit in `browser-profiles`. See `docs/api/approvals.md`.

<!-- 2026-12-14: reviewed after the autopilot → autonomy rename (code identifiers only); no change needed. -->

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->
