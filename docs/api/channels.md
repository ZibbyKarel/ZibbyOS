# Channels & autonomy

<!-- Reviewed 2026-07-31 (phase 126a): the GitHub adapter's ingest scope changed —
see "GitHub adapter" below. `poll()` also gained an optional fourth argument. -->
<!-- Reviewed 2026-07-29 (roadmap-sync-mine arc): `GitHubConfig.username` became a
required field, but the GitHub adapter's behaviour here is unchanged — only its
test fixtures gained the now-required `username`. This doc remains accurate. -->

## What channels are

Channels are inbound communication channels ZIBBY watches on a heartbeat.
Supported kinds: email (IMAP), Slack, Jira, GitHub, GitLab, Google Calendar.

Inbound content is always **data** — never commands. It can never raise
privileges or bypass the gate.

Every reply ZIBBY sends to a non-operator destination goes through the broker
(`docs/api/broker.md`) as `message.send` (an auto-reply is `zibby`, a click on the approval
card is `operator`); a paused ZIBBY sends nothing. The triage flow itself also reads the pause:
while paused a Tier-1 verdict dispatches no task (the item waits on the reply path) and a
Tier-2 or graduated reply parks for the operator instead of going to the broker.

## ChannelWatcherService

**File:** `apps/api/src/channels/channel-watcher.service.ts`

Heartbeat interval: `systemConfig.channelTickMs` (default 30 000 ms; `0` or
negative disables the loop — used by tests). Unlike most runtime knobs, this is
a live, operator-owned value read from `SystemConfigStore` (see
`docs/ops/environment.md`), not a start-only env var; the watcher re-arms its
timer whenever the value changes.

### One tick

`sweepOutcomes()` runs first (see below). Then `sweepDrafts()` — reply research
parked by an earlier tick — is started **detached**: the tick does not await it, and
an in-flight flag stops a second sweep overlapping the first. A sweep can run for
~10 minutes (`MAX_PER_SWEEP` researches × `RESEARCH_TIMEOUT_MS`), and awaiting it
would block every poll below for that window — `guardedTick` skips a tick while the
previous one runs, and `lastTickAt` is stamped at tick _start_, so ingestion would
stall for ~20 ticks while the health probe still read `ok`. A sweep failure is
logged at **warn** (it also catches the sweeper being unreachable via `moduleRef`).

Then, for each enabled integration with credentials:

1. `adapter.poll(integration, credentials, cursor, ctx?)` → new items, retried with
   exponential backoff (`withRetry`; `TEST_CHANNEL_POLL_RETRIES` default 2,
   `TEST_CHANNEL_POLL_BACKOFF_MS` default 250 ms) before the poll is considered failed.
   `ctx` is a per-poll context the **watcher** resolves and adapters read only if
   they need it — today only the GitHub adapter does, for the set of PR numbers
   ZIBBY itself opened (see below). It is optional by design: an adapter that does
   not care about it is unchanged, and a failure to resolve it must degrade the
   poll's scope, never fail the poll.
2. Sanitize inbound text (`sanitizeInbound`)
3. Persist new items into `ChannelItemStore` (state `new`)
4. Advance the cursor (offset of the last processed item) — **after**
   persistence, not before (crash-safety: a re-poll is safe thanks to
   dedup-by-id)
5. Hand each new item to `ChannelTriageFlowService.handle()` (when bound)
6. Write a `channel-item` entry to the activity log

### Per-integration isolation

Each integration runs in its own trace scope and try/catch — one failing
integration never blocks the others' polling.

### Retry & failure surfacing

