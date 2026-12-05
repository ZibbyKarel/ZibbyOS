# Chat work sessions — terminal-grade chat in ZibbyOS

Date: 2026-12-05 · Status: draft for approval

## Intent / why

The operator reaches for the terminal (Claude Code in `bypassPermissions`, several
sessions in iTerm panes managed by herdr) whenever there is real work to do, because
ZibbyOS chat keeps stopping: gates/approvals, a hidden toolset, a 120 s turn kill, one
visible conversation at a time, no `/compact`-style commands. The goal is that ZibbyOS
chat becomes the place to do big work: it behaves like the terminal session, several
sessions run in parallel, and — like herdr — sessions survive closing the app.

Principle from the operator: **when I drive ZibbyOS interactively, assume I know what I'm
doing.** Gates exist for Zibby's autonomous background actions and stay there.

## Goals

1. **No gates in interactive chat.** Claude engine: `--permission-mode bypassPermissions`,
   full built-in toolset (stop passing `CHAT_HIDDEN_BUILTIN_TOOLS` as `--disallowedTools`),
   no 120 s turn kill. Opencode engine: chat config allows everything, chat gate plugin
   not loaded. Background runs (`apps/api/src/runner/*`, phase advisor, opencode gate
   plugin for runs) are untouched.
2. **Slash commands** in the composer, same `/` autocomplete as skills today
   (`CommandLine.tsx`), alongside existing `@` (agents/workflows/teams) and `#` (scope).
   Initial set: `/compact`, `/clear`, `/memory`, `/model`, `/context`, `/cost`, `/help`,
   plus the user's own Claude Code custom commands (`~/.claude/commands`, project
   `.claude/commands`). Engine-agnostic command layer: each command maps per engine;
   unsupported ones render disabled in autocomplete for the session's engine.
3. **Multiple parallel sessions + history panel.** History panel shown by default. Each
   session row shows status, can be switched to, and renamed.
   Statuses: `running`, `waiting for you` (turn finished, reply not yet seen by operator),
   `done` (seen), `error` (turn failed / killed / process lost).
4. **Durable sessions (herdr-like).** A running turn survives closing the chat window,
   quitting the desktop app and restarting the API. On reopen the operator sees the same
   session list, the session they had open, and live state of anything still running
   (stream resumes), or the final result if it finished meanwhile.

## Non-goals

- Embedding a real terminal / interactive TUI `claude`.
- Long-lived per-session CLI process with mid-turn message injection (approach B below);
  may come later.
- Changing gate rules or the gates page; changing background run behaviour.
- Restoring the full multi-window layout of herdr; "same windows" here = same session list
  - same active session.

## Anti-goals (failure even if it "works")

- Any approval card or permission prompt appearing in an interactive chat turn.
- Background/autonomous runs losing their gates as a side effect.
- A long turn silently killed, or a finished turn's output lost because the API restarted.
- Two turns racing in the same session (corrupting `--resume` / transcript).

## Constraints / current state (verified)

- Chat spawns `claude -p … --resume <sid> --permission-mode auto` per turn in
  `apps/api/src/chat/chat-session.service.ts` (`buildArgs` ~L441-497, `createProcess`
  ~L782, `runTurn` ~L808). Hooks disabled via `--settings {"disableAllHooks":true}`.
  Builtins hidden via `CHAT_HIDDEN_BUILTIN_TOOLS` (~L138). `TURN_TIMEOUT_MS` 120 s (~L104),
  `TURN_MAX_MS` 20 min (~L106).
- Opencode chat: `chat-opencode.ts` (`buildOpencodeChatConfig`, deny-all + allow list,
  `opencode-chat-gate` plugin → `POST /api/chat/gate`), `opencode-event-stream.ts`
  (per-turn `opencode serve` for deltas).
- Background runs use a separate spawn path (`runner/claude-run-command.service.ts`,
  `runner-core.ts`, `runner/claude-approval-hook.mjs`) — cleanly separable.
- Conversations: `chat-transcript.store.ts` (`<id>.jsonl`, `<id>.meta.json` with
  sessionId+engine, `active.json`); contract has list/rename/delete/clear/restore
  (`libs/contracts/src/chat/chat.contract.ts`). Web: `features/zibby/ZibbyHost.tsx`,
  `features/zibby/conversations`, `features/chat/ChatContext.tsx` (active id in
  localStorage `zibby.chat.conversationId`).
