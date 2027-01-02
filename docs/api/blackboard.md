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
