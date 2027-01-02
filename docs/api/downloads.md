# Downloads

Downloads files from file hosters, direct https links and BitTorrent magnet links into any folder the API process can write to (home, a mounted volume such as a NAS share, a temp dir). The operator's own add
(the downloads page, the collector, an interactive chat turn) goes straight to the end of the queue. What ZIBBY adds on
its own (a run, a remote chat turn) is only **proposed**; nothing of it is transferred until the operator approves it. Providers: Webshare.cz, FastShare, Sdilej.cz, Přehraj.to, Hellspy.to, torrents (magnet links, see Torrents) and any other https link to a file (see
Direct links).
In the web: the `downloads` chat card, `/work/downloads` and the approval sheet (`docs/web/overview.md`).

| Piece           | File                                                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------------------- |
| Contract        | `libs/contracts/src/downloads/` (`downloadsContract`)                                                           |
| Queue           | `apps/api/src/downloads/downloads.service.ts`                                                                   |
| Approval        | `apps/api/src/downloads/download-approval.service.ts`                                                           |
| Agent tools     | `apps/api/src/downloads/download-mcp-tools.ts`, `download-tools.service.ts`                                     |
| Transfer engine | `apps/api/src/downloads/transfer.ts`                                                                            |
| Network access  | `apps/api/src/downloads/download-http.ts`, `apps/api/src/shared/net/ssrf-guard.ts`                              |
| Remote file     | `apps/api/src/downloads/remote-file.ts` (size, name and redirects of a file behind a link)                      |
| Names, folders  | `apps/api/src/downloads/destination.ts`                                                                         |
| Providers       | `apps/api/src/downloads/providers/` (`index.ts` lists the hosters; `downloads.module.ts` adds `torrent`)        |
| Torrent engine  | `apps/api/src/downloads/torrent/torrent-engine.ts` (interface); its files are listed under Engine               |
| Torrent files   | `apps/api/src/downloads/torrent/torrent-layout.ts` (paths), `torrent-transfer.ts` (staging, publishing)         |
| Metadata guard  | `apps/api/src/downloads/torrent/torrent-file.ts`, `bencode.ts`; the upload's link: `uploaded-torrent.ts`        |
| Trackers        | `apps/api/src/downloads/torrent/trackers.ts` (which are allowed), `http-tracker.ts` (HTTP and HTTPS client)     |
| Magnet parsing  | `libs/contracts/src/downloads/magnet.ts`; the desktop keeps a small duplicate in `clipboardWatch.ts`            |
| Same-link key   | `linkKey` in `apps/api/src/downloads/collector-url.ts` (queue, collector, agent tools)                          |
| State           | `apps/api/src/downloads/downloads.store.ts`: `<data>/downloads/<batchId>.json`, hand-editable (see State files) |
| Accounts        | `apps/api/src/downloads/accounts/`; secrets in `<data>/download-credentials/`                                   |
| Link collector  | `apps/api/src/downloads/download-collector.*.ts`; links in `<data>/download-collector/collector.json`           |
| Clipboard watch | `apps/desktop/src/clipboardWatch.ts` (the desktop app), `downloads/clipboard-ingest.ts` (the API's check)       |

## Endpoints

- `GET /api/downloads/providers` (id, name, limits, `linkHosts` and, for `torrent`, `linkSchemes: ["magnet"]`),
  `GET /api/downloads/search?provider=&q=` (404 unknown provider, 502 provider error; torrents have no search).
- `GET /api/downloads/active` -> `{ active }`: files being resolved or transferred right now. The desktop app reads it
  (`apps/desktop/src/sleepBlocker.ts`, `updater/activeRuns.ts`): it keeps the Mac from suspending the app while
  `active > 0`, and the updater counts these files as busy runs, so an update never installs mid-transfer. An API that
  does not answer the check for 2 minutes lets the Mac sleep again; one that is not running counts as no download.
- `GET /api/downloads/batches?finished=` (newest first): every open batch (an undecided proposal, or one with a file
  queued, running, waiting, paused or needing the operator) plus the newest `finished` finished ones (default 20, at most
  200), so the live views do not carry the whole history; `GET /api/downloads/batches/:id`.
- `POST /api/downloads/batches` `{ urls, title?, destination? }` -> 201 (at most 50 links, each at most 8192
  characters, `MAX_LINK_LENGTH`): the operator's add
  (`DownloadApprovalService.add`). The batch is started at once: every item is `queued` behind what was added before
  (or `failed` when the link is dead, protected or its name is refused), and one `download-batch` approval that is
  `approved` from the start is its start proof (see "Operator add"). 422 for an unsupported link, a refused folder, or
  when none of the links can be downloaded.
  Links that name the same file (`linkKey`) count once. An unsupported `magnet:` link is refused with a fixed message
  that does not repeat the link.
- `POST /api/downloads/torrents` `{ torrent, destination? }` -> 201 with the batch: the operator's upload of one
  `.torrent` file (`torrent` = the file as base64, at most 2 MiB decoded). 422 for a file that cannot be downloaded or a
  refused folder, 409 when the torrent is already in the queue. See "`.torrent` files".
- `POST /api/downloads/batches/:id/cancel`, and per item
  `POST /api/downloads/batches/:id/items/:itemId/{pause,resume,cancel,retry}`.
- `POST /api/downloads/batches/:id/items/:itemId/destination` `{ destination }` -> 200 with the item: change one item's
  folder (`destination` on the item, same folder policy as a batch). An item with no file yet only gets the folder. A
  finished file or folder, and a partial file, are **copied** there under the first free name (never overwriting) and
  the item points at the copy; the originals stay. A running item goes back to the queue, its part is copied and it
  resumes in the new folder (a provider that cannot resume has no part left to copy and starts again). The folder the
  item already has is a no-op. 409 for a proposal, a started unfinished torrent, a finished file that is gone, not
  enough free space, a failed copy, or a second change while one is copying (pause, resume, retry, skip and cancel of
  that item too); 422 for a refused folder.
- `POST /api/downloads/history/clear` -> `{ removed }`: remove every `done` item of every batch, also those outside
  the listed page. Files stay; a batch left without items goes with its file.
- `POST /api/downloads/history/remove` `{ items: [{ batchId, itemId }], deleteFiles }` -> `{ removed, kept, failed }`:
  remove chosen finished (`done`, `failed`, `cancelled`) items. An unfinished one, one still in use or one of an
  undecided proposal is reported in `failed`. See "Removing history".
- `GET /api/downloads/control` -> `{ stopped }` (also on a secondary instance, from the file) and
  `POST /api/downloads/control` `{ stopped }` -> 200 `{ stopped }`: the global stop / play of the whole queue
  (idempotent, 409 on a secondary instance). The flag is persisted in `<data>/downloads/queue.control.json`, so a stop
  survives a restart; it is not part of the system config, so neither settings nor the self-API can change it.

404 = unknown id, 409 = the state does not allow it. Every POST needs the operator token (401). `GET /api/events`
carries `{ scope: "downloads", batchId }` on every state change and at most once a second while bytes arrive; refetch
the batch.

There is **no start route** for a proposal: approving is the only way to start one, see below.

## Removing history

Without `deleteFiles` only records go (plus, as with clear history, a partial file kept by a failed item). With it, what
each item wrote is deleted (`download-delete.ts`). Paths come only from the stored record:

- the finished file and the `.part` file must lie directly in the item's destination, which must still be a real,
  allowed folder (no link); a link in place of a file is refused, and so is a finished file whose size differs from the
  download; an item never started deletes nothing;
- a torrent's staging folder is removed whole; in a published torrent folder only the files listed in the item's
  `files` are deleted, then the folders that became empty. Other files stay. A folder downloaded before `files` was
  recorded is refused (delete it by hand, then remove the link only);
- a file that is already gone is fine; a file another remaining record points at stays (counted in `kept`);
- the destination folder itself is never removed; after a folder change only the current copy is deleted (the original
  has no record).

Anything refused or not deletable keeps the record and is listed in `failed`. Items are checked before anything is
deleted; a deletion that fails half way leaves the record, so it can be repeated.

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
the one the batch parked closes the batch with `start-failed`.

The approval files carry no signature, so **without the sandbox** (non-macOS or `ZIBBY_AGENT_SANDBOX=0`,
`agentSandboxActive()`) no file starts anything:

- At boot every accepted, unfinished item is stored as `paused` (`needs-operator` stays). The operator presses resume;
  the partial file is kept where it can be continued.
- An approved approval whose batch was not started yet (a crash in between) closes the batch with `start-failed`; add
  the links again.
- While it runs, a hand edit cannot set an accepted item running (`start-failed`), also not one that already ended;
  it can still pause or cancel one.
- While it runs, an edit of `queue.control.json` can set the operator's stop but not lift it.

Still open: such a process runs as the operator's OS user and can read the operator token too, so it could call the
API itself.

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
  per link, at most 3 at a time per provider and never more than the provider allows downloads (Sdilej and FastShare: 1). A magnet is always `null`: its probe only reads the link, nothing is contacted.
- `GET /api/events` carries `{ scope: "downloads", collector: true }` when the collector changes (a signal without
  content; the web refetches the list). It does reveal the **timing** of a copied supported link to every holder of the
  instance token (no link, no count of content), which is the same audience that can already read the other
  `downloads` events.

**What is collected.** Each link must be `https` or a `magnet:` with a v1 hash, carry no user name or password, be at
most 8192 characters in its stored (percent-encoded) form (`MAX_LINK_LENGTH`) and be matched by some provider's
`matches()`: the provider registry decides, never a list of sites (see "Adding a provider"). A link only the `direct`
provider takes (`anyHost`) is collected when the operator pastes it and counts as `unsupported` from the clipboard. Entries are
`{ id, url, providerId, capturedAt, source: "clipboard" | "manual" }`. A link is a duplicate when it names the same file as one already collected or as an item that is not finished
(proposed, queued, running, waiting, paused, needs-operator): compared as `providerId:key` with the provider's optional
`canonicalKey(url)` (Webshare: the file ident, from `/file/<ident>` or `#/file/<ident>`, any slug, `www.`; FastShare: the
numeric or hex file id on `.cloud`, `.live` or `.cz`; torrent: the info hash), else by the normalized URL (host without `www.`, no trailing slash,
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
  `linkHosts` and `linkSchemes` from `GET /api/downloads/providers` and finds every `https://` and `magnet:?` link in the text (plain, Markdown `[x](link)`, `<a href>`, after a label such as `text:link`;
  trailing punctuation, quotes, `*` and an unbalanced closing bracket are trimmed, a balanced pair like `Film_(2020).mkv`
  stays) and keeps only the `https` links whose host is one of them and, when a provider lists the `magnet` scheme, the
  magnets with a valid `btih` hash (`&amp;` is read as `&`; the check duplicates `parseMagnet`). At most 50 per paste,
  text over 100 000 characters is not looked at. A link over 8192 characters is dropped, also an `https` one that only
  exceeds it once percent-encoded. A link ends at whitespace, `<`, `>`, a double quote or a backtick, so a magnet with a
  raw space in its name is cut there, unless it is the whole text (one line, no other `https:`/`magnet:` link after a
  space) and a magnet parameter (`&tr=`, `&dn=`, …) follows the last space, or the magnet stands in a quoted HTML attribute (`href="magnet:?…"`): then the spaces are sent
  as `%20`. A magnet inside an `https` link stays part of that link; one inside other text
  (an `http:` link, say) is taken. The API receives a list, it does no extraction of its own; everything else is dropped on the spot and is not stored,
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
same on the chat server (`zibby`) and the run server (`zibby-run`, only with a verified run id). Searches are limited
per provider to one per 5 s and 20 per 10 minutes (all agents together, `download-tools.service.ts`). They search, propose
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
`ZIBBY_AGENT_SANDBOX=0`) a process of the same OS user can read those files, like the instance token. `propose_downloads` also takes `magnet:` links
and direct https links. An agent's direct link is proposed **without a lookup**: a request to an address the agent chose
would be a way to send data out. Its name comes from the link and its size is unknown until the operator approves, so the
row carries `unverifiedName: true` and the approval `detail` names its host on a line of its own
(`From <host>:`) above `<name> · unknown size · HTTPS · name unverified`: a file name is remote text and could spell a
host. After the approval the server's name is used, sanitised and quarantined as usual.
While a magnet's size is unknown its name is only what the link claims: its row carries `unverifiedName: true` and the
full `infoHash`, and the approval `detail` adds `name unverified, hash <first 8 characters>` (`unverified-magnet.ts`).
The interactive add skips links already in the queue by `linkKey` (Webshare and FastShare too: another spelling of the
same file is skipped) and names a skipped magnet by its short hash and any
other skipped link by its number in the request (`link 2`): a URL is a stranger's text outside the envelope. File names are remote text, so they come back as one JSON row
per file inside the untrusted-data envelope. In the chat, `propose_downloads` also drops a `downloads` card
(`{ kind: "downloads", batchId }`). The `downloads` router is on the self-API's deny list.

**Limits on agent proposals** (`propose_downloads` of remote chat turns and of runs; the operator's own adds are
exempt). A
proposal costs up to 50 provider look-ups and an approval, so `DownloadsService.propose(…, agent)` refuses with a clear
message: more than 5 undecided proposals per requester (a run id, or `chat`; `batch.requestedBy`), more than 20 over all
requesters, the same set of files (compared by `linkKey`) as one that is still pending, or more than 10 proposals per requester in 10 minutes.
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
- `destination` (optional, on an item): the absolute folder of this item; absent = the batch's `destination`. The same
  folder policy applies as for the batch: a folder in a ZibbyOS data dir, the vault or a knowledge base makes the item
  `failed` (`destination-denied`). Its `partPath` and `path` must lie directly in it.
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
- Edit `queue.control.json`: `{ "stopped": true }` stops the queue like the stop button, `false` plays it (not without the agent sandbox, see Approval).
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
- Without the agent sandbox an edit also cannot set an accepted item running (e.g. `paused` to `queued`): it is
  stored as `failed` (`start-failed`). Pausing and cancelling by edit still work (see Approval).
- A batch file restored by hand after it was deleted counts as new: its accepted items are refused; retry is not
  possible for them, add the links again.
- Agents cannot write the directory (the sandbox keeps it read-only).

Skip sets `position` to now (a running transfer goes back to `queued`, a resumable part is kept; a paused item stays
paused); clear queue cancels all unfinished items; clear history deletes the files of finished batches.

## States

`proposed` -> `queued` -> `resolving` -> `downloading` -> `done`, plus `waiting` (retries by itself at `wait.until`,
with `wait.reason`), `paused`, `needs-operator`, `failed` and `cancelled`.

Torrent items also carry `fileCount` (set with the metadata; above 1, `path` is a folder) and `peers` (only while
`downloading`). Their own reasons are `no-peers` (a wait) and `invalid-torrent` (a final failure).

`acceptedAt` is set by the start (an approved proposal, or the operator's add) and by nothing else. The queue only takes items that have it, retry and
resume refuse items without it, and a state file that claims otherwise is read back as a proposal.

While ZIBBY is paused no transfer starts: accepted items wait with `wait: { until: null, reason: "zibby-paused" }`,
running transfers finish, and the queue continues after the resume.

While the operator has stopped the queue (`POST /api/downloads/control` `{ stopped: true }`) no transfer starts
either: accepted `queued` and `waiting` items wait with `wait: { until: null, reason: "downloads-stopped" }`.
The stop holds everything except what the operator starts by hand while it is stopped: links added, a proposal
approved, an item resumed or retried (also from the chat), `resume` also for an item the stop holds. Those run, and
only those. A new stop or play resets this, ZIBBY's pause still holds them, a hand edit of an item ends it, and it is
not kept across an API restart (the queue is held again). Timed waits (an automatic retry, no free slot, a provider wait)
are held at once too; their next attempt runs on play, and the 24 h wait count (see Queue) starts again.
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
- An item that keeps waiting for its link (busy provider, evening peak, no free slot, free limit, no peers) fails with
  `still not available after waiting 24 h` when its next wait would end more than 24 h (`DownloadsOptions.maxWaitMs`)
  after its first one. Time a ZIBBY pause holds it (beyond a timed wait still running) and time it then spends queued
  do not count. The count starts again after a global stop, a resume, a retry, a skip, a hand edit of the item and a
  restart of the API; for a torrent also with the first new verified byte.
- A retryable failure is retried after 10, 30 and 60 s, then every 5 min up to 12 more times, each time with a fresh
  link and a fresh availability probe; then the item fails.
- A transfer without resume that had received bytes and broke starts from byte 0 at most 3 times: the fourth such
  break fails the item with `…; the site cannot resume a broken download`. Lookup failures and transfers that broke
  before the first byte do not count; they keep the retries above.
- Links of a new batch are looked up per provider, at most 4 at once and never more than the provider's own parallel
  limit.
- Only the primary instance runs the queue and accepts changes (409 elsewhere); a secondary reads the files.
- Shutdown aborts the transfers, stores them as `queued` and waits at most 3 s. After a restart interrupted items are
  queued again; a provider without resume starts from byte 0. Without the agent sandbox every unfinished accepted item
  comes back `paused` instead and waits for the operator (see Approval).

## Transfer

Hosters (`transfer.ts`). Torrent traffic is not HTTP and none of the host rules below apply to it (see Torrents).

- A hoster's transfer goes only to the hosts its provider lists (`transferHosts`); a direct link may go to any public
  host. For both: HTTPS on the default port only, no credentials in the address, private and local addresses refused in
  the socket's DNS lookup. The transfer follows no redirect. Direct links, Přehraj.to and Hellspy.to follow at most 5
  while looking the link up, each checked the same way.
- NAT64 addresses (`64:ff9b::/96`, what an IPv6-only network resolves IPv4 hosts to) are judged by the IPv4 inside:
  public passes, private, loopback, link-local and CGNAT are refused, and so is an address the IPv4 cannot be read from.
  `64:ff9b:1::/48` stays refused. The guard (`shared/net/ssrf-guard.ts`) is shared, so this also holds for torrent
  trackers and peers and the canvas fetch proxy.
- A direct link's strong `ETag` is stored with the unfinished part and sent as `If-Range` on resume; a 206 with another
  tag drops the part. Hosters send none of this: their mirrors may tag one file differently.
- A transfer that receives under 300 kB in 5 minutes (about 1 kB/s) ends as a `network` error and is retried.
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

## Torrents (magnet links)

A `magnet:` link with a v1 `btih` hash (40 hex or 32 base32 characters) is one more provider (`torrent`,
`providers/torrent.provider.ts`), and one magnet is one item with all its files. A link with only a v2 hash is refused; a
hybrid one is taken by its v1 hash. The same hash in any spelling is the same file. The provider allows 2 torrents at
once.

Until the metadata arrives after the start, the name is the link's `dn` (else `torrent-<first 8 hash characters>`),
which anybody can write, and the size is unknown. The approval shows this (see Agent tools). Nothing contacts the swarm,
the DHT, a tracker or DNS before the item is accepted: the probe only reads the link.

### Engine

`webtorrent@3.0.21` (with `parse-torrent` and `fs-chunk-store`) runs in a child process behind `TorrentEngine`
(`torrent/torrent-engine.ts`), because any peer can crash it: the library throws, or exhausts the heap, on bad peer
messages, and nothing in the same process can catch that. `ChildTorrentEngine` starts one process per metadata lookup and
per download, and the call succeeds only after the process is gone (waited for at most 2 s, then it is a crash):

- `child-torrent-engine.ts` starts and checks the process; `torrent-child.ts` is its entry and runs the WebTorrent adapter
  (`webtorrent-engine.ts`) with the API's own Node (`process.execPath`; in the desktop app that is Electron with
  `ELECTRON_RUN_AS_NODE=1`, in development `ts-node` is preloaded). The heap is capped at 384 MB. The working directory
  is the staging folder (the temp folder for a metadata lookup), and no variable of the API's environment is passed on.
- They talk over a pipe of their own (file descriptor 3), one JSON message per line. Node's IPC is not used: it would
  buffer a message of any size. The API checks the shape of every message, takes at most 16 MB per message, and parses
  the metadata again itself. Paths, staging checks, publishing and quarantine stay in the API.
- Abort is a `SIGKILL`: the files on disk are the state. The process also exits when the pipe closes, so
  normally it ends with the API. One stuck in a synchronous loop does not notice, and can outlive an API that died
  before it could kill it.
- The child says `{"type":"alive"}` every 10 s from a timer of its own, so the message means "my event loop still turns",
  not "the download moves". After 6 silent intervals (about a minute) the API kills it. They are counted in ticks, so a
  Mac waking from sleep costs one tick, not the process. A busy child is not silent: hashing the data on disk reads it
  piece by piece and yields between the pieces, however large the torrent is. What this catches is a loop that never
  yields. A child that lives but never becomes ready is caught by the check's own progress: while it checks the data on
  disk, it reports how many bytes it has looked at (`checking`), and 5 minutes without a new one is a stall (staging
  kept, no retry used). A download that is ready but gets nothing is the 5-minute stall too (see In the queue).
- A process that ends without a result, closes the pipe, stops responding for a minute, sends a malformed or oversized
  message, or reports the end before every byte is verified is a `TorrentEngineCrashedError` (see In the queue). The start of its stderr goes to
  the API log, and so does the text of an error it reports: the item gets a fixed message instead.

**The guard in front of the parser.** The API parses torrent metadata itself, and `parse-torrent` never ends (or
exhausts the heap) on hostile bytes such as `l-3:`, which would take the whole API down. So `WebTorrentEngine.decode()`,
the only caller of that package, first runs `readTorrentFile` (`torrent/torrent-file.ts`) with a strict bencode reader of
our own (`torrent/bencode.ts`), and hands on nothing but the `info` dictionary. Refused as `invalid-torrent`: anything
malformed, a negative or oversized length, an integer beyond the safe range, a duplicate key, more than 200,000 values or
64 levels, more than 10,000 file entries, a name over 1,024 bytes, a key of `info` that is not printable ASCII or is
`__proto__`, and an `info` that is not in canonical form (its keys are unsorted: the package would compute another info
hash than the swarm). Names that are not UTF-8 are accepted; the bad bytes are replaced. The input itself is at most 2 MiB
from an upload, 16 MB per message from the child and 64 MB from staging. The guard covers every place that parses
metadata: what the child reports, the start of a download, the saved `meta.torrent` and an upload. What a peer sends is
still parsed first by WebTorrent inside the child, without the guard; that can end only the child.

The packages are ESM, so `webtorrent-engine.ts` loads them with a real `import()` that `tsc` does not turn into
`require()`, and only on first use. The API process itself loads only `parse-torrent`. Two overrides make the native
dependencies load under the desktop's Node 24 (Electron 45; re-verified on 24.24.0, linux-x64), in `pnpm-workspace.yaml` and again in the workspace file
`apps/api/scripts/stage-prod.mjs` writes for the staged install (which runs with `--ignore-scripts`):

- `node-datachannel: 0.33.7`: ships prebuilt binaries; 0.32.3 needs an install script.
- `fs-native-extensions: 1.4.5`: 1.6.0 segfaulted on import under Node 20.19.1.

uTP, UPnP, NAT-PMP, local peer discovery and web seeds are off; the DHT and peer exchange are on. There is no upload and no
seeding: every wire's `unchoke` does nothing, so no peer can request a block, and the client is destroyed once all files
are complete. The adapter also silences the torrent's `_debug`, which otherwise throws an uncaught error when a
torrent is aborted during metadata or re-hash; check that before upgrading the library.

### `.torrent` files

`POST /api/downloads/torrents` (`DownloadApprovalService.addTorrent`) turns an uploaded file into a normal magnet item
that goes straight to the end of the queue, like every operator add, not to the link collector:

- Only the `info` dictionary is kept, byte for byte. Web seeds, the comment and the rest are dropped. The link gets the
  hash, the name and as many of the file's trackers as fit into 8,192 characters (at most 20); they pass the same checks
  as those of any magnet.
- The metadata is put into the staging folder (`meta.torrent`) before the start, so the first attempt needs no swarm for
  it. When the start fails or the item is cancelled meanwhile, the folder is removed.
- The limits of "Staging and publishing" are checked at once: a file over one is a 422 and leaves no batch.
- A torrent with the `private` flag is refused (422): private trackers count upload, and ZIBBY never uploads, so the
  operator's account there would suffer.
- A torrent an unfinished item already has is refused (409). A finished one is downloaded again under a numbered name.
- The staging path is stored on the item before the folder is made, so a crash in between leaves no folder that no item
  knows of.
- `POST /downloads/torrents/inspect` (operator token) reads a file and answers `{ name, size, files }`, where each file
  has its `index`, `path` and `length`; it stores nothing and refuses what an upload refuses.
- The upload takes `selectedFiles` (indexes from the inspect answer). Only those files are published; bytes of others
  that share a piece are dropped with staging. The item's size and file count are those of the selection, without
  padding. A selection that is empty, repeats an index, names padding or is out of range is a 422.
- Agents cannot upload: no agent tool and no self-API route takes a file. A URL that ends in `.torrent` is an ordinary
  direct link that downloads the file itself.

### Staging and publishing

Data goes to `<name>.torrent.part/` in the destination (`meta.torrent`, `content/`, `pad/` for padding files), with a
number in the name if `<name>` or the staging folder already exists. `torrent-layout.ts` turns the remote file list into
paths:

- Every segment goes through `sanitizeFileName`. Names that macOS treats as one (case, Unicode form) are numbered.
- Limits: 5,000 files (padding not counted), 10,000 entries with padding, 16 levels, 800 bytes of relative path. A
  torrent over a limit, with no file, no data, or inconsistent piece and file sizes fails with `invalid-torrent`.
- A torrent with exactly one real file is published as a plain file, even when it declares a folder.

Every final path passes the destination policy before anything is written, so one key file (`*.pem`, `*.key`, `*.p12`,
`*.pfx`, `id_*`) fails the whole torrent with `destination-denied`. After the metadata, the free space must cover the
size minus what staging already occupies, plus the other running transfers and 256 MB.

When the engine is done, files in `content/` that are not planned are removed, and every planned file must have its
exact length (`size-mismatch`, retried; all longer files are deleted in that one attempt). A link, a hard link or a special file in staging fails
the item. `content/` is quarantined first; then it (for a single-file torrent, the file in it) is renamed to the final name.
Nothing existing is replaced (`name (1)`).
The staging folder is removed afterwards. `removePart` (`transfer.ts`) deletes only a file unless the caller asks for a
folder and its name ends in `.torrent.part`, so a hoster item cannot delete a torrent's staging.

Pause, stop, shutdown and waits keep the staging folder; cancel and a final failure delete it, except a failure by engine
crashes (see In the queue). The next attempt reads the saved `meta.torrent` (same info hash), so it needs no swarm for
metadata. While it downloads, the engine also saves which pieces are verified (`bitfield`, at most every 5 s). A resume
trusts those bits the way WebTorrent does: it hashes a sample of them in each file and rechecks a whole file when a
sampled piece fails; pieces not marked are downloaded again. A missing file, or one of the wrong length or kind, is
ignored and all the data is hashed. Since saved bits can be ahead of the disk, a download that started from them ends
with one more pass without them: every piece is hashed and a bad one is fetched again before anything is published.
Those bytes do not count as speed. A restart entry (`resume-unavailable`) is written when the item's staging folder is
gone or nothing in it verifies.

### In the queue

- An attempt looks for metadata for at most 90 s, holding a download slot, then the item waits with `no-peers`.
- 5 minutes without a new verified byte is a stall: the item waits with `no-peers`, keeps its staging and uses up no
  retry. The check of the data on disk has its own 5 minutes per reported byte; the clock for verified bytes starts
  after it.
- An engine crash is retried like a network error and keeps the staging folder. The third crash without a new verified
  byte in between fails the item with `invalid-torrent` and "the torrent engine crashed"; its staging folder still
  stays, so a retry by the operator continues from it. It is deleted with the item's batch (clear history, or the batch
  file removed). The count is kept in memory: a new verified byte, the operator's retry and an API restart set it to
  zero.
