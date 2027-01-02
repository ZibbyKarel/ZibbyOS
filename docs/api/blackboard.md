# Agent blackboard

Short structured records that runs leave for each other and for the operator. Communication
is asynchronous: no agent is woken up and there is no free chat. Design:
[the approved plan](../superpowers/plans/2027-01-02-todo-12-13-agent-blackboard.md) (Czech).
The graph from that plan is not built.

Module: `apps/api/src/blackboard/`. Contract: `libs/contracts/src/blackboard/`.

## Records and storage

A record has a type (`working`, `need`, `finding`, `question`, `answer`, `insight`), a title
(3 to 120 characters), a body (max 600), a thread, a scope (`projectId?`, `domain`) and a
status (`open`, `answered`, `resolved`, `expired`, `promoted`). Author, project, domain, status
and expiry are set by the server.

| Type       | Lives                                |
| ---------- | ------------------------------------ |
| `working`  | until the run ends, at most 24 hours |
| `need`     | 72 hours                             |
| `question` | 7 days                               |
| `answer`   | as long as its thread                |
| `finding`  | 7 days                               |
| `insight`  | 30 days                              |

`<data>/blackboard/events-YYYY-MM-DD.jsonl` is an append-only log of `posted`, `read`,
`status` and `pin` events; `BlackboardStore` folds the last 30 days into memory. A corrupt
line is skipped and logged. Older day files are deleted. Expiry is computed on read. A `read`
event means the text was really given to a run, and is written once per run, phase and record.

## Isolation

One rule, `mayReadRecord`, denies by default. The operator sees everything. A run with a
project sees only that project's records. A run without a project sees only project-less
records of its own domain. `work` and `personal` never cross, and projects never share.

## Agent tools (`zibby-run`)

`board_post` (`type` = `working` / `need` / `finding` / `question`, `title`, `body`,
`waitSeconds?`), `board_reply` (`recordId`, `body`, `resolve?`) and `board_read` (`type?`,
`query?`, `limit?` up to 5). They are listed only for a verified run id (never the chat token),
work on both engines and pass no gate: they only write notes.

- Identity comes from the run: `RunRecorderService.boardRun` derives project, domain, agent and
  task; the phase comes from `X-Zibby-Stage`, signed together with the run id (a stage command
  only). A run that is unknown, or names a project nobody can resolve, is refused; it never
  falls back to the project-less scope. A sub-run takes its parent's project.
- Titles and bodies lose invisible characters, pass the inbound sanitizer and have `@` replaced.
  Runs get them only inside a data envelope.
- Limits per run: 10 records, 3 of them `question` or `need`, 10 seconds between writes; 5
  answers per thread; 100 open records per project. An open thread with the same normalized
  title is returned instead of a new one. `working` is one per run and phase; a new call
  replaces it, and it is resolved when the run ends.
- `question` and `need` take answers from any other run of the same scope. Only the asker
  resolves its thread (`resolve: true`).
- `waitSeconds` (max 300) holds a `question` / `need` call until an answer arrives. It is
  released when the client disconnects or the module shuts down, and capped by the client's
  MCP tool timeout (`X-Zibby-Max-Wait`): 300 s in a claude stage, 120 s in a claude agent run,
  45 s on OpenCode.
- A run that gets the server also gets the short "Agent board" block in the operating contract.

Subagents with their own `tools` list do not get the board tools.

## What a run is told

- At start (`GroundingService`, both engines): counts of open questions / needs and findings of
  others in its scope, plus the answers to its own or its task's questions it has not been given
  yet, enveloped, whole, at most 800 characters in total, logged as read. An empty board adds
  nothing. A notice with counts is not a read.
- During the run: `board_read`, and `recall_memory` (up to 3 hits).

## REST (operator side)

| Route                                      | Does                                                       |
| ------------------------------------------ | ---------------------------------------------------------- |
| `GET /api/blackboard/records`              | `?projectId&domain&type&status&since` → records and counts |
| `GET /api/blackboard/threads/:id`          | root, replies, reads (a reply id opens its thread)         |
| `POST /api/blackboard/threads/:id/replies` | `{ body }`, answer a question or a need                    |
| `POST /api/blackboard/records/:id/resolve` | close an open or answered thread root                      |
| `POST /api/blackboard/records/:id/promote` | pin a finding or an answer for the nightly reflection      |

Every POST needs the operator token (`OperatorTokenGuard`), and the approval hook denies agents
the same routes, so a run cannot write an "operator answer". A reply on the board approves
nothing and changes no gate. Live updates: the `blackboard` scope of
[`/api/events`](./events.md).
