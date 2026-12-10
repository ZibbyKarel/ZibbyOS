# Initiative engine (I1: read-only watchlist)

`apps/api/src/initiative/` — the first phase of the proactive mode (North Star chapter 4,
"Initiative engine"). I1 is a **read-only watchlist**: Observe → Record → Brief.

What I1 does:

- reads the operator's watchlist note in the mozek;
- asks OSV (`api.osv.dev`) which known vulnerabilities affect the watched npm packages;
- writes one raw note per new finding (Tier 1, recorded, not announced);
- puts the findings at or above the item's `minSeverity` into the briefing's `alerts` section
  (Tier 2, reported).

What I1 does not do: no LLM call, no task, no proposal, no approval, no push notification, no
write to any project, no change to the watchlist note. The I2–I4 phases (self-reflection,
proposals and self-PRs, experiments) are not built.

## Turning it on

The engine follows the Autopilot capability `initiative` ([autopilot.md](./autopilot.md)), which
defaults to `manual` everywhere: the engine then does nothing. `semi` and `auto` both mean
"observe and report" in I1, because there is nothing to approve yet.

The capability has no place of its own. The engine reads `AutopilotService.levelsAnywhere()`:
the highest `initiative` cell anywhere in the table, capped by the mode. The root place `{}`
always resolves to `manual` (the table has no default row), so to turn it on:

1. set ZIBBY's mode to `semi` or `auto`;
2. set `initiative` to `semi` on any company, team or project cell.

Both raises need the operator token, as for every capability. Pause wins: while ZIBBY is paused
nothing is observed. An unresolvable level is `manual` (fail closed).

## The watchlist note

One note, id `watchlist`, at `wiki/meta/watchlist.md` (a `META_IDS` note, like the
`knowledge-bases` registry; it is never ingested). The operator owns it; ZIBBY only reads it and
never creates it. The frontmatter is the machine truth (`WatchlistSchema` in
`libs/contracts/src/initiative/initiative.schema.ts`), the body is free.

Paste-ready example:

```markdown
---
title: Watchlist
maxObservationsPerDay: 20
items:
  - id: deps
    topic: Security advisories for my projects' dependencies
    source: { kind: osv, ecosystem: npm }
    cadence: daily
    relevance: Only when it affects a dependency of my projects.
    minSeverity: high
  - id: pinned
    topic: A few packages I care about outside my projects
    source: { kind: osv, ecosystem: npm, packages: ["lodash@4.17.20", "@nestjs/core@10.0.0"] }
    cadence: weekly
    minSeverity: moderate
    enabled: true
---

What ZIBBY watches on its own. Edit the frontmatter; ZIBBY never writes this note.
```

Item fields:

| Field         | Meaning                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------- |
| `id`          | `[a-z0-9-]`, unique in the note                                                                       |
| `topic`       | human label                                                                                           |
| `source`      | `{ kind: osv, ecosystem: npm, packages? }`; `packages` are pinned `name@version` strings              |
| `cadence`     | `daily` or `weekly`: an item is due when that long has passed since its last ledger line              |
| `relevance`   | free text, shown in each finding note                                                                 |
| `minSeverity` | `low`, `moderate`, `high` (default) or `critical`: at or above → a briefing alert, below → vault only |
| `enabled`     | default `true`                                                                                        |

Without `packages`, the item watches the direct dependencies (`dependencies` + `devDependencies`
of the root `package.json`) of every registered project present on this machine
(`ProjectLocalService.resolve`, nothing is cloned). The version is the installed one
(`node_modules/<name>/package.json`), else the declared range's minimum (`^1.2.3` → `1.2.3`).
`workspace:`, `file:`, `link:`, git/URL and `npm:` alias specs are skipped.

A missing note is an empty watchlist. A note that does not parse means **no observation**: one
logged error per distinct problem, `watchlist.error` on the endpoint and a `detail` on the
`initiative` watcher in `/api/health`.

## Curiosity budget

`maxObservationsPerDay` (default 20, set by the operator in the note) caps item runs per
Europe/Prague day. The ledger is `<data>/initiative/<YYYY-MM-DD>.jsonl` (`INITIATIVE_DIR`
overrides the dir), the budget ledger's mechanics:

- before an item is observed, a reservation line `{ itemId, source, at }` is appended. No line,
  no request: an unwritable ledger stops the tick;
