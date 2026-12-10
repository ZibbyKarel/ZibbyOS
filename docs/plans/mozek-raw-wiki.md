# Mozek → raw/ + wiki/ (LLM-wiki layout)

Status: in progress (2026-12-10). Reverses M10 of `mozek-kb-registry.md`, which kept the flat
`daily/` + `knowledge/` folders because code hardcoded them.

## Goal

Split the vault into immutable **sources** (`raw/`) and **distilled pages** (`wiki/`), keep
`projects/` and the root memory notes where they are, add a nightly **ingest** (raw → wiki) and a
monthly **prune** that deletes junk but never loses a pointer to the original source (Slack
permalink, document URL, deliverable path, PR link).

## Target layout

```
Vault/
  AGENTS.md CLAUDE.md INDEX.md north-star.md north-star-2.md automation-gaps.md   (root = memory tier, unchanged)
  projects/                         (unchanged: <id>/<id>.md, TODO.md, features/, release.md)
  raw/                              immutable sources, written by generators only
    inbox/     quick-capture notes awaiting triage (was `_raw/`)
    daily/     YYYY-MM-DD day logs + briefing-YYYY-MM-DD (was `daily/`)
    slack/     slack-YYYY-MM-DD digests
    runs/      distilled-*, goal-*-plan, generated-* delivery stubs, coloring-book-latest
    reports/   everything else a run or agent files as a report (audits, *-published, …)
  wiki/                             distilled pages, maintained by ingest + operator
    topics/       ingest output and hand-written synthesis (default for new knowledge notes)
    departments/  department-*-moc
    review-packs/ shoptet-review-pack-* (+ shoptet-review-packs MOC)
    meta/         self-knowledge, vault-lint, vault-log, knowledge-bases, slack-index,
                  zibby-index, generated-artifacts, source-ledger, vault-location
```

Basenames stay unique across the vault (notes resolve by basename), so `[[wikilinks]]` keep
working after the move. `INDEX.md` stays the single entry MOC (no `wiki/index.md` — `index` would
collide with `projects/index.md`).

## Tier mapping (API contract unchanged: memory | daily | knowledge)

- Path → tier: vault root → `memory`; `raw/daily/**` → `daily`; `raw/inbox/**` → frontmatter tier
  ?? `knowledge` (as `_raw` today); any other `raw/**`, `wiki/**` → `knowledge`; `projects/**` as today.
  Legacy `daily/`, `knowledge/`, `_raw/` paths keep mapping as today (mixed vault during rollout).
- New-note placement `placementFor(tier, id, frontmatter)` (single pure function, one test):
  - memory → root; daily → `raw/daily/`
  - knowledge: `raw: true` → `raw/inbox/`; `slack-\d` → `raw/slack/`;
    `distilled-|goal-.*-plan$|generated-|coloring-book-latest` → `raw/runs/`;
    frontmatter `type: report` → `raw/reports/`; `department-.*-moc` → `wiki/departments/`;
    `shoptet-review-pack` → `wiki/review-packs/`; meta ids above → `wiki/meta/`;
    everything else → `wiki/topics/`.
- Writes to an EXISTING note (update / append / updateIndex / raw→triaged) use the note's scanned
  path, never `tierDir(tier)/<id>.md` — that is the duplicate trap.

## One-time migration

`VaultLayoutMigration`, run at API boot **only on the primary role** (the desktop app), after a
`tgz` backup to `~/Documents/AI/backups/vault-pre-raw-wiki-<date>.tgz`. Idempotent: moves every
note in `daily/`, `knowledge/` (incl. `review-packs/`), `_raw/` to `placementFor(...)`; when the
target exists (dev wrote there meanwhile), appends the source body to the target and deletes the
source. Removes the emptied legacy dirs. Writes marker `.zibby-layout` (dot-file, ignored by
scan) containing `2`; with the marker present the migration only sweeps stray legacy files that an
older binary may have written.

## Ingest (nightly, `vault-ingest` automation target, 04:00)

Pattern = `slack-digest.service.ts`: code picks up to N raw notes (slack, runs/distilled-*, reports,
daily/briefing-*) without frontmatter `ingested`, plus the list of existing `wiki/topics` pages
(id, title, first line); one read-only claude turn returns JSON
`[{id, title, summary, body, sources: [{note, url?}]}]`. Code (not the model) creates or merges
`wiki/topics/<id>.md`, keeping a `## Sources` section: `[[raw-note]]` plus every external URL
(Slack permalink, doc link, PR) the model cited AND that literally appears in the cited raw note
(drop invented URLs). Then stamps `ingested: <date>` on each consumed raw note, appends to
`vault-log`. Fail-open like the other system automations. Inbound text is data (prompt says so).

## Prune (monthly, `vault-prune` automation target, 1st of month 04:30)

Deterministic, no model. Candidates:
- empty body (non-meta, non-project) notes, any age
- `raw/runs/generated-*`, `coloring-book-latest`, `goal-*-plan` older than 30 days
- `raw/slack/*`, `raw/runs/distilled-*`, `raw/reports/*`, `raw/daily/briefing-*` older than 90 days
  AND stamped `ingested`
- never: root notes, `projects/**`, `wiki/**`, `raw/daily/YYYY-MM-DD` day logs, `raw/inbox/**`

Before deleting, append one entry per note to `wiki/meta/source-ledger.md` (machine note, appended
under a `## YYYY-MM` heading): id, title, date, and every external URL / file path in the body
(`https?://…`, `` `path: …` ``/`Path:` lines, `/Users/…` paths). Then delete, rewrite `[[id]]` / `[[path/id|label]]` links to the deleted ids in notes outside
`raw/` (machine notes and the ledger excepted) to `[[source-ledger|label]]`, log to `vault-log`,
return `vault-prune:<deleted>/<ledgered-urls>`. Dry-run option `dryRun: true` for tests/manual run.

## Everything else that touches mozek

- `appendDaily`, `rawNotes`, `resolveRawFile`, `tierDir`, `tierOf`, `isProjectsNonNote`.
- `vault-lint.service.ts` daily skip (tier-based, keep), `NOT_ORPHAN` (+ `source-ledger`,
  `vault-layout`), slack compaction path.
- `workflows/review-packs.ts:7` → read `wiki/review-packs` (fallback `knowledge/review-packs`).
- `vault-seed.content.ts` seeds (placement takes care), seeded `AGENTS.md`/`INDEX.md` text if seeded.
- Prompts: `chat/chat-persona.ts`, `runner/claude-run-command.service.ts` mention of layout.
- Vault `AGENTS.md` + `INDEX.md` (live vault, rewritten by hand after the code lands).
- Docs: `docs/api/memory*.md` / vault docs, `apps/api/src/memory/README` if present.
- Self-knowledge note id/tier unchanged (placement → `wiki/meta/`).
- Tests + fixtures for all of the above.
