# Memory vault

## What the vault is

The vault is an Obsidian-compatible folder of Markdown files — ZIBBY's durable
memory across sessions. It is not a vector database; retrieval is **index-first**:
MOC files + descriptive filenames.

> **Layout (since 2026-12):** sources live in `raw/` (`inbox`, `daily`, `slack`, `runs`,
> `reports`), distilled pages in `wiki/` (`topics`, `departments`, `review-packs`, `meta`);
> root memory notes and `projects/` are unchanged. Nightly `vault-ingest` turns raw notes into
> `wiki/topics` pages with a `## Sources` section (a page id that would not land there, or that
> reads like an index, is rejected). A page a project owns takes no `domain: personal` source and
> no other project's, and a `domain: personal` page takes no project's (a `distilled-*` note counts as
> another project's when one of its sections is marked for one, and as a project's for a personal
> page when any section is marked); one such source among
> those the model cites skips the whole page, because its body was written from all of them. A new
> page made from a personal source is marked `domain: personal`. Monthly `vault-prune` deletes old raw junk and
> keeps its URLs/paths in `source-ledger` (wikilinks to deleted notes outside `raw/` are rewritten to `[[source-ledger|…]]`). Design: `docs/plans/mozek-raw-wiki.md`.

Default location: `~/Documents/AI/Vault/`
Set in Settings → Runtime → Mozek (`vaultPath`); the `TEST_VAULT_DIR` env var is for tests only.

## Mozek layout

The vault is called **mozek** (the brain) in prose, prompts and the cs UI; code identifiers
(`VaultService`, `VAULT_DIR`, `dest: vault`) keep the old name. Brain root (default
`~/Documents/AI/Vault`):

- `AGENTS.md` — operating schema for any agent in mozek (folder roles, access rules,
  machine-generated notes, how to find things); `CLAUDE.md` is a one-line shim to it.
- `INDEX.md` — entry MOC: `knowledge-bases`, `zibby-index`, `slack-index`,
  department MOCs, projects.
- `wiki/meta/knowledge-bases.md` — the connected-KB registry (below).
- `wiki/meta/watchlist.md` — the Initiative engine's watchlist, operator-owned, read-only for
  ZIBBY ([initiative.md](./initiative.md)).
- `raw/reports/finding-<date>-<osv-id>-<package>-<version>.md` — Initiative findings (`type: report`,
  `origin: world`), picked up by the nightly ingest like every `raw/reports/` note.
- `projects/ZibbyOS/features/` — future-idea notes (moved from the top-level `features/`;
  its MOC is `features-index`, renamed so note ids stay unique).

### Knowledge-base registry

Connected team KBs are registered in one note, `wiki/meta/knowledge-bases.md`: the `kbs:`
frontmatter is the machine truth, the body is a generated table. Teams derive their
`knowledgeBase` from it, and KB readers/grounding take `root`/`context` from the entry.
Retrieval is brain index -> registry -> KB root index -> article (decisions M2-M8 in
`docs/plans/mozek-kb-registry.md`).

## Three tiers

| Tier        | Folder                                                      | Purpose                                               |
| ----------- | ----------------------------------------------------------- | ----------------------------------------------------- |
| `memory`    | vault root (and any non-tier subfolder, e.g. `projects/`)   | Durable knowledge — facts, decisions, project context |
| `daily`     | `vault/raw/daily/` (legacy `daily/`)                        | Daily log — append-only record of what happened       |
| `knowledge` | `vault/wiki/**`, other `vault/raw/**` (legacy `knowledge/`) | Thematic notes and sources — deeper-dive documents    |

The tier is derived from the path (`tierOfPath`); anything outside `raw/`, `wiki/` and the
legacy `daily/`/`knowledge/` is `memory`. New-note folders come from `placementFor`.

## Note format

Every file is `<id>.md` with YAML frontmatter:

```markdown
---
title: Delivery Loop — model decision
tags: [architect, workflow]
created: 2026-06-01
updated: 2026-06-02
---

# Delivery Loop — model decision

We decided to use Opus for the Architect and the Coder ...

See also [[zibby-north-star]], [[project-xy]].
```

Every write (create, patch, append) stamps `updated: YYYY-MM-DD` into the frontmatter
`knowledge/vault-log.md` is an append-only change log of vault
writes.

### Note ID rules

- A filesystem-safe basename (no path separators)
- Regex: `/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,119}$/`
- Must be unique across every tier
- Validated by `resolveSafeFile` (path-traversal protection)