- The wait grows with every consecutive miss: 5, 10, 20, 40, then 60 minutes. The first new verified byte resets it (so
  does whatever restarts the 24 h count, see Queue). At the 24 h cap the item fails with reason `no-peers` and its
  staging folder is deleted.
- A ZIBBY pause lets a running transfer finish; an item still looking for metadata is held once it arrives. The global
  stop and a shutdown abort the torrent and keep the files (a shutdown waits at most 3 s).

### Trackers and peers

The `udp`, `http` and `https` trackers of the link are used, and none from inside the torrent. `ws` and `wss` are
dropped: peers from WebSocket trackers skip the peer block. A torrent whose trackers are all dropped relies on the DHT.
At most 20 trackers are looked at, over all schemes (the first 20 readable, unique ones, `trackerCandidates`); the rest
are never contacted. Of those 20, private and local hosts (`localhost.` with a trailing dot too) are
dropped (`torrent/trackers.ts`). Peers on private addresses are not dialled (`client.blocked`). The interval a tracker
asks for is clamped to 60 s to 1 h: a huge one would overflow the timer to 1 ms and open a socket on every tick.

- **UDP** is spoken by the engine's library, over IPv4 only. A name is resolved once, before the engine starts, and the
  library gets the checked address instead of the name (`udp://<IPv4>:<port>/…`), so a second DNS answer cannot move it
  to a private address. Dropped: port 0, a name with any private address, without an IPv4 one, or not resolved within
  5 s. The address stays for one attempt; the next attempt resolves the name again.