- Events: SSE `GET /api/chat/stream?conversationId=`; per-conversation keyed; no lock
  preventing two concurrent turns in one conversation.
- Verified 2026-12-05 with claude 2.1.337: `claude -p "/compact" --resume <sid>` performs
  a real compaction (emits `compact_boundary`). `claude -p "/memory"` returns nothing
  (interactive-only) → must be ZibbyOS-native.
- `operator-channel/operator-inbound.service.ts` (Slack/operator) also goes through
  `ChatSessionService.sendMessage`.

## Approaches considered

- **A. Per-turn process, flipped flags + durable turns (CHOSEN).** Keep `claude -p --resume`
  per turn; change permissions/tools/timeouts; add command layer, statuses, history panel;
  make the turn process independent of the API (output to disk, re-attach after restart).
  Smallest change, keeps opencode and ZibbyOS widgets, and an idle session costs nothing.
  Downside: can't inject a message into a running turn (only stop it / queue next).
- **B. Long-lived CLI process per session** (stream-json input). Closer to terminal, allows
  mid-turn messages; big rewrite of the chat core, opencode must follow, idle sessions hold
  memory, hung-process supervision harder. Deferred.
- **C. Embedded xterm with interactive `claude`.** 100 % terminal parity but loses ZibbyOS
  rendering, widgets, `@`/`#` autocomplete, opencode. Rejected — it's just iTerm in a window.

Operator asked for a recommendation and accepted A, with the requirement that sessions
survive app/API shutdown like herdr.

## Decisions

1. **Interactive vs. gated turns.** Interactive web/desktop chat turns run ungated.
   Turns arriving via the operator channel (Slack etc.) stay on today's gated/limited
   profile, because the operator isn't at the machine. _(My call — confirm.)_
   Implement as an explicit per-turn "profile" (`interactive` | `remote`) passed into
   arg/config builders, not as scattered conditionals.