A note nested in a subfolder (e.g. `vault/projects/<id>/<id>.md`) still gets a bare
basename id — `VaultService.scan()` derives it via `path.basename(file, ".md")`,
never the path relative to the vault root, so `VaultService.note(id)` only ever
matches a plain basename. `ProjectVaultService` (`vault/projects/<id>/<id>.md`, id
`<id>`) and `apps/api/src/memory/review-rules-note.ts`'s
`reviewRulesIdFor(projectId)` (`vault/projects/<id>-review-rules.md`, id
`<id>-review-rules`, no `projects/` prefix) both follow this rule.

## VaultService

**File:** `apps/api/src/memory/vault.service.ts`

Read access to the vault is free; the only write with no gate is the safe
`raw/daily/` append. A short-lived (5s) scan cache keeps repeated graph/search calls
cheap on a large vault.

### Operations

```
GET    /api/memory/index                index/MOC entry points into the vault
GET    /api/memory/note/:id             note detail (title, body, tier, frontmatter, links, backlinks)
GET    /api/memory/graph                the wiki-link graph (nodes + edges; nodes carry the vault-relative POSIX `path`)
GET    /api/memory/search?q=            full-text search
POST   /api/memory/daily                append an episodic entry to today's daily note
POST   /api/memory/notes                create a note (id, title, tier, body)
PATCH  /api/memory/notes/:id            patch a note (title, body, frontmatter merge)
POST   /api/memory/notes/:id/append     append text to the end of a note
POST   /api/memory/index/:id/links      ensure a [[link]] exists in an index/MOC note
```

There is no delete-note endpoint — `VaultService` has no delete method; a note is
removed by deleting its file on disk directly.

### Wiki-links and backlinks

- `[[target]]` in a note's body is extracted on every read
- Backlinks are computed on the fly by scanning every file
- No in-memory graph — simple, and consistent with the file-based source of truth

### Full-text search

```
GET /api/memory/search?q=<text>
```

Searches the title + body of every note (case-insensitive substring match), scored
so a title hit ranks above a body hit.

### Graph

```
GET /api/memory/graph
```

Returns `{ nodes, edges: { from, to }[] }` for a force-directed
visualization. A node carries `raw: true` when the note is still unsorted (its
note lives in `raw/inbox/` (legacy `_raw/`) or has `raw: true` frontmatter, the "halda" the nightly triage
categorises); the Brain screen counts these in its "Neroztříděné" filter.

Unsorted notes are physically stored in `<vault>/raw/inbox/<id>.md` (any note created with
`raw: true`, including the tier-less quick capture). A non-`knowledge` intended tier is
kept in a helper `tier:` frontmatter key. The triage sweep reads only `raw/inbox/`
(`rawNotes()`, backlinks empty). Patching an inbox note with `raw: false` moves it to
its tier dir (409-style duplicate error if the target file exists) and drops the helper
key. Setting `raw: true` on a note elsewhere does not move it.

### The daily note

There is no dedicated "get today's note" endpoint. `POST /api/memory/daily` appends
`text` to today's `raw/daily/<YYYY-MM-DD>.md` (creating it if needed) and returns the
resulting note; to read the current day's note without appending, fetch it by id via
`GET /api/memory/note/:id` with today's date (`YYYY-MM-DD`) as the id.

## Index / MOC (Map of Content)

`index()` returns notes whose id ends in `index` or `moc` (any tier) as entry
points, falling back to every note in the vault when none exist. It is not filtered
to a single tier.

```
GET  /api/memory/index                    list of index/MOC entry points
POST /api/memory/index/:id/links          idempotently ensure a [[link]] exists in an index note
```

`updateIndex` creates the target index note in `wiki/topics/` if it doesn't exist yet,
replaces an existing `- [[target]]` line in place (label refresh), or appends a new
one. Writes to one MOC are serialized per-id to avoid a lost update when two runs
finish concurrently.

ZIBBY navigates the vault through indexes — instead of scanning every file.