- **HTTP and HTTPS** are spoken by our own client in the engine's process (`torrent/http-tracker.ts`); the library never
  gets such a tracker, because its client follows redirects (it could be sent to localhost or the LAN) and reads an
  answer without a limit. Ours follows none, checks the address the socket connects to on every announce
  (`guardedLookup`), and takes only an uncompressed `200` of at most 64 KB within 15 s, with at most 200 peers.
  Refused in a link: user info, and ports below 1024 other than 80 and 443. After a failure it waits 60 s, doubling up
  to 1 h.
- **Cleartext `http` is allowed**, unlike for direct links: many public trackers have nothing else, the UDP protocol is
  not encrypted either, and a tracker only hands out peer addresses. Whoever changes its answer can add peers, not
  contents: every piece is checked against the torrent's hashes.

The operator approves whom ZIBBY contacts: the approval `detail` has a line `Trackers: <host:port>, …` above a magnet's
name, and the proposal form shows the same (`trackerHosts`: the hosts of those 20 candidates, blocked ones included,
then the count of the other hosts as `(N more ignored, never contacted)`).

### Not covered

- The machine's IP is visible to the swarm, the DHT and the trackers.
- The "HTTPS to pinned hosts" guarantee of the hosters does not apply to torrent traffic.
- The DHT talks to arbitrary addresses.
- While a metadata lookup or a download runs, the engine listens on a TCP port (and the DHT on a UDP port) on all
  interfaces. The private-address block covers peers the engine dials, not incoming connections.