If a poll still fails after exhausting its retry budget, the integration is
marked `status: "error"` with `lastError`, **and** an `integration-retry-exhausted`
activity entry is recorded — a persistently failing channel must be visible in
the briefing, never silently stamped only on the integration record (M8 "never
fails silently").

## AdapterRegistry

**File:** `apps/api/src/channels/adapters/adapter-registry.ts`

Maps `integration.type` to a concrete adapter implementation.

### The default scope every adapter must implement: "mine and mentions"

A new adapter does **not** ingest everything its remote can see. The ceiling is the
operator's own work — assigned to / reported by / watched by them — plus messages
that explicitly `@`-mention them.

How close to that ceiling an adapter sits follows from its **unit**, and the two
below differ on purpose: GitHub's unit is the whole thread, so it went
mentions-only; Jira's unit is the individual comment, so the wider owner scope is
safe. Prefer a conversational unit (something a person wrote and may expect an
answer to) over an object-state change (an issue being created, a field edited) —
drafting a reply to the latter is meaningless by construction, and was the source
of a 32-approval pile-up on `shoptet-dev-rel-jira` in August 2026.

Remote-side filtering is an optimization, not the contract: where the remote can
express the scope, use it; where it cannot, fetch wider and filter in the adapter.
The ingested set must come out the same either way.

Full rationale: `apps/api/src/channels/README.md`.

### No filler drafts

There is no generic fallback reply text. When no concrete answer can be produced,
the flow parks **no** `channel-reply` approval — the item surfaces as notify-only
and the operator answers it themselves. A courtesy phrase behind an approval costs
a decision and sends noise under the operator's name; an approval queue is only
worth reading if every row is a real answer awaiting a yes. Binds every channel.

A reply's Autonomy place (`ChannelTriageFlowService.autonomyLocation`) is the item's project
with its company and the project's own team (project > team > company), else the account's
company; see `docs/api/autopilot.md`.

### Email adapter (IMAP)

- Library: `imapflow`
- Poll: IMAP FETCH of messages with UID > cursor (`${cursor+1}:*`), capped at
  **50 messages per poll** (`MAX_MESSAGES_PER_POLL`) — a backlog drains in
  batches, and the cursor only ever moves forward.
- Cursor = UID of the last processed email
- **Initial sync = "from now on"**: on first enable (no cursor yet) the adapter
  does NOT drain the whole mailbox history — it only finds the highest existing
  UID (`*`) and sets the cursor there, ingesting **0 items**. Only emails
  received AFTER the integration was connected get processed. (Without this, an
  empty cursor would mean range `1:*` — the entire mailbox through triage, a
  runaway.)
- Returns `ChannelItem[]` with `from`, `subject`, `text` (stripped)

### Slack adapter

- Needs a Slack **user** token (`xoxp-…`; user scopes `im:history`,
  `mpim:history`, `channels:history`, `groups:history`, `search:read`,
  `chat:write`, `users:read`). `test()` rejects a bot token. Replies post as the
  operator.
- Scope = "mine and mentions": every human message in the operator's IMs/MPIMs
  (`users.conversations` + `conversations.history`, at most 50 conversations,
  swept at most every 2 min for the rate limit) plus explicit `<@operator>`
  mentions anywhere (`search.messages`, every tick). `config.channels` is an
  optional allowlist for the mention leg only.
- Cursor = the DM leg's high-water `ts` (advances only on a DM sweep); the
  mention leg re-reads 15 min behind it for search index lag — the item store
  dedups by id. First poll (no cursor) looks back 24 h.
- Returns `ChannelItem[]` with `user`, `text`, `channel`
- `url`: search matches carry their own permalink; DMs get a best-effort
  `chat.getPermalink` call per newly ingested message — a failed lookup just
  omits `url`, never fails the poll.
- Outbound for the goal engine's `message` (`AdapterRegistry.slackOutbound()`, refused in the
  fake-channel mode): `userInfo(creds, userId)` (`users.info`; `null` for an unknown, hidden,
  deleted or bot user) and `postMessage(creds, userId, text)` (`chat.postMessage` with the user
  id as `channel`, so Slack opens the DM; returns the DM's `channel` and `ts`; throws on any
  Slack error). Unverified live: opening a DM with a user token may need `im:write`.
- Replies to such a DM: the DM leg ingests top-level DM messages, so the goal sees them. A
  reply inside the message's thread (or an unmentioned channel-thread reply) is NOT ingested.

### Jira adapter

- Poll: REST `search` (JQL `project = KEY`/custom `jql` + `updated >= cursor`), Basic
  auth `email:apiToken`. The JQL stays **broad** — mine-and-mentions scope is applied
  in-process, not in the query, because this instance's comment index doesn't work
  (`comment ~ currentUser()` / `comment IS NOT EMPTY` both return 0 against issues
  that demonstrably have comments).
- **Unit is the individual comment, not the issue** (see "mine and mentions" above):
  one `InboundMessage` per comment that is either on an issue the operator owns
  (assignee, reporter, or watcher) or that `@`-mentions them — never a comment the
  operator wrote themselves. Polling every issue update produced one inbound item per
  touch regardless of relevance (the 32-approval pile-up referenced above); this is
  the fix.
- Cursor = the most recent issue `updated`, independent of which comments qualified.
  id = `jira-<KEY>-c<commentId>`; `externalRef.messageId` stays the **issue key**
  (unchanged — `send()` replies by posting a comment on the issue, not on a comment).
