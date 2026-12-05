# Chat Work Sessions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ZibbyOS chat becomes a terminal-grade work surface: interactive turns run ungated with the full toolset and no timeout, several sessions run in parallel and survive closing the app or restarting the API, with slash commands, queued typeahead, per-session status and a default-visible history panel.

**Architecture:** Approach A from the spec. Keep one `claude -p --resume` / `opencode run` process per turn, but thread an explicit turn profile (`interactive` | `remote`) from the entry point into the arg/config builders. Interactive turns are spawned detached with stdout redirected to a per-turn file plus a turn record on disk; the API tails the file, and on boot re-attaches (live pid) or settles (dead pid) from the records. A per-session lock plus a persisted queue serialise turns; session status is derived from meta plus turn records.

**Tech Stack:** NestJS + ts-rest + Zod (`libs/contracts`), vitest (`api`, `contracts`, `design-system`, `web-components`, `web` projects), Next.js 15 / React 19 / TanStack Query, next-intl (cs/en), `@zibby/design-system`.

**Spec:** `docs/superpowers/specs/2026-12-05-chat-work-sessions-design.md` (read it and "Builder-check resolutions" before starting; this plan does not repeat them). `CLAUDE.md` already carries the North Star clause — do not touch it.

## Global Constraints

- Interactive = web/desktop composer only. Operator channel (`operator-inbound.service.ts`), briefing sink, handoff and any other internal caller = `remote` (today's behaviour, hooks disabled, timeouts kept). The default of every profile parameter is `remote` (fail closed); the controller opts in to `interactive` explicitly. The profile is NEVER a field of `SendChatMessageBody` (a client must not be able to pick it) and is recorded on the turn record.
- Claude interactive args: `--permission-mode bypassPermissions`, no builtin `--disallowedTools`, no `--settings {"disableAllHooks":true}`; remote args byte-identical to today.
- Opencode interactive: generated config allows everything, gate plugin not loaded; remote config unchanged.
- No inactivity timeout and no 20 min cap for interactive turns; the operator stops a turn explicitly. Background runs (`apps/api/src/runner/*`, phase advisor, the run gate plugin) are untouched.
- One turn per conversation at a time; queued messages persist in conversation meta, are sent automatically after a successful turn, are HELD after stop/error (composer shows send/remove), and `/clear` keeps the queue.
- Statuses: `running`, `waiting` (last turn settled ok, not yet seen), `done` (seen), `error` (failed / killed / stopped / process lost). Seen state is server-side: any client opening a session marks its last turn seen.
- Interactive turn processes must survive API shutdown, desktop quit and API restart; a finished turn's output must never be lost.
- Contract-first: every new/changed route lands in `libs/contracts/src/chat/chat.contract.ts` + `chat.schema.ts` in the same task as its controller handler (ts-rest requires every route implemented). New fields on persisted JSON (`ChatMessage`, meta) are optional/additive so old transcript lines still parse.
- Web: DS components only, no inline `style={{}}`, every user-visible string in both `apps/web/i18n/messages/cs.json` and `en.json` (flat keys, parity test), testid enums for new DS parts, hook layout `features/<domain>/queries|mutations/useXxxQuery|Mutation.ts` re-exported from `index.ts`, queries return `useQuery` result with `select: selectApiResponseBody` and export `getXxxQueryKey()`.
- Validation per file after each edit: `pnpm exec prettier --write <file>` and `pnpm exec eslint --fix <file>`, then the scoped test. Never run repo-wide lint/types/test during tasks. Test commands (note: web feature tests run under `web-components`, not `web`; `web` is only i18n/utils):
  - API: `pnpm exec vitest run <path> --project api`
  - Contracts: `pnpm exec vitest run <path> --project contracts`
  - Design system: `pnpm exec vitest run <path> --project design-system`
  - Web features: `pnpm exec vitest run <path> --project web-components` (only `features/*/*.test`, `features/*/hooks|mutations|components|context|screens|state|widgets/**`, `features/zibby/**` are included — do NOT put tests in `features/*/queries/`, they never run; keep logic in pure root-level files)
  - Web i18n parity: `pnpm exec vitest run apps/web/i18n --project web`
- Commit messages end with a blank line, then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. If the pre-commit self-knowledge check fails, run `pnpm self-knowledge:generate`, stage the result and retry.

## Review Focus

Failure modes the spec implies but no single task's happy path covers (each has a pinned test in the owning task):

1. API restarts mid-turn while the operator's MCP tool call is in flight: claude gets a tool error and continues; the re-attached turn must still settle and persist its reply, and a `create_task` card left `started` must not block settling (Task 3).
2. The same message sent twice quickly / Slack message to a conversation whose interactive turn is running: exactly one turn at a time, second one queued with its own `turnId`, the Slack waiter still receives its `done` (Task 4).
3. API crash between "assistant message appended" and "record marked settled": replay must not duplicate the assistant message (Task 3, deterministic message id).
4. Pid reuse after reboot: a stale record whose pid now belongs to an unrelated process must be treated as dead, never signalled or tailed (Task 2).
5. Stop on an already-finished turn, stop on a conversation with no turn, remove of an already-sent queue entry, `/clear` while running: idempotent 200/409, never a crash or a corrupted `--resume` (Tasks 3, 4, 6, 7).

---

## File Structure

New API files (`apps/api/src/chat/`): `chat-turn-profile.ts` (type), `chat-turn.store.ts` (turn records), `chat-turn-tail.ts` (file tailer), `chat-turn-pipeline.ts` (event `apply` pipeline extracted from `runTurn`), `chat-session-state.ts` (pure status derivation), `chat-commands.registry.ts` (slash registry), `chat-commands.service.ts` (custom command scan + execution). Modified: `chat-session.service.ts` (spawn/lock/queue/re-attach), `chat-transcript.store.ts` (`updateMeta` mutex, status/queue meta), `chat-mcp-auth.service.ts`/`chat-mcp-auth.guard.ts`, `kb/kb-mcp-auth.service.ts`/guard, `chat-stream-parser.ts`, `chat-opencode.ts`, `chat.controller.ts`, `chat.module.ts`, `operator-channel/operator-inbound.service.ts`. Contracts: `libs/contracts/src/chat/chat.schema.ts` + `chat.contract.ts`. Web: `features/chat/*` (queries, mutations, `slashCommands.ts`), `features/zibby/*` (composer, history, conversations, host), DS `ZibbyHistoryPanel`.

---

### Task 1: Turn profile (`interactive` | `remote`) in arg/config builders

**Files:**

- Create: `apps/api/src/chat/chat-turn-profile.ts`
- Modify: `apps/api/src/chat/chat-session.service.ts` (`sendMessage` ~L368, `buildArgs` ~L441, `buildOpencodeTurn` ~L677, `createProcess` ~L782, `runTurn` ~L808 timers ~L1000), `apps/api/src/chat/chat-opencode.ts` (`buildOpencodeChatConfig`, `opencodeChatEnv`), `apps/api/src/chat/chat.controller.ts`, `apps/api/src/operator-channel/operator-inbound.service.ts` (~L349)
- Test: `apps/api/src/chat/chat-session.service.test.ts`, `apps/api/src/chat/chat-opencode.test.ts`, `apps/api/src/operator-channel/operator-inbound.service.test.ts`

**Interfaces:**

- Produces: `export type ChatTurnProfile = "interactive" | "remote"` and `export const DEFAULT_TURN_PROFILE: ChatTurnProfile = "remote"` (`chat-turn-profile.ts`).
- Produces: `ChatSessionService.sendMessage(body: SendChatMessageBody, now?: Date, profile?: ChatTurnProfile)`; `buildArgs(text, sessionId, conversationId, teamId?, tags?, profile?)`; `buildOpencodeTurn(text, sessionId, conversationId, model, teamId?, tags?, profile?)`; `runTurn(conversationId, turnId, text, now?, teamId?, tags?, profile?)` — `profile` last, default `remote`, so existing tests stay green.
- Produces: `buildOpencodeChatConfig(system, mcpServers, denyTools?, profile?)` and `opencodeChatEnv(configFile, cwd, serverIds, denyTools?, gate?, profile?)`.

- [ ] **Step 1: Write failing tests** (chat-session.service.test.ts, new `describe("turn profile")`):
  - `buildArgs(..., "interactive")` contains `--permission-mode` followed by `bypassPermissions`; has no `--disallowedTools` (except an `@agent` turn: value is exactly `mcp__zibby__create_task`); has no `--settings`; `--setting-sources` value is `user,project,local`.
  - `buildArgs(...)` with no profile and with `"remote"` equals today's vector (`--permission-mode auto`, `--settings` = `CHAT_CLAUDE_SETTINGS`, `--disallowedTools` = `CHAT_HIDDEN_BUILTIN_TOOLS`).
  - interactive spawn env (capture in `TestSession.createProcess` override) lacks `CLAUDE_CODE_DISABLE_CLAUDE_MDS` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY`; remote still has both.
  - interactive `runTurn` with `HangingProc` and fake timers advanced by `TURN_MAX_MS + 1` emits no `error` event and the process is not killed; the existing remote timeout tests stay as they are.
  - chat-opencode.test.ts: interactive config has `permissions` equal to `[{action:"*",resource:"*",effect:"allow"}, ...denyTools as deny]` and `plugins` `[]`; interactive env has no `ZIBBY_CHAT_GATE_*`; remote output unchanged.
  - operator-inbound test: the mocked `session.sendMessage` is called with `(body, undefined, "remote")`.
  - new `apps/api/src/chat/chat.controller.test.ts`: `sendMessage` handler calls `session.sendMessage(body, expect.any(Date), "interactive")`.

- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run apps/api/src/chat/chat-session.service.test.ts apps/api/src/chat/chat-opencode.test.ts apps/api/src/chat/chat.controller.test.ts apps/api/src/operator-channel/operator-inbound.service.test.ts --project api`
Expected: the new assertions FAIL, existing ones PASS.

- [ ] **Step 3: Implement** the signatures above. Interactive branch in `buildArgs`: replace the `--settings`, `--disallowedTools` and `--permission-mode` triples as specified, `--setting-sources user,project,local` (terminal parity: user hooks, project commands/CLAUDE.md load). `createProcess` takes the profile and omits `CHAT_CLAUDE_ENV` for interactive. In `runTurn`, for interactive skip creating the `setTimeout`/`rearm` (rearm stays a no-op). Opencode interactive: allow-all permission list (denyTools still appended last), `plugins: []`, `opencodeChatEnv` skips the gate vars. Interactive opencode runs `--standalone` (no per-turn `opencode serve`, so no live token deltas: text arrives per part) — this keeps the detached-process story simple (decision the spec left open); `startEventServer` is only called for `remote`.

- [ ] **Step 4: Run tests to verify they pass** — same command; Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/chat apps/api/src/operator-channel
git commit -m "feat(chat): interactive/remote turn profile"
```

---

### Task 2: Turn records, line tailer, per-turn MCP tokens

**Files:**

- Create: `apps/api/src/chat/chat-turn.store.ts`, `apps/api/src/chat/chat-turn-tail.ts`
- Modify: `apps/api/src/chat/chat-mcp-auth.service.ts`, `apps/api/src/chat/chat-mcp-auth.guard.ts`, `apps/api/src/kb/kb-mcp-auth.service.ts`, `apps/api/src/kb/kb-mcp-auth.guard.ts`, `apps/api/src/chat/chat.module.ts`
- Test: `apps/api/src/chat/chat-turn.store.test.ts`, `apps/api/src/chat/chat-turn-tail.test.ts`, `apps/api/src/chat/chat-mcp-auth.guard.test.ts`, `apps/api/src/kb/kb-mcp-auth.guard.test.ts` (existing — extend)

**Interfaces:**

- Produces (`chat-turn.store.ts`):

```ts
export interface ChatTurnRecord {
  turnId: string;
  conversationId: string;
  engine: AiEngine;
  profile: ChatTurnProfile;
  pid: number;
  pidFingerprint: string; // `ps -o lstart= -p <pid>` at spawn
  startedAt: string;
  outputFile: string;
  mcpToken: string;
  secretFiles: string[];
  eventServerPid?: number;
  cwd?: string;
  status: "running" | "settled";
  outcome?: "done" | "error" | "stopped";
  settledAt?: string;
}
@Injectable()
export class ChatTurnStore {
  create(r: ChatTurnRecord): Promise<void>; // <chatDir>/turns/<turnId>.json, mode 0600 (holds the token)
  update(turnId: string, patch: Partial<ChatTurnRecord>): Promise<ChatTurnRecord | null>;
  get(turnId: string): Promise<ChatTurnRecord | null>;
  list(): Promise<ChatTurnRecord[]>;
  remove(turnId: string): Promise<void>; // record + .out
  outputPath(turnId: string): string; // <chatDir>/turns/<turnId>.out
  isLive(r: ChatTurnRecord): Promise<boolean>; // kill(pid,0) AND fingerprint matches
}
export function processFingerprint(pid: number): Promise<string | null>;
```

- Produces (`chat-turn-tail.ts`): `tailFile(file: string, onLine: (line: string) => void, opts?: { pollMs?: number }): { stop(): Promise<void>; drain(): Promise<void> }` — emits whole lines in order from byte 0, holds a trailing partial line until its `\n`; `drain()` reads to EOF and flushes a final partial line; `stop()` cancels polling.
- Produces: `ChatMcpAuthService.mintTurnToken(): string`, `acceptTurnToken(token: string): void`, `revokeTurnToken(token: string): void`, `isValidToken(token: string): boolean` (boot token OR a registered turn token); `KbMcpAuthService.acceptChatTurnToken/revokeChatTurnToken/isChatToken(token)` — a registered turn token resolves as the **chat** caller (never run).

- [ ] **Step 1: Write failing tests**
  - store: create/get/list/update round-trip; file mode is `0o600`; `remove` deletes both files; `isLive` is false for a dead pid, false for a live pid with a different fingerprint (pid-reuse case, Review Focus 4), true for `process.pid` with its real fingerprint.
  - tail: lines written in two chunks with a split line arrive whole and in order; `drain()` flushes an unterminated final line; a file created after `tailFile` starts is picked up; `stop()` ends polling (no callbacks afterwards).
  - guards: a minted turn token passes `ChatMcpAuthGuard` (loopback) after `revokeTurnToken` it 401s; the KB guard classifies a turn token as `kbCaller: "chat"`; a wrong-length token still 401s.

- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run apps/api/src/chat/chat-turn.store.test.ts apps/api/src/chat/chat-turn-tail.test.ts apps/api/src/chat/chat-mcp-auth.guard.test.ts apps/api/src/kb/kb-mcp-auth.guard.test.ts --project api`
Expected: FAIL (modules / methods missing).

- [ ] **Step 3: Implement** the interfaces. Tailer: poll `fs.stat` size every `pollMs` (default 150) and read the appended byte range with a `FileHandle`; keep a byte offset and a string buffer. Guards: compare with the existing length-check-then-`timingSafeEqual` loop over the boot token and each registered turn token; keep the loopback check. Register `ChatTurnStore` as a provider in `chat.module.ts`. Spec gap fixed here: the `zibby-kb` server's chat token is ALSO per-boot, so a re-attached turn needs the KB accept path too — the single per-turn token is used for both servers.

- [ ] **Step 4: Run tests to verify they pass** — same command; Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/chat apps/api/src/kb
git commit -m "feat(chat): turn record store, file tailer, per-turn MCP tokens"
```

---

### Task 3: Durable interactive turns (detached to file, re-attach, shutdown/sweep awareness, stop, snapshot)

**Files:**

- Create: `apps/api/src/chat/chat-turn-pipeline.ts`
- Modify: `apps/api/src/chat/chat-session.service.ts` (`onModuleInit`, `onModuleDestroy`, `createProcess`, `runTurn`), `apps/api/src/chat/opencode-event-stream.ts` (`sweepOrphanEventServers` gets a `skipPids` set), `apps/api/src/chat/chat-transcript.store.ts` (`appendMessageOnce`), `apps/api/src/chat/chat-events.service.ts` (`snapshot` event), `apps/api/src/chat/chat.controller.ts` (`stream` replays snapshot; `stopTurn` handler), `libs/contracts/src/chat/chat.contract.ts` + `chat.schema.ts`
- Test: `apps/api/src/chat/chat-turn-pipeline.test.ts`, `apps/api/src/chat/chat-session.service.test.ts` (new `describe("durable turns")`), `apps/api/src/chat/chat-transcript.store.test.ts`, `libs/contracts/src/chat/chat.schema.test.ts`

**Interfaces:**

- Consumes: `ChatTurnStore`, `tailFile`, `ChatMcpAuthService.mintTurnToken/acceptTurnToken/revokeTurnToken`, `KbMcpAuthService.acceptChatTurnToken` (Task 2); `ChatTurnProfile` (Task 1).
- Produces: `class ChatTurnPipeline` (`chat-turn-pipeline.ts`) — the `apply(event: ChatStreamEvent)` state machine lifted out of `runTurn` (accumulated text, `toolEvents`, `pendingCreateTaskCallIds`, captured session, errored, `emitCreateTaskOk`) with `constructor(deps: { emit(e: ChatTurnEvent): void; ... })`, `setEmit(enabled: boolean)`, `feedLine(line: string): void`, `snapshot(): { text: string; toolEvents: ChatToolEvent[] }`, `result(): { text; toolEvents; sessionId: string | null; error: string | null; sawResult: boolean }`. Behaviour of the remote/pipe path is unchanged (same events, same persistence).
- Produces: `ChatTurnEvent` gains `{ conversationId; turnId; type: "snapshot"; text: string; toolEvents: ChatToolEvent[]; startedAt: string }` (API `chat-events.service.ts` and the web mirror in Task 10). `ChatSessionService.snapshotFor(conversationId): ChatTurnEvent | null`, `stopTurn(conversationId): Promise<{ stopped: boolean }>`.
- Produces contract: `stopTurn` — `POST /chat/conversations/:conversationId/stop`, no body, `200 { conversationId, stopped: boolean }` (`ChatStopResultSchema`), `404 ErrorSchema` for an unknown conversation. Stop on an idle conversation = `200 stopped:false`.
- Note vs spec: there is no existing stop route in the repo (spec says "existing stop"); this task adds it.

- [ ] **Step 1: Write failing tests**
  - pipeline: replaying a canned stream (init, deltas, tool_use, result) through `feedLine` yields the same `result()` and the same emitted events as today's `runTurn` for the same lines; with `setEmit(false)` nothing is emitted but `snapshot()` still accumulates; a `create_task` `started` that never gets a result stays as-is.
  - durable spawn: an interactive `runTurn` writes a record (`profile: "interactive"`, `mcpToken` registered with both auth services), spawns with `stdio: ["ignore", fd, fd]` (assert in a `createDetachedProcess` test seam; the pipe seam `createProcess` is only used for remote), tails the output file, persists the assistant message and marks the record `settled`, revokes the token, removes secret files and the `.out` file.
  - re-attach, live pid: a record whose pid is `process.pid` + matching fingerprint and an output file already holding half the stream; `onModuleInit` replays it with emit disabled, keeps tailing, and when the rest of the lines (with `result`) land, appends exactly one assistant message and emits `done`.
  - re-attach, dead pid with a complete file: settles `done` from the file; dead pid without a `result` line: appends an error and settles `error` ("process lost").
  - crash between append and settle (Review Focus 3): record still `running` but transcript already has the deterministic assistant id `asst_<turnId>`: re-settle appends nothing new (`appendMessageOnce`).
  - shutdown: `onModuleDestroy` does NOT signal interactive turn pids (assert `process.kill` not called for them), still signals remote ones; `sweepOrphanEventServers` and the secret-file cleanup in `onModuleInit` skip files/pids belonging to a live interactive record.
  - stop: `stopTurn` SIGTERMs the group, settles the record `outcome: "stopped"`, persists partial text if any, revokes the token; idle conversation → `{ stopped: false }`; second stop → `{ stopped: false }`.
  - snapshot: `snapshotFor` returns accumulated text of the running turn, `null` when idle; controller `stream` emits it first for a connection with `conversationId`.
  - contracts: `ChatStopResultSchema` parses; `ChatMessageSchema` still parses an old line.

- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run apps/api/src/chat/chat-turn-pipeline.test.ts apps/api/src/chat/chat-session.service.test.ts apps/api/src/chat/chat-transcript.store.test.ts --project api` and `pnpm exec vitest run libs/contracts/src/chat/chat.schema.test.ts --project contracts`
Expected: new tests FAIL; the existing remote-path tests in `chat-session.service.test.ts` must keep passing after Step 3 (they are the regression net for the pipeline extraction).

- [ ] **Step 3: Implement.** (a) Extract `ChatTurnPipeline` first and make remote `runTurn` use it; run the existing suite green before touching spawning. (b) Interactive spawn: `createDetachedProcess(command, args, cwd, env, outputFile)` opens the `.out` file (append, 0600) and spawns `detached: true`, `stdio: ["ignore", fd, fd]`, then `child.unref()` and closes the parent's fd; returns `{ pid }`. Record `pidFingerprint` via `processFingerprint`. Per-turn token: `mintTurnToken()` goes into the `zibby` and `zibby-kb` `Authorization` headers instead of the boot tokens (extend `mcpServers()` to take a token); also `ZIBBY_CHAT_GATE_TOKEN` is irrelevant for interactive. Persist the secret file paths in the record. (c) Exit detection for a detached child: poll `isLive` every 500 ms alongside the tailer (no `close` event after a re-attach); when dead, `drain()` the tailer, then settle. (d) Settle = apply remaining lines, `store.setSessionId`, `store.appendMessageOnce` (assistant id `asst_<turnId>`; add `appendMessageOnce(conversationId, message)` that skips when that id is already in the file), emit `done`/`error`, revoke tokens, `rm` secret files and `.out`, mark record `settled`, then `remove` it. (e) `onModuleInit`: before the existing sweeps, load records; for each `running` record with `isLive` re-register its token (`acceptTurnToken`, `acceptChatTurnToken`), replay the file from byte 0 with emit disabled, then enable emit and keep tailing; dead pid → replay + settle. Pass the live records' `eventServerPid`/secret files as skip sets to the sweep and the `TURN_SECRET_FILE` cleanup. (f) `onModuleDestroy`: only `remote` entries in `live` are killed; stop tailers/pollers, never signal interactive pids. (g) `stopTurn` and `snapshotFor` as specified; controller `stream` returns `concat(of(snapshot) if any, live)` filtered by `conversationId`. (h) Desktop: no change needed — `apps/desktop/src/processes.ts#killChild` SIGTERMs only the API node process and interactive turns are `detached` (own session), so only `onModuleDestroy` mattered; record this in the docs task.

- [ ] **Step 4: Run tests to verify they pass** — same commands; Expected: PASS, including every pre-existing test in `chat-session.service.test.ts`.

- [ ] **Step 5: Manual smoke (record result in the commit body):** start the API (`pnpm api:dev`), send a long interactive turn (e.g. "sleep 40 then say hi") from the web chat, kill the API with SIGTERM, restart it, open the same conversation: the turn is still running (`ps`), then the reply lands once. Not automatable here; do it once.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/chat libs/contracts/src/chat
git commit -m "feat(chat): durable interactive turns with re-attach, stop and snapshot"
```

---

### Task 4: Per-session lock and persisted queue

**Files:**

- Modify: `apps/api/src/chat/chat-transcript.store.ts` (`updateMeta` mutex; `ConversationMeta` gets `queue`, `queueHeld`), `apps/api/src/chat/chat-session.service.ts` (`sendMessage` split into validate/enqueue/`beginTurn`; dequeue on settle), `apps/api/src/chat/chat.controller.ts`, `libs/contracts/src/chat/chat.schema.ts`, `chat.contract.ts`
- Test: `apps/api/src/chat/chat-transcript.store.test.ts`, `apps/api/src/chat/chat-session.service.test.ts` (`describe("queue")`), `libs/contracts/src/chat/chat.schema.test.ts`, `apps/api/src/operator-channel/operator-inbound.service.test.ts`

**Interfaces:**

- Consumes: turn records / settle hook from Task 3 (a conversation is busy while a non-settled record or an in-flight remote turn exists).
- Produces: `ChatTranscriptStore.updateMeta(conversationId, fn: (m: ConversationMeta) => ConversationMeta): Promise<ConversationMeta>` — per-conversation promise-chain mutex, every existing meta writer (`setSessionId`, `renameConversation`, `clearConversation`) goes through it.
- Produces contract: `SendChatMessageResult` gains `queued: z.boolean().optional()` and `queuePosition: z.number().int().optional()`; `ChatQueuedMessageSchema = { turnId, text, at, profile? }` (profile never sent by clients, only returned); `removeQueuedMessage` — `DELETE /chat/conversations/:conversationId/queue/:turnId` → `200 ChatConversationRef`, `404`; `resumeQueue` — `POST /chat/conversations/:conversationId/queue/resume` → `200 { conversationId, resumed: boolean }`; `getQueue` — `GET /chat/conversations/:conversationId/queue` → `200 { queue: ChatQueuedMessage[], held: boolean }`.
- Produces: persisted queue entry = `{ turnId, body: SendChatMessageBody, profile: ChatTurnProfile, at }` in meta; a queued message is NOT in the transcript until its turn begins (it shows in the composer; removable). Tags (`/skill`, `#project`…) are validated at enqueue (404 early) and re-resolved at begin.

- [ ] **Step 1: Write failing tests**
  - store: 50 concurrent `updateMeta` increments end at 50 (no lost update); a meta file without the new fields reads as empty queue / not held.
  - service: second `sendMessage` while the first turn runs returns `{ queued: true, queuePosition: 1 }` with a fresh `turnId`, writes NO user message yet, and persists the entry; when the first turn settles ok, the queued one begins automatically (user message appended then, `done` event carries the queued `turnId`) — Review Focus 2.
  - after a stopped or errored turn the queue is held: nothing auto-starts, `getQueue` returns `held: true`; `resumeQueue` starts the first entry; `removeQueuedMessage` drops one (unknown turnId → idempotent `200`, entry already sent → no crash).
  - queue survives a service re-instantiation over the same chat dir; `/clear` (Task 6) keeps it.
  - the remote (Slack) message to a busy conversation is queued and the operator-inbound waiter, which matches on `turnId`, still receives `done`.
  - `sendMessage` for an unknown `skillId` still 404s before anything is written or queued.

- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run apps/api/src/chat/chat-transcript.store.test.ts apps/api/src/chat/chat-session.service.test.ts apps/api/src/operator-channel/operator-inbound.service.test.ts --project api` and `pnpm exec vitest run libs/contracts/src/chat/chat.schema.test.ts --project contracts`
Expected: FAIL.

- [ ] **Step 3: Implement.** `sendMessage`: resolve/validate tags → if conversation idle and queue empty and not held → `beginTurn(entry)` (today's body: toolResults mentions/attachments, append user message, spawn) else append to `meta.queue` and return `queued`. `beginTurn` is also what dequeue calls on settle (`outcome === "done"` and not held). A held queue stays held until `resumeQueue`; a NEW operator message while held is appended to the queue too (never jumps ahead). Busy test = in-memory set of running conversation ids rebuilt from turn records at boot.

- [ ] **Step 4: Run tests to verify they pass** — same commands; Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src libs/contracts/src/chat
git commit -m "feat(chat): per-session turn lock and persisted queue"
```

---

### Task 5: Session status model, mark-seen, sessions poll route, active sync

**Files:**

- Create: `apps/api/src/chat/chat-session-state.ts`
- Modify: `apps/api/src/chat/chat-transcript.store.ts` (meta `lastTurnId`, `lastOutcome`, `lastSeenTurnId`, `runningSince`; `summarize` adds status; `setActive`), `apps/api/src/chat/chat-session.service.ts` (record turn start/settle in meta), `apps/api/src/chat/chat.controller.ts`, `libs/contracts/src/chat/chat.schema.ts`, `chat.contract.ts`
- Test: `apps/api/src/chat/chat-session-state.test.ts`, `apps/api/src/chat/chat-transcript.store.test.ts`, `apps/api/src/chat/chat-session.service.test.ts`, `libs/contracts/src/chat/chat.schema.test.ts`

**Interfaces:**

- Produces: `ChatSessionStatusSchema = z.enum(["running","waiting","done","error"])`; `ChatSessionStateSchema = { conversationId, status, runningSince?: string, queuedCount: int, queueHeld: boolean, lastOutcome?: "done"|"error"|"stopped" }`; `ChatConversationSummarySchema` gains optional `status`, `runningSince`, `queuedCount` (additive).
- Produces: `deriveSessionStatus(meta: SessionMetaView, running: boolean): ChatSessionStatus` in `chat-session-state.ts` — `running` if a live turn; else no `lastTurnId` → `done`; `lastOutcome !== "done"` → `error`; `lastTurnId !== lastSeenTurnId` → `waiting`; else `done`.
- Produces routes: `listSessionStates` — `GET /chat/sessions` → `200 ChatSessionState[]` (reads meta sidecars + the in-memory running set only, never transcripts — it is polled); `markSeen` — `POST /chat/conversations/:conversationId/seen` → `200 ChatSessionState`, `404`. `markSeen` sets `lastSeenTurnId = lastTurnId` (no-op while running) AND the server `active.json` pointer (spec: keep it in sync with the active session).

- [ ] **Step 1: Write failing tests**
  - `deriveSessionStatus` table: running; never ran → done; ok unseen → waiting; ok seen → done; error/stopped unseen and seen → error (error stays until the next turn); error + queue held reported via `queueHeld`.
  - service: starting a turn sets `runningSince` and `lastTurnId`; settle sets `lastOutcome`; a boot with a running record reports `running`; after dead-pid "process lost" settle reports `error`.
  - `markSeen` flips `waiting` → `done`, is idempotent, does nothing while running, and `readActive()` returns that conversation afterwards; unknown id → 404.
  - `listSessionStates` makes zero transcript reads (spy on `readMessages`/fs read of `.jsonl`).

- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run apps/api/src/chat/chat-session-state.test.ts apps/api/src/chat/chat-transcript.store.test.ts apps/api/src/chat/chat-session.service.test.ts --project api` and `pnpm exec vitest run libs/contracts/src/chat/chat.schema.test.ts --project contracts`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. Status delivery to the web is **polling** `GET /chat/sessions` (repo rule: SSE for live streams, polling for state; chosen over a list-level SSE because the existing stream is per-conversation). All meta writes go through `updateMeta` (Task 4).

- [ ] **Step 4: Run tests to verify they pass** — same commands; Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/chat libs/contracts/src/chat
git commit -m "feat(chat): session status model, mark-seen and sessions poll route"
```

---

### Task 6: Transcript dividers (engine switch, `/clear`, `/compact`)

**Files:**

- Modify: `libs/contracts/src/chat/chat.schema.ts` (`ChatMessageSchema.divider`), `apps/api/src/chat/chat-stream-parser.ts` (`compact` event), `apps/api/src/chat/chat-turn-pipeline.ts`, `apps/api/src/chat/chat-session.service.ts` (`beginTurn` engine-switch divider; `clearSession`), `apps/api/src/chat/chat-transcript.store.ts` (`resetSession`)
- Test: `apps/api/src/chat/chat-stream-parser.test.ts`, `apps/api/src/chat/chat-session.service.test.ts`, `libs/contracts/src/chat/chat.schema.test.ts`, `apps/api/src/chat/chat-transcript.store.test.ts`

**Interfaces:**

- Produces: `ChatMessage.divider?: { kind: "engine-switch" | "clear" | "compact"; engine?: AiEngine }` (additive; divider messages are `role: "assistant"`, `text: ""`). `ChatStreamEvent` gains `{ type: "compact" }`, emitted by `parseChatStreamLine` for `{"type":"system","subtype":"compact_boundary"}`.
- Produces: `ChatSessionService.clearSession(conversationId): Promise<{ cleared: boolean }>` — drops the stored sessionId (next turn starts without `--resume`), appends a `clear` divider, keeps title and queue; refuses (`cleared:false`) while a turn runs. `ChatTranscriptStore.resetSession(conversationId)`.
- Engine switch (spec item 9): in `beginTurn`, when `stored.sessionId` exists and the resolved engine differs from `stored.engine`, append a `{ kind: "engine-switch", engine }` divider BEFORE the user message (engine is resolved before the user message is written; extract the resolution from `runTurn` into `resolveTurnEngine`).

- [ ] **Step 1: Write failing tests**
  - parser: a real captured `compact_boundary` line yields `[{ type: "compact" }]`. Capture it first (throwaway: `claude -p "hi" --output-format stream-json --verbose`, then `claude -p "/compact" --resume <sid> --output-format stream-json --verbose`) and paste the line as the fixture; if the real shape differs from the assumption above, use the real one.
  - pipeline/service: a turn whose stream contains the compact line persists a `compact` divider message before the assistant reply.
  - engine switch: stored claude session + opencode turn → divider with `engine: "opencode"` precedes the user message; same engine → none; no stored session → none.
  - `clearSession`: sessionId null afterwards, divider appended, queue and title retained, running turn → `cleared:false` and no change (Review Focus 5).
  - schema: an old message line without `divider` parses; a divider line round-trips.

- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run apps/api/src/chat/chat-stream-parser.test.ts apps/api/src/chat/chat-session.service.test.ts apps/api/src/chat/chat-transcript.store.test.ts --project api` and `pnpm exec vitest run libs/contracts/src/chat/chat.schema.test.ts --project contracts`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified (no controller route here — `/clear` is exposed through the command route in Task 7).

- [ ] **Step 4: Run tests to verify they pass** — same commands; Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/chat libs/contracts/src/chat
git commit -m "feat(chat): transcript dividers for engine switch, clear and compact"
```

---

### Task 7: Slash command registry (API)

**Files:**

- Create: `apps/api/src/chat/chat-commands.registry.ts`, `apps/api/src/chat/chat-commands.service.ts`
- Modify: `apps/api/src/chat/chat.controller.ts`, `apps/api/src/chat/chat.module.ts` (imports `FilesModule` already; add provider), `libs/contracts/src/chat/chat.schema.ts`, `chat.contract.ts`
- Test: `apps/api/src/chat/chat-commands.registry.test.ts`, `apps/api/src/chat/chat-commands.service.test.ts`, `libs/contracts/src/chat/chat.schema.test.ts`

**Interfaces:**

- Consumes: `ChatSessionService.clearSession` (Task 6), `ChatFilesService.register(path)` (`apps/api/src/files/chat-files.service.ts`), `resolveClaudeLocations()` (`inventory/claude-locations.ts`).
- Produces contract: `ChatCommandSchema = { name: string /* no slash */, description: string, argumentHint?: string, source: "builtin"|"user"|"project", execution: "passthrough"|"server"|"client", available: boolean, unavailableReason?: string }`; routes `listChatCommands` — `GET /chat/commands?engine=claude|opencode&projectId?` → `200 ChatCommand[]` (builtins first in fixed order `compact, clear, memory, model, context, cost, help`, then custom, alphabetical); `runChatCommand` — `POST /chat/conversations/:conversationId/commands/:name`, body `{ args?: string }` → `200 ChatCommandResult = { kind: "done"; message?: string }`, `404` unknown/unavailable name, `409` conversation running; `listMemoryFiles` — `GET /chat/memory-files?projectId?` → `200 { files: { fileId, path, title }[] }`.
- Registry (spec item 8): per engine — `/compact` claude `passthrough`, opencode `server` (transient `opencode serve` + session summarize; **verify the endpoint by hand first** with `opencode serve` + its OpenAPI before coding the client; if it cannot be made to work, mark opencode `available:false` with a reason); `/clear` `server` both; `/memory` `client` both (web opens the files from `listMemoryFiles`: `~/.claude/CLAUDE.md` + the project's `CLAUDE.md`); `/model` `client` both (web sets its model picker — the picker already sends `model` per turn, so no server meta); `/context`, `/cost` claude `passthrough`, opencode `available:false`; `/help` `client`. Custom commands: scan `<claudeDir>/commands/**/*.md` (source `user`) and `<project path>/.claude/commands/**/*.md` when `projectId` resolves (source `project`), name from the relative path (`a/b.md` → `a:b`), `description`/`argument-hint` from frontmatter, `passthrough`, claude only (opencode `available:false`). Unknown `/xyz` is not in the list; the web sends it through as text.

- [ ] **Step 1: Write failing tests**
  - registry: claude list order and `available` flags; opencode list marks `/context`, `/cost`, custom unavailable with a reason; `/memory` etc. are `client`.
  - service: custom scan against a tmp dir (user + project, nested `a/b.md` → `a:b`, frontmatter description, non-`.md` ignored, unreadable dir → empty); project command shadows a user command of the same name; `runChatCommand("clear")` calls `clearSession` and 409s when running; unknown name → 404; unavailable-for-engine → 404; `listMemoryFiles` returns registered fileIds for existing files only.
  - spike evidence (not a test): note in the commit body that `claude -p "/<custom>" ` expands a custom command in print mode; if it does not, mark custom commands `available:false` for claude with that reason and tell the operator.
  - schema parse tests for the three new shapes.

- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run apps/api/src/chat/chat-commands.registry.test.ts apps/api/src/chat/chat-commands.service.test.ts --project api` and `pnpm exec vitest run libs/contracts/src/chat/chat.schema.test.ts --project contracts`
Expected: FAIL.

- [ ] **Step 3: Implement** the registry (pure data + per-engine availability), the service (scan, run, memory files) and the controller handlers; add the route handlers to `ChatController`.

- [ ] **Step 4: Run tests to verify they pass** — same commands; Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/chat libs/contracts/src/chat
git commit -m "feat(chat): slash command registry with per-engine availability"
```

---

### Task 8: Web composer — `/` commands first, execution, queue UI, Stop

**Files:**

- Create: `apps/web/features/chat/slashCommands.ts` (+ `slashCommands.test.ts`), `apps/web/features/chat/queries/useChatCommandsQuery.ts`, `useChatQueueQuery.ts`, `apps/web/features/chat/mutations/useRunChatCommandMutation.ts`, `useStopChatTurnMutation.ts`, `useRemoveQueuedMessageMutation.ts`, `useResumeChatQueueMutation.ts` (+ `.test.ts` for each mutation)
- Modify: `apps/web/features/chat/queries/index.ts`, `mutations/index.ts`, `apps/web/features/chat/hooks/useChatDock.ts` (send routing, queued state, `stop`), `apps/web/features/tasks/components/CommandLine/CommandLine.tsx` (new optional `slashCommands` prop: rows rendered before skills, disabled rows greyed with reason), `apps/web/features/zibby/composer/ZibbyComposer.tsx` (queue strip + Stop button), `apps/web/features/zibby/ZibbyHost.tsx`, `apps/web/i18n/messages/cs.json` + `en.json`
- Test: `apps/web/features/tasks/components/CommandLine/CommandLine.test.tsx`, `apps/web/features/zibby/ZibbyHost.test.tsx`, `apps/web/features/chat/hooks/useChatDock` tests (add `useChatDock.test.tsx` next to it)

**Interfaces:**

- Consumes: `listChatCommands`, `runChatCommand`, `listMemoryFiles`, `getQueue`, `removeQueuedMessage`, `resumeQueue`, `stopTurn`, `SendChatMessageResult.queued` (Tasks 3, 4, 7).
- Produces (`slashCommands.ts`, pure): `parseSlashInput(text: string): { name: string; args: string } | null` (only a leading `/name`; `//`, a path like `/Users/x`, and URLs are NOT commands — name must match `/^[A-Za-z][\w:-]*$/` and be followed by space/end); `routeSlash(text, commands: ChatCommand[]): { route: "send" | "server" | "client" | "blocked"; command?: ChatCommand; args?: string }` — known+available `passthrough` → `send`, `server` → `server`, `client` → `client`, known but `available:false` → `blocked` (composer shows the reason, nothing sent), unknown `/xyz` → `send` as-is; `orderSlashRows(commands, skills)` (commands first, then skills).
- Produces: `ChatDockEngine` gains `queued: ChatQueuedMessage[]`, `queueHeld: boolean`, `stop(): void`, `removeQueued(turnId)`, `resumeQueue()`; `thinking` no longer blocks sending (a send while running is queued by the server and shown in the strip with remove/send controls).

- [ ] **Step 1: Write failing tests**
  - `slashCommands.test.ts`: the parse/route/order cases above, including `/Users/me/file`, `/compact focus on api`, `/model` with no args, a skill name that is not a command, `/context` on opencode → `blocked`.
  - `CommandLine.test.tsx`: typing `/` lists commands before skills; an unavailable command row is `aria-disabled` and cannot be picked; picking inserts `/name ` and does NOT set the skill tag.
  - `useChatDock.test.tsx`: `send("/clear")` calls `runChatCommand` not `sendMessage`; `send("/compact")` on claude calls `sendMessage` with the text unchanged; `send("/model opus")` changes the dock model with no request; `send("/memory")` calls `listMemoryFiles` then `openFile` with the first file; `send("/help")` appends a local assistant message listing the commands; a send while the server answers `queued:true` adds to `queued`; `stop()` calls the stop mutation.
  - `ZibbyHost.test.tsx`: while a turn runs the composer stays enabled, Enter queues, the queue strip shows the entry with a remove button (testid via `ZibbyComposerTestId`), Stop button visible while running.
  - mutation tests: each hook calls its route and invalidates the right key (`getChatQueueQueryKey`, conversations root).

- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run apps/web/features/chat apps/web/features/tasks/components/CommandLine apps/web/features/zibby/ZibbyHost.test.tsx --project web-components`
Expected: FAIL.

- [ ] **Step 3: Implement.** New `ZibbyComposerTestId` entries `QueueStrip`, `QueueItem`, `QueueRemove`, `QueueSend`, `Stop`; queue strip and Stop use DS `Button`/`Stack`/`Tag` (no new DS primitive; if a layout gap appears, decide DS-vs-local explicitly in the PR). i18n keys under `zibby.composer.*` and `chat.commands.*` in both catalogs (including the `/help` text and each blocked reason).

- [ ] **Step 4: Run tests to verify they pass** — Step 2 command plus `pnpm exec vitest run apps/web/i18n --project web`; Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web
git commit -m "feat(web): slash commands, queued typeahead and stop in the chat composer"
```

---

### Task 9: Web history panel — default visible, status, elapsed time, Stop, inline rename

**Files:**

- Modify: `libs/design-system/src/components/ZibbyHistoryPanel/ZibbyHistoryPanel.tsx` (+ test, + stories), `apps/web/features/zibby/history/ZibbyHistory.tsx`, `apps/web/features/zibby/conversations/useZibbyConversations.ts` (+ `useZibbyConversations.test.tsx`), `apps/web/features/zibby/ZibbyHost.tsx` (`historyOpen` default + persistence), `apps/web/i18n/messages/cs.json` + `en.json`
- Create: `apps/web/features/chat/queries/useChatSessionsQuery.ts` (`GET /chat/sessions`, `refetchInterval: 3000`, `getChatSessionsQueryKey()`), `apps/web/features/zibby/conversations/elapsed.ts` (+ `elapsed.test.ts`)
- Test: `libs/design-system/src/components/ZibbyHistoryPanel/ZibbyHistoryPanel.test.tsx`, `apps/web/features/zibby/conversations/useZibbyConversations.test.tsx`, `apps/web/features/zibby/ZibbyHost.test.tsx`

**Interfaces:**

- Consumes: `listSessionStates` (Task 5), `stopTurn` (Task 3), existing `renameConversation`.
- Produces (DS): `ZibbyHistoryItemData` gains `status?: "running" | "waiting" | "done" | "error"`, `statusLabel?: string`, `elapsed?: string` (pre-formatted, e.g. `3:12`), `meta?: string` (project/scope name); `ZibbyHistoryPanelProps` gains `onStop?: (id: string) => void`, `stopLabel?: (title: string) => string`; new testids `RowStatus` (suffixed by id), `RowElapsed`, `RowStop`. Status is conveyed by an icon/colour AND the `statusLabel` text (a11y, not colour alone); running shows a spinner-style indicator.
- Produces (web): `formatElapsed(since: string, now: Date): string` in `elapsed.ts` (`m:ss`, `h:mm:ss` past an hour, clamps negatives to `0:00`); `ZibbyConversationItem` gains `status`, `elapsed`, `project?`; the hook merges list + sessions by `conversationId` and ticks a 1 s `now` only while some row is running; `busy` no longer disables `open`/`startNew` (parallel sessions) — only deleting the active running conversation stays blocked.

- [ ] **Step 1: Write failing tests**
  - DS: row renders status testid + label for each status, elapsed + Stop only when `running` and `onStop` given, Stop click calls `onStop(id)` without opening the row, double-click rename still works.
  - `elapsed.test.ts`: `0:00`, `0:59`, `1:05`, `1:00:00`, negative skew.
  - hook: merged items carry status/elapsed; switching to another conversation while one is running is allowed (`open` called, not ignored); delete of the running active conversation is still a no-op.
  - host: history panel is open on first render with empty localStorage; closing persists `zibby.history.open=false` and the next mount respects it.

- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run libs/design-system/src/components/ZibbyHistoryPanel --project design-system` and `pnpm exec vitest run apps/web/features/zibby --project web-components`
Expected: FAIL.

- [ ] **Step 3: Implement.** `historyOpen` initial state = stored value, default `true`; on a phone/compact layout keep today's closed default (the spec's default is for the desktop overlay). Rename already exists (pen or double-click) — only verify it still works with the new row content.

- [ ] **Step 4: Run tests to verify they pass** — Step 2 commands plus `pnpm exec vitest run apps/web/i18n --project web`; Expected: PASS. Update the story with a status matrix.

- [ ] **Step 5: Commit**

```bash
git add libs/design-system apps/web
git commit -m "feat(web): history panel with session status, elapsed time and stop"
```

---

### Task 10: Web session switching and resume (snapshot, mark-seen, active restore, dividers)

**Files:**

- Modify: `apps/web/features/chat/hooks/useChatStream.ts` (`snapshot` frame), `apps/web/features/chat/hooks/useChatDock.ts` (running-on-open detection), `apps/web/features/chat/ChatContext.tsx` (server active sync), `apps/web/features/zibby/conversations/useZibbyConversations.ts` (`open` marks seen), `apps/web/features/chat/components/ChatMessage.tsx` + `ChatTranscript.tsx` (render `divider`), `apps/web/i18n/messages/cs.json` + `en.json`
- Create: `apps/web/features/chat/mutations/useMarkChatSeenMutation.ts` (+ test)
- Test: `apps/web/features/chat/hooks/useChatStream.test.tsx`, `apps/web/features/chat/ChatContext.test.tsx`, `apps/web/features/chat/components/ChatMessage.test.tsx`, `apps/web/features/zibby/conversations/useZibbyConversations.test.tsx`

**Interfaces:**

- Consumes: SSE `snapshot` frame (Task 3), `markSeen` (Task 5), `ChatMessage.divider` (Task 6).
- Produces: `useChatStream` seeds `{ turnId, text, toolEvents, streaming: true }` from a `snapshot` frame and keeps appending live frames; a conversation opened while its turn runs shows the partial text and continues; a conversation whose turn finished meanwhile shows the persisted result from the transcript with no spinner. `openConversation` and the initial hydration both fire `markSeen` for the opened id.

- [ ] **Step 1: Write failing tests**
  - stream hook: a `snapshot` frame then two `delta` frames renders snapshot text + deltas, `done` hands the full text to `onComplete`; a `snapshot` for another turnId resets the buffer; frames for a stale conversation are ignored after the id changes.
  - context/hydration: reopening the app restores the server's active conversation (the localStorage id wins when it still exists, else the server active one) and calls `markSeen` once; switching conversations while the first still streams does not drop its server turn (no stop call) and the first remains `running` in the sessions list.
  - `ChatMessage`: `divider.kind` `engine-switch` renders the localized "switched to <engine> — new context", `clear` and `compact` render their labels, as a separator role with accessible name, no bubble.
  - `useMarkChatSeenMutation` invalidates `getChatSessionsQueryKey()` and the conversations root.

- [ ] **Step 2: Run to confirm failures**

Run: `pnpm exec vitest run apps/web/features/chat apps/web/features/zibby/conversations --project web-components`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified; cs/en strings: `chat.divider.engineSwitch` (`Přepnuto na {engine} — nový kontext` / `Switched to {engine} — new context`), `chat.divider.clear`, `chat.divider.compact`.

- [ ] **Step 4: Run tests to verify they pass** — Step 2 command plus `pnpm exec vitest run apps/web/i18n --project web`; Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web
git commit -m "feat(web): resume running sessions, mark seen, render transcript dividers"
```

---

### Task 11: Docs, self-knowledge, whole-feature verification

**Files:**

- Modify: `docs/api/chat.md` (profiles, durable turns, queue, statuses, commands, routes), `docs/api/operator-channel.md` (remote profile stays gated), `libs/contracts/README.md` only if a route-listing table exists there
- Generated: output of `pnpm self-knowledge:generate` if the check reports drift

**Interfaces:** none new.

- [ ] **Step 1: Update `docs/api/chat.md`** with: the profile table (entry point → profile → flags), turn record format and where it lives (`<chatDir>/turns/`), restart/re-attach and its known limits (MCP calls made while the API is down fail; a `create_task` card can stay `started` after re-attach), why `apps/desktop` needed no change (turns are detached; only `onModuleDestroy` reaped them), launchd note (turn processes are their own session), opencode interactive = standalone (no live deltas), status model, queue semantics, command table, `/model` is client-side.
- [ ] **Step 2: Whole-feature verification (once, before handing off):** `pnpm exec vitest run apps/api/src/chat apps/api/src/kb apps/api/src/operator-channel --project api`, `pnpm exec vitest run libs/contracts --project contracts`, `pnpm exec vitest run libs/design-system/src/components/ZibbyHistoryPanel --project design-system`, `pnpm exec vitest run apps/web/features/chat apps/web/features/zibby apps/web/features/tasks/components/CommandLine apps/web/i18n --project web-components` and `--project web` for i18n; then `pnpm check:types` and `pnpm check:lint` once (hand-off tier). Expected: all green.
- [ ] **Step 3: `pnpm check:self-knowledge`**; on drift run `pnpm self-knowledge:generate` and include the result.
- [ ] **Step 4: Commit**

```bash
git add docs apps libs
git commit -m "docs(chat): work sessions — profiles, durable turns, queue, commands"
```

---

## Self-Review

- **Spec coverage:** goals 1 (Task 1), 2 (Tasks 6-8), 3 (Tasks 4, 5, 9, 10), 4 (Tasks 2, 3, 10); decisions 1-3 (Task 1), 4 (Tasks 2-3), 5 (Task 4), 6 (Task 5), 7 (Tasks 9, 10), 8 (Tasks 7-8), 9 (Task 6), 10 already done, 11 (Global Constraints). Builder-check items: four detachment gaps (Task 3: stdout→file, `onModuleDestroy`, event-server sweep, secret cleanup), MCP token (Task 2, extended to the KB token), re-attach fidelity (Task 3), profile per entry point (Task 1; handoff and briefing sink never call `sendMessage`, so only the operator channel needs the explicit `remote`), no caps (Task 1), queue (Task 4), hooks (Task 1), seen (Task 5).
- **Type consistency:** `ChatTurnProfile`, `ChatTurnRecord`, `ChatTurnPipeline`, `updateMeta`, `ChatSessionState`, `ChatCommand`, `ChatQueuedMessage`, `divider` names are used identically across tasks.
- **Proportion:** tests are described by name + assertion; code bodies are left to the implementer except the contract shapes and the status table.