- A hostile peer can still crash the engine, and with it fail a torrent: after 3 crashes without new data the item is
  `failed`. Since an API restart starts the count again, restarts allow more tries.
- Piece hashes are checked only inside the engine's process, not by the API, which trusts its count of verified bytes.
- The engine's process is no sandbox. It runs as the same user, so code execution through a bug in the engine would reach
  the user's files and the network. It is given only the staging folder and the network, and no secret of the API.
- Before approval nothing is verified: the approver sees the name the link claims and its tracker hosts (at most 20 of them, with the number of the others).
- No torrents from the URL of a `.torrent` file, no choice of files.
- Queue tests use a fake engine; the real one is covered by the smoke script only (see Tests).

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

## Sdilej.cz

`providers/sdilej.provider.ts` (`sdilej`), observed live on 2026-12-27. Free downloads without an account, exactly one
slot, and **no resume: a broken download cannot continue**, every attempt starts at byte 0 (the row says so after a
network failure, and pause warns first). A captcha is never solved (`needs-operator`).

- `https://sdilej.cz/<id>/<slug>` (also `www.`). The key of a file is the id.
- A missing file answers **200** with a red `404` heading: `not-found`.
- The file page gives the name. It shows only a rounded size: `size` stays `null` until the transfer starts, the rounded one is kept as `approxSize` and shown as approximate.
- **Free limit.** A large file read fine on 2026-12-27 (126,750,000 bytes in 6 minutes, about 0.35 MB/s, longest gap
  1.0 s). Right after it, and 25 minutes later, the file page had the name and size but no free link, only the paid
  `/cenik` button; most likely a per-address quota. Such an item waits (`free-limit`) 5, 10, 20, 40, then 60 minutes
  between looks (`DownloadsOptions.freeLimitRetryMs`) and gives up after 24 h. Recovery is covered by tests with a
  fake site only; **not observed live.**