2. **Claude engine, interactive profile:** `--permission-mode bypassPermissions`; no
   `--disallowedTools` for builtins; keep `--allowedTools`/MCP config for ZibbyOS servers;
   keep persona system prompt and ZibbyOS MCP tools; keep `disableAllHooks`
   _(builder may revisit — operator's terminal has hooks; parity vs. predictability)_.
   Remove the 120 s inactivity kill and the 20 min hard cap for interactive turns; the
   operator stops a turn explicitly (existing stop / new stop control).
3. **Opencode engine, interactive profile:** generated config allows all permissions; the
   chat gate plugin is not loaded.
4. **Durable turns.** The turn process is spawned fully detached from the API (own
   session/process group, stdout/stderr redirected to a per-turn file under the
   conversation's storage dir, not a pipe), with a small turn record on disk
   (`pid`, `turnId`, `engine`, `startedAt`, output path, status). The API tails the file
   and emits SSE as today. On API start it scans turn records: live pid → re-attach and
   resume tailing from last processed offset; dead pid → parse remaining output, settle
   the turn (done/error) and append to the transcript. Desktop app quit / API shutdown
   must **not** kill interactive turn processes (today `live` set is reaped on shutdown —
   change for interactive turns). For opencode the per-turn `opencode serve` must
   likewise outlive the API, or deltas are reconstructed from the final `--format json`
   output after re-attach (builder's choice; final result must never be lost).
5. **One turn per session at a time.** A message sent while that session is running is
   queued and sent as the next turn automatically (terminal-like typeahead); the composer
   shows it as queued and it can be removed. _(My call.)_
6. **Session status model** stored server-side in conversation meta: `running` |
   `waiting` | `done` | `error`, plus `lastSeenTurnId`. `waiting` = last turn settled
   successfully after the operator last viewed the session; opening the session marks it
   seen → `done`. Status changes pushed to the web (SSE on a list-level stream or
   polling — builder's choice).
7. **History panel:** visible by default (collapsible, remembered), lists sessions with
   name, status indicator, relative time, project (`#` scope) if any; click switches;
   inline rename (existing rename route). Active session restored on reopen (already via
   localStorage; keep server `active.json` in sync).
8. **Slash commands.** `/` autocomplete shows commands first, then skills. Command
   registry in the API with per-engine handlers, exposed via an endpoint so the web knows
   availability per engine. Mapping:
   - `/compact [instructions]` — Claude: send through as the turn prompt (verified works);
     opencode: session summarize via its server API. Show a compact marker in transcript.
   - `/clear` — ZibbyOS: start a fresh CLI session in the same conversation (drop stored
     sessionId, keep visible transcript with a divider). _(My call: same conversation
     rather than a new one, like terminal `/clear`.)_
   - `/memory` — ZibbyOS: open the relevant memory/CLAUDE.md files (user, project) in the
     side panel editor.
   - `/model <name>` — ZibbyOS: set model for this session (meta), autocomplete models.
   - `/context`, `/cost` — Claude: pass through, render output; opencode: disabled.
   - Custom commands from `~/.claude/commands` and project `.claude/commands` — Claude:
     pass through; opencode: disabled unless opencode has an equivalent.
   - `/help` — ZibbyOS: list commands.
     Unknown `/xyz` that isn't a command or skill is sent through to the engine as-is.
9. **Engine switch** keeps today's behaviour: transcript kept, new engine session starts
   fresh. Add a visible divider "switched to <engine> — new context".

10. **North Star update.** `CLAUDE.md` Laws/autonomy contract currently read as if every
    agent action is gated ("Approval-first is structural"). Add an explicit clause: the
    autonomy contract governs what ZIBBY does _on its own_ (background runs, channel-
    triggered turns); an interactive work session is the operator acting through ZIBBY
    and is outside the gate, like the operator's own terminal. Inbound/remote turns stay
    gated (Law 4 unchanged).
11. Repo conventions apply: contract-first (new/changed routes in `libs/contracts`
    first), status list via polling or SSE per "SSE for live streams, polling for state",
    DS components only, cs/en i18n strings.

## Builder-check resolutions (my calls, operator approved the design 2026-12-05)

- **Detachment facts.** Turns are already `detached: true` with their own process group;
  the real gaps are (a) stdout piped to the API → must go to a file, (b) `onModuleDestroy`
  reaping `live`, (c) `sweepOrphanEventServers` on init killing surviving `opencode serve`,
  (d) `onModuleInit` deleting turn secret/config files older than the old timeout. All four
  must become interactive-turn aware (skip anything belonging to a turn record whose pid is
  alive). `TURN_TIMEOUT_MS` is an inactivity timer re-armed on approvals, not a flat kill.
- **MCP auth across API restarts.** The per-boot in-memory MCP token breaks re-attached
  turns. Mint a per-turn token, store it in the turn record (0600), and have
  `ChatMcpAuthService` accept tokens of live turn records after boot; revoke on settle.
  API port is the fixed configured port; the conversation id in the MCP URL is stable.
- **Re-attach fidelity.** On re-attach, replay the turn output file from the start through
  the same event `apply` pipeline (enrichment, tool-result registry, persist-merge) with
  emission to SSE suppressed until the previously persisted offset; result must match a
  normal turn.
- **Profile per turn, by entry point.** Web/desktop composer → `interactive`. Operator
  channel (Slack), handoff (`chat-handoff.service`), briefing sink and any other internal
  caller → `remote` (today's behaviour, timeouts kept). Profile is recorded on the turn.
- **No cap for interactive turns.** No inactivity or hard timeout (terminal parity). The
  history row shows elapsed time for running sessions and a Stop control. Quitting the app
  shows no warning; turns keep running.
- **Queue.** Persisted in conversation meta (survives restart). Sent automatically after a
  successful turn. After stop or error the queue is held, not auto-sent; the composer shows
  it with send/remove. `/clear` keeps the queue.
- **User settings & hooks.** Interactive turns load user settings like the terminal: user
  `permissions.deny`, user MCP servers, skills, custom commands **and user hooks**
  (drop `disableAllHooks` for the interactive profile). Remote profile keeps hooks disabled.
- **Seen state** is server-side per operator: any client viewing a session marks its last
  turn seen.

## Left to the builder

- Exact turn-record format and storage location; tailing mechanism; offset tracking.
- How the desktop app's API shutdown path is adjusted so interactive turn processes
  survive (and how orphaned processes from crashes are detected).
- SSE vs. polling for list-level status; UI details of the panel within the existing
  design system.
- Whether the existing `thinking`-based send block becomes the queue UI.
- Tests: arg/config builders per profile, command registry, turn re-attach after
  simulated API restart, status transitions, queue.
