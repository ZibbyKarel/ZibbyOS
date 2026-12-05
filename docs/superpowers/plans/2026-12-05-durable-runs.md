# Durable Background Runs & Automations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything ZibbyOS starts in the background (agent runs, workflow stages and aggregates, opencode runs, loops' makers, automations, goal steps) keeps going when the desktop app quits or the API restarts, and settles correctly when the API comes back.

**Architecture:** Run children keep their detached process group but write stdout/stderr to a per-run output file (`<runId>.out`) instead of a pipe. `RunnerCore` tails that file with the shared `tailFile` into the existing line parser / `<runId>.log` tee and persists a consistent "tail state" (offset, log size, parser state, pid fingerprint) in a core-owned sidecar `<runId>.tail.json`. `shutdown()` only stops tailers; boot reattaches (alive), keeps polling (unknown) or replays the rest of the file and settles (dead). Workflow aggregates adopt a surviving stage child through a new `drive` re-entry; automations persist a scheduler heartbeat and re-run/catch up once per automation on boot.

**Tech Stack:** NestJS, zod, vitest (`api` project; `contracts` for the fire schema), Node `child_process`/`fs`.

**Spec:** `docs/superpowers/specs/2026-12-05-durable-runs-design.md` (read fully before starting). Companion: `docs/superpowers/plans/2026-12-05-chat-work-sessions.md` (Tasks 1-11; this plan starts at Task 12 and MUST start only after that plan's Tasks 2-3 are on the branch — they define `tailFile`, `processFingerprint`, `liveness()` that Task 12 moves).

## Global Constraints

- Runs survive shutdown/restart: "Child stdout/stderr go to a per-run output file (not a pipe); the API tails it with `tailFile`". "Shutdown never signals running children (stops tailers only)."
- Boot: "live (tri-state `liveness`, chat Task 3 semantics — never treat a failed `ps` as death; pid fingerprint against reuse) → reattach, replay from the persisted offset, continue; dead → settle from the file (success if the stream has a successful `result`, else `interrupted`). Same for opencode runs."
- Workflows: an aggregate whose current stage child is alive after boot "stays `running` and advances to the next phase when the stage settles (no `failed`)". Sub-run waits re-sync as today.
- Mid-run approval waits survive: run stays `awaiting-approval` across restart and the pending approval stays answerable. API unreachable is never deny and never allow.
- Automations: an interrupted fire is re-run once on boot (new fire, linked to the interrupted one, reason `rerun-after-restart`); missed cron slot during downtime fires **once** (latest missed slot), reason `catch-up`, from a persisted scheduler heartbeat (`lastTickAt`); rerun + catch-up dedupe per automation.
- Goals: no change beyond run durability; verify a running goal step settles via reattach.
- Non-goals: no `--resume` of dead runs (dead stays `interrupted`); Law 3 loop boot gate keeps gating re-dispatch (reattaching an already-running maker is allowed); remote chat turns stay on the pipe path.
- Anti-goals: a run killed/failed/interrupted because the API restarted while its process was alive; a reattached run's events/outcome applied twice; an automation fired twice for one slot; a failed `ps` or a reused pid causing a kill or a false settle.
- Reuse, do not duplicate: `tailFile`, fingerprint and tri-state liveness live in `apps/api/src/process/` (Task 12); chat re-imports them.
- Run sidecars (`<runId>.json`) are parsed through per-kind zod schemas that STRIP unknown keys, so durable state lives in a core-owned file, never in the record.
- Secondary instances (`isPrimaryInstance() === false`) never tail, reattach, settle, rerun or catch up.
- Docs: `docs/run-states.md` currently says runs do not survive restarts; Task 18 updates it.
- Validation per file after each edit: `pnpm exec prettier --write <file>` and `pnpm exec eslint --fix <file>`, then the scoped test. Never run repo-wide lint/types/test during tasks. Test commands: API `pnpm exec vitest run <path> --project api`; contracts `pnpm exec vitest run <path> --project contracts`.
- Commit messages end with a blank line, then `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. If the pre-commit self-knowledge check fails, run `pnpm self-knowledge:generate`, stage the result and retry.

## Review Focus

Failure modes the spec implies but no task's happy path covers (each has a pinned test in the owning task):

1. Pid reuse and `ps` failure: a stale tail state whose pid now belongs to another process is dead (never signalled, never tailed); `ps` failing (`unknown`) neither settles nor kills and re-checks later (Task 14).
2. Double-apply on reattach: replaying from the persisted offset must not duplicate log lines, re-add `costUsd`, or settle/emit a run twice; the log is truncated back to the snapshot's `logSize` before replay (Tasks 13, 14).
3. A surviving run's MCP calls (`zibby-kb`, `zibby-run` `ask_operator`) must still authenticate after the API restarted: today both bearer tokens are re-minted per boot and would 401 for the rest of the run (Task 15).
4. Automation double fire: rerun + catch-up + the minute tick for the same slot, two quick boots in a row, a fire whose task was already created before the crash, signal/manual fires whose payload is gone (Task 17).
5. Stale gate files after a restart: an `intent-request.json` left by a dead hook must not raise an approval for nothing; a request must not be processed twice; a secondary instance must not re-arm watchers (Task 14).

---

## File Structure

New: `apps/api/src/process/tail-file.ts` + `process-liveness.ts` (shared primitives, Task 12); `apps/api/src/runner/run-durable.ts` (tail-state file, completion tracking, settle verdict — pure and fs helpers, Task 13); `apps/api/src/automations/scheduler-heartbeat.store.ts` (Task 17).
Modified: `chat/chat-turn-tail.ts`, `chat/chat-turn.store.ts` (re-imports); `runner/runner-core.ts` (spawn, tail, shutdown, init/reattach, resume/cancel/delete); `kb/kb-mcp-auth.service.ts`; `workflows/workflow-runner.service.ts` (drive adoption, reconstruct, waitForStage); `loops/loop-runner.service.ts` (boot gate); `automations/{cron,automation-fires.store,scheduler.service}.ts`; `tasks/task-scheduler.service.ts` (one query method); `libs/contracts/src/automations/automation-fire.schema.ts`; docs.

---

### Task 12: Move shared process primitives to `apps/api/src/process/`

**Files:**

- Create: `apps/api/src/process/tail-file.ts`, `apps/api/src/process/process-liveness.ts`
- Create (moved): `apps/api/src/process/tail-file.test.ts` (from `chat/chat-turn-tail.test.ts`, extended), `apps/api/src/process/process-liveness.test.ts`
- Modify: `apps/api/src/chat/chat-turn-tail.ts` (becomes `export { tailFile } from "../process/tail-file"`), `apps/api/src/chat/chat-turn.store.ts` (`processFingerprint` re-exported from the new module; `readFingerprint`/`liveness` delegate to it)
- Delete: `apps/api/src/chat/chat-turn-tail.test.ts` (its cases move)

**Interfaces:**

- Produces (`tail-file.ts`):

```ts
export type TailLineHandler = (line: string, endOffset: number) => void;
export function tailFile(
  file: string,
  onLine: TailLineHandler,
  opts?: { pollMs?: number; fromOffset?: number; maxReadBytes?: number },
): { stop(): Promise<void>; drain(): Promise<void> };
```

`endOffset` = byte offset in the file just past the line's `\n` (for the unterminated final line flushed by `drain()`: EOF). Existing callers that take only `(line)` keep working.

- Produces (`process-liveness.ts`):

```ts
export type Liveness = "alive" | "dead" | "unknown";
export function processFingerprint(pid: number): Promise<string | null>; // same semantics as today
export function readProcessFingerprint(pid: number): Promise<string | null | undefined>; // undefined = ps failed
export function processLiveness(
  pid: number,
  fingerprint: string | undefined,
  read?: (pid: number) => Promise<string | null | undefined>,
): Promise<Liveness>;
```

- Consumes: chat's existing `ChatTurnStore.liveness(r)` / protected `readFingerprint(pid)` stay as methods (chat tests spy on them); they now call `processLiveness(r.pid, r.pidFingerprint, (p) => this.readFingerprint(p))` and `readProcessFingerprint`.

- [ ] **Step 1: Write the failing tests** (`process/tail-file.test.ts`, `process/process-liveness.test.ts`)
  - tail: every existing chat-turn-tail case still passes against the new path; `endOffset` equals `Buffer.byteLength(allLinesSoFar)` for lines containing multi-byte characters split across two writes; a lone invalid UTF-8 byte inside a line does not shift later `endOffset`s (offsets are byte-exact); `fromOffset` = the previous `endOffset` resumes with the next line and no repeat; `maxReadBytes: 16` with a 100-byte line and a 5 MiB file still emits whole lines in order (the read window is bounded — an unbounded `Buffer.alloc(size - offset)` OOM-crashed runner logs before, see `MAX_LOG_READ_BYTES`).
  - liveness: `process.pid` + its real fingerprint -> `alive`; wrong fingerprint -> `dead`; pid `2_000_000_001` -> `dead`; injected `read` returning `undefined` -> `unknown`; empty/undefined fingerprint -> `alive` when `kill(pid,0)` succeeds (no fingerprint was captured at spawn).
- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run apps/api/src/process --project api`
Expected: FAIL (modules missing).

- [ ] **Step 3: Implement** both modules by moving the code from `chat-turn-tail.ts` / `chat-turn.store.ts`. In `tailFile` accumulate a `Buffer`, split on byte `0x0A` and decode each complete line with `buf.toString("utf8")` (so `endOffset` is exact and a multi-byte character can never straddle a split), read at most `maxReadBytes` (default 1 MiB) per poll step, loop until EOF within `drain()`.
- [ ] **Step 4: Run process + chat tests** — `pnpm exec vitest run apps/api/src/process apps/api/src/chat/chat-turn.store.test.ts apps/api/src/chat/chat-session.service.test.ts --project api`; Expected: PASS (chat tests unchanged).
- [ ] **Step 5: Commit**

```bash
git add apps/api/src/process apps/api/src/chat
git commit -m "refactor(process): share tailFile and tri-state liveness outside chat"
```

---

### Task 13: RunnerCore spawns to an output file and tails it

**Files:**

- Create: `apps/api/src/runner/run-durable.ts`, `apps/api/src/runner/run-durable.test.ts`
- Modify: `apps/api/src/runner/runner-core.ts` (`start` ~L507, `resume` respawn ~L605, `wire` ~L1070-1260, `finalize`, `delete` ~L813)
- Test: `apps/api/src/runner/runner-core.test.ts`

**Interfaces:**

- Produces (`run-durable.ts`):

```ts
export type Completion = "unknown" | "success" | "failed";
export interface RunTailState {
  outputFile: string; // absolute <runs dir>/<runId>.out
  offset: number; // byte offset after the last line the parser fully handled (line boundary)
  logSize: number; // size of <runId>.log at snapshot time
  gateOffset: number; // opencode gate-log copy offset (0 otherwise)
  pidFingerprint: string; // "" when ps failed at spawn
  pct: number;
  costUsd?: number;
  sessionId?: string;
  limitSeen: boolean;
  limitResetsAt: number | null;
  blockedReason: string | null;
  completion: Completion;
  savedAt: string;
}
export const outputPath = (dir: string, runId: string): string; // <dir>/<runId>.out
export const tailStatePath = (dir: string, runId: string): string; // <dir>/<runId>.tail.json
export function readTailState(dir: string, runId: string): Promise<RunTailState | null>;
export function writeTailState(dir: string, runId: string, s: RunTailState): Promise<void>; // atomic, 0600
export function removeDurableFiles(dir: string, runId: string): Promise<void>; // .out + .tail.json
export function observeCompletion(raw: string, opencode: boolean, prev: Completion): Completion;
export function verdictFor(
  s: Pick<RunTailState, "completion" | "pct" | "blockedReason" | "limitSeen">,
): "done" | "error" | "interrupted";
```

- `observeCompletion`: claude line `{"type":"result"}` -> `success` iff `subtype === "success"` and `is_error !== true`, else `failed`; opencode: `step_finish` with `part.reason === "stop"` -> `success`, `step_finish` with another reason leaves it `unknown`, an `error` event -> `failed`; any other line returns `prev`. `verdictFor`: `success` + `blockedReason` -> `error`; `success` -> `done`; `limitSeen` or `failed` -> `interrupted` (a limit-struck run has no spec after a restart, see Task 14); `unknown` with `pct >= 100` -> `done` (demo/test runs print `PROGRESS 100`); else `interrupted`.
- Produces on `RunnerCore`: constructor gains a last optional param `deps?: { liveness?: typeof processLiveness }` (test seam, Task 14). `RunHandle` gains `tailer?`, `attached?: boolean`, `detached?: boolean`, `logBase`, snapshot timer.
- Consumes: `tailFile`, `processFingerprint` (Task 12).

- [ ] **Step 1: Write failing tests**
  - `run-durable.test.ts`: `observeCompletion` cases above (use the `reason:"tool-calls"` step_finish fixture from `opencode-stream-format.test.ts` and a `reason:"stop"` one); `verdictFor` table; `writeTailState`/`readTailState` round-trip, file mode `0o600`, a torn file reads as `null`.
  - `runner-core.test.ts`: the whole existing suite stays green except test "shutdown() kills a live child…" which Task 14 rewrites (leave shutdown killing in this task). New: while a run is live `<runId>.out` exists and holds the child's raw stdout AND stderr interleaved in order (one script writing both); after the run settles `<runId>.out` and `<runId>.tail.json` are gone and `.log` is unchanged versus today; a child printing 3 numbered lines then sleeping: the snapshot's `offset` equals the byte length of the lines consumed (multi-byte line included) and `logSize === statSync(logFile).size` (snapshots are only taken while `log.writableLength === 0`); `costUsd` from a `result` line with `formatClaudeStreamLine` wired equals the line's value exactly once (the existing 1494/1521 tests keep passing, including the last line WITHOUT trailing newline); `delete()` of a live run removes `.out`/`.tail.json` too.
- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run apps/api/src/runner/run-durable.test.ts apps/api/src/runner/runner-core.test.ts --project api`
Expected: new assertions FAIL, existing PASS.

- [ ] **Step 3: Implement `run-durable.ts`** per the interfaces.
- [ ] **Step 4: Rework spawn** in `start()` and the `resume()` respawn: open `<dir>/<ownerId>_<startedMs>_<random>.out` with `fs.openSync(..., "a")`, spawn with `stdio: ["ignore", fd, fd]` (same fd = `2>&1`, shared offset), `child.unref()`, close the parent's fd after spawn, rename the file to `<runId>.out` once the pid is known (resume: truncate-open `<runId>.out`, reset offsets, keep `run.costUsd` accumulating), capture `pidFingerprint = (await processFingerprint(pid)) ?? ""`, write the first tail state.
- [ ] **Step 5: Replace the pipe parser input.** `wire` keeps its body but its `onChunk(buf)` becomes `onLine(raw, endOffset)` fed by `tailFile(outputFile, (l, end) => onLine(l.replace(/\r$/, ""), end))`: strip the `residual` buffer (the tailer already emits whole lines), write `raw + "\n"` when no `formatLine`, run `detectLimit` per line, call `observeCompletion` per line, keep `emitLog`. On child `exit`/`error`: `await tailer.drain()` BEFORE the existing exit logic (so the last `result`/`blocked` line is parsed), then `tailer.stop()`. `finalize` removes the durable files after the sidecar write. Extract the parser/finalize closure so Task 14 can drive it from a reattach without a `ChildProcess` (signature: `attachOutput(handle, { fromOffset: number; restored?: RunTailState; child?: ChildProcess })`; the in-process exit path and the Task 14 death monitor both call one `onExit(code: number | null | undefined)`).
- [ ] **Step 6: Snapshot loop.** A 1 s `setInterval` (`unref`) per live handle builds a `RunTailState` synchronously from the parser variables (`offset` = last handled `endOffset`, `logSize = fstatSync(log.fd).size`, `gateOffset`, `pct`, `costUsd`, `sessionId`, `limitSeen`, `limitResetsAt`, `blockedReason`, `completion`) and writes it only when `log.writableLength === 0` and something changed; a skipped snapshot just leaves the previous (self-consistent) one.
- [ ] **Step 7: Run tests** — same command; Expected: PASS. Then `pnpm exec vitest run apps/api/src/agents apps/api/src/workflows/workflow-runner.service.test.ts --project api`; Expected: PASS.
- [ ] **Step 8: Commit**

```bash
git add apps/api/src/runner
git commit -m "feat(runner): spawn runs to an output file and tail it with durable tail state"
```

---

### Task 14: Shutdown leaves children alive; boot reattach / replay / settle (agents + opencode)

**Files:**

- Modify: `apps/api/src/runner/runner-core.ts` (`init` ~L352-430, `shutdown`/`reapOnShutdown` ~L443-490, `resume` ~L588, `cancel` ~L658, `denyIntent`, `delete`, `monitorPgid` ~L1029, `watchIntentRequest` ~L1230)
- Test: `apps/api/src/runner/runner-core.test.ts`, `apps/api/src/agents/agent-runner.service.test.ts`

**Interfaces:**

- Consumes: `RunTailState`, `readTailState`, `writeTailState`, `verdictFor`, `removeDurableFiles` (Task 13); `processLiveness` via `deps.liveness` (Task 12/13).
- Produces: `RunnerCore.shutdown(): Promise<void>` — stops every tailer, flushes one last snapshot + sidecar per live handle, `log.end()` and awaits `finish`, marks `handle.detached = true`, removes the child's `exit`/`error` listeners, clears the idle watchdog and intent watcher timers; does NOT signal anything and does NOT change `run.status`. After `detached`, every `exit`/timer callback of that handle is a no-op.
- Internal rule: "live handle" = `handle.child !== undefined || handle.attached`. `resume` (Variant B branch), `cancel`, `denyIntent`, `delete`, `reapOnShutdown`'s old kill path all use it instead of `handle.child`.

- [ ] **Step 1: Write failing tests** (real children, two `RunnerCore`s over one temp dir; `core1.shutdown()` stands in for the API quitting)
  - shutdown keeps the child alive: replaces the old "kills a live child" test — pid alive after `shutdown()`, status still `running`, sidecar `running`, `.tail.json` present.
  - reattach continues without duplicates: a child printing `L1..L6` one per 100 ms (use `formatClaudeStreamLine`-free core); `core1` runs until L3, `shutdown`, `core2.init()`; final `.log` contains `L1..L6` each exactly once and status `done`; emitted `status` events for the run after `core2.init` contain exactly one `done`.
  - no double cost: with `formatClaudeStreamLine` wired, a child prints a `result` line (`total_cost_usd: 0.5`) then sleeps; `core1` handles it, snapshot flushed, `shutdown`; after `core2` reattaches and the child exits `costUsd === 0.5`. Repeat with the snapshot taken BEFORE the result line was handled (stub the snapshot to be stale): still `0.5`.
  - settle from file while down: child finishes between shutdown and init -> `core2.init()` settles `done` (stream `result` success), `interrupted` when it died without one, `error` when success + `ZIBBY_STATUS: blocked`; opencode `step_finish` `reason:"stop"` -> `done`, `reason:"tool-calls"` last -> `interrupted`; a limit line + no success -> `interrupted` (never `paused-limit`: the spawn spec is not persisted, by design — it holds project secrets).
  - pid reuse: tamper `pidFingerprint` in the tail state of a LIVE child -> `core2` treats it dead and settles from the file; the child is still alive afterwards (never signalled; the test then kills it). `deps.liveness` returning `unknown` -> status stays `running`, no settle, no kill, no emit; flipping it to `alive` later reattaches; flipping to `dead` settles.
  - awaiting-approval survives: `fileIntentScript` child held (`holdForApproval`), `shutdown`, `core2.init()` -> status `awaiting-approval`, child alive, intent watcher re-armed; `core2.resume(runId)` writes `allow`, child finishes, `done`. `core2.cancel(runId)` on a reattached held run denies + kills the group -> `interrupted`.
  - stale gate files: an `intent-request.json` whose `intent.lock` holder pid is dead is removed without calling `onIntent`; a live-holder request is routed exactly once.
  - secondary instance (`initInstanceRole` secondary): `core2.init()` mirrors the record read-only — no tailer, no sidecar write, no kill.
  - a sidecar `running` with NO tail state keeps today's `monitorPgid` behaviour (the existing pgid test stays).
  - `agent-runner.service.test.ts`: a pending approval of a reattached `awaiting-approval` run is still pending after boot; a run settled `done`/`interrupted` at boot cancels its pending approvals (the existing `onStatus` -> `cancelPendingForRun` path), and a task whose run settled while down gets its outcome from `sweepOutcomes` (idempotent under its per-task lock) — assert the outcome is written once.
- [ ] **Step 2: Run to confirm failures** — `pnpm exec vitest run apps/api/src/runner/runner-core.test.ts apps/api/src/agents/agent-runner.service.test.ts --project api`; Expected: FAIL.
- [ ] **Step 3: Implement `shutdown`** per the interface; delete the SIGTERM/SIGKILL grace logic and `SHUTDOWN_GRACE_MS`.
- [ ] **Step 4: Implement the `init` branch** for `status === "running" | "awaiting-approval"` with a tail state: `liveness = await deps.liveness(pgid, tail.pidFingerprint)`; `alive`/`unknown` -> `reattach` (`unknown` additionally keeps re-checking every 5 s and never settles); `dead` -> `settleFromFile`. `reattach`: `fs.truncate(logFile, tail.logSize)`, reopen the log with `flags: "a"`, restore `run.pct/costUsd/sessionId` and parser variables from the tail state, `tailFile(outputFile, onLine, { fromOffset: tail.offset })` through the same `attachOutput`, re-arm `watchIntentRequest` and the opencode watchdog (activity clock reset to now), start the death monitor. Death monitor: `process.kill(pgid, 0)` every 500 ms (cheap; ESRCH -> dead) plus `deps.liveness` every 15 s (fingerprint mismatch -> dead; `unknown` -> keep waiting). On dead: `await tailer.drain()` then `onExit(undefined)`, whose verdict is `verdictFor(state)` (an `awaiting-approval` run still lands `interrupted`); `exitCode` stays unset. `settleFromFile` = same replay without a monitor. In both, write the sidecar BEFORE `emitStatus` and settle exactly once (guard with `handle.settled`). Leftover `.out`/`.tail.json` of runs whose sidecar is terminal are removed during `init`.
- [ ] **Step 5: Guard `watchIntentRequest`**: before routing a request file, read `intent.lock`; a missing or dead-pid holder (`kill(pid,0)`) means the hook is gone — delete the request and lock and do not call `onIntent`.
- [ ] **Step 6: Run tests** — same command plus `pnpm exec vitest run apps/api/src/workflows/workflow-runner.service.test.ts --project api`; Expected: PASS except the three workflow `reconstruct` cases Task 16 owns (note them, do not edit them here).
- [ ] **Step 7: Commit**

```bash
git add apps/api/src/runner apps/api/src/agents
git commit -m "feat(runner): shutdown leaves runs alive; boot reattaches, replays and settles from file"
```

---

### Task 15: Run MCP credentials survive restarts; approval wait pinned against API downtime

**Files:**

- Modify: `apps/api/src/kb/kb-mcp-auth.service.ts`, comment in `apps/api/src/mcp/mcp.storage.service.ts` (`seedKbServer`/`seedRunServer` docs)
- Test: `apps/api/src/kb/kb-mcp-auth.guard.test.ts` (extend), new `apps/api/src/kb/kb-mcp-auth.service.test.ts`, `apps/api/src/runner/claude-approval-hook.test.ts`, `apps/api/src/runner/opencode-gate-plugin/index.test.ts` (extend)

**Interfaces:**

- Produces: `export const KB_RUN_TOKEN_FILE = "KB_RUN_TOKEN_FILE"` (optional DI token, default `dataDir(".secrets", "kb-run-token")`). `KbMcpAuthService.runBearerToken` is now read from that file (64 hex chars) or, if absent/invalid, minted and written (mode `0600`, atomic) once, so it is stable across boots. The CHAT token stays per boot.
- Finding behind this task: `runBearerToken` is written into every run's `--mcp-config` (`zibby-kb`, `zibby-run` / `ask_operator`) and was re-minted per boot, so a surviving run would 401 on both for the rest of its life. The approval hook and the opencode gate plugin themselves never contact the API: they write `intent-request.json` and poll `intent-decision.json` in the run's sandbox with a 24 h deadline (`GATE_DEADLINE_S`), so "API down" cannot make them deny or allow. This task pins that instead of adding a retry loop that would have nothing to retry.

- [ ] **Step 1: Write failing tests**
  - service: two `KbMcpAuthService` instances over the same file share `runBearerToken`; a garbage/short file is replaced with a fresh valid token; file mode `0o600`; `chatBearerToken` differs between instances; `KbMcpAuthGuard` accepts the persisted token as `kbCaller: "run"` and still 401s a wrong-length token.
  - hook (`claude-approval-hook.test.ts`): with no listener process at all, the hook blocks while no decision file exists (assert it is still waiting after > 2 poll intervals), allows on `{"decision":"allow"}`, denies only on `deny`/unreadable file/deadline (argv deadline `1`), and the source contains no `fetch`/`http` call (`expect(hookSource).not.toMatch(/\bfetch\(|node:http/)`).
  - plugin (`opencode-gate-plugin/index.test.ts`): `runHook` passes `ZIBBY_GATE_DEADLINE_S` as argv[2]; with the hook script stubbed to wait for its decision file it resolves only after the file appears (no timeout shorter than the deadline).
  - `GATE_DEADLINE_S + HOOK_KILL_MARGIN_S` still < 2^31-1 ms (existing assertion stays).
- [ ] **Step 2: Run to confirm failures** — `pnpm exec vitest run apps/api/src/kb apps/api/src/runner/claude-approval-hook.test.ts apps/api/src/runner/opencode-gate-plugin --project api`; Expected: service tests FAIL, pins PASS.
- [ ] **Step 3: Implement** the persisted run token with sync `fs` in the constructor (the field is read at construction). Update the two seed-method docs to say the credential is stable, still rewritten each boot.
- [ ] **Step 4: Run tests** — same command; Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add apps/api/src/kb apps/api/src/mcp apps/api/src/runner
git commit -m "feat(kb): persist the run MCP token so surviving runs keep authenticating"
```

---

### Task 16: Workflow aggregates continue across restart; loop makers re-attach

**Files:**

- Modify: `apps/api/src/workflows/workflow-runner.service.ts` (`drive` ~L1874 + its dispatch block ~L2006-2100, `runStageUnlocked` tail ~L3440-3470, `waitForStage` ~L3475, `stageStillRunning` ~L4515, `reconstruct` ~L4537), `apps/api/src/loops/loop-runner.service.ts` (`reconstruct` ~L961, `reconcileLoop`)
- Test: `apps/api/src/workflows/workflow-runner.service.test.ts` (existing reconstruct cases ~L1199-1341), new `apps/api/src/loops/loop-runner.reconstruct.test.ts`

**Interfaces:**

- Consumes: reattached stage records from `RunnerCore.init` (Task 14): `core.get(stageRunId)` is `running` or `awaiting-approval` with a live child.
- Produces: `drive(..., resume?: { ...existing; live?: { stageRunId: string } })`; private `adoptLiveStage(run, phase, stageRunId, stageCwd): Promise<StageRun>` (waits like `waitForStage`, then builds the `StageRun` with the helper extracted from `runStageUnlocked`'s tail: `stageRunFromRecord(rec: WorkflowStageRecord, stageCwd: string): StageRun`, reading `phaseId/attempt/startedAt/costUsd/engine/engineModel` from the record). `stageStillRunning` returns true for `running` AND `awaiting-approval` stage records.
- `waitForStage`: when `this.shuttingDown` it stops polling and returns a never-resolving promise (the abandoned driver of a dying API must not push a half-finished `StageRun`; the next boot adopts the stage). The `shuttingDown` block at ~L2105 stays for non-stage paths.

- [ ] **Step 1: Write failing tests**
  - existing "leaves a running aggregate alone when its stage survived as a live orphan" now also asserts the aggregate gets a driver: after the stage record flips to `done`, the aggregate advances to the next phase (stub `core` + `runStage` to count calls; the adopted stage is NOT re-spawned, `prepareStageDir` is not called for it) and `stageRuns` has exactly one entry for it with the record's `attempt`/`costUsd`; `retries` for that phase is `attempt - 1` before the driver continues; failed stage -> normal retry/fail path of `drive`.
  - an approval-parked aggregate (`parkedReason: "approval"`) whose stage is `awaiting-approval` with a live child stays `parked`/`approval` (replaces the "reconcile approval-parked aggregate to failed" case for the live-child variant; the dead-stage variant still fails); approving it (`approvals` `resume` handler) resumes the stage and the aggregate returns to `running`.
  - a stage that died while the API was down (record `interrupted`/`done`) is handled by the same adoption path (status already terminal -> no wait).
  - `drive` persists `run.retries` before each dispatch (so a restart sees the real attempt counters, not only the park-time ones).
  - `waitForStage` after `shuttingDown = true` never resolves and writes nothing (fake timers).
  - adoption emits a `running` status via `writeAggregate` (the task scheduler's `reclaimOnRunning` re-takes the run slot lost with the old process — assert the emitted event).
  - loops (`loop-runner.reconstruct.test.ts`, constructor deps stubbed `as never` except `loops`, `agentRunner.get`, `workflowRunner.get`, `systemConfig.current`): with `goalAutoResume: false` a `running` loop whose current maker run is `running` / `paused-limit` / `awaiting-approval` re-attaches (`drive(..., { startIndex, attachRunRef })`, status stays `running`); a loop whose maker is `interrupted`/missing is still parked `awaiting-resume` (Law 3 gate intact, no re-dispatch); `goalAutoResume: true` unchanged.
- [ ] **Step 2: Run to confirm failures** — `pnpm exec vitest run apps/api/src/workflows/workflow-runner.service.test.ts apps/api/src/loops --project api`; Expected: new cases FAIL.
- [ ] **Step 3: Implement workflows.** In `drive`: treat `resume.live` like `settled` in every `!settled &&` guard and `settled?.dir`, take `stageDir`/`stageCwd` from the stage record's `cwd` basename, call `adoptLiveStage` instead of `runStage`, set `run.retries = Object.fromEntries(retries)` before every dispatch. In `reconstruct`: for a `running` aggregate (or `parked`+`approval` aggregate) whose `currentStageRunId` passes `stageStillRunning`, set `retries` from `run.retries` with that phase = `rec.attempt - 1`, `handoffSource = recomputeHandoff(run, workflow, cursor)`, and start `drive(run, workflow, project, { cursor: run.currentStage, handoffSource, retries, live: { stageRunId } })` inside `trace.run`, exactly like `resumeInPlace` does (this runs after the sweep, only on the primary instance).
- [ ] **Step 4: Implement loops.** In `LoopRunnerService.reconstruct`'s non-`autoResume` branch compute the maker status (`makerStatus(loop.maker.kind, makerRunRef)` as `reconcileLoop` does); `running`/`paused-limit`/`awaiting-approval` -> `reconcileLoop(run)` (re-attach only), else `parkLoop(..., "awaiting-resume")` as today. Read `drive`'s `attachRunRef` wait: if it treats an agent `awaiting-approval` / workflow `parked` maker as terminal, make it ride through like `waitForStage` does.
- [ ] **Step 5: Run tests** — same command; Expected: PASS. Then `pnpm exec vitest run apps/api/src/tasks --project api`; Expected: PASS.
- [ ] **Step 6: Commit**

```bash
git add apps/api/src/workflows apps/api/src/loops
git commit -m "feat(workflows): adopt surviving stage children after restart; loops re-attach live makers"
```

---

### Task 17: Automations — rerun interrupted fires, one catch-up, persisted heartbeat

**Files:**

- Create: `apps/api/src/automations/scheduler-heartbeat.store.ts` (+ `.test.ts`)
- Modify: `libs/contracts/src/automations/automation-fire.schema.ts` (+ its test), `apps/api/src/automations/cron.ts` (+ `cron.test.ts`), `apps/api/src/automations/automation-fires.store.ts` (+ test), `apps/api/src/automations/scheduler.service.ts` (+ `scheduler.service.test.ts`), `apps/api/src/automations/automations.module.ts` (provider), `apps/api/src/tasks/task-scheduler.service.ts`
- Findings: fires of agent/workflow/task targets are closed `done` the moment `createTask` returns (the run owns its lifecycle), so a `running` fire at boot is an in-process handler (briefing, memory-distill, digest, scans…) cut off mid-run, or a dispatch cut off between `createTask` and `finish`. Signal and manual fires are not re-run: their payload (`Signal`, `extraPrompt`) is not persisted and signals are already fingerprint-deduped by the bus; they stay closed as `error: "interrupted (process restart)"`.

**Interfaces:**

- Contracts: `AutomationFireSchema` gains `reason: z.enum(["rerun-after-restart", "catch-up"]).optional()` and `rerunOf: z.string().optional()` (additive; `source` stays `"cron"` for both).
- `AutomationFiresStore.begin(automationId, source, now?, link?: { reason: "rerun-after-restart" | "catch-up"; rerunOf?: string })`; `reconcile(now?): Promise<AutomationFire[]>` now RETURNS the fires it closed (as finished records).
- `SchedulerHeartbeatStore` (`@Injectable`, DI token `SCHEDULER_HEARTBEAT_FILE`, default `dataDir("scheduler-heartbeat.json")`): `read(): Promise<Date | null>`, `write(at: Date): Promise<void>` (atomic; corrupt file reads `null`).
- `cron.ts`: `latestMatchBetween(expr: string, after: Date, upTo: Date, opts?: { timeZone?: string; maxLookbackMs?: number }): Date | null` — latest whole-minute instant `m` with `after < m <= upTo` where `matchesCron(expr, m, tz)`; default lookback cap 7 days (bounded scan cost).
- `TaskSchedulerService.hasTaskForAutomation(automationId: string, sinceIso: string): Promise<boolean>` (a persisted task with that `automationId` and `createdAt >= sinceIso`; confirm which of `task.schema.ts` L750/L1133 is the persisted record).
- `SchedulerService`: `private async recoverAfterRestart(now: Date): Promise<void>`; `tick` writes the heartbeat at its END (after fires, so a crash mid-tick leaves the unfired slots inside the next catch-up window).

- [ ] **Step 1: Write failing tests**
  - contracts: a fire with `reason`/`rerunOf` parses; one without still parses; unknown reason rejected.
  - cron: `latestMatchBetween("*/30 * * * *", t0, t0+2h10m)` returns the latest half-hour; `null` when no match in the window or `after >= upTo`; honours `Europe/Prague` across a DST change; window longer than the cap is clipped.
  - fires store: `reconcile` returns the closed fires; `begin(..., link)` persists `reason`/`rerunOf`.
  - heartbeat store: round-trip; corrupt -> `null`.
  - scheduler (`recoverAfterRestart`, fake store/clock): (a) an interrupted `cron` fire of an enabled, armed in-process automation -> exactly one new fire with `reason: "rerun-after-restart"`, `rerunOf: <old id>`, and `lastFiredAt` stamped BEFORE dispatch; (b) interrupted fire + also a missed slot -> still ONE fire total for that automation (rerun wins); (c) no interrupted fire, cron match between heartbeat and now -> one `catch-up` fire for the LATEST missed slot, `lastFiredAt` = that slot; three missed slots -> still one; (d) no heartbeat file (first boot after upgrade) -> no catch-up; heartbeat in the future -> none; slot `<= lastFiredAt` -> none; disabled / non-cron / not armed (`isCompanyArmed`) -> none; (e) interrupted `manual`/`signal` fire -> no rerun; (f) interrupted agent/workflow/task-target fire when `hasTaskForAutomation` is true -> no rerun (dispatch had already happened); false -> rerun; (g) `recoverAfterRestart` twice in a row (two quick boots) -> second is a no-op (heartbeat written at the end of the first, `lastFiredAt` claimed); (h) a `tick` in the same minute as a boot catch-up slot does not fire it again (existing `lastFiredAt` minute guard); (i) the recovery runs after `arm()` and is NOT awaited by `onModuleInit` (a slow in-process handler must not block API startup); (j) `tick` writes the heartbeat after its fires, and not when `tick` throws before finishing.
- [ ] **Step 2: Run to confirm failures** — `pnpm exec vitest run libs/contracts/src/automations --project contracts && pnpm exec vitest run apps/api/src/automations --project api`; Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces. `recoverAfterRestart`: `const closed = await fires.reconcile()`; for every enabled, armed, cron-trigger automation compute `rerun = closed.find(f => f.source === "cron" && f.automationId === a.id && fire not already covered)` else `slot = latestMatchBetween(a.trigger.expr, max(heartbeat, a.lastFiredAt ?? heartbeat), now)`; at most one fire per automation: `storage.markFired(a.id, (slot ?? now).toISOString())` first (the claim), then `recordFire(a, "cron", undefined, undefined, link)` inside `trace.run`; finally `heartbeat.write(now)`. Extend `recordFire` with the optional `link` passed to `fires.begin`. Keep `reconcile()` before `arm()` in `onModuleInit`; launch `void this.recoverAfterRestart(new Date())` after `arm()`.
- [ ] **Step 4: Run tests** — same commands; Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add libs/contracts/src/automations apps/api/src/automations apps/api/src/tasks
git commit -m "feat(automations): rerun interrupted fires and catch up one missed slot after restart"
```

---

### Task 18: Goals verification, docs, whole-feature verification

**Files:**

- Modify: `docs/run-states.md`, `docs/api/runner.md`, `docs/api/automations.md` (~L215 "missed triggers are skipped, not caught up"), `docs/api/agents-runs.md` and `docs/api/approvals.md` where they state runs/approvals die with the API (find with `grep -n -i "restart\|pipe\|SIGTERM\|survive"`), `docs/api/goals.md` (one sentence)
- Test: `apps/api/src/goals/goal-engine.service.test.ts` (`describe("steps and one-at-a-time")`)

**Interfaces:** none new; consumes everything above.

- [ ] **Step 1: Goal test.** A goal instance with a `running` step whose task is dispatched with no outcome: after `dirtyRefs` is lost (new `GoalEngineService` over the same state store) the tick leaves the step `running`; once the task outcome lands (as `sweepOutcomes` writes it after a reattach-settle) the next tick settles the step exactly once. Run: `pnpm exec vitest run apps/api/src/goals/goal-engine.service.test.ts --project api`; Expected: PASS without production changes (if it fails, the spec's "no change needed" is wrong — fix in `goal-engine.service.ts` and record it here).
- [ ] **Step 2: Docs.** `run-states.md`: `running` and `awaiting-approval` rows say yes-survive-restart (live child reattached; dead child settled from its output file: `done` only with a successful stream `result` / opencode final `stop`, else `interrupted`); `interrupted` row keeps "child died while API was down" and drops "a live child died with the process"; add one paragraph on the file-based approval wait (24 h deadline) and the persisted run MCP token; update the reference table row for restart reconciliation (`runner-core.ts`, `run-durable.ts`). `runner.md`: `<runId>.out` / `.tail.json` lifecycle, snapshot rule (`logSize`, flush only when the log stream is drained), shutdown semantics, secondary instances. `automations.md`: heartbeat file, one catch-up per automation (7-day lookback cap, no heartbeat = no catch-up), rerun of interrupted cron fires (and why signal/manual are not), `reason`/`rerunOf` on fires. Law 3 note: re-attach allowed, re-dispatch still gated.
- [ ] **Step 3: Scoped suites** — `pnpm exec vitest run apps/api/src/process apps/api/src/runner apps/api/src/agents apps/api/src/workflows apps/api/src/loops apps/api/src/kb apps/api/src/automations apps/api/src/tasks apps/api/src/goals apps/api/src/chat --project api` and `pnpm exec vitest run libs/contracts/src/automations --project contracts`; Expected: PASS. Then once, pre-handoff: `pnpm check:types` and `pnpm check:lint`; Expected: clean.
- [ ] **Step 4: Manual end-to-end** (`pnpm api:dev`, a demo/claude agent run that takes > 1 min): (a) `kill -TERM` the API mid-run, restart -> same run id `running`, child pid unchanged, log continues, finishes `done`; (b) same with `kill -9`; (c) a run parked on a destructive-command approval survives the restart and the card still approves; (d) a workflow with 3 phases restarted mid-phase 2 finishes phase 3; (e) stop the API across a cron minute of an in-process automation -> one `catch-up` fire on boot; (f) a run killed while the API is down settles `interrupted` (not `done`) on boot.
- [ ] **Step 5: Commit**

```bash
git add docs apps/api/src/goals
git commit -m "docs: runs, approvals and automations survive an API restart"
```

---

## Self-Review

- **Spec coverage:** goal 1 (spawn to file, tail, shutdown, reattach, settle, opencode): Tasks 12-14. Goal 2 (workflows continue, sub-run waits): Task 16 (sub-run re-sync untouched). Goal 3 (approval waits): Tasks 14, 15. Goal 4 (rerun, catch-up, heartbeat, dedupe): Task 17. Goal 5 (goals): Task 18. Non-goals respected (no `--resume`, Law 3 re-dispatch gate kept, chat remote turns untouched). Docs: Task 18.
- **Spec vs code corrections baked in:** the hook/plugin are file-based, not API-polling (Task 15); run MCP tokens were per boot (Task 15); the Law 3 boot gate parked even live-maker loops (Task 16); nothing drove a surviving workflow aggregate (Task 16); only in-process fires stay `running` (Task 17).
- **Type consistency:** `RunTailState`, `Completion`, `verdictFor` (Task 13) are the names Task 14 uses; `processLiveness`/`Liveness` (Task 12) -> `deps.liveness` (Tasks 13-14); `recoverAfterRestart`, `hasTaskForAutomation`, `latestMatchBetween` are defined once (Task 17).