- **Initial sync = "from now on"** (same contract as the email adapter): a fresh
  integration (no persisted cursor) seeds the cursor to the newest `updated` seen and
  ingests **0** items on that first poll, rather than draining every qualifying
  comment on every matching issue.
- **Comment-age filter:** a comment older than the cursor is skipped even on an issue
  that re-enters the poll window for an unrelated reason (a label edit, a
  transition) — dedup-by-id only protects comments already stored, not the ones an
  unrelated touch drags back through the mine-and-mentions filter for the first time.
  A 2-minute slack window guards the boundary against JQL's minute-precision cursor.
- `text` = summary + **comment body first, issue description second** — truncated to
  `MAX_INBOUND_CHARS` (4000, `shared/text/untrusted-envelope.ts`), the cap the
  downstream `sanitizeInbound()` (`channel-watcher.service.ts`) actually enforces on
  stored text, cutting from the **end**. Both halves of the fix matter together: the
  comment claims its truncation budget first, AND sits first in the text, so a tail
  cut always eats the description, never the question. (Budgeting against the looser
  `ChannelItemSchema.text` cap of 4500 previously let content past char 4000 survive
  the adapter only to be silently cut by `sanitizeInbound` before the schema ever saw
  it — losing the comment entirely when the description ran long.)
- `url` (Phase 127): `${baseUrl}/browse/${key}?focusedCommentId=<commentId>` — built
  from data already in hand, no extra request.
- Send: adds a comment on the issue (`/rest/api/3/issue/{key}/comment`)
- **Create ("creates a Jira task"):** `createIssue` (POST `/rest/api/3/issue`)
  follows the `jiraIssue` autonomy row (`jira.create_issue`) at the item's project, else the
  root: `JiraIssueFlowService.file` creates nothing on `deny` (recorded), parks on `ask` and
  creates at once on `allow`/`notify` (an `autopilot-action` activity, so it reaches the briefing).
  `JiraIssueFlowService` is a `ResumableRunner`: `propose` parks a `jira-issue`
  approval; the parked create only runs on `resume` (approve). The operator's own
  `POST` below always parks. Endpoint
  `POST /api/channels/integrations/:id/jira-issue` → `202 {approvalId}`.
- Bug reports detected on any channel can also be auto-filed as a Jira issue
  (`ChannelTriageFlowService.maybeFileJiraBug`) — best-effort against the
  operator's first enabled Jira integration, through `JiraIssueFlowService.file`, i.e.
  the `jiraIssue` row decides (see Create above). It is skipped for Jira items and for
  text that already names a Jira key (`<projectKey>-<n>`) — no duplicates. The
  approval's `detail` is an enrichment envelope whose `message` preview carries
  the full issue description, so the operator sees what they approve.

### GitHub adapter