- The link is two redirects that are read, not followed blindly: `/free/index.php?id=` to `fastshare.cz/free/`, then to
  the file on `dataN.sdilej.cz`, the only transfer hosts allowed.
- A second download at the same time answers with a one-line script that leads to `/free-stahovani`: `slots`. A new
  `resolve` 5 s after an aborted transfer was ready; the queue waits 5 s (`slotReleaseMs`).
- A captcha page was **not seen live** (JDownloader's plugin expected one in 2024); an unexpected page on any step that
  mentions one ends as `captcha` (`needs-operator` during a download), never retried.
- The rounded size of the file page is kept for the attempt: a body under half or over double of it is refused as
  `provider-changed`.
- Search reads `/<query>/s`. Sizes are rounded (`sizeApproximate`).
- A 12 MB file downloaded completely (38 s). There is no resume, so a stall of a large one starts it over.
- Any page that does not look like this fails with `provider-changed`.

## Přehraj.to

`providers/prehrajto.provider.ts` (`prehrajto`), observed live on 2026-12-27. Without an account, 2 at a time,
resumable.

**The file is the site's MP4 transcode, not the uploaded original.** The name is `<title> [1080p].mp4` (the label of the
chosen stream) and the size is that of the stream. If a better stream appears after the proposal, the size no longer
matches and the item fails with `file-changed`.

