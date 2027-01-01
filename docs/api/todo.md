# TODO notes (Bridge TODO widget)

The **todo** module backs the Bridge TODO widget: the operator's own quick notes, each
`{ id, text, createdAt, sources?, handled? }`. `sources` (max 20) is server-set, never accepted by
`POST /api/todo`: each is `{ url, author?, channel?, at? }` (Slack link, who wrote, where, when).
The Slack digest adds the operator's own next steps with such a source; the widget shows one
"Open in Slack" entry per source (a menu when there are several). A legacy `sourceUrl` on disk is
read-only: it loads as `sources: [{ url, at: createdAt }]` and is never written back; the API
never returns it.

A note is NOT a roadmap item — it needs no project, and its `text`
carries the same `@Name` / `#Name` / `/Name` mention tokens the chat composer writes.

## Merging duplicates

Only sourced adds (`TodoStore.addSourced`, the digest path) are deduped; manual notes
(`create`) are never merged. A new sourced task joins an open sourced item when the normalized
text (lowercase, no diacritics, `(do YYYY-MM-DD)` dropped, stopwords out, tokens cut to 5 chars)
has Jaccard >= 0.6, or the Slack thread is the same (`channel:thread_ts`) and Jaccard >= 0.4. The
item keeps its id, text and createdAt; the source is appended unless its URL is already there; a
merge never hits the 200-item cap. Number veto: when both texts hold digit tokens (PR numbers,
ticket keys, compared untruncated) and the sets differ, they are never the same task. `load()` runs
the same rule once over existing sourced items; the first write after it folded anything copies the
original file to `items.json.pre-merge-<ms>` (fail-open).

## Pieces

| Piece      | File                                       | Role                                                                                            |
| ---------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Contract   | `libs/contracts/src/todo/todo.schema.ts`   | `TodoItemSchema`, `CreateTodoBodySchema` (strict, trimmed 1–2000 chars), `TODO_MAX_ITEMS = 200` |
| Contract   | `libs/contracts/src/todo/todo.contract.ts` | `todoContract` — `listTodo` / `createTodo` / `deleteTodo` under `/api/todo`                     |
| Store      | `apps/api/src/todo/todo.store.ts`          | `TodoStore` — file re-read per call, atomic write, writes serialised by a path lock             |
| Controller | `apps/api/src/todo/todo.controller.ts`     | implements `todoContract`                                                                       |
| Module     | `apps/api/src/todo/todo.module.ts`         | resolves `TODO_FILE` (`$TODO_FILE` env or `data/todo/items.json`); exports `TodoStore`          |

## Endpoints

- `GET /api/todo` → 200 `{ items }`: open notes oldest `createdAt` first, then the handled ones. A missing file is `[]`; invalid records are skipped.
- `POST /api/todo` `{ text }` → 201 `TodoItem` (id `todo_<hex>`); blank text → 400; past 200 open notes → 409.
- `DELETE /api/todo/:id` → 204, or 404 when the note does not exist.

## Project backlog (`projects/<id>/TODO.md` in the vault)

Separate from the quick notes: the per-project backlog the zibby:todo skill manages. The vault folder
name IS the ZibbyOS project id (same mapping as the profile note `projects/<id>/<id>.md`); a project
without a file simply has no items. `ProjectTodoService` (`apps/api/src/todo/project-todo.service.ts`)
uses the skill's grammar (`N. [ ] text`, legacy `-`/`*` bullets, lettered sub-items); numbers are
positional over the whole file, headings are ignored.

- `GET /api/todo/projects/:projectId` → 200 `{ items: [{ number, text, done }] }` (top-level items; `[]` when no file).
- `PATCH /api/todo/projects/:projectId/items/:number` `{ done }` → 200 the item; 404 no such number.
  Edits only the `[ ]`/`[x]` of that line (atomic temp-file + rename); sub-items stay as they are.
- Pruning (done items out, rest renumbered) is not an endpoint — the nightly vault lint does it, see `docs/api/memory.md`.

The chat `todo` widget (`{ kind: "todo", projectId? }`) reads these; see `docs/api/chat.md`.

## Task link

`POST /api/tasks` accepts an optional `todoId`. After the task is created (whatever state it
starts in) `TaskSchedulerService` calls `TodoStore.markHandled(todoId, taskId)`: the note stays as
a trace, stamped `handled: { taskId, at }` (server-set; the first task wins). A handled note sorts
last, does not count toward the 200 cap, never absorbs a new sourced note, and is pruned on the
first write 7 days after `handled.at` (`TODO_HANDLED_KEEP_MS`). Deleting it removes it at once. A
missing note is ignored and a failure is logged, never thrown. See `docs/api/tasks.md`.

## Closing a line from a task

`POST /api/tasks` accepts `projectTodo: { projectId, number }` (the chat TODO card's play sends
it). If the line is open the server stores `{ projectId, number, text }` on the task; otherwise the
task is created without the link (logged). When the run ends `done`,
`ProjectTodoService.closeByText` ticks the first open top-level line with that text (numbers move
under pruning, so the stored number is not used), plus its open sub-items, and appends the PR as
` ([<n>](<url>))`. Only a link, URL or `#n` tail is ignored when matching. A line that is gone,
reworded or already ticked means nothing is written. Failed and loop runs never tick. A TODO tick
is bookkeeping in the operator's vault, not a merge or any outside commitment.

## Damaged file

Reads salvage valid records one by one. Before a write replaces a file that was unparseable
(renamed to `items.json.corrupt-<ts>`) or held invalid records (copied to the same sidecar name),
the original is preserved and a warning is logged.
