# Downloads

Downloads files from file hosters into any folder the API process can write to (home, a mounted volume such as a NAS share, a temp dir). The operator's own add
(the downloads page, the collector, an interactive chat turn) goes straight to the end of the queue. What ZIBBY adds on
its own (a run, a remote chat turn) is only **proposed**; nothing of it is transferred until the operator approves it. Providers: Webshare.cz and FastShare.
In the web: the `downloads` chat card, `/work/downloads` and the approval sheet (`docs/web/overview.md`).

| Piece           | File                                                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------------------- |
| Contract        | `libs/contracts/src/downloads/` (`downloadsContract`)                                                           |
| Queue           | `apps/api/src/downloads/downloads.service.ts`                                                                   |
| Approval        | `apps/api/src/downloads/download-approval.service.ts`                                                           |
| Agent tools     | `apps/api/src/downloads/download-mcp-tools.ts`, `download-tools.service.ts`                                     |
| Transfer engine | `apps/api/src/downloads/transfer.ts`                                                                            |
| Network access  | `apps/api/src/downloads/download-http.ts`, `apps/api/src/shared/net/ssrf-guard.ts`                              |
| Names, folders  | `apps/api/src/downloads/destination.ts`                                                                         |
| Providers       | `apps/api/src/downloads/providers/` (`index.ts` is the list)                                                    |
| Torrent engine  | `apps/api/src/downloads/torrent/` (engine interface, WebTorrent adapter, path planner, torrent transfer)        |
| State           | `apps/api/src/downloads/downloads.store.ts`: `<data>/downloads/<batchId>.json`, hand-editable (see State files) |
| Accounts        | `apps/api/src/downloads/accounts/`; secrets in `<data>/download-credentials/`                                   |
| Link collector  | `apps/api/src/downloads/download-collector.*.ts`; links in `<data>/download-collector/collector.json`           |
| Clipboard watch | `apps/desktop/src/clipboardWatch.ts` (the desktop app), `downloads/clipboard-ingest.ts` (the API's check)       |

## Endpoints

- `GET /api/downloads/providers` (id, name, limits and `linkHosts`), `GET /api/downloads/search?provider=&q=` (404 unknown provider, 502 provider error).
- `GET /api/downloads/active` -> `{ active }`: files being resolved or transferred right now. The desktop app reads it
  (`apps/desktop/src/sleepBlocker.ts`, `updater/activeRuns.ts`): it keeps the Mac from suspending the app while
  `active > 0`, and the updater counts these files as busy runs, so an update never installs mid-transfer.
- `GET /api/downloads/batches?finished=` (newest first): every open batch (an undecided proposal, or one with a file
  queued, running, waiting, paused or needing the operator) plus the newest `finished` finished ones (default 20, at most
  200), so the live views do not carry the whole history; `GET /api/downloads/batches/:id`.
- `POST /api/downloads/batches` `{ urls, title?, destination? }` -> 201 (at most 50 links): the operator's add
  (`DownloadApprovalService.add`). The batch is started at once: every item is `queued` behind what was added before
  (or `failed` when the link is dead, protected or its name is refused), and one `download-batch` approval that is
  `approved` from the start is its start proof (see "Operator add"). 422 for an unsupported link, a refused folder, or
  when none of the links can be downloaded.
- `POST /api/downloads/batches/:id/cancel`, and per item
  `POST /api/downloads/batches/:id/items/:itemId/{pause,resume,cancel,retry}`.
- `GET /api/downloads/control` -> `{ stopped }` (also on a secondary instance, from the file) and
  `POST /api/downloads/control` `{ stopped }` -> 200 `{ stopped }`: the global stop / play of the whole queue
  (idempotent, 409 on a secondary instance). The flag is persisted in `<data>/downloads/queue.control.json`, so a stop
  survives a restart; it is not part of the system config, so neither settings nor the self-API can change it.

404 = unknown id, 409 = the state does not allow it. Every POST needs the operator token (401). `GET /api/events`
carries `{ scope: "downloads", batchId }` on every state change and at most once a second while bytes arrive; refetch
the batch.

There is **no start route** for a proposal: approving is the only way to start one, see below.

## Approval

`DownloadsService.propose()` (runs, remote chat turns) stores the batch and parks a `download-batch` approval (runId =
the batch id; the batch carries `approvalId` and `expiresAt`). `DownloadApprovalService` is its runner and the only
caller of `DownloadsService.start()`.

- **Approve**: `POST /api/approvals/:approvalId/approve` `{ selectedItemIds?, destination? }`. Both are checked before
  the decision is stored: an unknown item or a refused folder is a 422 and the approval stays pending. The selected
  items (absent = all proposed ones) are started once, the others are cancelled with `not-selected`.
- **Reject** cancels the batch (`rejected`). Cancelling a whole proposal rejects its approval in turn.
- **24 h** without a decision reject the approval and cancel the batch (`expired`); a late approve is a 409.
- A crash between the decision and its effect is finished at the next boot.
- No autonomy level covers the kind, and it can be neither answered nor revised.

**Operator add.** `DownloadApprovalService.add()` is the operator's own add: `POST /api/downloads/batches`, the
collector's `collector/batch` and the chat's `propose_downloads` in an interactive chat turn. It looks the links up
(`DownloadsService.createBatch`), then, right before the batch's first write, stores an approval that is `approved`
from the start (`ApprovalsService.recordOperatorApproval`: no `decidedBy`, no `approval-requested` activity, so no
"approval waiting" notice) and links it as the batch's `approvalId` (no `expiresAt`). Then it calls `start()` at once,
so the items get `acceptedAt` now and queue behind everything accepted before. The record is the durable start proof:
the boot revalidation keeps the batch, and a crash between the write and the start is finished at the next boot like
an approved proposal. An unsupported link or a refused folder throws before anything is written; when every link fails
its lookup the call is a 422, no approval is written and the batch stays as failed history; a failed start cancels the batch (`start-failed`)
and the call fails. Each operator add leaves one approved `download-batch` record in the approvals history.

**State files are claims, not facts.** The batch files and the approvals are plain JSON, and a run agent could try to
write them. Three layers: the agent sandbox makes `<data>/downloads` and the approvals dir read-only to agents
(`agentReadOnlyDirs()`, macOS; see `docs/api/runner.md`); at boot and on every reload of a hand edit (see "State
files") every batch is checked again
(`DownloadsService.revalidate`): the stored folder must pass the destination policy, an item with `acceptedAt` needs an
approved `download-batch` approval whose id is the batch's `approvalId` and whose `runId` is the batch, and every item's
name must survive `sanitizeFileName`, its link must belong to its provider and its `.part` and finished file must lie in
the batch folder. What fails is stored as `failed` without `acceptedAt` and never runs. An approved approval that is not
the one the batch parked closes the batch with `start-failed`. Not covered: without the sandbox (non-macOS or
`ZIBBY_AGENT_SANDBOX=0`) a process that writes both a batch and a matching approval file still passes, because the
approval files carry no signature.

The size is checked again when an item runs: a file that changed since the proposal fails with `file-changed`.

## Activity log

Kind `download-batch`, `refs.runRef` = the batch id: two entries per batch, plus one per problem file:

- Start (`refs.action: "downloads.start"`): `downloads.started` `{ count }`, or `downloads.startFailed` `{ message }`.
- End (`refs.action: "downloads.end"`), written once when every file of a started batch is `done`, `failed` or
  `cancelled`: `downloads.finished` `{ count }` (all done, `status: "done"`), `downloads.cancelled` `{ count }` (nothing
  done, nothing failed: the operator cancelled), `downloads.finishedCancelled` `{ done, cancelled }`,
  `downloads.finishedOneFailed` `{ done, message }` (exactly one failure, with its reason; a failure here is final, the
  automatic retries are used up), `downloads.finishedFailed` `{ done, failed }` and `downloads.finishedMixed`
  `{ done, failed, cancelled }`. Files never accepted (`not-selected`) are not counted.
- Per file (`refs.action: "downloads.item"`, `refs.itemId` = the item id, `refs.status` = its state):
  `downloads.itemFailed` `{ name, message, reason }` when a file fails for good (after its automatic retries, or a
  non-retryable error), and `downloads.itemNeedsOperator` when it needs the operator. A retry that still waits records
  nothing, and neither does the boot revalidation. A file that fails its lookup in an operator add gets its entry at
  once (also when nothing of the add could start), so the row's error label always has an entry to link to. Proposals
  record no per-file entry before they are approved.

Once per end, also across restarts: `DownloadsService.claimEnd` stores `endRecordedAt` on the batch file before
`DownloadApprovalService` writes the entry (a crash in between loses the entry rather than doubling it). It runs on
every batch change, and at boot for batches that ended in the last hour without a claim, so older history is never
reported late. When a retry or resume reopens a claimed batch the claim is dropped, so its next end is recorded again.

## Link collector and clipboard watch

The operator can let the desktop app listen on the clipboard: a copied link of a supported service lands in the **link
collector** and waits there until the operator adds the collected links to downloads in bulk. Contract:
`downloadCollectorContract` (`libs/contracts/src/downloads/download-collector.contract.ts`).

- `systemConfig.downloadClipboardWatch` (default **off**) is the setting (Settings -> Runtime). Changing it needs the
  operator token (`SystemController.putConfig`, like the AI engine) and the self-API denies it (`denyPaths`), so neither
  an agent nor a chat can turn the watch on.
- `GET /api/downloads/collector` -> `{ entries, max }`. **Reads need the operator token too** (unlike the rest of
  downloads): the list is what the operator copied. 401 without it.
- `POST /api/downloads/collector/clipboard` `{ urls }` (at most 50) -> `{ added, duplicate, unsupported, full }`: only
  the desktop app calls it, with the desktop credential below. 409 while the watch is off or on a secondary instance.
- `POST /api/downloads/collector/links` `{ urls }` (at most 50) -> the same counts: the operator's paste in the app
  ("Přidat odkazy"), operator token, independent of the watch (409 only on a secondary instance). Entries get
  `source: "manual"`; dedupe, the 500 limit and the availability check are the same.
- `POST /api/downloads/collector/remove` `{ ids }`, `POST /api/downloads/collector/clear`: operator token, 409 on a
  secondary instance (reads work there, like the other downloads reads).
- `POST /api/downloads/collector/batch` `{ ids, title?, destination? }` (at most 50 ids) -> 201 batch: the operator's add,
  exactly like `POST /api/downloads/batches` (started at once, at the end of the queue; no agent limits apply), then the
  links leave the collector. They stay if the add fails (refused folder, nothing downloadable, failed start). If the add
  succeeds but the links cannot be removed from the file, the call still succeeds: those entries are hidden, cannot be
  added again, and leave the file with the next change (nothing is added twice).
  404 = an id is no longer collected, 409 = the same links are being proposed right now, 422 = like `createBatch`.
- **Packages, destinations, order, availability.** `GET /api/downloads/collector` is `{ entries, packages, max }`;
  `entries` are in download order (topmost first) and a package's links are kept together at its first link's position.
  An entry may carry `destination`, `packageId` and `available` (`true`/`false`/`null` = could not tell; absent = not
  checked yet); all are optional, so a `collector.json` from before still reads (packages are stored in the same file).
  Operator token, 404 a missing link/package, 409 on a secondary instance, 422 a refused folder (the same rules as
  `createBatch` destinations):
  `POST /api/downloads/collector/reorder` `{ ids }` (listed first, unlisted keep their order after them; an unknown id
  is a 404), `POST .../packages` `{ ids, name? }` (default "Balík N"), `PATCH .../packages/:id` `{ name?, destination? }`
  (`null` clears; the package's links follow), `POST .../move` `{ ids, packageId | null }` (links adopt the package's
  destination; a package without one clears the links' own), `POST .../destination` `{ ids, destination | null }`. A package left without links disappears.
  `collector/batch` with ids of one package defaults the batch title to the package name and the destination to its
  folder (else to the one folder all picked links share); an explicit `title`/`destination` wins. The web collector tab
  sends one `collector/batch` per group of picked links sharing an effective destination (the link's own, else its
  package's) and package, in displayed order, with that destination and the package name explicit; its toolbar folder
  applies only to links without an effective destination.
  Availability: the first time a link is listed or collected, its provider's `probe` runs in the background (8 s
  limit, never blocking the list): found = `true`, only "not found" = `false`, anything else (password-protected, non-public, errors, timeout) = `null`; asked once
  per link, at most 3 probes in flight.
- `GET /api/events` carries `{ scope: "downloads", collector: true }` when the collector changes (a signal without
  content; the web refetches the list). It does reveal the **timing** of a copied supported link to every holder of the
  instance token (no link, no count of content), which is the same audience that can already read the other
  `downloads` events.

**What is collected.** Each link must be `https`, carry no user name or password, be at most 2048 characters and be
matched by some provider's `matches()`: the provider registry decides, never a list of sites, so a new provider is picked
up by adding it to `providers/index.ts` (it must also declare `linkHosts`, see below). Entries are
`{ id, url, providerId, capturedAt, source: "clipboard" | "manual" }`. A link is a duplicate when it names the same file as one already collected or as an item that is not finished
(proposed, queued, running, waiting, paused, needs-operator): compared as `providerId:key` with the provider's optional
`canonicalKey(url)` (Webshare: the file ident, from `/file/<ident>` or `#/file/<ident>`, any slug, `www.`; FastShare: the
numeric or hex file id on `.cloud`, `.live` or `.cz`), else by the normalized URL (host without `www.`, no trailing slash,
query and fragment kept). At 500 entries new links are **refused** (`full`), nothing collected is dropped: the desktop
does not mark that clipboard text as handled but asks again after 30 s, doubling up to 10 min, until the text changes or
room appears, and the page shows `n / max` with a warning. `collector.json` is read entry by entry (an invalid entry is
skipped); an unparsable file is renamed to `collector.json.bad-<timestamp>` before the next write, a partly invalid one is
copied there, and a read error other than a missing file fails the call instead of reading as empty (so it is never
overwritten). The API answers with counts, never with the refused text, and never logs a link.

**Where the clipboard is read: the desktop app only** (`apps/desktop/src/clipboardWatch.ts`, Electron
`clipboard.readText()`), because the web cannot read the clipboard in the background. Local mode only: remote mode has
no API of its own to hand links to, and nothing is sent to a remote instance.

- Once a second, and only while the setting is on (the desktop re-reads it from `GET /api/system/config` every 10 s, and
  at once when the web saves the config (`PUT /api/system/config` on the app's session) or an app window gets focus). A
  change made by another client (a second browser, the API directly) is seen after at most 10 s, the remaining lag.
  While it is off the clipboard is not read at all.
- Only when the text changed, compared by SHA-256: the previous text is never kept. What was on the clipboard when the
  watch came on is not collected.
- **Privacy: text that is not a supported link never leaves the desktop process.** The desktop gets each provider's
  `linkHosts` from `GET /api/downloads/providers` and finds every `https://` link in the text (plain, Markdown `[x](link)`, `<a href>`, after a label such as `text:link`;
  trailing punctuation, quotes, `*` and an unbalanced closing bracket are trimmed, a balanced pair like `Film_(2020).mkv`
  stays) and keeps only those whose host is one of them (at most 50 per paste, text over 100 000 characters is not
  looked at). The API receives a list, it does no extraction of its own; everything else is dropped on the spot and is not stored,
  sent or logged. The API's providers still decide what is really supported. A failed send is tried again on the next
  poll, three times at most per clipboard text (the count restarts with every new text). A clipboard that cannot be read is
  skipped silently at that poll (no error text is logged, it may quote the clipboard).
- Tests use a mocked clipboard (`readText`), never the system one.

**Who may add: the desktop's own credential.** The operator token is not the desktop's (it never sees it), and the
instance token is too widely held to prove "this is the desktop": the loopback self-API client sends it, the web
carries it, and a process that can read `~/.config/zibby/instance-token` has it, which includes any agent when the
sandbox is off (non-macOS, `ZIBBY_AGENT_SANDBOX=0`) and the operator's own interactive chat session. So adding needs a
second credential, `x-zibby-clipboard-token`, that only the desktop process holds:

1. At every launch the desktop generates 32 random bytes (`createClipboardSecret`) and keeps the hex in memory.
2. It starts the API it spawns with only the SHA-256 of it in `ZIBBY_CLIPBOARD_INGEST_HASH`. The API compares the
   SHA-256 of the presented header against it, timing-safe (`hasClipboardCredential`). Reading the API's environment,
   its process list or its files yields the hash, which is not a credential.
3. `agentBaseEnv()` strips the variable from every agent process anyway. An API the desktop did not start (dev server,
   headless, remote) has no hash and the route answers 401 to everyone.

Together with the instance token the global guard already demands, a clipboard add needs both. A refused add is logged
(without content, at most once a minute). Agents cannot reach the collector any other way either: the `downloadCollector` router is on the
self-API deny list (`DENIED_ROUTERS`, which also fails the build of any allowlist naming it), no chat or run MCP tool
touches it, every other route needs the operator token, and `<data>/download-collector` is one of `storedSecretDirs()`:
the sandbox denies agents **reading and writing** it (the links stay private, and nothing can be injected by file). The
file is deliberately not in `<data>/downloads`, which agents may read and whose store scans every `*.json` there.
Collected links are inert anyway: only the operator token adds them to downloads.

Not covered: without the sandbox a process of the same OS user can read the collector file, and the operator's own
interactive chat session (outside the autonomy contract) is the operator.

## Agent tools

`search_downloads {provider?, query}`, `propose_downloads {items, title?, destination?}` and `list_downloads` are the
same on the chat server (`zibby`) and the run server (`zibby-run`, only with a verified run id). They search, propose
and list; none of them approves, resumes or cancels. Two exceptions, both interactive turn only: in the operator's **interactive** chat turn
`propose_downloads` (name kept, so prompts and skills keep working) is the operator's add
(`DownloadToolsService.add` -> `DownloadApprovalService.add`): its description says it ADDS to the end of the queue,
and it starts at once. The chat MCP route decides this per request from the bearer token the guard accepted:
`ChatMcpAuthService.isInteractive` is true only for a turn token minted (or re-accepted after a restart, from the turn
record's own `profile`) for an `interactive` turn. The boot token, a remote turn's token (operator channel, briefing,
handoff) and an unknown or revoked token propose as before; the run server never adds. The interactive token lives in the
turn record and the turn's `--mcp-config` file, both under the chat dir (`storedSecretDirs()`: the sandbox denies
agents reading and writing it), so a remote turn or a run can neither read a live interactive token nor plant a turn
record with `profile: "interactive"` for the next boot. Not covered: without the sandbox (non-macOS or
`ZIBBY_AGENT_SANDBOX=0`) a process of the same OS user can read those files, like the instance token. File names are remote text, so they come back as one JSON row
per file inside the untrusted-data envelope. In the chat, `propose_downloads` also drops a `downloads` card
(`{ kind: "downloads", batchId }`). The `downloads` router is on the self-API's deny list.

**Limits on agent proposals** (`propose_downloads` of remote chat turns and of runs; the operator's own adds are
exempt). A
proposal costs up to 50 provider look-ups and an approval, so `DownloadsService.propose(…, agent)` refuses with a clear
message: more than 5 undecided proposals per requester (a run id, or `chat`; `batch.requestedBy`), more than 20 over all
requesters, the same set of links as one that is still pending, or more than 10 proposals per requester in 10 minutes.
Look-ups still running count, so parallel calls cannot slip past. The numbers are constants in
`libs/contracts/src/downloads/download.schema.ts`; no config or self-API route changes them.

In the same interactive turn (and only there; remote turns and the run server never get them) the chat server also
registers `control_downloads {action, batchId?, itemId?}` and `clear_downloads {what}` (`DownloadToolsService.control`
and `.clear`). They act on the operator's queue at once; the queue lives in the batch files. `control`: `pause` /
`resume` without ids is the global stop/play (`setStopped`); with `batchId` + `itemId` they pause/resume one file;
`cancel` with `batchId` + `itemId` cancels one file, with only `batchId` the whole batch; `skip` needs both ids. A
missing id or a refused state (409/404 in the service) comes back as an error text. **Skip** moves the file to the end
of the queue: a running attempt goes back to `queued`, a resumable part is kept. `clear_downloads {what: "queue"}`
cancels every unfinished file (they stay in the history); `{what: "history"}` deletes the files of all finished batches.

## State files (hand-editable)

The batch files are the source of truth for the queue, not the memory of the API:
`<data>/downloads/<batchId>.json`, one per batch, plus `queue.control.json` (`{ "stopped": false }`, the global stop).
Trimmed example:

```json
{
  "id": "dl_abc123",
  "destination": "/Users/op/Downloads",
  "items": [
    {
      "id": "1",
      "providerId": "webshare",
      "name": "a.zip",
      "size": 1048576,
      "state": "queued",
      "acceptedAt": "2026-12-18T10:00:00.000Z",
      "position": 1766052000000
    }
  ]
}
```

The primary instance watches the directory (debounced `fs.watch`, ~150 ms), so a hand edit takes effect without a
restart. What an edit does:

- Delete a batch file: its transfers stop, the parts are deleted, a pending approval is cancelled.
- Remove an item from `items`: that item stops (same). A batch must keep at least one item; to remove the last one,
  delete the file.
- Change `state` (e.g. to `paused` or `cancelled`): the item follows (a running transfer is stopped first).
- Reorder with `position` (a number): the lower runs first; without it the `acceptedAt` time in ms counts; equal
  positions keep the array order. A change of `position` alone does not interrupt a running transfer.
- Add files: write a new batch file whose items have `acceptedAt: null` (e.g. a copy of a finished batch with a new
  id, `state: "proposed"`, `path`/`finishedAt` null); it becomes a proposal and an approval is asked for, so it starts
  once approved (the copy's `approvalId`, `startedAt`, `expiresAt` and `endRecordedAt` are reset). Items added to an
  existing batch are refused (see below). The simpler way is the downloads page or the chat. Duplicate item ids make
  the file invalid.
- `restarts` (optional, on an item): every involuntary restart from zero that lost bytes (a non-resumable file whose
  transfer broke, a refused resume, a stop or shutdown of a running non-resumable transfer, a boot that found its part).
  Each entry is `{ at, reason, bytesBefore, logRef }`; `logRef` is the id of the activity entry
  (`action: "downloads.restart"`, `refs.runRef` = batch, `refs.itemId` = item) or `"unlogged"` when none could be written.
  The last 50 are kept. Never for a pause, a cancel or a final failure. It is a record, not state: you may delete
  entries by hand and nothing reacts.
- Edit `queue.control.json`: `{ "stopped": true }` stops the queue like the stop button, `false` plays it.
- Broken JSON: a WARN in the log, the last good state is kept, and the file is never overwritten until it is fixed.
- A write from ZibbyOS never lands over a hand edit: the edited file is reloaded and merged 3-way against the content
  ZibbyOS last wrote, per item and per batch field, so whatever you did not touch keeps its live state. Operator and
  approval changes (start, cancel, pause, resume, retry, skip, clear, stop/play: `DownloadsService.mutation`) never run
  during a reload. Not covered: an edit saved in the few milliseconds between ZibbyOS's check and its rename is lost
  (no OS file lock against an editor); save again.
- A start is never taken from a hand edit: an unfinished item that is new, an item whose `url`/`providerId` changed,
  whose `acceptedAt` went from `null` to a time, or that was put back to `proposed` is stored as `failed` (`start-failed`, "started by hand without an approval"),
  and so is every accepted item of a new batch file (also one reusing the approval of a deleted batch). Every reloaded
  batch is revalidated like at boot as well. Nothing hand-made starts without an approval.
- A batch file restored by hand after it was deleted counts as new: its accepted items are refused; retry is not
  possible for them, add the links again.
- Agents cannot write the directory (the sandbox keeps it read-only).

Skip sets `position` to now (a running transfer goes back to `queued`, a resumable part is kept; a paused item stays
paused); clear queue cancels all unfinished items; clear history deletes the files of finished batches.

## States

`proposed` -> `queued` -> `resolving` -> `downloading` -> `done`, plus `waiting` (retries by itself at `wait.until`,
with `wait.reason`), `paused`, `needs-operator`, `failed` and `cancelled`.

`acceptedAt` is set by the start (an approved proposal, or the operator's add) and by nothing else. The queue only takes items that have it, retry and
resume refuse items without it, and a state file that claims otherwise is read back as a proposal.

While ZIBBY is paused no transfer starts: accepted items wait with `wait: { until: null, reason: "zibby-paused" }`,
running transfers finish, and the queue continues after the resume.

While the operator has stopped the queue (`POST /api/downloads/control` `{ stopped: true }`) no transfer starts
either: accepted `queued` and `waiting` items, and items approved while stopped, wait with
`wait: { until: null, reason: "downloads-stopped" }`. Timed waits (an automatic retry, no free slot, a provider wait)
are held at once too; their next attempt runs on play, and the time stopped does not count toward the 24 h wait cap.
Unlike the ZIBBY pause, a stop also aborts running transfers back to the queue (a provider without resume loses the
partial file). Play (`{ stopped: false }`) lets the held items go on; items paused one by one stay `paused` and
`failed` ones stay failed.

## Queue

- `systemConfig.maxConcurrentDownloads` (default 3) caps all providers together; each provider's own cap applies
  beneath it. Both are checked live: raising the limit starts queued items at once, lowering it lets running transfers
  finish.
- After a transfer ends its provider slot counts as taken for another `slotReleaseMs` (Webshare: 2 s).
- "No free slot" holds back the whole provider. If one of our transfers is running, the next try comes when one ends
  (at the latest after 300 s); otherwise another program on the same IP holds the slots and the waits are 30, 60, 120,
  then 300 s.
- An item that keeps waiting for its link (busy provider, evening peak, no free slot) fails after 24 h in total
  (`DownloadsOptions.maxWaitMs`, counted from its first wait since the last start, retry or restart), with
  `still not available after waiting 24 h`.
- A retryable failure is retried after 10, 30 and 60 s, then every 5 min up to 12 more times, each time with a fresh
  link and a fresh availability probe; then the item fails.
- Only the primary instance runs the queue and accepts changes (409 elsewhere); a secondary reads the files.
- Shutdown aborts the transfers, stores them as `queued` and waits at most 3 s. After a restart interrupted items are
  queued again; a provider without resume starts from byte 0.

## Transfer

- HTTPS on the default port only, to hosts matching the provider's `transferHosts`; private and local addresses are
  refused in the socket's DNS lookup. Redirects are never followed.
- The reply must be a 200 (206 for a resumed part) whose `Content-Length` matches the size the provider announced. The
  size of the written file is checked again.
- Data goes to `<name>.part`, then the file gets its final name. The folder's real path is checked again after the part
  was created and after the final name was taken; a swapped-in link fails the item (`destination-denied`), and what was
  just created is removed only if it is still the very file this transfer created. An existing file is never replaced: the new one is
  saved as `name (1).ext`.
- On macOS the finished file gets `com.apple.quarantine` (`0081;<hex time>;ZibbyOS;`, `quarantine.ts`), as from a
  browser, so Gatekeeper asks before a downloaded app, script or installer runs. A failure to set it is logged and does
  not fail the download.
- Needs the remaining size of all running transfers plus 256 MB free.
- Remote names are capped at 255 UTF-8 bytes (extension kept) as soon as a provider answers (`remote-name.ts`), then
  sanitised (separators, control and bidi characters, leading dots, length) in linear time: a name of any size costs
  milliseconds. The folder may be any absolute path
  (or `~/…`) the OS lets the API write to; the operator approves every batch and sees the folder. Only these are refused
  (`destination.ts`): a relative path, ZibbyOS data and secret dirs, the Obsidian vault (mozek) and the root of a connected
  knowledge base (a file dropped there becomes agent memory or config), a folder swapped for a link after the check, and
  "not a folder". Hidden folders, `~/Library` and paths outside home are fine. The file name must stay one path segment and
  key files (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_*`) are refused. "Open" / "Show in folder" and the file panel use the browse-root policy (`fileDenial`, mirrored in the desktop's `openPath.ts`): home, `/Volumes/**` and temp / worktree folders work; other destinations get the `path is outside the home directory, mounted volumes and temp/worktree folders` error.
  A folder the OS will not create or write to fails with "the folder cannot be created (EACCES)".

## Accounts

Only Webshare has one. `GET /api/downloads/accounts` returns the status; every change needs the operator token and works
only on the primary instance (409 elsewhere).

- `PUT /api/downloads/accounts/:provider/credentials` `{ username, password }` logs in first and stores only a working
  account (422 refused, 502 provider unreachable; what was stored before stays).
- `DELETE /api/downloads/accounts/:provider/credentials` forgets it, `POST /api/downloads/accounts/:provider/test` logs in
  once with what is stored.

Login follows https://webshare.cz/apidoc/: `salt`, then `login` with SHA1(MD5_CRYPT(password, salt)), then `user_data`
for the account type. The user name and that digest are stored in `<data>/download-credentials/webshare.json` (0600), not
the password; the digest still opens the account, so the folder is in `storedSecretDirs()`. The session token lives in
memory. Nothing of this is returned, logged or reachable through the self-API.

Logins are serialised per provider; an item that waits for its turn stops waiting as soon as it is paused or cancelled. A login is checked again after 10 minutes of use. An expired one logs in again once, and so does a login that was in use when the provider gave an unexpected answer to the link request (the cached session is dropped before the retry). Refused credentials
(`invalid-credentials`, `account-disabled`, `session-rejected`) are not tried again until the operator sets or tests
them; meanwhile downloads run anonymously and the status says so: `mode: "anonymous"` with `lastError`. After an
unclear provider answer the next login waits 5 minutes. An unreachable provider fails the attempt, not the account.

**Resume.** In account mode an interrupted file continues with a Range request. Only a 206 with the matching
`Content-Range` and the unchanged total size counts; anything else drops the partial file and starts over, without using
up a retry. `resume` is `unverified` until one file was really continued (`verified`) or refused (`rejected`, then no
more attempts until a new login test). Do not promise resume before `verified`.

Not verified live, because ZIBBY's tests never see real credentials: the login itself, the name of the token parameter
(`wst`; the documentation does not say it), the transfer hosts and parallel limit of an account, and resume. To check:

1. Set the account. Expected: `state: "logged-in"`, `accountType: "free"`.
2. Download a file of at least 100 MB. If it fails with `host-not-allowed`, accounts use other transfer hosts.
3. Pause it halfway and resume. `resume` becomes `verified` or `rejected`, and the file must open either way.

## FastShare

Free mode only, observed live on 2026-12-16. The site states its limits for free downloads: one IP, one download at a
time, no resume, no download managers. The operator decided to automate it within those limits, so there is exactly one
slot, every attempt starts at byte 0, and a captcha is never solved (`needs-operator`).

- `https://fastshare.cloud/<id>/<slug>` (or a long hex id, not verified live). `.cz` and `.live` links are rewritten to
  `.cloud`. A deleted file answers 410.
- The file page holds a `/free/?…` form without fields. Posting it answers 302 to
  `https://data<N>.fastshare.cloud/download_free.php?h=…`, the only transfer hosts allowed. The cookies of the page live
  for one attempt, in memory, and are not sent to the data host.
- A second download at the same time answers with a one-line script that leads to `/free-stahovani`: `slots`. The slot
  was free again within 4 s after a transfer; the queue waits 5 s.
- The page mentions an evening peak that sends free downloads back to the file page (`#fs-trial`): the item waits 30
  minutes (`temporarily-unavailable`). Not seen live, like the captcha.
- The page shows no size. `size` is `null` until the transfer starts, then the server's `Content-Length` counts.
- Search uses the same two plain requests as the site. Sizes there are rounded (`sizeApproximate`), and the name lacks
  the dot before the extension. `robots.txt` closes `/free/` and the search results to crawlers; ZIBBY requests them
  only for a download or a search somebody asked for, never in bulk.
- Any page that does not look like this fails with `provider-changed`, without retries.

## Adding a provider

Implement `DownloadProvider` (`providers/provider.ts`) and add it to `providers/index.ts`. List the hosts its links live
on in `linkHosts` (also returned by `GET /api/downloads/providers`): the desktop's clipboard watch forwards only links on
those hosts, and `matches()` should accept nothing outside them. Report expected outcomes as
values: `ready`, `wait`, `needs-operator` or `failed`. For accounts, add `login`
(`ProviderLogin`) and an `account` mode to the capabilities.

## Tests

`apps/api/test/fake-webshare.ts` and `fake-fastshare.ts` are local fakes of the hosters. Tests inject its transport through the
`DOWNLOAD_TRANSPORT` provider; no environment variable or setting can do that, and the URL checks run before the
transport either way.