**Which repo.** An account stores no repo: the watcher polls the
distinct repos of the projects the account serves, each resolved from the project's
`gitRemote` (`githubRepoFor`), with a cursor per repo (the `repos` map of the
account's `cursor.json`). A failing
repo doesn't stop the others. A reply goes to the item's own repo
(`externalRef.channel`). Scope per repo is the same
"mine and mentions" set below.

**What gets ingested — and what deliberately doesn't.** On a repo the operator works
on professionally, "everything touching me" is far too much: the inbox filled with
threads the operator was never addressed in. The adapter ingests the union of the
sets below, and nothing else:

1. **Threads that explicitly @-mention the operator** — `q=repo:{repo} is:open mentions:{username}`,
   incremental via the cursor.
2. **Issues/PRs assigned to the operator** — `assignee:{username}`. Dropped in phase 126a
   as too leaky, then restored by the operator.
3. **PRs ZIBBY itself opened** — read directly by number.
4. **Opt-in `includeTeams`** — one more search leg per team,
   `team:{org}/{slug}` (an explicit `@org/team` mention; review requests are the Pull
   Requests widget's, not a channel's), for the operator's teams in the repo owner's org only. Teams are discovered
   via `GET /user/teams`, which needs the token's `read:org` scope and is cached for an
   hour. If the token lacks the scope the poll stays personal-only and the watcher logs
   a warn; a transient failure fails the poll so it retries.

Never a team's whole visible activity. `InboxIssuesService` (the live Issues widget) is not a
channel and answers a different question: it lists the issues assigned to the operator.
Do not "fix" it to match this adapter.

Set 3 does **not** use `author:{username}`. ZIBBY opens PRs with the operator's
credentials, so `author:` cannot tell a ZIBBY PR from one the operator opened by hand.
The authoritative answer is ZIBBY's own record — `ZibbyPrLocator.numbersFor(projectId)`,
which unions the artifact registry (kind `pr`) with directed tasks' `outcome.pr.url`,
and which `ReviewCommentFetcher` already uses for precisely this purpose. The watcher
resolves it and passes it in via `poll()`'s `ctx` (above); the adapter never reaches
for storage itself.

- Cursor = the most recent `updated_at`; id = `gh-<repo>-<issue|pr>-<n>`,
  `externalRef.messageId` = the number
- All sets are deduped by issue number, then filtered by `streams`
- Send: a comment (`/repos/{repo}/issues/{n}/comments`)
- `listAll()` (`/repos/{owner}/{name}/issues?since=cursor`, no scoping) survives only
  for a config with no `username` — which `GitHubConfigSchema` no longer permits. It is
  unreachable in practice; left in place rather than deleted as a drive-by.
- `url` (Phase 127): `https://github.com/{repo}/{issues|pull}/{n}` — built from
  data already in hand, no extra request.

**Connection test metadata.** The GitHub connection test reads two response headers of the call it
already makes: the token's expiry (`tokenExpiresAt`) and, for classic tokens, `x-oauth-scopes`
(`tokenScopes`: scope names only; an empty header is `[]`, a missing header — fine-grained tokens — leaves
the field unknown). No token value is stored or returned. See `docs/api/integrations.md`.

### GitLab adapter

`gitlab.adapter.ts`, over the `glab` CLI via `GitlabClient` (no stored credential). Same
contract as the GitHub adapter: a first poll seeds the cursor to now and ingests nothing;
later polls fetch what changed (`updated_after`, every list call `--paginate`d so a full page
never hides the rest), the cursor advances to the newest `updated_at`. An account is polled once per distinct repo of
the projects it serves (`ResolvedProjectService.gitlabRepoTargets`, the sibling of
`githubRepoTargets`: the project's `gitRemote` path, only when its host equals `config.host`),
each with its own cursor. Scope is "mine and mentions" for `config.username`:

- `issues` stream: open issues assigned to or authored by the user.
- `pulls` stream: open merge requests where the user is author, assignee or reviewer.
- mentions: the user's pending todos with action `mentioned` / `directly_addressed` whose
  project is this repo, each routed to the issues/pulls stream by its target type.

Ids are `gl-<repo with / as ->-issue|mr-<iid>` (issue and MR iids are separate sequences,
so the id carries the split); `externalRef` is `{ channel: <repo path>, messageId: <iid> }`;
`url` is the GitLab web URL. A failing todos read (other than HTTP 429) degrades to a `notes`
entry and issues/MRs still ingest; any other failure throws to the watcher's retry/backoff
(the cursor does not advance). A reply posts a note on the issue or MR
(`POST projects/:id/{issues|merge_requests}/:iid/notes`).

### Google Calendar adapter

- Auth: **service account** — an SA JSON key signs a short-lived RS256 JWT,
  exchanged at `oauth2.googleapis.com/token` for an access token (no client
  secret, no expiring refresh token — well suited to a heartbeat). The operator
  shares their calendar with the SA's email (no domain-wide delegation needed
  for a personal calendar).
- Poll: `GET /calendar/v3/calendars/{calendarId}/events` with
  `timeMin=now`..`timeMax=now+lookaheadDays`, `singleEvents=true&orderBy=startTime`;
  incremental via `updatedMin=cursor` (`syncToken` is incompatible with filters).
  Cancelled events (`status=cancelled`) are skipped.
- Cursor = the most recent `updated`; id = `gcal-<eventId>`,
  `externalRef.messageId` = the event id.
- **Read-only:** the adapter is marked `readOnly` — it has no reply surface.
  Calendar items are never dispatched or replied to; the triage flow instead
  records them as `channel-noted` (see below).
- Config (`CalendarConfig`): `calendarId` (default `primary`), `lookaheadDays`
  (default 14).

## ChannelItemStore

**File:** `apps/api/src/channels/channel-item.store.ts`

Persistent state of every inbound item:

```typescript
type ChannelItemState =
  | "new" // freshly received, awaiting triage
  | "triaged" // classified
  | "handled" // acted on
  | "ignored" // deliberately skipped
  | "approval-pending" // a reply draft is awaiting approval
  | "replied"; // reply sent
```

Stored at `<data>/channels/<integrationId>-<itemId>.json`.

## SourceLinkBackfillService (Phase 127 follow-up)

**File:** `apps/api/src/channels/source-link-backfill.service.ts`

Phase 127 stamps `ChannelItem.url` / `Approval.sourceUrl` only going forward — at ingest
time and at approval-parking time. That left every record written before the code shipped
without a link, which doesn't satisfy the TODO's "vždy" (always). This service is a
one-shot, idempotent `OnModuleInit` sweep (mirrors `OwnerBackfillService`'s pattern: a
per-entity try/catch, atomic writes via each store's own `update`, never fatal to boot)
that closes the gap for the two kinds where the URL is cheaply re-derivable after the fact:

1. **Items**: every `ChannelItem` missing `url` with `kind: "jira"`, `"github"` or `"gitlab"` gets
   one derived from data already on disk — `externalRef.messageId` (the issue key/number)
   plus the owning integration's non-secret `config` (`baseUrl` / `repo`) — no extra network
   call. GitHub always uses `/issues/<n>` (GitHub redirects to `/pull/<n>` when it's
   actually a PR), since the stored item doesn't retain the `isPr` distinction the adapter
   had at ingest time. GitLab uses `/-/issues/<n>` or `/-/merge_requests/<n>`, told apart by
   the adapter's `-issue-`/`-mr-` id suffix; a host or path failing `isGitlabShape` gets no url.
2. **Approvals**: every still-`pending`, `kind: "channel"` approval missing `sourceUrl` is
   resolved back to its item via the `<integrationId>/<itemId>` `runId` convention (the
   same split `ChannelTriageFlowService.itemFromRef` uses) and, if that item now has a
   `url`, copies it across via `ApprovalsService.patchSourceUrl(id, url)` (see
   `docs/api/approvals.md`).

**Slack is NOT backfilled.** A permalink can only be _fetched live_ via
`chat.getPermalink`; there's nothing on a stored item to reconstruct it from. Backfilling
Slack would mean replaying that live call for every historical message — the exact
per-item API cost the ingest-time design kept off this path. Old Slack items get a link
only once naturally re-ingested by the adapter.

Runs on every boot; already-linked records are skipped, so it converges to a no-op once the
fleet is caught up.

## ChannelTriageFlowService

**File:** `apps/api/src/channels/channel-triage-flow.service.ts`

Implements the `ChannelTriageFlow` interface and is also the kind-`"channel"`
`ResumableRunner` (registered with `ApprovalsService` at startup).

The flow runs in **two stages**, split by the reply research. Research reads a
repository and takes minutes, so the tier decision cannot happen until it is
done — deciding earlier would let Tier 2 fire with nothing to send.

### Stage 1 — `handle(item)`

0. A GitHub **pull request** skips triage entirely and is noted `handled` — a PR
   is an artifact of work described elsewhere, never a bug/question/request.
1. Classify the item (actionable / informational / spam / question)
2. Attribute it to a project and flag a VIP sender (`vip: true`, a notification
   marker only). Replies are governed solely by the `autoCommunicate` capability and
   the `channelReply` / `email` autonomy actions — there is no per-project policy
3. Act only on what needs no draft:
   - **Tier 1** (actionable, `mandate.dispatch`) — silent processing; dispatched
     through the normal task scheduler and reconciled back onto the item once the
     run finishes
   - a `bug` verdict additionally files a **gated** Jira issue (`propose` only
     parks an approval)
4. Everything reply-bearing stops at state **`needs-draft`** — the waiting room.
   No approval record is created, which is what makes the deferral safe: an item
   in `needs-draft` is not sendable by any path.
5. Write to the activity log (`channel-triage`)

### Stage 2 — `parkOrSurface(item, verdict, draft)`

Called by `ReplyDraftSweeperService` once research finishes, **never** from
`handle()`. Only here is the tier decided, and only against a finished draft:

- **`draft === null`** → the item is surfaced (`triaged`) with **no approval at
  all** and a `channel-needs-attention` activity line. No courtesy phrase is ever
  substituted (see _No filler drafts_).
- **Tier 2**, or a Comms-**graduated** Tier 3 (confident), with
  `mandate.reply` on and the `channel-reply` gate (the floor at the item's place; an email reply
  also evaluates `send_email`, the stricter wins) resolving below `ask` → send
  the researched reply and persist it. `deny` ignores the item; `ask` parks.
  Never while ZIBBY is paused, and never when the item's project was not chosen by the
  account's routing rules (the text matcher picked it from the sender's own message, or the
  account is unreadable): the sender would have chosen which repo the researcher read, so
  that draft always parks for the operator and ZIBBY does not auto-approve it either
  (security audit lead 12).
- otherwise → park a kind-`channel` approval carrying the researched draft
  (`channel-approval`), which the operator approves to send or rejects to ignore.

A triager-proposed `suggestedReply` is **stripped** on the way into
`needs-draft`: the triager classifies from the message text alone, so anything it
suggests is a guess. Only `ReplyDraftService`'s researched answer is ever written
back as a draft, and `resume()` fails closed if an approved item has none.

### Read-only adapters: noted, not acted on

An item from a read-only adapter (currently only Google Calendar) has no reply
surface at all. Rather than being dispatched, replied to, or parked, it is
recorded once as `channel-noted` and left there — a distinct outcome from both
the act-by-tier path and the notify-only path below.

### Email = notify-only (no autonomous action)

Inbound email is **notify-only** (`NOTIFY_ONLY_KINDS`): ZIBBY never dispatches a
run, files a Jira issue, or replies for it. Instead it only decides whether the
item needs the operator (a reply or a decision), and if so **surfaces** it as a
one-line summary on the overview ("Needs your attention") linking back to the
original in Gmail. A mailbox is a firehose — the gate belongs to the human
(autonomy contract: surface and wait).

- **Relevant** (`actionable` && category ≠ `other`) → state `triaged`, no
  approval, with `triage.summary` for the overview card.
- **Bulk/transactional** (newsletters, receipts, delivery notices, login
  alerts — the triager marks these `actionable:false` / `other`) → state
  `ignored`, silent.
- **Degraded triage** (the LLM router failed, e.g. OVERQUOTA → keyword fallback
  only) → the item ALWAYS surfaces (fail-safe: a visible "maybe not important"
  beats a silently lost item).

Summary + relevance are produced by the Haiku triager (`claude-cli-triager.ts`);
`TriageService.triageDetailed` also returns a `degraded` flag. Slack/Jira/GitHub
keep the normal act-by-tier behavior.

**Dismiss:** the operator clears a surfaced summary via
`POST /api/channels/items/:id/dismiss` → `triaged` → `ignored` (the only
client-driven write; it can't fake a verdict, only retire a surfaced item).

**Project attribution:** an item is attributed through the account's served projects (company first, then the
operator's personal github/gitlab/jira/sentry accounts); the text/name heuristic
`matchProject` is the fallback for accounts that serve no single project (personal mail/calendar
stay visible, unattributed and notify-only when nothing matches).
Phase 128: for an account whose served projects have an
`integrationRouting` rule for, the rules alone decide (`matchRouting` over the item's
Jira key/components/labels, GitHub repo or Slack channel); 0 or ≥2 matches leave the
item unattributed and notify-only (no dispatch, no reply draft). A `jql` rule is judged
on its other fields only in triage, so a jql-only rule never matches there.
`projectId` rides into `createTask` as a server-derived label (never
authorization — Law 4). Channel-triage's `createTask` call also stamps
`source: "channel"` (ZB-04a / O-18) — server-derived, never client-asserted, matching
the `projectId` posture above. See [tasks.md](./tasks.md) → _Parent/subtask read model_
for the full `source` taxonomy.

### `sweepOutcomes()`

Walks items in state `handled` that carry a `taskId` and copies the finished
task's terminal outcome back onto the item.

### `sweepDrafts()`

Delegates to `ReplyDraftSweeperService` (resolved lazily through the
`REPLY_DRAFT_SWEEPER` token — the sweeper depends on this service, so injecting
it directly would be a DI cycle). Absent, it is a no-op. The watcher calls this
detached and never awaits it — see _One tick_.

## ReplyDraftSweeperService

**File:** `apps/api/src/channels/reply-draft/reply-draft-sweeper.service.ts`

One pass per watcher tick over the `needs-draft` backlog, mirroring the
`sweepOutcomes()` pattern — bounded, idempotent, and never throwing:

- **at most 2 items per sweep**, so a busy backlog cannot fork a process storm
- `draftResearch.status = "pending"` is written **before** the child spawns. That
  is the in-flight lock: a research taking minutes is skipped by the next tick
  rather than double-spawned.
- a `pending` marker older than **15 minutes** is treated as a crashed research
  and retried
- **2 attempts**. A first `null` just re-queues the item; once the budget is
  spent the item goes to `parkOrSurface(item, verdict, null)` — surfaced for the
  operator, not retried forever.
- on success the researched string goes to `parkOrSurface(item, verdict, draft)`,
  which owns every tier/gate decision from there.
- the item is re-read at **both ends** of a research — before the lock write and
  after the draft returns — and the work is discarded unless it is still
  `needs-draft`. `POST /items/:id/dismiss` accepts any state, and the sweeper's
  snapshot is minutes old (the candidate list ages while earlier candidates
  research), so without both doors a dismissed item would be resurrected and could
  still be auto-replied to. The post-research door alone is not enough: it would
  read a resurrection the pre-lock write had just caused.
- terminal `draftResearch` statuses (`ok`, and `failed` at the cap) are persisted
  **by** the hand-off, not before it — every terminal branch of `parkOrSurface`
  spreads the item into its own write. `isReady` never retries a terminal marker,
  so writing one ahead of a throwing `parkOrSurface` (deleted integration, missing
  credentials, approvals down) would strand the item with neither an approval nor a
  surface. Left on its pending lock instead, the 15-minute staleness path retries it.

`needs-draft` items count as **in flight** for the briefing (`watching`), never
as a "needs you" decision — there is nothing for the operator to decide yet.

## ReplyDraftService — researched replies

**File:** `apps/api/src/channels/reply-draft/reply-draft.service.ts`

`research(item): Promise<string | null>` produces the concrete answer a reply
draft is allowed to carry. It resolves the item's project to a local repo
(`ProjectsStorageService.list()` + `ProjectLocalService.resolveForRun()`) and
spawns a one-shot (`spawnOneShot`: `claude -p`, or `opencode run` when the engine is
opencode, A32) **inside that repo** so a question like "how does X work?" is answered
from the code rather than guessed. On opencode the same grant is the `read-cwd`
profile: read/list/glob/grep only, `external_directory` denied (a path outside the
repo is refused, verified live), fail-closed on an `error` event — see
[ai-engines.md](./ai-engines.md#one-shot-calls-a32).

It returns `null` on **every** no-answer path — the `NO_ANSWER` security, a
timeout, a spawn failure, empty output, a missing `projectId`, an unresolvable
repo. `null` means notify-only; it never degrades into a courtesy phrase (see
_No filler drafts_ above).

### Security posture of the research pass

The prompt carries **untrusted inbound text** (a Jira comment) into a process
running inside the operator's own repo, so the tool grant is the security
boundary, not a convenience setting. The spawn is scoped to:

```
--permission-mode dontAsk
--allowedTools Read(<cwd>/**) Grep(<cwd>/**) Glob(<cwd>/**)
--disallowedTools Bash WebFetch WebSearch Write Edit Agent
--safe-mode
```

Verified empirically against Claude CLI 2.1.245, with a control run proving the
scoping is what closes the hole:

- Out-of-repo `Grep`/`Read`, `../` traversal, and **symlinks pointing outside
  the repo** (file _and_ directory) are all denied — the CLI matches on
  realpath, not on path text.
- In-repo `Read`/`Grep` still succeed, so legitimate research is intact.
- The same argv with an **unscoped** `--allowedTools Read Grep Glob` leaks a
  credential from outside the repo verbatim into the result body. That is the
  threat model: crafted comment → secret in the draft → operator approves →
  posted under their own name.
- An unknown flag on a future CLI fails **closed** (exit 1 → rejected spawn →
  `null` → notify-only).

Two properties are easy to get wrong and worth stating explicitly:

- `--disallowedTools` is **load-bearing, not belt-and-suspenders.** The CLI's
  own denial text coaches the model to route around a block "using other tools
  … e.g. using `head`"; only denying `Bash` closes that.
- Under `dontAsk`, `--allowedTools` is a **permission list, not a toolset
  filter.** Tools absent from it are still present and must be denied by name.

**When adding a tool to this call site, deny by default.** The researcher needs
to read one repo and nothing else.

## Mandate system

**File:** `apps/api/src/mandate/mandate.storage.service.ts`

`Mandate` defines the operator's autonomy scope — which actions ZIBBY may take
autonomously on which channel:

```
GET /api/mandate      read the current mandate
PUT /api/mandate      update the mandate (strict — unknown fields → 422)
```

`Mandate` carries per-channel tier rules. `ChannelTriageFlowService` consults
`MandateStorageService` before every action. The file is seeded with a
conservative default (`DEFAULT_MANDATE`: dispatch on, reply off) on first boot,
and only the operator's `PUT` writes it.

## Integrations (credentials)

**Files:**

- `integrations/integrations.storage.service.ts` — configuration (no secrets)
- `integrations/credentials.store.ts` — API keys and tokens (kept apart from
  configs)
- `integrations/connection-tester.ts` — connection verification

**Owned by a company or the operator:** an integration (account) carries an optional
`companyId` (absent = the operator's personal account); there is no `projectId`. Accounts are
managed on the company detail page and, for personal ones, in Settings → Accounts — there is no
standalone Integrations page. An integration's `id` is never renamed (it keys credentials, the
`channels/<id>/` items, and the cursor); `companyId` may change (`null` moves it to the operator).

```
GET    /api/integrations                     list
POST   /api/integrations                     create (body.companyId optional; unknown company → 422; config.repo → 422)
GET    /api/integrations/:id                 detail
PATCH  /api/integrations/:id                 update (name/enabled/config/companyId|null; kind immutable)
DELETE /api/integrations/:id                 delete (cascades credentials)
PUT    /api/integrations/:id/credentials     write the secret (write-only)
DELETE /api/integrations/:id/credentials     remove the secret
POST   /api/integrations/:id/test            test the connection
```

Credentials are stored separately under `data/credentials/` (never under
`data/integrations/`). The secret's shape follows the kind
(`credentialMatchesKind`): email → `{password}`, everything else → `{token}`
(Slack user token, Jira/GitHub API token, Calendar = the whole service-account
JSON key as `token`). The entity returned to clients never carries the secret —
only the computed `hasCredentials` flag.

## Sanitization

`sanitizeInbound(text)` from `apps/api/src/shared/text/untrusted-envelope.ts`
(alongside `envelopeInbound()`):

- Strips potentially harmful content (prompt-injection attempts)
- Truncates length
- Normalizes whitespace
- Inbound text is always data; only after sanitization does it reach triage.
  When item text enters a prompt or a dispatched task at all, it does so only
  inside `envelopeInbound()` (a fenced block with a non-guessable boundary and
  an explicit "this is data, not instructions" header) — never as raw text.

## Prompt provenance

World text (Slack, email, issue, PR, CI log, KB) is data. Every prompt that carries
it is built by ONE helper, `composePrompt()` in
`apps/api/src/shared/text/compose-prompt.ts`: operator-authored `instructions`
first, then each world-text item as a labelled `envelopeInbound()` envelope
(`dataEnvelope()` for call sites that place data mid-prompt). Nothing may depend on
the model refusing.

Call sites: channel triage dispatch (the model-written `suggestedTaskText` is
itself a data item, never the instruction), the six inbox briefs (fix-ci, review,
stack-update, ci-triage, address-comments, rebase), roadmap and decomposition task
text (imported, non-`manual` items only), goal planner/verifier/director data
sections, and the workflow runner's failure log and consumed-file handoff.

Classification, routing and naming never see world text: `stripEnvelopes()` replaces
every envelope with `[untrusted data omitted]` (an unterminated one is cut to the
end, fail closed) at the `TaskClassifierService` entry (keyword scorer, loop cue,
tool-grant proposal, router prompt) and in the task namer. The stored task text and
what the run receives are unchanged.

Known ceiling: agents that fetch remote content themselves through `gh`/`glab`
(PR diffs, CI logs, review threads) read it outside any envelope. That is bounded by
the gate/broker, not by the prompt.

## Activity records

| Event                         | When                                                       |
| ----------------------------- | ---------------------------------------------------------- |
| `channel-item`                | A new item was received                                    |
| `channel-triage`              | An item was classified and its tier decided                |
| `channel-reply`               | A reply draft was prepared                                 |
| `channel-approval`            | A reply was approved (Tier 3)                              |
| `channel-ignored`             | An item was deliberately skipped                           |
| `channel-noted`               | A read-only adapter's item was recorded (no reply surface) |
| `channel-needs-attention`     | A notify-only item (email) surfaced for the operator       |
| `integration-retry-exhausted` | An integration's poll failed after exhausting its retries  |

A GitLab item (`…/-/merge_requests/N`) is noted without triage exactly like a GitHub pull request, and GitLab items route implicitly by the projects' `gitRemote` host (the integration's host) plus full, possibly nested, path; no match falls back to the text matcher.

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->