- after the run, a result line adds `requests` (1 batch query + 1 per new vulnerability detail);
- the budget counts reservations; at or over the cap the engine stops for the day, logs once and
  records one `initiative-budget-exhausted` activity entry;
- an unreadable ledger or seen index means nothing is observed (fail closed).

## Source adapter

`WatchSourceAdapter` has one implementation, `OsvSource`:

1. `POST /v1/querybatch` with only `{ package: { name, ecosystem: "npm" }, version }` per pin (at
   most 1000 pins per run). The results are positional; a result count that differs from the
   query count fails the item. `next_page_token` is not followed.
2. `GET /v1/vulns/{id}` for new ids only.

The HTTP call sits behind the `OSV_HTTP` port (`fetchOsvHttp`: global `fetch`, 15 s timeout,
`redirect: "error"`, a 5 MiB cap enforced while the body streams). Every test injects a fake. The
responses are parsed with tolerant Zod schemas that read only `id`, `summary`, `aliases`,
`database_specific.severity`, `affected[].ranges[].events[].fixed` and `references[].url`. Ids
must match a strict pattern (else dropped), fixed versions a version pattern, references
`http(s)://`.

Severity is GHSA's `database_specific.severity`, case-insensitive. A malicious-package advisory
(`MAL-…`) has none and counts as `critical`. Anything else without a known value is `unknown`:
recorded in the vault, never an alert. No CVSS vectors are parsed.

## Findings

A finding is one vulnerability for one `package@version`. `<data>/initiative/seen.json` (atomic
writes) is the dedupe index and the list behind `recentFindings`. Per item run at most **50** new
findings are recorded. The rest is logged, not marked seen, and comes in the next runs. The first
run reports every existing vulnerability of the watched versions as new.

Each finding becomes one note in the raw layer, `raw/reports/finding-<date>-<osv-id>-<package>-<version>.md`
(a slug; a hash id when the slug would match another folder's id pattern or exceed 120 chars), so
the nightly ingest (`isIngestSource`, the `raw/reports/` prefix) picks it up. Frontmatter:
`type: report`, `source: osv`, `sourceUrl` (built from the validated id), `origin: world`,
`watchItem`, `package`, `version`, `severity`, `fixedIn`, `projects` (only the project ids that use
that version: one project's dependency list is never copied into another's note) and `created`.
OSV's summary and references go into the body through `sanitizeInbound`, wikilinks broken, quoted
as data.

Each finding also records an `initiative-finding` activity entry ([activity.md](./activity.md))
whose summary is built only from validated fields (`<osv-id> in <package>@<version>
(<severity>)`, plus the project ids). `refs.decision` is `alert` or `vault-only`.

## Briefing

Alert findings since the last briefing cursor show up in the briefing's `alerts` section:
`{ kind: "initiative-finding", severity, summary, noteId, projectId? }`, at most 5, most severe
first, plus `alertsMore` ([briefing.md](./briefing.md)). Below-threshold findings stay in the
vault only.

## Endpoint

`GET /api/initiative` (`initiativeContract`) →
`{ level, paused, watchlist: { items, error? }, budget: { usedToday, maxPerDay }, lastRunAt?, recentFindings }`.
`usedToday` is `null` when today's ledger cannot be read. There are no write endpoints.

## Heartbeat

`InitiativeService extends TickingWatcherBase`, watcher id `initiative`, every 15 minutes
(`INITIATIVE_TICK_MS`, `0` disables). Each tick: level → pause → watchlist → for each enabled,
due item within the budget: reserve → observe → record.

## Worst case (North Star chapter 16)

If OSV were fully attacker-controlled, the worst outcome before the operator looks is:

- at most `maxObservationsPerDay × 50` raw notes a day (1000 with the defaults; the operator may
  raise the budget up to 500 runs), each with sanitized, length-capped OSV text;
- at most that many activity entries, and 5 briefing alert lines plus a count;
- the summaries and alert lines carry no OSV free text, only a pattern-checked id, the operator's
  own package@version and a severity from a closed enum.

Hostile text in a note's body reaches every reader of the raw layer: the nightly ingest (which
fences raw notes as data with a random boundary and caps each body) and any agent that searches or
reads the vault. Nothing in I1 acts on a finding: no outbound request other than the OSV queries,
no task, no message.

What leaves the machine: the names and versions of the watched packages, by default the direct
dependencies of every registered project, private scoped names included.