- `https://prehraj.to/<slug>/<id>` (also `www.` and `prehrajto.cz`); `/hledej/` and `/embed/` addresses are not files.
  The key of a file is the id. A wrong slug is redirected (301) to the right one; a missing file answers 404.
- The page lists the player's streams in the first `var sources = [...]` block, read as text and never evaluated. The
  highest label wins.
- The streams live on `*.premiumcdn.net` (one redirect from a storage host to another, then 206), the only transfer
  hosts allowed. The size comes from there.
- Search reads `/hledej/<query>`. Hits have no size, because the listed one is the original's.
- A 6 MB clip downloaded completely; a 315 MB one stalled at 139 MB while the local network was failing.
- A 403 is final (`not-public`: blocked or needs a login); a 503 bot-check page is retried only 3 times. **Not seen live.**

## Hellspy.to

`providers/hellspy.provider.ts` (`hellspy`), observed live on 2026-12-27. Without an account, 2 at a time, resumable.

**The file is the site's MP4 transcode, not the uploaded original.** Name and size are those of the highest rendition
(`<file name> [1080p].mp4`). If a better one appears after the proposal the item fails with `file-changed`.

- `https://hellspy.to/video/<hash>/<id>` (also `www.`). The key of a file is the id.
- The site's JSON API (`api.hellspy.to/gw`) gives the video and its renditions (`conversions`); a missing one answers 404.
- The renditions live on `*.onecdn*.net`, the only transfer hosts allowed. The size comes from there.
- A video without renditions (still converting) is retried (`temporarily-unavailable`). **Not seen live.**
- Search uses the same API. Hits have no size.
- A 6 MB clip downloaded completely.
- A 403 is final (`not-public`: blocked or needs a login); a 503 bot-check page is retried only 3 times. **Not seen live.**

