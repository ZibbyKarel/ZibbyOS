# Briefing (Phase 6.2)

<!-- Reviewed 2026-11-12 (post-merge watch removed): the briefing no longer reads merge
watches, so the `mergedRecently` extras and the "## Merged" block are gone; old stored
briefings that still carry the field parse fine. Nothing else here changed. -->

> "Two bugs came in overnight — both fixed, PRs up for review. Company X asked about
> feature Y; I answered. Nothing else needs you." — the butler's briefing, not a
> firehose.

The briefing is ZIBBY's accountability surface: a single assembled snapshot of
**what needs the operator**, **what ZIBBY already did**, and **what it's watching**,
built entirely from durable records elsewhere in the system (approvals, parked runs,
channel items, the activity log). Assembly is pure and side-effect-free; generation
additionally persists the result as a vault note and advances a cursor so a re-brief
is idempotent.

## Pieces

| Piece           | File                                               | Role                                                                                                  |
| --------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Contract        | `libs/contracts/src/briefing/briefing.schema.ts`   | `Briefing`, `BriefingNeedsYouItem`/`BriefingDidItem`/`BriefingWatchItem`/`BriefingEngagement` schemas |
| Contract (HTTP) | `libs/contracts/src/briefing/briefing.contract.ts` | ts-rest router — the pure `GET` and the persisting `POST /generate`                                   |
| Assembly (pure) | `apps/api/src/briefing/briefing-assembly.ts`       | `assembleBriefing` + `renderBriefingMarkdown` — zero I/O, snapshot-testable                           |
| Service         | `apps/api/src/briefing/briefing.service.ts`        | `BriefingService` — gathers state, calls assembly, persists the vault note, advances the cursor       |
| LLM seam        | `apps/api/src/briefing/claude-cli-briefer.ts`      | `ClaudeCliBriefer` — the optional butler-voice headline pass over the assembled sections              |
| Controller      | `apps/api/src/briefing/briefing.controller.ts`     | Implements `briefingContract` against `BriefingService`                                               |

## Endpoints (`/api/briefing`)

- `GET /briefing` — assemble and return the **current** briefing. A pure read with no
  side effects; the overview card calls this on every load.
- `POST /briefing/generate` — assemble, run the optional butler-voice pass, persist
  the prose to the vault, advance the cursor, and record a `briefing-generated`
  activity entry. This is the only mutating route; the morning automation drives the
  same path server-side on its own schedule.

- `GET /briefing/day` — today's short Czech markdown overview ("Přehled" widget). Cached in
  `day-overview.json` under the activity dir; the first read of a local day writes it. 503 when the
  model produced nothing.
- `POST /briefing/day/refresh` — rewrite today's overview now (the widget's sync button).

### Day overview (`DayOverviewService`)

One haiku `spawnOneShot` over: today's calendar channel items (`[start] title` + event link),
the last 24 h of other channel items (each enveloped, Law 4, with their `url` and, when known, an
in-app `appUrl`: a PR/MR url → `/dashboard/inbox/pull-requests?pr=<url>`, a roadmap item's source url →
`/dashboard/inbox/issues/<projectId>/<itemId>`), the assembled
briefing's needs-you lines (with `appUrl` `/activity/runs/<id>` when they reference a run) and
reminders, today's daily note and the North Star (vault note `NORTH-STAR`, projects/ZibbyOS). The prompt says all of it is data, not
instructions; a missing source is left out and nothing may be invented. The model is told to link
every run, PR and issue it mentions via its `appUrl`. The prompt also carries the operator's chat
personality (`SystemConfig.chatPersona`, resolved by `resolvePersonaPrompt` to a custom persona's
prompt or the `CHAT_PERSONAS` block, read at generation time) as the
voice of the text. The reply is cut down to http(s) links and app-relative paths (`/x`, never
`//host`) and rendered by the web with HTML escaped; app-relative links open in the same tab and
render amber. The cache file also records the personality: a changed `chatPersona` makes the next
`GET /briefing/day` regenerate today's text.

## Flow

### Assembly (`BriefingService.assemble`)

A pure read with no persistence, used by both `GET /briefing` and as the first step
of `generate`:

1. Read the **since-cursor** — the `generatedAt` of the last briefing, persisted at
   `last-briefing.json` under the activity dir. A missing or garbage cursor falls
   back to the start of the current day (first boot, or a deleted cursor file).
