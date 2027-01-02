# Events (unified SSE channel)

The **EventsController** (`apps/api/src/events/events.controller.ts`) is the single
multiplexed status channel behind the `/api/events` SSE endpoint. It is the concrete
implementation of the architectural DNA rule "SSE for live streams, polling for
state" (root `CLAUDE.md`): logs, the activity feed, and run-events stream over SSE;
everything else the dashboard needs is fetched by ordinary polling/query, invalidated
by an event on this channel.

It is a raw NestJS `@Sse()` handler, deliberately **outside** the ts-rest contract
system — there is no `libs/contracts/src/events` — because it carries no request
body and its response shape is a push stream, not a request/response payload
ts-rest models.

## Pieces

| Piece        | File                                       | Role                                                                                                                                                                                         |
| ------------ | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Controller   | `apps/api/src/events/events.controller.ts` | the `@Sse("api/events")` handler; merges every scope's `Observable<MessageEvent>`                                                                                                            |
| Module       | `apps/api/src/events/events.module.ts`     | imports `AgentsModule`, `WorkflowsModule`, `LoopsModule`, `ChannelsModule`, `ApprovalsModule`, `GoalsModule`, `DownloadsModule`, `BlackboardModule` for their exported runner/event services |
| SSE plumbing | `apps/api/src/shared/sse/sse.ts`           | `fromRunStatus()` (run-status → SSE event), `heartbeats()` (keep-alive ping)                                                                                                                 |

## Flow

`events()` returns one merged `Observable` combining:

- **`agent-runs`** — via `fromRunStatus` over `AgentRunnerService.onRunStatus`,
  projecting `{ runId, status }`.
- **`workflow-runs`** — same shape, over `WorkflowRunnerService.onRunStatus`.
- **`loop-runs`** — same shape, over `LoopRunnerService.onRunStatus` (added for the
  loop engine).
- **`channel-items`** — over `ChannelEventsService.stream()`, projecting
  `{ itemId, state }`.
- **`activity`** — over `ActivityEventsService.stream()`, projecting
  `{ kind, at, entry }` (the activity log is a global module, so `EventsModule`
  needs no explicit import for it).
- **`approvals`** (todo-17) — over `ApprovalsService.settled()`, projecting
  `{ approvalId, kind, status }` once a decision's runner effect (resume / cancel /
  revise) has finished, whether it succeeded or not. The `approval-*` activity fires at
  decide time, before the runner acts (a PR gate stamp is discarded, a push lands), so a
  refetch off it alone can read the pre-decision state. The web refetches the run feeds,
  the approvals queue, scheduled tasks and task detail off it (and, for `pr-*` kinds,
  the inbox PRs).
- The **`automation-fires`** scope (todo-4): `{ scope, automationId, fireId, status }`
  from `AutomationFiresStore.onChange`, once when a fire starts (`running`) and once
  when it finishes (`done` / `error`). The web refetches the automations list
  (`lastFire`) and that automation's fire history off it.
- **`goals`** (goals-mandates) — `{ scope, goalId }` from `GoalStateStore.onChange`, on
  every state write and timeline append. The web invalidates the `["goals"]` query prefix
  (list, detail, state and timeline).
- **`ai-engine-switch`** — `{ scope }` from `AiEngineSwitchService.onChange`: a switch was requested,
  queued, cancelled or applied, or the active count moved while one is pending (see [system.md](./system.md)).
- **`downloads`**: `{ scope, batchId }` from `DownloadEventsService.onChange`, on every state change of
  a batch item and at most once a second per batch while bytes arrive (see [downloads.md](./downloads.md)).
  The web patches that one batch into its caches. The same scope also carries `{ scope: "downloads", collector: true }`
  when the link collector changes (a signal without content; the web refetches the collector list).
- **`blackboard`**: `{ scope }` from `BlackboardStore.onChange`, on any change of the
  [agent blackboard](./blackboard.md) (reads included), at most once a second with a trailing
  signal. No content: the web refetches.
- A merged **heartbeat** (`heartbeats()`) so the connection survives idle periods
  through intermediary proxies.

The run-status scopes are exhaustively `agent-runs` / `workflow-runs` / `loop-runs`.
(A `chain-runs` scope existed while the `chains` feature did; it was removed with
that feature.)

Every event is tagged with a `scope` field the client switches on. Per the
controller's own doc comment:

> "Events are a thin invalidation signal — the client refetches the matching query
> off them — so the list endpoints remain the single source of truth and the server
> only speaks on a real transition."

In practice this means the payload is minimal (ids and status/state, never a full
record); the frontend's `RunEventsProvider` reacts to a scope it recognizes by
invalidating the matching TanStack Query cache entry and letting the normal fetch
path re-read current state. Scopes the client doesn't yet know about are ignored
rather than erroring, which is what let `channel-items` and `activity` be added
without a client-side migration.

A run's view status is partly derived from its task (a PR gate stamp, the task outcome),
so the web refetches both run feeds (live + archive, `["taskRuns"]`) off every `approval-*`
**and `task-*`** activity kind (todo-16: a rebase's final `task-outcome` is what turns it from
"waiting for you" into done).

There is no replay: events emitted while a client's stream was down are lost. When
the stream reopens after an error, the web's `RunEventsProvider` refetches the
event-driven state — run feeds, approvals, scheduled tasks, task detail, activity and
briefing — but not the PR inbox (GitHub, own 15-min poll); the first open does not.
The Bridge Runs widget also shows a run that sits in both the live feed and the archive
only once, from the fresher snapshot (archive wins a tie).

## Endpoints

- `GET /api/events` — one long-lived `EventSource` connection, replacing what used
  to be several independent polling loops (the running-list poll, the all-runs
  history poll, and the workflow aggregate poll). Not part of the ts-rest contract
  — call it directly as an `EventSource`, not through the generated client.