## Direct links

`providers/direct.provider.ts` (`direct`, shown as `HTTPS`) takes any https link on the default port, without credentials,
to a host that is not local. It is registered last of the hosters, so it gets only what no hoster claims (also a link of
a known site its provider refuses, such as a Webshare folder). 3 parallel, no account, no search.

- `remote-file.ts` finds the file with one `GET` of its first byte (`Range: bytes=0-0`): at most 5 redirects, 20 s for
  all of them, no cookies, the body never read. Every hop passes the same checks as any request (https, default port, no
  local or private address, also after DNS). `transferHosts` allows every name; the transfer goes to the last address.
- The size is the `Content-Range` total (a 206, resumable) or the `Content-Length` (a 200, not resumable).
- The name is the one in `Content-Disposition`, else the last path segment of the link or, when only that one has an
  extension, of the last address.
- Fails at once with `bad-response`: a web page (`text/html`, e.g. a login page or a Dropbox `?dl=0` link), no announced
  size, a compressed reply, too many redirects. 404/410 are `not-found`, 401/403 `not-public`; 429 and 5xx are retried.
- No cookies and no login: what needs a signed-in browser is not reachable. No search.
- Never collected from the clipboard, and an agent's link is not contacted before the approval (`anyHost`, see above).
- A server without ranges starts over after a pause, and the web does **not** warn about it: the provider as a whole
  counts as resumable.
