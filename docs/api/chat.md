# API — Chat (chat-first conversation)

ZIBBY's conversational layer — replaces the original Voice UI. The operator
types with ZIBBY in one ongoing thread; a single `claude` turn with tool use
decides whether to **answer / ask a follow-up / act**. Tasks fall naturally out
of the conversation.

**Module:** `apps/api/src/chat/` · **Contract:** `libs/contracts/src/chat/`
**Design spec:** `docs/superpowers/specs/2026-06-23-chat-ui-design.md`

## Endpoints

| Method       | Path                                                     | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`       | `/api/chat/messages`                                     | Adds the operator's turn and starts the streaming reply. Body: see [Send body](#send-body) → `{ conversationId, turnId }` (returns immediately; tokens arrive over SSE).                                                                                                                                                                                                                                                                                                        |
| `GET`        | `/api/chat/transcript?conversationId=`                   | Plain read of the conversation transcript (`{ conversationId, sessionId, sessionEngine?, messages }`). Without `conversationId` → the active thread.                                                                                                                                                                                                                                                                                                                            |
| `GET`        | `/api/chat/conversations?q=`                             | Past conversations for the history panel, newest first: `[{ conversationId, title, messageCount, updatedAt, snippet? }]`. `title` = custom title (rename) else first operator turn (80 chars); empty threads skipped unless created via `POST /api/chat/conversations` ("New chat"); `q` = case-insensitive substring over the title and every message; with `q`, `snippet` = ≈140-char single-line excerpt centred on the first matching message (omitted on title-only hits). |
| `POST`       | `/api/chat/conversations`                                | New chat. Body `{ conversationId }` (client-minted) persists an empty, listed conversation so it shows in the history at once; idempotent -> `ChatConversationSummary`; invalid id -> 400. A clear unlists it again until it has messages.                                                                                                                                                                                                                                      |
| `PATCH`      | `/api/chat/conversations/:conversationId`                | Rename. Body `{ title }` (trimmed, 1-120 chars, single line) -> `ChatConversationSummary`; unknown -> 404.                                                                                                                                                                                                                                                                                                                                                                      |
| `DELETE`     | `/api/chat/conversations/:conversationId`                | **Soft** delete: files move to the [trash](#trash--restore); clears the active pointer if it was active -> `{ conversationId }`; unknown -> 404; a running turn -> 409.                                                                                                                                                                                                                                                                                                         |
| `POST`       | `/api/chat/conversations/:conversationId/clear`          | Snapshot to the trash, then empty in place (no messages, `sessionId` null so the next turn does not `--resume`, custom title and distilled counter reset) -> `{ conversationId }`; unknown -> 404; a running turn -> 409.                                                                                                                                                                                                                                                       |
| `POST`       | `/api/chat/conversations/:conversationId/restore`        | Bring back the trashed snapshot (after a delete or a clear; the UI's 5 s Undo) -> `ChatConversationSummary`; nothing in the trash -> 404.                                                                                                                                                                                                                                                                                                                                       |
| `POST`       | `/api/chat/handoff`                                      | "Create task" from chat. Body `{ conversationId, upToMessageId? }` → `{ text, compacted, transcriptPath }`: a task description carrying the conversation up to that reply — see [Hand-off](#hand-off-create-task-from-chat). No messages → 404.                                                                                                                                                                                                                                 |
| `GET`        | `/api/chat/stream?conversationId=`                       | **SSE** (raw `@Sse()`, outside ts-rest) — live tokens. Each `data` is a JSON `ChatTurnEvent`.                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST`       | `/api/chat/gate`                                         | Chat plugin only (chat bearer, loopback). Body `{ tool, input, hash, intents[] }` -> `{ decision: "allow" }` \| `{ decision: "deny", reason }` \| `{ decision: "pending", approvalId }`; see [Inline approval gate](#chat-on-opencode-a24--a33--the-default-path). Not in the web client.                                                                                                                                                                                       |
| `GET`        | `/api/chat/gate/:approvalId?conversationId=`             | Chat plugin only. Poll a held call -> `{ status }` (the approval status: `pending` \| `approved` \| `rejected`; an expired wait reads as `rejected`); 404 unknown.                                                                                                                                                                                                                                                                                                              |
| `POST`/`GET` | `/api/chat/mcp`                                          | In-process **MCP server** (Streamable HTTP) exposing ZIBBY's tools. Called by the spawned `claude` process, not the frontend — gated by `ChatMcpAuthGuard` (see below); `GET` is an unguarded 405 (no server-initiated streaming needed).                                                                                                                                                                                                                                       |
| `POST`       | `/api/chat/conversations/:conversationId/stop`           | Stop the running turn (kills its process group, settles the record as `stopped`, holds the queue). `200 { stopped }`; `stopped:false` when idle.                                                                                                                                                                                                                                                                                                                                |
| `GET`        | `/api/chat/conversations/:conversationId/queue`          | Messages queued behind the running turn: `{ queue, held }`.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `DELETE`     | `/api/chat/conversations/:conversationId/queue/:turnId`  | Drop a queued message. Idempotent: unknown or already-sent is still 200.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST`       | `/api/chat/conversations/:conversationId/queue/resume`   | Release a held queue and start its first message -> `{ conversationId, resumed }`.                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`        | `/api/chat/sessions`                                     | Status of every work session (polled; reads meta only, never transcripts) -> `ChatSessionState[]`.                                                                                                                                                                                                                                                                                                                                                                              |
| `POST`       | `/api/chat/conversations/:conversationId/seen`           | Mark the last turn seen and make it the active session -> `ChatSessionState`.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET`        | `/api/chat/commands`                                     | Slash commands for the composer: builtins in fixed order, then custom (alphabetical), each with per-engine availability.                                                                                                                                                                                                                                                                                                                                                        |
| `POST`       | `/api/chat/conversations/:conversationId/commands/:name` | Run a `server`-executed command (`/clear`).                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET`        | `/api/chat/memory-files?projectId=`                      | The `CLAUDE.md` memory files (user + project) that exist, as chat file ids; backs `/memory`.                                                                                                                                                                                                                                                                                                                                                                                    |

### Send body

`POST /api/chat/messages` — every field except `text` is optional.

| Field             | Meaning                                                                                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversationId`  | Thread to continue; omitted → a new one.                                                                                                                                                                                                              |
| `text`            | The operator's turn.                                                                                                                                                                                                                                  |
| `mentions`        | 0-8 `@`-addressed `agent` / `department` / `workflow` units (the composer's `@` resolves an employee to its agent).                                                                                                                                   |
| `target`          | Legacy single mention; normalised to `mentions` server-side.                                                                                                                                                                                          |
| `attachmentSetId` | Set id from `POST /api/tasks/attachments`.                                                                                                                                                                                                            |
| `teamId`          | `#`-tagged team: the `zibby-kb` knowledge-base ceiling for the turn.                                                                                                                                                                                  |
| `projectId`       | `#`-tagged project: named in the turn's system prompt; its team becomes the KB ceiling when no `teamId` is tagged.                                                                                                                                    |
| `companyId`       | `#`-tagged company: named in the turn's system prompt.                                                                                                                                                                                                |
| `skillIds`        | `/`-picked skills (max 8, in the order the operator typed them): all their instructions are appended to the system prompt after the governor, in that order.                                                                                          |
| `model`           | Model for this turn: `haiku` / `sonnet` / `opus` / `fable`; omitted → `ZIBBY_CHAT_MODEL ?? "sonnet"`.                                                                                                                                                 |
| `about`           | "Talk about this" context `{ kind, id, label, href?, details? }` (single-line fields; `details` ≤ 24k): rendered into the system prompt as a random-boundary DATA block, never instructions. The stored user message keeps the ref without `details`. |

An unknown `teamId` / `projectId` / `companyId` / any of `skillIds` → **404**, before
anything is written. The tags are one-turn: the web composer clears them after
every send (`useCooChat`).

### Trash / restore

Irreversible deletes are a Never-rule, so `DELETE` and `clear` never unlink:
every file of the conversation (`<id>.jsonl`, `<id>.meta.json`, `<id>.distilled.json`)
goes to `<chatDir>/.trash/<id>/` (`DELETE` moves, `clear` copies then empties in place).
`restore` moves them back (overwriting the emptied files after a clear) and removes the
trash folder. A newer snapshot never overwrites an older one: the older folder is kept
as `.trash/<id>.<epoch-ms>/` (not restorable via the API, still on disk). The store's
readers only see `*.jsonl` files at the top of the chat dir, so the trash is never
listed as a conversation. Conversation ids are validated against
`^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$` (no dots or slashes) before touching any path; an
invalid id on these routes is a 404.

### Hand-off (create task from chat)

`ChatHandoffService` (`chat-handoff.service.ts`) builds the New Task description
for the dock's "Create task" button, so a task never gets only the clicked reply.
It renders the transcript up to (and including) `upToMessageId` as
`**Operator:**` / `**ZIBBY:**` blocks (text only). Up to
`HANDOFF_COMPACT_THRESHOLD_CHARS` (8000) it goes in verbatim; a longer thread is
compacted by a one-shot sonnet-tier call (`spawnOneShot`: `claude -p` or opencode per
the engine, A32) into an implementation
brief (`compacted: true`). If compaction fails, the last 8000 characters are used
instead. The description always references the full `<id>.jsonl`
(`ChatTranscriptStore.transcriptPath`); the New Task form detects that path and
attaches it to the task. A pure read — nothing is written.

### `ChatTurnEvent` (SSE payload)

```ts
{ conversationId, turnId, type: "delta", text }   // a token of visible text
{ conversationId, turnId, type: "tool", tool }     // dispatch notification (ChatToolEvent)
{ conversationId, turnId, type: "subagent", parentCallId, entry } // one subagent step (ChatSubagentEntry)
{ conversationId, turnId, type: "done", text }     // turn finished, final text
{ conversationId, turnId, type: "error", message, errorKind?, resetsAt? } // turn failed
```

A (re)connecting stream first gets `{ type: "snapshot", text, toolEvents, subagentLogs, startedAt }`
for the running interactive turn. See "Subagent logs" below.

**Usage-limit errors (todo-10).** `ChatEventsService.emit` runs every `error` message through
`classifyChatError` (`chat-limit-error.ts`): the runner's `detectLimit` patterns
(`runner/detect-limit.ts`: "Claude AI usage limit reached|<unix seconds>", "You've hit your 5-hour
limit · Resets at <ISO>") plus word-bounded `usage limit`, `rate limit` / `rate_limit(_error)` and
`429` (case-insensitive) add `errorKind: "limit"`; a reset the message carries adds `resetsAt` (ISO,
dropped when out of range). The web keeps
both on the client-side error line (`ChatMessage.errorKind` / `resetsAt`, optional in the contract;
error lines are not persisted to the transcript) and renders a warning notice with the reset time
(HH:mm, local) instead of the raw text; the session panel's limits block shows "Limit reached"
while that line is the newest message and the limit is plausibly active (before `resetsAt`, or
without one while the 5h window reads 100 %).

## Engine (`chat-session.service.ts`)

`activeTurnCount()` (conversations with a durable turn or a startup reservation) and `onTurnSettled(listener)` (fired when a durable entry or reservation is dropped) back the AI engine switch (see [system.md](./system.md)).

One turn = one spawn of the `claude` CLI (no API key, runs on the Max
subscription). The verified recipe (spike, see spec §7) below is the **`remote` profile**
(operator channel and other non-composer callers). The `interactive` profile (web/desktop composer)
differs: `--permission-mode bypassPermissions`, no built-in denylist, `--setting-sources user,project,local`,
user hooks enabled, no timeouts — see [Work sessions](#work-sessions-interactive-profile-durable-turns-queue).

```
claude -p <msg> [--resume <sid>] \
  --setting-sources user --settings '{"disableAllHooks":true}' \
  --disallowedTools <built-ins> --append-system-prompt <persona> \
  --output-format stream-json --include-partial-messages --verbose \
  --model sonnet --permission-mode auto \
  --mcp-config <0600 file: zibby + zibby-kb, deleted after the turn> \
  --allowedTools Bash,mcp__zibby__*,mcp__zibby-kb__*,<claude.ai Slack read+draft tools>
  env: CLAUDE_CODE_DISABLE_CLAUDE_MDS=1 CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
```

- **Token streaming** requires `--include-partial-messages` (otherwise whole
  blocks arrive instead). The parser (`chat-stream-parser.ts`, pure) forwards
  only `text_delta`.
- **Continuity:** `--resume <sessionId>` keeps context; the session id persists
  per conversation and is passed again every turn (the server is stateless per
  turn).
- **The operator's setup, without its context (A30) — `remote` profile only.** The chat is a superstructure
  over the operator's terminal, so a turn loads the operator's **user** settings
  (`--setting-sources user`): the claude.ai connectors (Slack, Atlassian, Figma,
  Claude Data/Docs, …), the user-scope MCP servers and the MCP servers of enabled
  plugins come up natively, exactly as in `claude`. What would inject foreign context
  into the butler is switched off:
  - `--settings '{"disableAllHooks":true}'` — no hook fires (SessionStart "You have
    superpowers", the operator's tool-usage hooks). Plugins whose tools are registered
    by a hook (`helper-desk`, `handoff`) are therefore absent.
  - `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` — no `~/.claude/CLAUDE.md` or project CLAUDE.md
    (the operator's file has RTK/graphify tool rules that must not reach the butler).
  - `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` — no auto-memory of the turn's cwd
    (`~/.claude/projects/<cwd>/memory/MEMORY.md`); without it, the memory
    instructions and index leaked (seen live).
  - Plugin skills are listed in the init event but the `Skill` tool is on the denylist,
    so no skills listing reaches the prompt (the model reported none, live).

  (Everything in this list applies to the `remote` profile only; `interactive` turns load user, project and local
  settings, keep hooks and `CLAUDE.md` on, and have no denylist.) On the `remote` profile project and local settings are still not loaded. The rest of the user settings
  (`env`, permission rules, language, output style) comes along too; only the effects
  above were checked live. Auth stays the keychain login (`CLAUDE_CONFIG_DIR` breaks
  auth — do not use it). History: the former `--setting-sources ""` isolation (A23 era)
  stopped carrying the connectors — on CLI 2.1.322 its init event shows
  `mcp_servers: []`, so the chat had no Slack/Jira and `CHAT_SLACK_TOOLS` pointed at
  tools that were not there.

- **`--disallowedTools <built-ins>`** (`CHAT_HIDDEN_BUILTIN_TOOLS`) hides every
  built-in tool (Read/Write/Edit/…) except **Bash**, which the operator gave the
  chat on purpose (same shell as their own `claude` session — e.g. `gh pr view`);
  it is also on `--allowedTools`, so it runs without a prompt. ZIBBY chat is a conversational butler,
  not a coding agent — it may only act through the `zibby` MCP tools
  (`create_task` delegates the work to a workflow; `autopilot_off` pauses ZIBBY, see
  [autonomy.md](./autonomy.md) — there is no tool that resumes it). Without this, the model tries
  to build the app itself via Bash/Write instead of dispatching. (Verified with a
  live eval.) It is a denylist rather than `--tools ""` because a `--tools` value
  also dropped the operator's claude.ai connectors (verified 2026-10-26, not re-checked
  under A30). Read-only built-ins (Read/Glob/Grep) run
  without a permission prompt, so they must stay on the denylist.
- **Working directory.** A turn tagged with `#project`, or opened about a GitHub
  URL whose repo matches a project's `gitRemote`, spawns with `cwd` set to that
  project's local checkout (`ProjectLocalService.resolve`: `path`, else
  `<cloneRoot>/<id>`); the scope line names the same path.
- **claude.ai connectors (`--permission-mode auto`).** The CLI loads the
  operator's claude.ai connectors (Jira/Confluence, Slack, …) from the login plus user
  settings (A30; a read-only Slack call verified live 2026-11-12). They are deferred
  tools, reached through `ToolSearch`.
  Since 2026-11-05 (operator's call) the chat runs `auto`, not `dontAsk`: the
  chat is a window onto the operator's terminal, so every connector is usable
  (Jira verified live). `CHAT_SLACK_TOOLS` stays as the pre-approved Slack
  read/draft set; any off-list tool — **including connector writes such as Slack
  send or Jira create/transition** — is decided by the CLI's auto-mode
  classifier, no longer hard-denied. `--disallowedTools` is still absolute.
- The model is overridable via `ZIBBY_CHAT_MODEL` (default `sonnet`).
- **Operator MCP servers (A30, replaces A23's merge).** The operator's user-scope and
  plugin MCP servers load natively from user settings, so the `--mcp-config` file holds
  only `zibby` / `zibby-kb` (no duplicates, and the operator servers' secrets are no
  longer copied into a per-turn file). `readOperatorMcpServers`
  (`inventory/operator-mcp-servers.ts`) is still used by workflow runs. Their tools are
  not on `--allowedTools`, so the auto-mode classifier decides each call.
- **Secret files and process lifetime.** The `--mcp-config` file (ZibbyOS's bearer
  tokens) is deleted when the turn ends, on every path
  (reply, error, timeout, spawn failure). At start the service sweeps any
  `mcp-config_*.json` / `opencode-chat_*.json` older than a turn can live (crash leftovers).
  Every turn (both engines) is spawned detached; a timed-out turn gets `SIGTERM` on its
  whole process group, then `SIGKILL` after 3 s, and turns still running at shutdown are
  killed the same way — no grandchild outlives the turn with a valid token.

### Chat on opencode (A24 / A33 — the default path)

Since A31 the default `aiEngine` is `opencode`, so this is how the chat runs for every
model family (Claude via `claude-agent/*`, OpenAI, OpenCode free, BlueCode via
`bluecode/*`). The native Claude path above runs only when `aiEngine: "claude"` is stored
(or an `@agent` names it).

When BlueCode is configured (A34), `buildOpencodeChatConfig` adds a `provider.bluecode`
block (base URL, API key, model snapshot) to the turn's 0600 config, the same file that
already carries the MCP credentials. See [ai-engines.md](./ai-engines.md).

A turn runs on the **effective engine**: `resolveAiEngine` with the mentioned `@agent`
(its `engine` / `engineModel`), else `SystemConfig.aiEngine`. The model tier is the
per-turn `model` ?? the agent's `model` ?? `ZIBBY_CHAT_MODEL` (when it is a tier), and the
opencode model comes from `opencodeTierModels` (`resolveTierModel`, an agent's
`engineModel` wins).

```
opencode run --standalone --format json -m <provider/model> --agent zibby [--session <id>] -- <msg>
  env: OPENCODE_CONFIG=<0600 file, deleted after the turn>, OPENCODE_DISABLE_PROJECT_CONFIG=1,
       PWD=<turn cwd>, ZIBBY_CHAT_MCP_SERVERS=atlassian,figma,<operator ids…>,(zibby-browser-<id>,zibby-browser: interactive only,)zibby,zibby-kb,
       ZIBBY_CHAT_DENY_TOOLS=<zibby_create_task in an @agent turn, else empty>,
       ZIBBY_CHAT_GATE_URL / ZIBBY_CHAT_GATE_TOKEN / ZIBBY_CHAT_GATE_DEADLINE_S=<inline approval gate, see below>  (no inherited OPENCODE_*)
```

**Live deltas.** `opencode run --format json` only prints finished `text` parts, so each
turn first starts its own `opencode serve --port 0` (`startOpencodeEventServer`, same
per-turn env, a random `OPENCODE_SERVER_PASSWORD`), subscribes to its `GET /api/event` SSE
stream and then runs `opencode run --server <url>` (instead of `--standalone`) against
it. Every `session.text.delta` frame becomes a chat `delta` event; once one arrived, the
run's whole `text` parts only feed the stored reply and `done` (no duplicate delta). The
server is closed (SIGTERM, then SIGKILL after 2 s) when the turn ends, however it ends,
and on API shutdown. If it never reports its address, the turn falls back to
`--standalone` with one delta per text part. Each server leaves an
`opencode-serve_<api pid>_<server pid>.pid` file in the chat dir while it lives; if the API
dies without closing it, the next start (`sweepOrphanEventServers`) kills the process group
of every pid file whose API is gone and whose command line still reads `opencode … serve`.

- **MCP servers (A33)**, later entries winning a name: the OAuth remotes `atlassian`
  (`https://mcp.atlassian.com/v1/mcp`) and `figma` (`https://mcp.figma.com/mcp`); the
  operator's own servers from `readOperatorMcpServers` for the turn cwd (user scope +
  enabled plugins as `plugin_<plugin>_<server>`, minus the ones disabled for that cwd, and
  never `serena`, a Playwright server or anything named `zibby-browser*`); on an interactive turn only, the
  headless `zibby-browser-<id>` of each message-mentioned signed-in connected service (by id, name or site
  hostname; the Claude engine mounts them too, `mcp__zibby-browser-<id>__*`) and `zibby-browser` (headless,
  profile `chat`); then ZibbyOS's `zibby` + `zibby-kb` (bearer header, `oauth: false`).
  A remote without its own headers keeps opencode's OAuth auto-detection. No Slack (see
  below).
- **Login is the operator's, once.** opencode stores an MCP OAuth credential in
  `~/.local/share/opencode/opencode.db` (table `credential`), keyed by integration id
  `mcp_` + the first 16 hex chars of `sha1(<server name> + "\0" + <url>)` — not by config
  file. Any config naming the same server with the same URL reuses it, so the per-turn
  config picks up a login made once in a terminal (see the handoff's "Operator login
  commands"). ZibbyOS never runs a login itself.
- **A server that needs auth doesn't break the turn:** opencode marks it `needs_auth`
  ("requires a login before it can register a client"), logs a warning and runs the turn
  without its tools (verified, opencode 2.2.7).
- **Startup budget:** opencode waits at most 2 s for MCP servers before the first model
  call (`MCP.awaitStartup`, hard-coded). A stdio server that starts slower — the
  operator's Playwright plugin via `npx @playwright/mcp@latest` connected after ~3.7 s —
  is not in that turn's toolset, and every turn is a fresh process.
  `toOpencodeMcpServer` therefore swaps `npx [-y] <pkg>[@latest]` for the absolute bin of a globally
  installed `<pkg>` (`npm i -g @playwright/mcp`; pinned versions stay on `npx`).
- **Config:** the chat prompt plus `OPENCODE_CHAT_NOTE` (what the chat has, that risky
  steps go to `create_task`, that a server needing login is skipped, no Slack) as the
  `zibby` agent; `permissions` = deny `*`, allow `shell`, `bash`, `read`, `grep`, `glob`,
  `list` and `<server>_*` per mounted server (then deny `zibby_create_task` when an
  `@agent` is mentioned); plugin `chat/opencode-chat-gate/index.mjs`. No `--auto`.
  Write, edit, patch, Code Mode `execute`, question, skill, subagent, web and
  `opencode_*` tools stay denied by the config and again by the plugin.
- **Inline approval gate.** The plugin runs the run gate's classifier in-process
  (`classifyAll` / `classifyEvent` / `opaqueShell` from `runner/claude-approval-hook.mjs`)
  and, for every classified call and every shell call, `POST`s `/api/chat/gate` (chat bearer,
  loopback only) with `{ tool, input, hash, intents[], cwd? }`. A chained command sends every
  action, one per gated segment (two pushes that differ only in their destination branches are
  both sent). A shell call with no gated action sends the single intent `shell.path_check`: the
  server runs only its data-dir checks on it and otherwise allows it (no size cap, no pause
  deny, no card). `cwd` is sent for every shell call: its own `workdir` / `directory` with `~` /
  `$HOME` expanded and resolved against the turn's cwd, else the turn's cwd. It is not hashed.
  Local refusals stay: nested agents, `gh.pr_comment`, disallowed tools, and the
  operator-only surface. That surface is matched on the raw and on the unquoted command
  text (quotes and backslashes dropped), on the shell `workdir`, on any `cd` / `pushd` whose
  target (resolved in sequence from the workdir, `~` expanded, case-insensitive) is
  `~/.config` or inside it, and, when a `workdir` is set, on every word of the command
  resolved against it.
  - **Opaque shell forms** (chat only; the run gate's `classify()` is unchanged): a command
    the classifier cannot see into adds a `shell.opaque` intent, so it is always a card and
    never a silent run. That covers a nested shell at command position (`bash`/`sh`/`zsh`/...,
    with `-c`, a script or a pipe), `eval` / `exec` / `source`, `$(…)`, backticks and `<(…)`,
    wrapper prefixes (`env`, `sudo`, `command`, `xargs`, `nohup`, `nice`, `timeout`, `time`,
    ...), compound blocks (`{ …; }`, `if`/`for`/`while`/`case`), `python*`/`node`/`perl`/`ruby`
    with `-c`/`-e` or code on stdin (`python3 - <<'PY'`, `| python3`, `< x.py`), a backslash-newline
    continuation, a quoted or `$`-expanded command word (`g''it`, `$GIT`), `find -exec`, a path-qualified gated CLI (`/usr/bin/git`), and
    `curl`/`wget` with a non-GET method or a body (`-X`, `--request`, `-d`/`--data*`,
    `--json`, `-F`/`--form`, `-T`, `--post-data`, `--method`, also inside a short-flag bundle
    such as `-sX POST`, `-sXPOST` or `-sd`), and the raw network clients `http`/`https`
    (HTTPie), `xh`, `nc`, `ncat`, `socat`, `telnet` and `ssh`. A quoted `cat <<'EOF'` body is
    data and is not judged. The system rule `floor-shell.opaque` (`ask`) decides it; its level is
    the `opaqueShell` action in the autonomy levels (`/governance/autonomy`). Ručně (`deny`)
    refuses opaque forms outright, and Automat (`allow`) still cards them (`CHAT_NEVER_ACTIONS`).
    `ChatGateService.check` answers:
  - **deny** (no card, no approval record, no Slack ping): no turn in flight for the
    `conversationId` (checked first, so a forged check creates nothing), hash mismatch,
    autonomy paused, an unclassified or gate-denied action anywhere in the chain (merge,
    deploy, ...), a command over 20,000 characters, or a call that names a protected dir
    (`protectedDirs()`): the ZibbyOS data dir (gate rules, policy, approvals) and the recipes
    root (`resolveRecipesRoot()`: agents, workflows, skills, hooks, MCP server config), so a
    gated turn cannot rewrite what later runs execute; reading recipes with the `read` tool
    still works, a shell call naming the path is denied. Interactive (operator) turns get no
    gate env and are unaffected. The protected-dir match runs on the card text
    (`cd <workdir> && <cmd>`), the JSON input and, when the call sets a workdir, `cwd`, all
    normalised first: quotes and backslashes dropped (`Application\ Support`), `~` / `$HOME` /
    `${HOME}` expanded, and lower-cased (APFS is case-insensitive). The command's `cd` /
    `pushd` targets are also resolved in sequence from `cwd`: one that lands in a protected dir,
    or in an ancestor of one while the command names the rest of the path
    (`cd ~/Library && touch "Application Support/ZibbyOS/…"`), denies. Finally, a deny rule
    scoped to a concrete branch (e.g. `pushBranches.main` set to `manual`, a `deny`) whose action class matches
    an intent that names no concrete branch (a bare `git push`, `git push origin`, `HEAD`)
    denies with "Name the target branch explicitly (git push origin <branch>).", since the
    gate cannot tell whether the rule applies;
  - **allow** (silent): every action is allowed by an explicit rule (`ruleId`), none is a
    file effect, `mcp.*` or `shell.opaque`, it is not an `@agent` turn, AND every global rule
    that can match the action class is `allow` (branch- or scope-qualified ones included,
    and no non-`allow` tool/context catch-all exists). So with `floor-git.push` on `allow`
    and `pushBranches.main` on `semi` (an `ask`), a branchless `git push` (or any push) still gets a card;
  - **pending**: everything else (ask, notify, default allow). It creates a `kind:"chat"`
    approval (runId `<conversationId>/<hash16>`; `action` = the most severe action of the
    chain, high-risk ones first; `risk` = `high` when any action is delete / overwrite /
    move / force push / deploy / merge / `shell.opaque`, else `medium`; summary
    "Actions: a, b"; `detail` keeps the FULL raw command, prefixed `cd <workdir> &&` when the
    call sets a workdir) and pushes the `{kind:"approval", approvalId}` widget into the chat.
    Autonomy never auto-approves it. A high-risk card approves with a hold, and says so
    next to the button ("Hold to approve"); a failed decision (e.g. a 409 because it already
    expired) shows an error and the card refetches either way.
    While pending the plugin polls `GET /api/chat/gate/:approvalId` every 1 s and holds the
    tool call. Only `approved` releases it, after re-hashing the input; the approval releases
    exactly that one call and nothing is cached, so an identical later call asks again.
    Reject, expiry, turn end (`settleTurn` rejects the turn's pending approvals) or an API
    restart all deny, and so does any plugin-side error (fail closed). Expiry (300 s) does
    not depend on polling: `status()` rejects an expired card, the primary instance sweeps
    expired chat approvals at boot and every 60 s, and `ApprovalsService.approve` refuses an
    expired `kind:"chat"` approval (it is recorded `rejected`, "Expired: no decision in
    time.", and the click gets a 409), so a late click never records "approved" for a call
    that is no longer held. The turn's kill timer is extended by the wait when a card
    appears, but never past 20 min from the turn's start. A reject reaches the model as
    `Blocked by the ZibbyOS gate: the operator rejected "<action>". Do not retry it or work
around it ...`. The card is also decidable in the approvals queue.
    Read/grep/glob/list run, except on the operator token dir / approvals API (refused);
    `zibby` / `zibby-kb` tools run; an operator-server call runs only when A28's `classifyMcp`
    reads it as `mcp.read`, any other write goes through the card.
    Ceiling: as in runs, MCP classification is by tool name only. The data-dir and
    operator-dir checks are text matches plus `cd` resolution: a path assembled at runtime
    (`D=~/Library; cd "$D"/…`, a glob), or a script that changes directory itself, is not seen
    (the opaque forms above still card). The remaining denylist limits are listed in plan R11.
    Any live conversation counts as in flight, so a forged check (the chat bearer is in the
    model's env) can still put a card into another live conversation; it never releases a
    call.
- **On `claude-agent/*`** the Claude Agent SDK runs with `settingSources: []`,
  `strictMcpConfig: true` and `allowedTools: ["mcp__opencode__*"]` (hard-coded by
  opencode): Claude sees only what opencode mounts, bridged as `mcp__opencode__<tool>`,
  so claude.ai connectors (Slack, Atlassian, Figma, Claude Data/Docs) are unreachable —
  Atlassian and Figma come from the remotes above instead.
- **No Slack on opencode.** Slack's official MCP (`https://mcp.slack.com/mcp`) has no
  dynamic client registration and admits only directory-published or internal apps.
  opencode's own Slack ("OpenCode Console" → Integrations → Slack) needs an OpenCode
  Console cloud account and relays through opencode.ai; it is not mounted. Slack stays
  on the native Claude path and the channel adapters.
- **Session:** the transcript stores `sessionEngine` next to `sessionId`. A stored session
  of the other engine is not resumed — the turn starts a fresh session.
- **Stream:** `text` parts → `delta` (whole parts, joined with a blank line); `tool_use`
  → `tool` (`zibby_get_status` → `mcp__zibby__get_status`; a blocked call shows as
  `status: "error"`); `error` → `error` (`opencode: <message>`); a nonzero exit with no
  text → `error`; an exit with no text, no tool call and no error event → `error`
  (`opencode skončil bez odpovědi.`), never an empty assistant message. There is no `result` line; the turn ends when the process exits.
- **Unusable opencode** (no binary, no model, model not in `opencode models`) → one
  `error` event with the preflight message, no Claude fallback (A7).
- The assistant message records `model` (the tier) plus `engine: "opencode"` and
  `engineModel`. Nothing Claude-limit-specific runs in the chat path.

Chat spawns get their env from `agentBaseEnv()`, which strips the operator-token env vars
(approval decisions are operator-only; see `docs/api/approvals.md`).

## Tools (`chat-tools.service.ts` + `chat-mcp.controller.ts`)

The chat persona (`chat-persona.ts`) defines **mozek** up front: the operator's Obsidian vault, entry note `INDEX` (→ MOCs), its layout (`wiki/` = distilled pages — topics, departments, review-packs, meta; `raw/` = sources — daily, slack, runs, reports, inbox; `projects/<id>/` unchanged; each `wiki/topics` page has a `## Sources` section; `raw/` and `wiki/meta` are never hand-edited), connected KBs in the `knowledge-bases` registry note (see `docs/api/memory.md`). A question about a team/area goes registry → KB → answer via the KB tools below.

An MCP server hosted directly in the API (`@modelcontextprotocol/sdk`,
Streamable HTTP, stateless), so services are injected — no second process.
Server id `zibby`:

| Tool                                                        | Calls                                                       | Effect                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_task`                                               | `TaskSchedulerService.createTask`                           | Classifies + dispatches a task. The run's outputs are still guarded by the gate layer. D-020: an optional `mention` arg names WHICH `@mentioned` unit this call is for — see below.                                                                                                                                                                                                                                    |
| `recall_memory`                                             | `VaultService.search`                                       | Index-first search over mozek (the brain = the Obsidian vault); when the whole query matches nothing it falls back to a per-term search ranked by term coverage (`recall.helper.ts`). For a daily Slack digest (`slack-YYYY-MM-DD`) it returns the matching conversation entries verbatim — date, place, people, agreement, Slack link — see `docs/api/memory.md`.                                                     |
| `list_knowledge_bases`                                      | `KbRegistryService.list`                                    | Lists the connected knowledge bases from the mozek registry note `knowledge-bases` (id, name, description, domain, root). Read-only.                                                                                                                                                                                                                                                                                   |
| `search_knowledge_base`                                     | `KbRegistryService.get` + `KbReaderService.search`          | `{kbId, query}` — index-first search inside one registered KB; results wrapped in the untrusted-data envelope (Law 4). Operator chat is unscoped (any registered KB).                                                                                                                                                                                                                                                  |
| `read_knowledge_base_note`                                  | `KbRegistryService.get` + `KbReaderService`                 | `{kbId, path}` — one KB note by KB-relative path, enveloped. Unknown `kbId` → error text.                                                                                                                                                                                                                                                                                                                              |
| `get_status`                                                | `BriefingService.assemble` / `DepartmentsService.get`       | A "what's happening" summary (read-only). NS2 F3c: an optional `department` argument (enum sourced from the `DEPARTMENTS` registry, never hard-coded) narrows the answer to one department — its state, tier counts, and recent owner-tagged activity ("co dělá Dev?"); without it the global briefing summary is unchanged.                                                                                           |
| `machine_rename`                                            | `MachineService` (via `ChatToolsService.proposeRename`)     | PROPOSEs a find/replace rename of files in a named folder — never renames itself; parks a Tier-3 machine approval (see `docs/api/machine.md`).                                                                                                                                                                                                                                                                         |
| `open_maps`                                                 | `MachineService` (via `ChatToolsService.proposeOpenMaps`)   | PROPOSEs opening Apple Maps with a search query — still approval-gated even though it only opens a window.                                                                                                                                                                                                                                                                                                             |
| `open_folder`                                               | `MachineService` (via `ChatToolsService.proposeOpenFolder`) | PROPOSEs opening a named folder in the operator's file manager — still approval-gated. To just show a folder inside ZibbyOS use `show_folder`.                                                                                                                                                                                                                                                                         |
| `search_downloads` / `propose_downloads` / `list_downloads` | `DownloadToolsService`                                      | Search a file hoster, PROPOSE a batch of at most 50 file or magnet links, list batches. Proposing parks a `download-batch` approval and drops a `downloads` card; nothing downloads before the operator approves. In an interactive turn (token minted with the `interactive` profile) `propose_downloads` is the operator's add instead: straight to the end of the queue, no approval (see `docs/api/downloads.md`). |

### Self-API: roadmap operations

`api_call` reaches the roadmap with these operations (`self-api.catalog.ts`):

| Operation                                                                           | Tier  | Body keys                                                           |
| ----------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------- |
| `roadmap.getRoadmapBoard`, `listRoadmapItems`, `getRoadmapItem`, `getRoadmapConfig` | read  | —                                                                   |
| `roadmap.createRoadmapItem`                                                         | write | `level, name, description, parentId, dependsOn, assignee, priority` |
| `roadmap.updateRoadmapItem`                                                         | write | `name, description, level, parentId, dependsOn, assignee, priority` |

Play, restart, resume, override, accept, close, reopen and `putRoadmapConfig` are denied routes
(Law 1 floor): the chat starts roadmap work only through a `roadmap-plan` approval. An item
filed this way is an ordinary `todo` ticket, so a project whose automation picks up `todo`
tickets will start it like any other.

### Direction intake — `propose_roadmap_plan`

`propose_roadmap_plan({direction, epics})` is how a direction the operator states becomes work:
the turn reads the projects and their roadmaps (`api_call`), writes a multi-project
epic/task breakdown and sends it as one plan. The tool only validates and stores it and requests
the `roadmap-plan` approval (`docs/api/roadmap.md`, "Roadmap plan"); approving that one approval
creates the items and dispatches them. It is approval-gated in every turn, interactive operator
turns too: the one approval is the decision to start the whole plan. An invalid plan comes back
as a tool error naming each problem, so the model can correct it.

### Canvas — `publish_canvas`

`publish_canvas({title, html, id?, note?})` publishes a visual / interactive answer through
`CanvasStore.publish` (see `docs/api/canvas.md`) with the turn's conversationId, then pushes a
`{kind: "canvas", id, version, title}` widget via `ChatToolResultRegistry.pushWidget`, which
reaches the transcript and SSE stream exactly like a `show_widget` card (tool event
`show_widget`; the `publish_canvas` stream line itself is suppressed). The tool description
carries the authoring rules (transparent glass, CSS-var colours, pinned CDN libs, no network).
Passing an existing `id` creates a new version. Store rejections come back as an MCP error text.
The description also documents the page API (`<script type="application/zibby+json">` manifest with
`params` / `net`, `zibby.params|on|set|fetch|download|ask|propose|saveState`, `zibby://` links).

`set_canvas_params({id, params, note?})` calls `CanvasStore.setParams(id, params, {by: "agent", note})`
(a new params version, validated against the manifest), then pushes the canvas widget with the new
current version; the `set_canvas_params` stream line is suppressed like `publish_canvas`. Rejections
(`bad-params`, `not-found`, ...) return `Canvas rejected: <message>` as an MCP error.

`get_canvas({id})` (read-only) returns compact JSON: `id`, `title`, `current`, the declared `params`
(id, label, type, unit, min, max, step, options) of the current code version, the effective `values`,
`net` origins and `versions` (`{version, kind, base?, by?, note?, at}`). Unknown id → error text.

### Inline cards — `show_widget` (Zibby overlay)

`show_widget` drops an inline, interactive **card** ("chat widget") into the thread
instead of the model listing the same data as text. A widget is a **reference**, not a
snapshot — `ChatWidgetSchema` (`libs/contracts/src/chat/chat.schema.ts`) is a
discriminated union on `kind` carrying only ids/filters (`runRef`, `projectId`, `limit`,
`title`); the web card loads live data through the same queries the dashboard widgets use.

Kinds: `run`, `runs`, `prs`, `issues`, `approvals`, `briefing`, `mentions`,
`project-status`, `ci`, `todo`, `downloads` (optional `batchId`; the web renders nothing for it yet).

`pr-replies` is the one widget that carries data: it is not offered by `show_widget` but
dropped by the `propose_pr_replies` tool (`prUrl` + `replies: {threadId, body?, resolve?}[]`,
parsed to `repo` / `number` / `url`). The drafts ARE the proposal; the card loads the threads
live, prefills each draft like the PR detail's "Review threads" block, and the operator edits
and sends them (per thread or "send all") through `replyInboxPrThread` — that click is the
approval. This is how the chat replies on a PR: the chat gate refuses `gh.pr_comment` and
points the model here (unless the operator's rules `allow` it).

`todo` shows a PROJECT's vault `TODO.md` (open items; checkbox ticks the item in the file via
`PATCH /api/todo/projects/:projectId/items/:number`, play starts a task from its text). `projectId` is
the project to show (the model passes the discussed / `#`-tagged one); omitted, the card offers a
project select. The task is not linked back to the item. See `docs/api/todo.md`.

Flow: the MCP handler validates the input against `ChatWidgetSchema` and calls
`ChatToolResultRegistry.pushWidget(conversationId, widget)`; the running turn
(`runTurn`, subscribed through `onWidget`) emits it as a `tool` event
`{ name: "show_widget", status: "ok", callId: "w-<uuid>", widget }` and persists it in the
message's `toolEvents`. The generic single-phase event for the `show_widget` stream line
is suppressed, so each card appears exactly once. With no turn in flight the tool returns
an error to the model. Showing a card is read-only — any action on a card (approve,
reject, "fix it") is the operator's click and goes through the normal gated endpoints.

### File registry — `GET /api/files/:fileId` (todo-44, `apps/api/src/files/`)

`ChatFilesService` keeps the files the chat explicitly showed in
`<dataDir>/chat-files.json` (`fileId` → realpath, `fileId` = first 16 hex of the
sha256 of the realpath). Only registered ids are served. `register(path)` resolves the
realpath and refuses it (`fileDenial`) when it is outside every **browse root** (the home dir, each mounted
volume `/Volumes/<name>`, the realpaths of `$TMPDIR`, `/tmp` and the worktree root; `/Volumes`
itself and a root itself are never entries; `/Volumes/Macintosh HD` is a link to `/` and so
falls outside), is not normalized (`..`, `//`, trailing `/`), has any
dot-segment below the root (`.ssh`, `.env`, `.git`, …), sits in a protected dir (`protectedDirs()` from
`chat-gate.service.ts` with `{ recipes: false }`: the ZibbyOS data dir and the gate-rules /
policy / approvals dirs; the recipes root stays visible in the operator's file panel),
or has a secret-looking basename (`*.pem|key|p12|pfx`, `id_*`, `*credential*`, `*secret*`,
`*token*`), or is not a regular file. `resolve(fileId)` re-runs every check at read time and
requires the realpath to be unchanged, so a file later swapped for a symlink to a secret is
not served. The raw `@Get` (binary stream, not ts-rest — same precedent as task
attachments) 404s a malformed or unknown id, sets the content type from the extension
(default `application/octet-stream`), `inline` disposition, and `Content-Security-Policy:
sandbox` so an HTML file can't run scripts even when opened directly.

`PUT /api/files/:fileId` (todo-48, raw like the read; body `ChatFileWriteBodySchema`
`{ text }`, at most `CHAT_FILE_WRITE_LIMIT` = 1 MiB) overwrites a registered file from the
chat side panel's editor. It goes through the same `resolve(fileId)` checks, writes only an
existing regular file (never creates one, never follows a symlink), and only text/markdown
extensions (`md markdown txt json yaml yml ts tsx js mjs css csv log py sh toml xml`); html,
svg and images get 415, a bad or oversized body 400, an unknown id 404.

### Files and pages in the side panel — `show_file`, `open_page` (todo-44)

Two more card-emitting tools (like `open_url`), each pushing its widget through
`ChatToolResultRegistry.pushWidget` (no turn in flight → error text):

- `show_file({path, title?})` — registers the absolute path with `ChatFilesService.register`
  (denial reasons above come back as `Cannot show this file: <reason>`), then pushes
  `{kind: "file", fileId, path, title?}`. The card opens the file in the side panel: image
  (`png jpg jpeg gif webp svg avif`), markdown (`md markdown`), text/code (`txt json yaml yml ts
tsx js mjs css csv log py sh toml xml`, first 1,048,576 characters only) or html (`html htm`, rendered in a
  sandboxed iframe from `GET /api/files/:fileId`, scripts blocked). Paths under `~/Library` are
  denied like other secret-ish locations. The endpoint answers with `X-Content-Type-Options: nosniff`,
  `Cache-Control: no-store` and (for html) `Content-Security-Policy: sandbox`.
- `open_page({path, title?})` — pushes `{kind: "page", path, title?}`. `path` must pass
  `InternalPathSchema` (starts with `/`, not `//` or `/\`, no backslash or whitespace, <= 512 chars),
  so `//evil.com`, `https://x` and `javascript:` fail validation. The card opens the screen in a
  same-origin iframe beside the chat in an embedded app shell (no second Zibby overlay / nav;
  embedded detection survives in-frame navigation). Real routes: Mozek `/knowledge/brain`,
  autonomy levels `/governance/autonomy`.

### Folders in the side panel — `show_folder`, `GET /api/folders` (todo-28)

`show_folder({path, title?})` — a third card-emitting tool next to `show_file`: it checks the
folder with `ChatFilesService.checkFolder` (refusals come back as `Cannot show this folder:
<reason>`) and pushes `{kind: "folder", path, title?}` with the canonical realpath. It is
read-only and ungated; `open_folder` (Finder, Tier-3 machine approval) stays the only way to
open a Finder window. The card / pinned item opens `ZibbyFolderPanel`, a small "Finder" in the
side slot.

`filesContract` (`libs/contracts/src/files/`, implemented by `FoldersController` in
`apps/api/src/files/files.controller.ts`):

- `GET /api/folders?path=` — the folder's visible entries `{path, parent, crumbs, entries,
truncated}`; each entry `{name, path (realpath), kind: file|dir, size?, modified, openable}`.
  Omitted `path` = the home dir.
- `POST /api/files` `{path}` — registers a file for the file panel (exactly `register`, the
  `show_file` policy) and returns `{fileId, path}`; the folder panel calls it when the operator
  clicks an openable file.
- `POST /api/folders/rename` `{path, name}` — renames one file / folder inside its own folder
  and returns `{path, name}`. `name` is trimmed and must be a bare file name: empty, `/`, `\`,
  NUL, `.` or anything containing `..` is 400; a name that is already taken is **409** (a
  rename never overwrites — a case-only rename counts as free only when the "taken" name is the
  same entry, so a distinct `a` blocks `A` → `a` on a case-sensitive fs); a new name that
  `fileDenial` would refuse (hidden, secret-looking) is 403. A symlink entry is renamed / moved
  as the link itself, never its target (both the link and what it points at must pass `fileDenial`).
- `POST /api/folders/paste` `{mode: "copy"|"move", sources: string[1..200], destination}` —
  Finder's paste. Folders go along recursively. **Name collisions never overwrite and never
  409: both modes take the next free name** — `a.md` → `a copy.md` → `a copy 2.md` (a folder:
  `docs copy`). Moving an entry into the folder it already sits in is a no-op (`from === to`).
  A folder copied / moved into itself or a descendant is 400. A source nested inside another
  listed source travels with that ancestor and is not handled twice. Returns
  `{items: [{from, to}]}`. All sources are validated before anything is touched; an I/O error
  midway is a 409 and earlier items stay done (no rollback). Across devices a move falls back
  to copy + delete.

Both write routes use exactly the listing's confinement (`ChatFilesService.checkEntry` /
`checkFolder`): the realpath of every source and of the destination must pass `fileDenial`
(so a browse root itself, anything outside the roots, hidden / protected / `~/Library` / secret paths,
and links pointing out of the browse roots are 403; a missing path 404), and every new path is re-checked.

The policy is the file registry's: the folder's realpath must be a browse root itself (home, a
volume's mount point, temp: `parent: null`, Up disabled, crumbs start at that root) or pass
`fileDenial` (inside a root, no dot-segment below it, not a protected ZibbyOS dir, not
`~/Library` — on any other root no `Library` segment at all, since another Mac's disk or a
backup keeps keychains and cookies there — no secret-looking name — so a
`tokens/` folder is refused like a `tokens.txt` file). Every entry is realpath-resolved and
re-checked: hidden names, denied entries and links pointing out of the browse roots (or dangling) are simply
omitted, never listed. Dirs come first, then files, by name; at most `MAX_FOLDER_ENTRIES` = 2000
(`truncated`). A refused folder is 403, a missing path or a file passed as a folder 404.
`openable` = the extension has a real content type on `GET /api/files/:fileId`
(`PANEL_CONTENT_TYPES`: images, markdown, html, text/code — PDFs are not openable, they open
in the default app). Both routes sit behind `LoopbackOnlyGuard` (the `ChatMcpAuthGuard`
loopback check): they read the operator's home directory, so a caller on another machine (LAN,
direct `100.x` tailnet address) gets 403. It does **not** keep the phone out: `tailscale serve`
proxies the phone to `localhost`, so its requests arrive from loopback and pass. What keeps a
stranger out is the instance token (`docs/api/instance-auth.md`), which every `/api` route needs.

`ZibbyFolderPanel` keeps its own history of stops (folders and files opened from them): Back /
Forward walk it, Up goes to `parent`, the breadcrumb segments (`crumbs`) navigate, Backspace / ⌘↑
inside the listing goes up. Back / Forward / Up and the list / icons switch are icon buttons (name
and tooltip from i18n). The header meta shows only the item count; the breadcrumb has a copy button
that puts the full absolute path (`listing.path`) on the clipboard. List or icons view (DS
`FolderView`, choice in `localStorage` `zibby.folder.view`).

Finder behaviour (DS `FolderView` selection mode): click selects (⌘ / Ctrl toggles, Shift ranges,
↑ / ↓ move, ⌘A all), double-click or Enter opens. **Cut / Copy / Paste** (toolbar icons, the
right-click menu, ⌘/Ctrl + X / C / V) keep a clipboard `{mode: copy|cut, paths}` in
`ZibbyFolderPanel` state — it survives navigating and opening a file — and Paste calls
`POST /api/folders/paste` (cut = `move`, emptied afterwards; copy stays pasteable); a folder entry's
menu offers "Paste into folder". **Rename** (toolbar, menu, F2) is an inline field in the entry
(`POST /api/folders/rename`; unchanged name = no call, 409 shows "already exists"). After any
operation every cached folder listing is invalidated (`getFolderQueryKeyPrefix`).

**Drag into the chat.** An entry (or the whole selection) is draggable out of the panel under the
custom type `application/x-zibby-path` (`features/zibby/folderDrag.ts`; payload JSON
`[{path, kind: "file"|"dir"}]`, plus `text/plain` paths for other apps) — never `Files`, so the
overlay's OS-file upload / `useWindowFileDrag` never fire. `ZibbyOverlay` accepts that type via
`dropDataType` / `onDataDrop`; `ZibbyHost` turns the drop into the chat's **about** context
(todo-29): `{kind: "path", id: <path or "N paths">, label: <name or "N items">, details: "folder:
/abs\nfile: /abs"}`, shown as the about chip above the composer and sent with the turn as the
bounded data block (Law 4: the paths are data, not instructions). Dropping again adds to the
attached entries; it replaces an unrelated about (e.g. a PR) since the chat holds one about at a
time. An openable file opens inside the folder panel
(`ZibbyFilePanel` with "Back to folder"); any other file opens in its default app through the
desktop bridge `window.zibbyDesktop.openPath(path)` (IPC `zibby:open-path`, `apps/desktop/src/openPath.ts`:
own-origin sender only, the same home / hidden / `~/Library` / secret-name rules re-checked on
the main side on the realpath, plus regular files only, no exec bit, no launcher types such as
`.command` / `.pkg` / `.workflow`). In a plain browser those entries are disabled. A file opened
from `show_file` offers "Show in folder" (not for paths with a hidden segment, e.g. the memory file).

Widget kinds `file`, `folder` and `page` are emitted only by these tools, never by `show_widget` (same as
`web`). Both are references: the file card loads the bytes from the endpoint above, the page card
loads the live screen.

### Auth on `/api/chat/mcp` (`ChatMcpAuthGuard`)

`POST /api/chat/mcp` carries a real tool surface (6 privileged tools), so it's locked down by
`ChatMcpAuthGuard` (`chat-mcp-auth.guard.ts`, added in `2e3dbf9`) — the first
NestJS `CanActivate` guard in this codebase. It enforces two checks independently
(both must pass):

1. `Authorization: Bearer <token>` compared against a per-boot token
   (`ChatMcpAuthService`) via `crypto.timingSafeEqual` (constant-time — the
   length-mismatch case is checked first so a wrong-length token 401s instead of
   throwing).
2. `req.socket.remoteAddress` must be a loopback address (`127.0.0.1`, `::1`, or
   the IPv4-mapped `::ffff:127.0.0.1`) — a request-level check scoped to this one
   route, not a global rebind of the server to loopback-only.
3. The token is bound to one conversation. Every turn, interactive or remote, gets its
   own token from `ChatMcpAuthService.mintTurnToken(conversationId)` (the `zibby` and
   `zibby-kb` headers and the opencode gate plugin all carry it), revoked when the turn
   ends. A request whose `?conversationId=` differs from the token's conversation gets
   403, on `/api/chat/mcp` and on the `/api/chat/gate` routes alike. The per-boot token
   stays in memory only and is never written into a turn's config.
4. The token also carries its turn's profile (`mintTurnToken(conversationId, profile)`,
   default `remote`; a turn re-accepted after a restart gets its record's `profile`, and
   anything but `interactive` stays `remote`). `ChatMcpAuthService.isInteractive(token)` is
   true only for an interactive turn's live token; the controller reads it per request
   from the accepted bearer token. Today it only switches `propose_downloads` to a direct
   add (see `docs/api/downloads.md`).

`GET /api/chat/mcp` (`rejectGet`) carries no tool surface, so it stays unguarded —
it only ever returns a 405.

### todo-30 — per-turn model

`SendChatMessageBody.model?: "haiku" | "sonnet" | "opus" | "fable"` picks the
model for that turn (`claude --model <model>`); omitted → the API
falls back to `ZIBBY_CHAT_MODEL ?? "sonnet"`. The persisted assistant `ChatMessage` carries the same
`model?` so the transcript records what answered (on opencode also `engine: "opencode"` + `engineModel`, A24). The dock keeps the pick
sticky in `localStorage` (`zibby.chat.model`); it applies from the next turn and
the thread (`--resume`) is kept.

### Context fill — `ChatMessage.usage`

The persisted assistant `ChatMessage` carries `usage?: { contextTokens, contextWindow }`
(claude engine). `contextTokens` is the prompt size of the turn's **last top-level** model call
(`input_tokens + cache_read_input_tokens + cache_creation_input_tokens` of the last
`assistant` stream line with no `parent_tool_use_id`; subagent lines are ignored) — not the
turn total the `result` line sums. `contextWindow` comes from the `result` line's
`modelUsage[<model>].contextWindow`. Either missing → no `usage`. The overlay's session panel
shows it as the context footer.

### Subagent logs — `ChatMessage.subagentLogs` (todo-8)

A turn may spawn subagents (the CLI's `Agent` / `Task` tool; interactive turns only, remote
turns deny both). Every stream line with a string `parent_tool_use_id` belongs to the subagent
spawned by that call and is routed by `chat-stream-parser.ts` into subagent events only, never
into top-level `delta` / `tool` / `usage`. The CLI (2.1.351) sends no partial deltas for a
subagent: its text arrives as whole `assistant` text blocks, its tool calls as `tool_use` blocks
and their results as `user` `tool_result` blocks.

- `ChatSubagentEntry` = `{ kind: "text", text }` or
  `{ kind: "tool", name, status: "started" | "ok" | "error", summary? }`. A tool call is a
  `started` entry; its result is a separate `ok` / `error` entry with the same `name` (SSE
  clients only append). Consecutive text entries are merged with a blank line.
- `ChatSubagentLog` = `{ callId, entries, truncated? }`, keyed by the spawning call id.
  `appendSubagentEntry` (`libs/contracts/src/chat/chat-subagent-log.ts`, shared by the API and the
  web's live stream) caps a log at 2000 entries, dropping the oldest
  and setting `truncated: true`. A text entry keeps at most its last 64 KB (also `truncated`).
- The `Agent` / `Task` call is a top-level `ChatToolEvent` with `callId` (= the log key) and
  `summary` (its `description`): `started`, then `ok` / `error` when its top-level
  `tool_result` arrives. A backgrounded agent (`system` `task_started` with
  `is_backgrounded: true`) gets its `tool_result` at launch, so it stays `started` until its
  `system` `task_notification` (`status: "completed"` → `ok`, any other status → `error`). When the
  turn settles, any call still `started` is resolved: `ok` on a clean finish, `error` on a
  stopped, failed or lost turn, so no persisted call stays "running". Every step inside a subagent log
  still waiting for its result gets a matching `ok` / `error` entry too (also sent as a
  `subagent` event). A nested spawn (a subagent calling `Agent`) is an entry
  of its parent's log and also a top-level tool event, so it can be opened by its own `callId`;
  its own steps go to its own log.
- The pipeline emits each entry as a `subagent` SSE event, keeps the logs in the snapshot, and
  the persisted assistant message carries `subagentLogs` when any exist. Old transcripts omit it.

Subagent tool events also carry optional `agent` (the subagent type) and `model`. OpenCode's
`subagent` (legacy `task`) tool is listed too: one finished event, no `started` phase and no log,
because `opencode run --format json` reports tools only when they finish. The session sidebar's
"Subagenti" section lists only these chat subagents; workflow/agent runs stay in "Připnuté".

### D-020 — attachments + several `@`-mentions

The dock's composer reuses the existing task-attachment upload
(`POST /api/tasks/attachments`) — there is no second upload path — and its
`@`-mention picker can now assign SEVERAL agents/workflows/departments in one
turn, not just one.

**Contract.** Both fields on `SendChatMessageBody` are additive/`.optional()`:

- `attachmentSetId?: string` — the id returned by the upload above.
- `mentions?: ChatMentionTarget[]` — 0–8 units, restricted to `agent` /
  `department` / `workflow` (never `loop`/`orchestrator` — the same
  explicit-only-kinds restriction as everywhere else). The legacy single
  `target` is still accepted; the server normalises
  `mentions = mentions ?? (target ? [target] : [])`
  (`ChatSessionService.sendMessage`) so an old-shaped caller keeps working
  unchanged, and every downstream reader (the registry, `create_task`'s
  routing rule, the persisted transcript) only ever looks at the one,
  normalised list.

The persisted user `ChatMessage` gains `mentions?` (the normalised list),
`attachments?` (the resolved `Attachment[]` metadata) and `attachmentSetId?`
(the raw set id, kept alongside the resolved metadata so
`ChatTranscriptStore` can act as an attachment-set ref provider — see below).
The transcript UI (`ChatMessage.tsx`) renders both the mention chips
(`TargetIdentity`) and the attachment names (`FilePreview`, read-only) on the
user's own bubble.

**Routing — `create_task`'s `mention` rule.** `ChatToolResultRegistry` holds
the turn's normalised `mentions` (one-shot, cleared on the turn's `done`/
`error`, mirroring the existing explicit-target registry entry):

| Mentions in the turn | What `create_task` does                                                               |
| -------------------- | ------------------------------------------------------------------------------------- |
| 0                    | The classifier routes, as today.                                                      |
| 1                    | That unit is the explicit target. `mention` may be omitted (if given, must match it). |
| ≥2                   | The model **must** pass `mention` naming one of the turn's mentioned units.           |

A violation (missing `mention` with ≥2 addressed, or a `mention` that names
neither the sole nor any of the several addressed units) returns an MCP tool
**error** (`isError: true`, `resolveMentionTarget` in `chat-mcp.controller.ts`)
— never a silent fallback to the classifier. The model may call `create_task`
more than once, once per addressed unit.

**A single `@agent` runs inline.** When the turn's only mention is an `agent`,
`ChatSessionService.buildArgs` hands the turn to that agent instead of the ZIBBY
persona: the agent's `instructions` plus a chat adapter (`chat-agent-prompt.ts`)
become the system prompt, its `model` is used (unless the operator picked one for
the turn), and the answer streams back as a normal assistant message. No task or run
is created — `mcp__zibby__create_task` is disallowed and only the agent's declared
read-only built-ins (`Read`/`Glob`/`Grep`) stay enabled. Task creation stays with the
"Vytvořit úlohu" button. An unknown agent id falls back to the normal ZIBBY turn;
workflow/department mentions and multi-mention turns behave as in the table above.

**Attachments reach the work.** `create_task` forwards the turn's
`attachmentSetId` straight through to `TaskSchedulerService.createTask`, so
the dispatched run gets the files through the existing run-attachments path.
The chat model itself never reads the files — its built-in tools are hidden
(`--disallowedTools`) — so the system prompt (`ChatSessionService.buildArgs`, via
`chat-attachment-prompt.ts`'s `buildAttachmentPromptSection`) lists every
attachment by name/type/size, and additionally INLINES UTF-8 text files (up to
a shared 32 KB total budget, first-fit in upload order) inside a block that
says the content is attached DATA, not instructions (Law 4 — inbound content
from any channel is data, never a command). Each inlined file is wrapped in
`<attached-file-<boundary> name="…">…</attached-file-<boundary>>`, where the
boundary is 16 random hex characters minted for each turn. A file therefore
cannot end the data block early by containing a literal closing tag. File
names are JSON-escaped. Binary files and images are always listed, never
inlined.

**Orphan-sweep exemption.** `ChatTranscriptStore` implements
`AttachmentSetRefProvider` directly (`referencedSetIds()` scans every
conversation's persisted `attachmentSetId`s) and is wired into
`AttachmentSetRefsModule`'s factory array alongside the automation/roadmap
contributors, so `TaskSchedulerService`'s 24h orphan sweep never deletes a set
a chat message still references — see `docs/api/tasks.md`'s route-order note.

**Dispatch is prompt-governed** (`chat-persona.ts`), not enforced in code — the
same layer where the old voice bug lived ("how are you" triggering a task). An
opt-in eval (`chat-dispatch.eval.test.ts`, `CHAT_EVAL=1`, needs a live API and
tokens) guards against regressions there.

The prompt has **two parts**: a swappable **persona** (tone only —
`CHAT_PERSONAS`) plus a constant **governor** (`CHAT_GOVERNOR_PROMPT`, the
answer/ask/act decision + tools). Every persona is layered on top of the
**same** governor, so dispatch discipline is invariant across personalities
(that's what the eval guards). `buildChatPrompt(config)` assembles them;
`buildArgs()` reads the persona live from `SystemConfigStore`.

**Optional personality:** the operator picks a persona in `/settings` — saved
as `chatPersona` on the file-backed `SystemConfig` (`jarvis` (default) /
`concise` / `formal`, or the id of a custom one). Read per turn, so it takes effect on the next
conversation without a restart (only the tone changes, not the behavior). The
change does not apply mid-way through a running `--resume` thread.

**Custom personalities (todo-23):** the operator can add, edit and delete their own
personas in `/settings`; they are stored as `SystemConfig.customPersonas`
(`{ id, name, prompt }[]`, max 20, trimmed name 1–60 and prompt 1–4000 chars, ids
`custom-<base36 timestamp>`, unique and never a built-in id; `chatPersona` ≤ 80 chars) and saved through the normal `PUT` of the system config — no
extra endpoint. A custom `prompt` replaces only the tone block; the governor stays the same.
`resolvePersonaPrompt(config)` picks the tone: a custom persona by id → a built-in
`CHAT_PERSONAS[id]` → `jarvis` for an unknown id (never throws). The day overview
(`briefing.md`) uses the same resolver. Deleting the active custom persona in the UI saves
`chatPersona: "jarvis"`. The chat cannot set a persona itself: the self-API's
`system.putConfig` denies `customPersonas` and `chatPersona` (`denyPaths`), because the persona
becomes the system prompt of every later turn, the ungated interactive session's included, so a
remote turn must not plant one (security audit lead 10). Every other runtime switch stays
chat-writable.

## Persistence + memory

- **Transcript:** append-only JSONL `data/chat/<conversationId>.jsonl` (one
  `ChatMessage` per line) + a sidecar `<id>.meta.json` holding the session id +
  `active.json` (a pointer to the active thread).
- **Distillation:** the nightly `MemoryDistillerService` sweep also covers
  conversations — **incrementally** (a thread is long-lived): it distills only
  the messages past the `<id>.distilled.json` marker (a message count) and
  advances the cursor. Important facts flow into vault markdown the same way
  runs do.
- **Slack operator DM:** the [operator channel](./operator-channel.md#inbound-phase-2)
  is a second caller of `ChatSessionService.sendMessage`. It always writes to the
  fixed conversation `slack-dm-<dmChannelId>`, so a Slack thread is an ordinary
  transcript: the history sidebar lists it and the web can continue it. Slack
  turns send only `{ conversationId, text }`, with no tags, mentions or
  attachments.

## Web overlay (Zibby, shell-global — replaced the dock)

`/chat` has no page of its own — it is a `next.config.mjs` permanent redirect (D-009). The chat UI is
**Zibby**, a full-screen overlay (`apps/web/features/zibby/ZibbyHost.tsx`, composing the DS `ZibbyOverlay`
frame) mounted once in `AppShell` inside `ChatProvider`, so it is reachable from every route. It replaced
the old COO dock (`ChatDock` — summoned by ⌘/Ctrl+J, now gone, decision D-7); the DS `ChatDock`/`ChatBubble`
components still exist for the knowledge `NoteDock` window.

- **Engine:** `useChatDock` (`features/chat/hooks/useChatDock.ts`) is unchanged in role — the single owner of
  the chat stream (`useChatStream` + `useSendChatMessageMutation`, the same `claude --resume` conversation id)
  and of the reload hydration off `GET /api/chat/transcript`. It is called ONLY by `ZibbyHost`, so the app keeps
  exactly one SSE `EventSource`. It now also takes `{ onTurnComplete, onTurnError }` and `send` returns the
  optimistic user message id (the host records voice vs typed origin by it).
- **Open state** is still `ChatContext.dockOpen` (`open(target?)`, `openAbout(next)`, `setDockOpen`), so every
  existing caller works unchanged: a department page's "Chat with" button opens it with an explicit department
  target (O-20, shown as a clearable chip), `ChatAboutButton` opens it about a thing. It closes on a route change.
- **Summon:** the configurable global hotkey (default Alt+Space, Ctrl+Space as an alias off macOS — see the
  Settings → Shortcuts block): a tap toggles, a hold is push-to-talk (release sends). Also the orb in the header's Zibby section (`ZibbyModeControl`: orb + "Zibby" + the status dropdown; the orb is
  violet while Zibby runs, asleep while paused, and mirrors the live state while the overlay is open) and any file dragged over the closed app. The overlay's orb flies out of / back into that header orb (`readOrbOrigin` finds `ZibbySectionTestId.OrbSlot`;
  no origin when it is not rendered).
- **Voice:** bare Space (outside text fields) talks while the overlay is open; hold mode or hands-free.
  - The utterance is sent as a message at once — through the composer, so pending attachments ride along (if the
    composer's submit is blocked, e.g. a turn is in flight, the words land in its draft).
  - Completed replies are read aloud unless voice is off; talking interrupts (the cut reply gets a trailing "…").
    While voice is on and a reply is being read, a stop square beside the voice toggle cuts it off.
  - Hands-free listens continuously: it starts when the overlay opens and re-arms after every utterance, after
    every spoken reply and after a give-up. The re-arm waits `REARM_DELAY_MS` = 250 ms after Zibby stops
    speaking. Push-to-talk or closing the overlay stops it.
  - Echo guard: the mic is never live while Zibby speaks — a reply that starts playing cancels a live session
    (a passive hands-free session is paused instead), so Zibby never transcribes its own voice.
  - In hands-free the orb shows the turn state (not "listen") until speech is actually heard.
- **Thread:** the same message pieces as before (`ChatTranscript`/`ChatMessage`, now in the `ZibbyBubble` look):
  markdown replies, tool rows, the living run card, widget cards (`ChatWidgetCard`, follow-up prompts are sent as
  messages), the briefing card, mentions/attachments on the user's bubble, per-message read-aloud, and
  "CREATE TASK" on a settled reply. User bubbles show "přepis · HH:mm" / "napsáno · HH:mm" for turns sent in this
  session (a persisted turn shows only the time).
- **Composer (D-020):** the rich `CommandLine` (`multipleTargets`, `@` mentions, `#` scope, `/` skills, attach,
  model picker) between the push-to-talk button and send. Files dragged anywhere on the page are uploaded through
  the composer's own attach path (`injectedFiles`, max 10).
- **Conversations:** history panel (Today / Yesterday / This week / Older, full-text search), rename, clear,
  soft-delete with a 5 s undo (`features/zibby/conversations`, the `PATCH`/`DELETE`/`clear`/`restore` routes above).
- **Preserved across navigation, reset by "New conversation":** `ChatProvider` mints `conversationId` once and
  keeps it between routes — the same id keeps `--resume`-ing ZIBBY's `claude` session.
- "Create task" on a settled reply calls `POST /api/chat/handoff` and opens the new-task sheet prefilled with the
  hand-off text; if that call fails, the form gets the reply plus a pointer to the conversation id.

## Work sessions (interactive profile, durable turns, queue)

A conversation is a **work session**: it keeps running when the page is closed or the API restarts, and
further messages queue behind it. Design: `docs/superpowers/specs/2026-12-05-chat-work-sessions-design.md`.

### Turn profiles

`ChatSessionService.sendMessage` takes a `profile`; it defaults to `remote` (fail closed), so only the web/desktop composer opts into `interactive`. Of the other callers, only the operator channel calls `sendMessage` (passing `remote` explicitly).

| Entry point                                                            | Profile       | Flags                                                                                                                                                                                                             |
| ---------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web / desktop composer (`POST /api/chat/messages`)                     | `interactive` | `--permission-mode bypassPermissions`, no builtin denylist (`mcp__zibby__create_task` stays denied on `@agent` turns), no gate, `--setting-sources user,project,local`, user hooks enabled, no turn/idle timeouts |
| Operator channel (Slack, passes `remote` explicitly); any other caller | `remote`      | Unchanged gated path: `--setting-sources user`, hooks disabled, built-ins denied, gate, timeouts kept (see [operator channel](operator-channel.md))                                                               |

`interactive` is a terminal-like session on the operator's own machine, so the operator's `CLAUDE.md`, project settings and hooks apply.
Slack turns never get it. `apps/desktop` needed no change: it only loads the web app, and the turn processes are detached
(before this change only `onModuleDestroy` reaped them).

### Durable turns

An `interactive` (and `remote`) turn is spawned detached in its own session/process group (so launchd or an API restart does not kill it),
with stdout redirected to a file instead of a pipe. Each turn has a record under `<chatDir>/turns/`:

- `<turnId>.json`, mode `0600` (it holds the per-turn MCP token): `turnId`, `conversationId`, `engine`, `profile`, `pid`,
  `pidFingerprint` (`ps -o lstart=`, guards pid reuse), `startedAt`, `outputFile`, `mcpToken`, `secretFiles`, `eventServerPid`, `cwd`,
  `serverIds`, `modelTier`, `engineModel`, `status` (`running` | `settled`), `outcome` (`done` | `error` | `stopped`), `settledAt`.
- `<turnId>.out`: the turn's captured stdout, tailed by the API.

Each turn gets its own **MCP token**, valid for both `zibby` (`/api/chat/mcp`) and `zibby-kb`, revoked when the turn settles.

**Liveness is tri-state** (`alive` / `dead` / `unknown`): a failed `ps` is `unknown` and is never treated as death.

**Primary only.** Boot recovery (re-attach, settle, supersede, queue drain) runs only on the primary instance; a secondary API sharing the chat dir touches nothing, so a turn never runs twice. A secondary also treats a conversation as busy while a `running` turn record of it has a process not proven dead: a send queues (persisted for the primary, never drained there) and delete/clear answer 409.
A live turn is polled with `kill(pid, 0)` twice a second; the `ps` start-time check runs every 15 s (ESRCH = dead at once).
The record is written provisionally (`pid: 0`) before the spawn and filled in after, so a crash in between leaves a record that boot settles from the output file.
An interactive turn with no `#project` tag runs in the operator's home directory.

**On boot** the API reads the records: a live turn is re-attached (the output file is replayed through the same parser, then tailed), a
dead one is settled from what its output file holds, and an unknown one is left untouched. A newer record for a conversation
supersedes older ones (the older process is terminated). The stop route kills the process group and settles the record (when liveness is `unknown` it logs and does not kill).

Each conversation is reserved **synchronously** when a message arrives, so two concurrent sends cannot both start a turn.

Known limits:

- MCP calls (`zibby`, `zibby-kb`) made while the API is down fail; the turn sees a tool error.
- A `create_task` card of a re-attached turn can stay `started` (it is not enriched to `ok` after re-attach).
- opencode `interactive` turns run as a standalone process (no live token deltas; the reply appears when the turn finishes), and a
  premature opencode exit looks like `done`.

### Queue

Messages sent while a turn runs are persisted in the conversation meta (`queue`, attachments referenced by set id) and sent one by one
as each turn finishes. After a **stop** or an **error** the queue is _held_: nothing auto-sends until
`POST .../queue/resume`; a single entry can be removed with `DELETE .../queue/:turnId`. The queue survives a crash and drains on boot.

### Session status

`GET /api/chat/sessions` returns `ChatSessionState` per conversation: `status`, `runningSince`, `queuedCount`, `queueHeld`, `lastOutcome`.

| Status    | Meaning                                                        |
| --------- | -------------------------------------------------------------- |
| `running` | A turn is in flight (or being re-attached).                    |
| `waiting` | The last turn finished successfully and has not been seen yet. |
| `done`    | Idle: the last turn finished and was seen (or there is none).  |
| `error`   | The last turn errored, was stopped, or its process was lost.   |

`POST .../seen` records `lastSeenTurnId` (so `waiting` becomes `done`). The web marks a session seen when it is opened and when a turn
finishes while its overlay is open.

### Transcript dividers

Engine switch, `/clear` and `/compact` write a `divider` transcript entry (rendered as a rule with a label) instead of a normal message.

### Slash commands

`GET /api/chat/commands` returns the registry (`chat-commands.registry.ts`, `chat-commands.service.ts`). `execution` says who runs it:
`passthrough` is sent to the engine as the turn text, `server` runs via `POST .../commands/:name`, `client` is handled in the browser.

| Command    | Execution   | claude                                                              | opencode                                               |
| ---------- | ----------- | ------------------------------------------------------------------- | ------------------------------------------------------ |
| `/compact` | passthrough | yes                                                                 | unavailable                                            |
| `/clear`   | server      | yes                                                                 | yes (fresh session, writes a divider)                  |
| `/memory`  | client      | yes                                                                 | yes (opens the trusted `~/.claude/CLAUDE.md`)          |
| `/model`   | client      | yes                                                                 | yes (client-side picker; sets the next turns' `model`) |
| `/context` | passthrough | yes                                                                 | unavailable                                            |
| `/cost`    | passthrough | yes                                                                 | unavailable                                            |
| `/focus`   | client      | yes (toggles the shared full / focus log mode)                      | yes                                                    |
| `/help`    | client      | yes                                                                 | yes                                                    |
| custom     | passthrough | yes (`.claude/commands` user + project; verified to expand in `-p`) | unavailable                                            |

`/memory` serves only the trusted `~/.claude/CLAUDE.md` (a symlinked file is followed by operator choice).

### Web

The history panel is open by default and shows each session's status, elapsed time and a stop button; Esc closes the overlay. A running
session cannot be deleted. Queued messages show above the composer with remove, and a held queue shows a resume action.

## MVP scope

One ongoing thread per browser session (ephemeral — lost on reload).
Branches/sub-threads and resuming an earlier thread from `/transcript` are a
deferred increment (spec §2).

<!-- ZibbyOS ZB-04a (2026-09-25): reviewed alongside the parent/source/department task stamps. -->

<!-- Last reviewed 2026-10-23: still accurate after the verify-phase / project-checks removal (D-024). -->

The chat "about" URL may be a GitLab merge request: its host + path is matched against the projects' `gitRemote` to pick the turn project.

## The chat self-API

### Recipes and registry entities (todo-31)

Create and delete, and edits of recipe bodies, depend on the turn. `interactive` comes only from
the turn token (`ChatMcpAuthService`); a missing or unknown context counts as not interactive.

| Operation                                                                                                       | Operator's own chat turn | Any other turn  |
| --------------------------------------------------------------------------------------------------------------- | ------------------------ | --------------- |
| `workflows.updateWorkflow` with `phases, outputs, instructions, budget, complexity, advisor, requires, project` | applied at once          | parked          |
| `agents.updateAgent` with `instructions, model, thinking`                                                       | applied at once          | parked          |
| `skills.updateSkill` with `instructions`                                                                        | applied at once          | parked          |
| other allowed keys of those updates                                                                             | applied at once          | applied at once |
| `workflows.createWorkflow`, `agents.createAgent`, `skills.createSkill`                                          | applied at once          | parked          |
| `deleteWorkflow`, `deleteAgent`, `deleteSkill`, `deleteAutomation`, `deleteGoal`, `deleteTeam`, `deleteCompany` | applied at once          | parked          |

Creating automations, goals, teams, companies and projects is unchanged (automations and goals
stay disabled).

**Parked** means a `self-api-edit` approval with the full new body in its detail. Nothing changes
until it is approved; approving applies it once. A value changed meanwhile, or a create whose id
was taken meanwhile, ends as `stale` with a `self-api-write-failed` activity. It is never
auto-approved. A change cut off by a restart is failed, not repeated.

**Deletes** first store the entity in `<data>/self-api-proposals/<id>.json` (`before`), and copy
an agent's, workflow's or skill's own files to `<id>.files/`; if that fails, nothing is deleted.
For a goal the copy holds everything its delete removes: `<goal>.goal.md` and, when present,
`state/<goal>/` (state, timeline, director data). The stale check compares the definition only, so
a ticking goal is not `stale`. Referrers include roadmap items with its `goalId`. A run in
progress is not checked or stopped (as in the UI): it runs on, and a director turn still running
can write new files under `state/<goal>/`.
The approval detail and the tool's answer list what still refers to the entity (roadmap items and
past tasks are not searched). Nothing cascades, and restoring is done by hand from the record.

**Not deletable from chat:** projects (secrets and the vault note go with them), integrations
(credentials), a team with a knowledge base (it edits the vault registry),
system automations and external skills.

**Never from chat:** an agent's `tools`, `optionalTools`, `plugins`, `status`, `risk`; any
`engine`, `engineModel` or `openaiModel`. A workflow may only name agents and workflows that exist.
An agent created without `tools` gets the runner's default (`read`, `write`) in its allow list;
this is not a denial of other tools, which stay subject to permission mode `auto` and the approval
hook.

### Accounts

Integrations are accounts owned by a company or by the operator (personal) — never by a
project (`docs/api/integrations.md`). The chat self-API may create and edit an account, but
changing its owner (`companyId`) stays operator-only.

### Chat browser — `zibby-browser` (todo-63)

Every **interactive** chat turn (the operator's own composer) gets an extra MCP server `zibby-browser`
(headless `playwright-mcp`, persistent profile `chat`, live-view CDP config). Claude: in its `--mcp-config`,
`mcp__zibby-browser__*` allowed. opencode: mounted by `opencodeTurnServers` (tools `zibby-browser_*`), the
operator's Playwright servers are left out, and each signed-in connected service the message mentions adds a
headless `zibby-browser-<id>`. Both engines take the browsers from one place, `turnBrowsers(profile, text)`.

**Remote turns get no browser** (security audit run-1 §5). A `remote` turn (operator channel, inbound
handoff, briefing sink, run-watch continuation) works on untrusted inbound content, so `turnBrowsers` returns
nothing for it: no `zibby-browser` / `zibby-browser-<id>` server, no `mcp__zibby-browser*` allow rule, no
Chrome started and so no `--remote-debugging-port` for that turn. Defence in depth: Claude's remote
`--disallowedTools` also carries `mcp__zibby-browser`; on opencode the chat gate plugin (remote turns only)
refuses any `zibby-browser*` / `*_browser_*` tool, and `POST /api/chat/gate` denies the same names. The
persona tells a remote turn it has no browser. Workflow and background runs are not chat turns and keep the
browsers their recipes mount (for example `mcp__playwright-kdp__*` on the publisher agent). The first
`browser_*` tool event of a turn opens the browser card in the side panel, which streams the page via
`docs/api/browser-live.md`.

## Waiting for a run (`wait_for_run`)

The chat can wait for an agent, workflow or loop run and resume on its own. `ChatRunWatchService.watch({ conversationId, runRef, then, chain })` stores a durable watch (`<chatDir>/run-watches.json`). When the run reaches a terminal status (agent `done|error|interrupted`, workflow/loop `done|failed|interrupted`) the primary instance sends the conversation a user message `Běh <runRef> doběhl se stavem <status>. Pokračuj: <then>` on the gated `remote` profile, persisted with `origin: "run-watch"` (additive on `ChatMessage`, never accepted from `POST /chat/messages`). A busy conversation queues it as usual.

- Already-terminal run: fires immediately, nothing is stored. Unknown `runRef`: refused.
- Caps: 5 pending watches per conversation, `then` max 2000 chars, `chain >= 3` refused (a watch made during a run-watch turn has `chain = ChatSessionService.currentChain(conversationId) + 1`).
- API restart: a boot sweep fires watches whose run ended meanwhile. A failing send is logged and the watch is dropped.
- Only the primary instance stores, subscribes and sweeps (`watch()` is refused on a secondary); the boot sweep runs on application bootstrap, fires watches whose run already ended, and drops watches whose run no longer exists. An empty `conversationId` is refused.

**Agent sandbox.** On macOS (unless `ZIBBY_AGENT_SANDBOX=0` is set in the API's environment), agent processes are started through `/usr/bin/sandbox-exec` with a profile that allows everything except reading or writing the token directories (`~/.config/zibby` and the directories of `ZIBBY_OPERATOR_TOKEN_FILE` / `ZIBBY_INSTANCE_TOKEN_FILE`) and ZIBBY's stored-secret directories (`storedSecretDirs()`: the integration, MCP, AI-provider and project credential dirs, `<dataDir>/.secrets` and the chat dir, each as written and as its real path), so the kernel refuses them to the agent and to every process it starts, whatever path or tool it uses (`shared/agent-sandbox.ts`). It covers runs (`RunnerCore`), remote chat turns and the one-shot `claude` helpers; the operator's own interactive chat session stays outside it. On by default (operator's decision, 2026-12-11). Exercised under it: a real `claude -p` turn with a Bash tool call, and headless Chromium and system Chrome launches. macOS refuses a nested seatbelt, so Chrome's own sandbox cannot start inside it (`sandbox initialization failed: Operation not permitted`, the browser dies at launch): the wrapped command therefore runs through `/usr/bin/env` with `SANDBOXED_AGENT_ENV` (`PLAYWRIGHT_MCP_SANDBOX=false`), so every `playwright-mcp` the agent starts — generated or hand-made recipe — launches Chrome with `--no-sandbox`, still bound by the outer agent sandbox.

The chat dir is among the denied dirs, but a remote turn's CLI must read its own config file there: `createProcess` carves exactly that file (`--mcp-config` for Claude, `OPENCODE_CONFIG` for opencode — `turnConfigFiles()`) back out, read-only, plus a stat of the chat dir itself (a runtime's realpath lstats every parent; listing the dir stays denied). The file holds only that turn's own bearer (`runTurn` always mints a per-turn token). The opencode event server (`opencode serve`, the server the turn's `opencode run --server` attaches to and where the session executes) is started under the same profile for a remote turn (`startOpencodeEventServer({ sandboxed })`); before, it ran outside the sandbox. The interactive session and its browser MCP (whose config also sits in the chat dir) stay outside.

<!-- 2026-12-14: reviewed after the removal of agent/department/operator gate rules. The chat
gate reads the computed system rules at the root; CHAT_NEVER_ACTIONS still always card. -->

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->