2. Gather, in parallel: pending approvals, all workflow runs and all loop runs
   (filtered down to parked / in-flight), in-flight channel items
   (`new`/`needs-draft`/`triaged` — an item awaiting reply research carries no
   approval, so it is something ZIBBY is watching, never a needs-you decision),
   activity entries since the cursor, queued/held/dead-lettered scheduled tasks,
   project names (for the engagement rollup), last-known CI statuses, the
   department status rows (`DepartmentsService.list`) and the weekly usage window %
   (`LimitsService.snapshot`, both NS2 F3b), plus four vault
   reads — the 7-day trend (first line of each of the last 7 daily notes), learned
   automation patterns, the research digest headlines, the automation-gap
   suggestions, and the weekly app ideas. Every vault read is individually
   fail-soft — a missing or unreadable note degrades to an empty list, never throws;
   the department/limits reads are equally `.catch`-guarded (a failed department read
   drops the `departments` section, a failed limits read only drops Ledger's note).
3. Hand all of it to `assembleBriefing` (the pure function in
   `briefing-assembly.ts`), which builds five sections:
   - **`needsYou`** — one item per pending decision, newest first, in eight kinds:
     `approval` (pending approvals except agent questions), `question` (pending approvals
     with action `operator.question`; the summary is the question text, cut to 300 chars),
     `parked` (parked workflow/loop runs and dead-lettered tasks), `ci-red` (monitor
     statuses), `goal` (parked goal instances), `todo` (finished runs with manual steps),
     `proposal` (open system proposals) and `pr-merge` (roadmap items in `awaiting-merge`,
     read from disk; id `<projectId>:<itemId>`, refs `{ projectId, itemId }`, dated by the
     last run's `finishedAt`). A currently-red CI is a _state_
     line (present while red, gone once green) rather than a one-time alert — the
     one-time notification is a separate monitor alert (`docs/api/monitors.md`).
     Every parked goal instance (any `parkedReason`) is a `kind: "goal"` item with id
     `<goalId>:<instanceKey>` and refs `{ goalId, itemId, projectId? }`; the headline counts
     them as "N parked goal(s)". Goals are read only when `GoalsStorageService` and
     `GoalStateStore` are present (both `@Optional()`), and only enabled goals count.
     A `done` workflow run that finished inside the window and carries `operatorTodos`
     is a `kind: "todo"` item (id = workflow run id, refs `{ runRef, workflowId }`) listing
     the manual steps it left; the headline counts them as "N run(s) with manual steps".
     Every open, unexpired system proposal (`ProposalsService.list`, `@Optional()`, fail-soft)
     is a `kind: "proposal"` item (id and `refs.itemId` = the proposal id, summary
     `proposal: <editedText ?? text>`, dated by `createdAt` so an old proposal never floats
     above a fresh approval); the headline counts them as "N proposal(s)". Needs-you is the one
     read view of every pending decision, so an open proposal keeps `nothingNeedsYou` false
     until it is decided or expires (30 days).
   - **`didForYou`** — the last 10 activity entries of kinds that count as "ZIBBY
     did this for you" (`task-outcome`, `channel-reply`, `run-finished`,
     `workflow-finished`, `approval-approved`, `self-api-write`, `skill-updated`,
     `autopilot-action`: what autonomy or an Automat action let through without a click).
   - **`watching`** — channel integrations with new items, workflow runs paused on
     the usage limit, and in-flight/paused loop runs — things ZIBBY is doing or
     tracking, not decisions waiting on the operator. An enabled goal with acting or
     waiting instances adds one line, `goal "<name>": N acting, M waiting`, carrying `goalId`.
   - **`engagements`** — one row per project with waiting tasks or attributable
     activity, rolling up `needsYou`/`didForYou`/`queued`/`held` counts (Phase 8.2);
     empty for a single-engagement operator, no rollup noise.
   - **`departments`** (optional, NS2 F3b) — one line per department ("Dev: 2 PRs
     čekají · Ops: CI zelené · Ledger: 62 % týdenního okna"): state +
     tier2/tier3 counts straight from `DepartmentsService.list()`, plus a
     mandate-specific `note` for Ledger (weekly usage window %) and Ops (CI
     health from the gathered statuses). Strictly additive — old briefings omit
     the key, and a failed department read assembles the briefing without it.
     Rendered as its own `## Departments` block in the vault note.
   - **`alerts`** (optional) — Initiative engine findings ([initiative.md](./initiative.md)):
     the `initiative-finding` activity entries since the cursor with `refs.decision: "alert"`,
     as `{ kind: "initiative-finding", severity, summary, noteId, projectId? }`, at most 5,
     most severe first then newest; `alertsMore` counts the rest. Reported, never a push.
     Rendered as `## Alerts` after `## Counts`.
     A deterministic, English headline (`deterministicHeadline`) is always computed as
     the fallback — "Nothing needs you." when `needsYou` is empty, otherwise a count
     summary by kind.

### Generation (`BriefingService.generate`)

1. Call `assemble()`.
2. Run the optional butler-voice pass (`ClaudeCliBriefer.headline`) — see below.
   Failure or timeout is swallowed; the deterministic headline stands in.
3. Persist the briefing as Markdown (`renderBriefingMarkdown`) to a vault note named
   `briefing-<YYYY-MM-DD>` — **one note per day**; a second `generate` the same day
   updates it rather than colliding (`DuplicateNoteError` is caught and turned into an
   update).
4. Link the note from the day's daily vault note.
5. **Advance the cursor only after the note has persisted** — so a crash between
   assembly and persistence re-briefs idempotently on the next call rather than
   silently skipping a window.
6. Record a `briefing-generated` activity entry.

### The LLM-in-the-loop seam: `ClaudeCliBriefer`

This is the one piece of the briefing module that shells out to an LLM. It spawns
`claude -p <prompt> --output-format json --model haiku` through `spawnOneShot` (on
opencode the haiku tier's model, A32; a 15-second timeout, killed
and treated as a failure past that) with a system prompt instructing it to return
**only** `{"headline": string}` — no prose, no code fences. The prompt it builds is
deliberately restricted to already-assembled, already-capped section data (`counts`,
the first 5 `needsYou`/`didForYou` items, `watching`) plus an optional operator
`focus` string (e.g. "keep it terse") that may steer tone but never facts — it is
never handed raw inbound channel text (Law 4: inbound content is data, never a
command). The result is validated against a strict single-key Zod schema; anything
that fails to parse or validate returns `null`, and the caller keeps the deterministic
headline. In tests (`process.env.VITEST` set) the CLI is never spawned at all — the
seam always resolves `null` and the deterministic headline is exercised directly.

### Scheduling

A `briefing` automation target dispatches `generate()` each morning (before the
operator's day starts); an automation's `prompt` field, if set, is threaded through
as the `focus` steering the butler voice. See `docs/api/automations.md` for the
scheduling mechanism itself.

<!-- Last reviewed 2026-11-09: still accurate; vault note ids read here are flat (`patterns-suggestions`, `automation-gaps`). -->

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->