- A signed link (a token in its query) is stored whole in the batch file, which agents may read.

Not covered:

- A server without a strong `ETag` is still resumed by size alone: a file replaced by one of equal size is spliced.
- A server that gives a size for the ranged lookup but sends the body without `Content-Length`, or a single-use signed
  link, is retried up to the cap.

## Adding a provider

Implement `DownloadProvider` (`providers/provider.ts`) and add it to `providers/index.ts` above `DirectProvider`, which takes every
https link left over (`torrent` needs the engine, so `downloads.module.ts` adds it). List the hosts its links live on in `linkHosts`, and a scheme other than `https` in
`linkSchemes` (only `magnet` exists; both are returned by `GET /api/downloads/providers`): the desktop's clipboard watch
forwards only links on those hosts and schemes, and `matches()` should accept nothing outside them (only `direct` does,
marked `anyHost`). A `resolve()` result
is a transfer link (`ready`) or a torrent (`torrent`). Report expected outcomes as
values: `ready`, `wait`, `needs-operator` or `failed`. For accounts, add `login`
(`ProviderLogin`) and an `account` mode to the capabilities.

## Providers that are not available

| Provider  | Why                                                                                                                                                                                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Datoid.cz | Its download host `s01.dynet.cz` resolved to the ISP's DNS block page (160.218.169.101) on 2026-12-27, so no download could be checked live, and big files need an account. Research: `docs/superpowers/research/2026-12-26-hosters-research.md` (a local note, not committed). |

## Tests

`apps/api/test/live/downloads-live.test.ts` asks the real sites, one public file per provider; it is skipped unless
`ZIBBY_LIVE_DOWNLOADS=1` is set:

```bash
ZIBBY_LIVE_DOWNLOADS=1 pnpm exec vitest run apps/api/test/live/downloads-live.test.ts --project api
```

`fake-direct.ts`, `fake-sdilej.ts`, `fake-prehrajto.ts` and `fake-hellspy.ts` (all in `apps/api/test/`) replay pages and
headers captured from the real sites.

`apps/api/test/fake-webshare.ts` and `fake-fastshare.ts` are local fakes of the hosters. Tests inject its transport through the
`DOWNLOAD_TRANSPORT` provider; no environment variable or setting can do that, and the URL checks run before the
transport either way.

`apps/api/test/fake-torrent.ts` is a swarm in memory behind `TorrentEngine` (it writes real files); the queue and
transfer tests use it. `torrent/webtorrent-engine.test.ts` covers only the checks on `.torrent` metadata,
`torrent/torrent-file.test.ts` runs hostile files against the guard with a time and memory bound,
`torrent/http-tracker.test.ts` runs our tracker client against servers on loopback, and
`torrent/child-torrent-engine.test.ts` the process around the engine, with fake children. The real engine is driven,
through its child process, by a smoke script against a staged API build (it calls the engine directly, not the queue or
`torrent-transfer.ts`):

```bash
pnpm api:stage
node apps/api/scripts/smoke-torrent.cjs apps/api/.stage/prod local
node apps/api/scripts/smoke-torrent.cjs apps/api/.stage/prod real "<magnet>" <out dir>
```

`local` uses a seeder and an HTTP tracker on loopback and switches the peer and tracker blocks off (separate checks
keep each of them on). It also checks that only our own client asks the tracker. It
also plays the peers known to crash the engine and a tracker with an absurd interval. `real` downloads
from the public swarm, kills the process part way and resumes.