Grounding does not use `index()`: its candidates come from `notesForRun` (see
[What a run may read](#what-a-run-may-read)). `index()` stays as described above.

### Generated artifacts (`generated-artifacts-note.ts`)

The `generated-artifacts` MOC (`wiki/meta/`, linked from `INDEX`) tells the brain where run
deliverables live: a `Root: \`<path>\``line (the machine's`generatedRoot`) plus one
`generated-<run>-<source>`note per delivery — frontmatter`type: artifact`, `kind`,
`workflow`, `run`, `path`, `root`, `delivered`, and the exact path in the body — so locating
a file is a plain vault search. `recordGeneratedArtifactNote`runs best-effort after every`folder`/`file → generated`sink (workflow and task);`syncGeneratedRootNote`rewrites the`Root:`line when`PUT /api/machine/config`changes`generatedRoot`. Earlier deliveries keep
the path they were delivered to.

## GroundingService

**File:** `apps/api/src/memory/grounding.service.ts`

Called at the start of every run (fail-open — a vault outage never blocks a run):

1. Opens with the global brief (`GLOBAL_BRIEF`, a constant of at most 700 characters):
   what ZIBBY is, that gates decide approvals, and where to look for more. Every run gets it.
2. Loads the learned review-rules notes — never term-matched, and deliberately
   ahead of the shelf/MOC/expansion sections so a char-budget truncation cuts
   speculative context first, never a learned rule: the cross-project note
   (`GLOBAL_REVIEW_RULES_ID`, skipped for a `domain: "personal"` run) and, when
   the run carries a `projectId`, that project's note
   (`reviewRulesIdFor(projectId)`); see `docs/api/review-learning.md`
   (Review packs under `wiki/review-packs/` (legacy `knowledge/review-packs/`) are separate, hand-curated notes. They
   are left out of `index()`/`search()` and reach a run only through a `reviewPacks`
   workflow phase; see `docs/api/workflows.md`.)
3. When the run carries a `projectId`, loads that project's own note, ahead of the shelf
   and the MOCs; its `[[links]]` take part in the expansion below. Its
   [decisions and lessons](#decisions-and-lessons) follow, enveloped
4. For a run of the project that owns it, loads the North Star (`NORTH_STAR_ID`) and
   then self-knowledge, which follows it because it describes ZIBBY itself
5. Loads the owning department's knowledge shelf (F4a) when the agent's `departments` (first entry) or the workflow's `department` is
   set, plus the Personal shelf for a `domain: "personal"` run (F8)
6. Loads up to `MOC_LIMIT` (2) term-matched MOCs and topic pages, then up to `EXPANSION_LIMIT` (2)
   notes reached by 1-hop wikilink expansion from the MOCs just grounded and the project note (F4b).
   `distilled-*` notes are never term-matched or expanded. They are reached only from the
   run's own project note: of its newest `DISTILLED_DAYS` (3) linked days that have a section for
   the run, the at most two `## ` sections that share most words (5+ characters, at least two)
   with the task become one enveloped section titled "Earlier notes on this project"

   Every note above comes from `notesForRun`; `compose` looks up none of them in the vault itself.
   Only the operator's fixed notes (review rules, project note, North Star, self-knowledge) stand
   bare, each under a fixed heading. Shelves, MOCs and topic pages enter inside a data envelope
   with their title inside ("Department shelf", "Index", "Topic page"; at most `DATA_NOTE_BUDGET`,
   1500 chars), and only when the whole envelope still fits the block

   Then the connected knowledge bases the run may see ([`kbsForRun`](#what-a-run-may-read)) follow
   as one enveloped list, "Mozek → knowledge bases", only when it fits the block whole

7. Team knowledge base (work runs only): when the project's team has a
   `knowledgeBase`, its `team-context.md` and `wiki/INDEX.md` (each capped at 1500
   chars, enveloped — Law 4, read in place, symlinks/escapes refused; template-only
   files skipped) become a `### Team knowledge base (<kb folder>)` section, plus a hint
   to use `search_team_kb` / `read_team_kb_note`. Added last and only if it fits the
   block budget whole, so truncation never cuts an envelope open
   (`team-kb-grounding.ts`)
8. Git host note: for a project whose link is GitLab, a `## Git host (GitLab)` note (host, path,
   `glab` in place of `gh`, never merge) is appended after the budgeted block, so truncation never
   drops it. No note (byte-identical grounding) for no project, a personal run, GitHub or no remote
   (`gitlab-host-note.ts`, `ResolvedProjectService.gitlabLinkFor`). Only agent runs and workflow
   stages ground; chat turns and direct spawners (`phase-advisor`, orchestrator agent, slack
   digest, dictation) get no note. `resolveGitlabLink` yields no link for a repo/host of an
   unexpected shape
9. Returns the combined markdown context (an unexpected error returns `""`) → passed to the agent as `--append-system-prompt`

Budgets: a bare note's body is truncated at `NOTE_BUDGET` (2000 chars) and the whole
block at `BLOCK_BUDGET` (8000), which is why the order above is load-bearing. When the block
is full, the material goes in this order: the knowledge bases, the distilled sections, linked
notes, matched notes and shelves are left out whole, last added first; then the tail of
self-knowledge and of the North Star is cut. The brief, the review rules, the project note and
its lessons always fit.

### What a run may read

**File:** `apps/api/src/memory/run-wall.ts`

One rule, `mayReachRun(note, run)`, decides whether a vault note may reach a run. It looks at the
note's file, its owner (`project:`) and its `domain:`, and at the run's project and domain.
`notesForRun(vault, run)` applies it to every note of one scan and returns the notes with the body
of the file that was checked. Grounding and run-facing `recall_memory` read the vault only through
it. The vault scan reads a symlinked `.md` only when its real path is a file inside the vault's
real path, and does not follow symlinked folders. The default is no:

| Note                                                            | Run with a project                                                         | Run without a project | Personal run |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------- | ------------ |
| owned by the run's project                                      | yes                                                                        | -                     | -            |
| owned by another project, or `project:` is not text             | no                                                                         | no                    | no           |
| `domain:` other than `work`                                     | no                                                                         | no                    | MOCs only    |
| `review-rules.md` in the vault root                             | yes                                                                        | yes                   | no           |
| MOC marked `domain: work`                                       | yes                                                                        | yes                   | yes          |
| MOC or shelf with no `domain:`                                  | matched, or linked from another MOC                                        | yes                   | yes          |
| North Star with no `project:`                                   | when it sits in the project's folder                                       | no                    | no           |
| self-knowledge (`wiki/meta/`, legacy `knowledge/`)              | when the project owns the North Star                                       | no                    | no           |
| section of a `distilled-*` note                                 | when its project mark (or, with no mark, its heading) names the project id | no                    | no           |
| review pack, goal plan (`goal-<goalId>-<instance>-plan`)        | no                                                                         | no                    | no           |
| anything else (unowned topic page, daily note, Slack digest, …) | no                                                                         | no                    | no           |

- A section of a `distilled-*` note may carry a mark, `<!-- zibby:project=<id> -->`, as the first
  non-empty line under its heading. A marked section reaches only that project's runs, whatever
  its heading says; the mark line is removed from the text a run receives. With no mark the
  heading rule (whole-word project id) applies as before.
- A shelf or MOC without `domain:` counts as work where it always did (`unmarkedMocs`): matched by
  term, loaded as the department shelf, linked from one of those, or recalled by a run without a
  project. A link in the project note and a project run's recall need `domain: work` on it. New
  vaults get the mark from the seed.
- A MOC is an id ending in `-index` or `-moc` (or `INDEX`) **outside** `wiki/topics/` and `raw/`: a
  model names the pages in `wiki/topics/`. `updateIndex` creates a missing MOC there too, so such
  a MOC has to be moved (for example to `wiki/meta/`) or owned by the project.
- An id held by more than one file is left out, except the fixed notes, which are known by their
  file or owner.
- The project note and the North Star are fixed notes only outside `wiki/topics/`, `raw/` and
  `_raw/`. A file there with the same id and the project's `project:` is an ordinary note of the
  project: it never stands bare, and never proves that the project owns the North Star.
- A run is personal when its department is the Personal Office (`per`) and it names no project
  (`runDomainOf`). A run that names a project is always project work, even when the project did not
  resolve. For a workflow stage the workflow's own project, the run's task and the runs that
  started it count too, and a task or parent run that cannot be read counts as naming one.
- The knowledge base list goes through `kbsForRun`: the registry is read from
  `wiki/meta/knowledge-bases.md` only (not by note id), a personal run without a project gets the
  personal entries and every other run the work ones, and an entry with no `domain:` counts as work.
- Outside this rule: the team knowledge base (the project's own team) and the Git host note.

Not covered:

- Unmarked MOCs and shelves are treated as work. Mark personal ones `domain: personal`.
- Recall does not know a personal run's domain: such a run recalls like a run without a project.

## RunRecorderModule

**File:** `apps/api/src/memory/run-recorder.module.ts` and `run-recorder.service.ts`

When an agent or workflow run reaches a terminal state (also swept on bootstrap for
runs that ended across a restart), the recorder appends one line to today's daily
note: run id, agent/workflow, title, status, plus `[[project]]` and (for an owned run)
`[[department-<id>-moc|id]]` links. It is at-most-once: `memory-recorded.json` is
written into the run's cwd before the vault write, so a crash can lose a line but never
duplicate one. It writes no run marker comment and does not update indexes.

### Decisions and lessons

For a run with a project, the recorder also copies the bullets under `**Decided:**` and
`**Learned:**` of the run summary into the project's own note, under
`## Decisions and lessons (ZIBBY)` (`project-lessons.ts`, `VaultService.appendLessons`).

- One line per entry: `- <day> · <runId> · <text>`, at most 5 per run.
- The text is model output, kept as data: one line, at most 300 characters, no wikilinks,
  embeds, comments or HTML openers.
- Append-only: the file is spliced as text, so frontmatter, line endings and operator text
  stay as they were. New entries go after the last one. A text already there is skipped.
- The section holds 40,000 characters of entries. Past that it takes none, and the daily
  line says `lessons section full` until the operator prunes it.
- No project note, no summary or no bullets: nothing is written. Failures are logged only.
- A save from another program between the read and the write is noticed and the splice starts
  over, at most three times.
- Every loop iteration is a run of its own, so a loop can add up to five entries per iteration.
- Deleting a project deletes its note, lessons included. Copy out what should stay.

Grounding lifts every line that carries an entry (`<day> · <runId> · `) out of the project note,
whole, wherever the operator moved it (a prose line or a table row included), and adds the newest entries that fit
1,000 characters right after it, inside a data envelope ("Decisions and lessons").

The module also provides `RUN_PROJECT_RESOLVER` (`projectIdForRun`), used by run-facing
recall. An agent run is matched by its persisted id or the same id without the pid
suffix. The `projectId` stored on a run at start comes first, here and for the daily line,
the lessons and the distiller, even if the project was later renamed or deleted. An older
run without it resolves as before: an agent run's `project` label is read as an id, then as
a name; a workflow run takes the project of its task (`taskId`, confirmed against the
registry) and falls back to `projectPath`. Anything else has no project.

## MemoryDistillerModule

**Files:** `apps/api/src/memory/memory-distiller.module.ts`,
`memory-distiller.service.ts`, `claude-cli-distiller.ts`

System-owned **learning from runs** — the mirror image of grounding. Grounding
writes context _into_ a run, the distiller reads insights _out_ of it; the agent
never knows any of this memory exists (learning is NOT an agent capability). It's
driven by the nightly [`memory-distill` system automation](./automations.md#memory-distillation-memory-distill).

`MemoryDistillerService.distill()` walks terminal workflow/agent/loop runs, a cheap
model (haiku tier through `spawnOneShot`: `claude -p`, or opencode per the engine, A32 —
see [ai-engines.md](./ai-engines.md#one-shot-calls-a32); fail-open) extracts durable insights from them, and saves them as one
nightly digest `distilled-<date>` in `raw/runs/`, linked from the affected projects'
MOCs. Idempotent via a `memory-distilled.json` marker in the run's `cwd`. See the
automations doc for details.

Each learning is one `## ` section of the digest. When the model names a project and that
project's run is in the batch, the section carries the mark `<!-- zibby:project=<id> -->` (see
[what a run may read](#what-a-run-may-read)); any other project is dropped. Model text cannot
fake a mark or a section: `<!--` is defanged, a title is flattened to one line and a `## `
heading inside a body is demoted to `### `.

A workflow run is read from its engine-written `output/summary.md` (see
[workflows.md](./workflows.md#log-polling-unified-surface)): the digest gets the
fact-derived `outcome` plus the `## Summary` section, not the stage artifacts or logs.
Runs from before the summary existed fall back to the latest phase artifact. The run
recorder's daily line also carries the outcome (`→ done (no-change-needed) · 3 stages`).

> Note: the earlier per-agent `learned.md` (where a documentation agent wrote its own
> memory) has been removed — memory is now collected by the system, not from an
> agent's own description.

## Vault lint

A nightly `vault-lint` system automation (03:30) writes the report
`knowledge/vault-lint.md`: broken links, orphans, stale notes (>90d) and tag bloat.
Orphans exclude `raw/` sources, `daily/`, North Star, self-knowledge, MOCs and the machine notes;
`vault-log` and `vault-lint` are scanned as link-less so they don't mask orphans.
Service: `vault-lint.service.ts`.

The lint edits no note, with two exceptions — Slack digest compaction (below) and TODO pruning:
every run also drops the done (`[x]`) items from each `projects/<id>/TODO.md` (a done parent takes its
sub-items along) and renumbers the rest `1..n` — the same semantics as the zibby:todo skill's `prune`
(`ProjectTodoService.pruneAll`, see `docs/api/todo.md`). The report's "Pruned TODO items" section and
`VaultLintResult.todosPruned` count the removed lines; a failure there never fails the lint.

## Slack digests (long-term memory)

The `slack-digest` system automation (22:00, see `docs/api/automations.md`) stores one
note per day, id `slack-YYYY-MM-DD` (tag `slack`): a Czech digest of the operator's
Slack day — per conversation who, where, when, the Slack permalink, what was agreed,
next steps and deadlines. `slack-index` is the MOC, one line per day. The digest prompt is the
`zibby:slack-daily-digest` marketplace skill. A cron fire catches up: it digests every day after the newest `slack-index` entry up to today
(Europe/Prague, max 7 days, oldest first, stops at the first error), so a night ZibbyOS was off
leaves no gap;
a manual run can carry a one-off prompt ("chci projít včerejšek") that picks another day —
the note is then stored under the date in the output's `# Slack — YYYY-MM-DD` heading, not
under today. An empty day (`NO_ACTIVITY`) stores nothing; the fire result is
`slack-digest:empty`.

Retention is two-stage:

- **0–30 days** — the note keeps the complete digest.
- **Older than 30 days** (by the date in the id) — the nightly vault lint compacts the
  note **in place**: the body is replaced by a short summary (one bullet per
  conversation, keeping people, agreement, deadline and the permalink) and the
  frontmatter gets `compacted: true`. The note id never changes and nothing is deleted,
  so wikilinks keep working. At most 5 notes are compacted per night; a backlog drains
  over the following nights.

Compaction is one cheap, tool-less model pass per note (the same CLI distiller as
memory distillation); the note body is passed as data, not instructions. A note is
overwritten only when the pass succeeded and returned a well-formed summary shorter
than the original — otherwise it is left untouched and retried on a later night.
Compacted notes are listed in the lint report.

The chat MCP's `recall_memory` returns the matching
conversation entries of a Slack digest verbatim rather than a generic snippet, so an
answer to "who did I discuss X with and what did we agree" can carry the date, place,
people, agreement and Slack link. A run's `recall_memory` (entity-directory MCP) never
returns a digest (no project owns one), and its description does not offer them.

## Knowledge sources (web `/knowledge/*`)

All Knowledge pages (the brain `/knowledge/brain?note=<id>`, which replaced Trezor and Graf,
and Údržba `/knowledge/maintenance`) share one source bar: a switcher ZibbyOS / team KBs and, for a team,
the "Sync KB" button (`POST /api/teams/:id/kb/sync`). The selection (`vault` | `team:<id>`) is
held by `KnowledgeSourceProvider` in `app/(company)/knowledge/layout.tsx`, so it survives tab
switches; it is initialised from `?source=` and the param is re-applied on every page (tab links
drop the query string). An unknown team or one without a KB falls back to the vault.

| Page      | Vault source                                    | Team source (read-only)                                                                                                                                                                           |
| --------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trezor    | tier/shelf nav, edit, capture, import, new note | `GET /teams/:id/kb/notes` nav grouped by folder + filter, `GET /teams/:id/kb/note?path=` rendered read-only                                                                                       |
| Graf      | `GET /api/memory/graph` + tier filter           | `GET /api/teams/:id/kb/graph`; a node opens the note in the Trezor (`?source=team:<id>&note=<relPath>`)                                                                                           |
| Destilace | distillation automations + self-model           | `GET /teams/:id/kb/ingest` log + "Run ingest" (starts `team-kb-ingest` on the KB project through `POST /api/tasks`); no registered project -> empty state, see `docs/workflows/team-kb-ingest.md` |

The team graph is built by `KbReaderService.graph` from resolved `[[wikilinks]]`; `.vtt`
transcripts and `_templates/` are not nodes and not listed notes.

## Bulk import (Phase 112)

**File:** `apps/api/src/memory/memory-import.service.ts` (`MemoryImportService`)

`POST /api/memory/import` (contract: `libs/contracts/src/memory/memory.contract.ts`)
bulk-imports `.md`/`.txt` files from a server-side folder into a staging queue
(`import/`, a sibling of the vault dir, never a subdir of it — `VaultService.scan()`
never walks into it). `stageFrom(sourcePath)` copies every accepted file into the
queue with a collision-safe name (5 MiB per-file cap; oversized/unsupported/unreadable
files are skipped and tallied, never silently dropped, never fatal to the walk). A
separate `ingestQueue()` turns each queued file into a raw ("halda") knowledge note
(frontmatter title preserved for `.md`, filename-derived otherwise) for the existing
nightly triage sweep to pick up, then archives the source into
`import/_imported/<YYYY-MM-DD>/` — idempotent, since an archived file is no longer in
the queue to re-ingest.

## Entity-directory MCP (`entity-mcp.controller.ts`)

**File:** `apps/api/src/memory/entity-mcp.controller.ts` (`EntityMcpController`)

`POST`/`GET /api/memory/mcp` is a second in-process MCP server (mirrors
`ChatMcpController`'s stateless-per-request shape) exposing two tools to any run
granted the seeded `zibby-entities` MCP server row:

- `list_entities {kind, query?}` — structured, on-demand lookup over a named catalog
  (`skills`, `mcp`, `commands`, `hooks`, `projects`, `companies`,
  `integrations`, `loops`, `automations`), reduced to `{id, name?, description?}` and
  optionally filtered by a case-insensitive substring. Fail-open per catalog — a
  storage hiccup logs and returns `[]`.
- `recall_memory {query}` — the same vault search as the chat MCP's tool (see below).

Unlike the chat MCP, this endpoint is not scoped to a chat conversation. `POST` sits
behind `KbMcpAuthGuard` (run bearer + loopback peer, todo-39): `seedEntitiesServer`
writes the current run bearer into the `zibby-entities` credential on every boot, so a
run's `--mcp-config` carries `Authorization: Bearer …`. The route is exempt from the
instance token (`docs/api/instance-auth.md`) but never open.

### Shared recall helper

**File:** `apps/api/src/memory/recall.helper.ts` (`recallMemory`)

The vault-search + formatting logic behind both MCP servers' `recall_memory` tool
lives in exactly one place: it searches the vault, renders the top few hits in Czech, and
envelopes each hit's title and snippet via `envelopeInbound` (Law 4) before it
enters the returned string, since both can be raw/imported or distilled
content. Only the tier stays outside the envelope.

Scope: the chat `recall_memory` is unscoped (the operator is the principal, F8). The
entity-directory `recall_memory`, which any run is granted, passes `{ projectId }`, and the search
sees only the notes of [`notesForRun`](#what-a-run-may-read), the rule grounding uses, minus the
`distilled-*` notes. It does not know the run's domain, so a personal run recalls like a run
without a project. `projectId` is the run's own project (the id stored on the run first),
looked up through `RUN_PROJECT_RESOLVER` for the run id that `KbMcpAuthGuard` verified
(`X-Zibby-Run-Id` with its `X-Zibby-Run-Sig`). No verified id, no resolver, an unknown
run or a failed lookup all count as "no project".

## Cross-project isolation (M7)

A run in project A must never "reach" project B's memory. The workspace is already
isolated structurally (a per-project worktree from `project.path` + an explicit
`--add-dir` allowlist). The leak was in the grounding **read path**: `compose` used
`projectId` _additively_, while `vault.index()` returned every note with no filter —
so a run in A could pull in project B's MOC through a term match.

The fix (purely restrictive, no migration):

- `IndexEntry` carries `project` (the owner). `ownerProjectOf` derives it from
  frontmatter: an explicit `project: <id>` tag, or a `type: project` profile note
  (its own `id`).
- `mayReachRun` (`run-wall.ts`) decides what a run may read; an unowned note is not shared by
  default. See [What a run may read](#what-a-run-may-read).
- Profile notes (`vault/projects/<id>/<id>.md`) are tagged `project: <id>`.

## Error states

| Error                | HTTP | When                                             |
| -------------------- | ---- | ------------------------------------------------ |
| `NoteNotFoundError`  | 404  | The id doesn't exist in any tier                 |
| `InvalidNoteIdError` | 422  | The id contains `/`, `..`, or starts with `.`    |
| `DuplicateNoteError` | 409  | The id already exists (even in a different tier) |

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->
