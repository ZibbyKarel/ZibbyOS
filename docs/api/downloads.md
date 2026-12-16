# Downloads

Downloads files from file hosters into a folder under the home directory. A batch of links is first only
**proposed**; nothing is transferred until the operator approves it. Providers: Webshare.cz and FastShare.
The web has no downloads card or page yet.

| Piece           | File                                                                               |
| --------------- | ---------------------------------------------------------------------------------- |
| Contract        | `libs/contracts/src/downloads/` (`downloadsContract`)                              |
| Queue           | `apps/api/src/downloads/downloads.service.ts`                                      |
| Approval        | `apps/api/src/downloads/download-approval.service.ts`                              |
| Agent tools     | `apps/api/src/downloads/download-mcp-tools.ts`, `download-tools.service.ts`        |
| Transfer engine | `apps/api/src/downloads/transfer.ts`                                               |
| Network access  | `apps/api/src/downloads/download-http.ts`, `apps/api/src/shared/net/ssrf-guard.ts` |
| Names, folders  | `apps/api/src/downloads/destination.ts`                                            |
| Providers       | `apps/api/src/downloads/providers/` (`index.ts` is the list)                       |
| State           | `apps/api/src/downloads/downloads.store.ts`: `<data>/downloads/<batchId>.json`     |

## Endpoints

- `GET /api/downloads/providers`, `GET /api/downloads/search?provider=&q=` (404 unknown provider, 502 provider error).
- `GET /api/downloads/batches` (newest first), `GET /api/downloads/batches/:id`.
- `POST /api/downloads/batches` `{ urls, title?, destination? }` -> 201 (at most 50 links), every item `proposed` (or
  `failed` when the link is dead, protected or its name is refused) and one `download-batch` approval. 422 for an
  unsupported link or a refused folder.
- `POST /api/downloads/batches/:id/cancel`, and per item
  `POST /api/downloads/batches/:id/items/:itemId/{pause,resume,cancel,retry}`.

404 = unknown id, 409 = the state does not allow it. Every POST needs the operator token (401). `GET /api/events`
carries `{ scope: "downloads", batchId }` on every state change and at most once a second while bytes arrive; refetch
the batch.

There is **no start route**: approving is the only way to start, see below.

## Approval

`DownloadsService.propose()` stores the batch and parks a `download-batch` approval (runId = the batch id; the batch
carries `approvalId` and `expiresAt`). `DownloadApprovalService` is its runner and the only caller of
`DownloadsService.start()`.

- **Approve**: `POST /api/approvals/:approvalId/approve` `{ selectedItemIds?, destination? }`. Both are checked before
  the decision is stored: an unknown item or a refused folder is a 422 and the approval stays pending. The selected
  items (absent = all proposed ones) are started once, the others are cancelled with `not-selected`.
- **Reject** cancels the batch (`rejected`). Cancelling a whole proposal rejects its approval in turn.
- **24 h** without a decision reject the approval and cancel the batch (`expired`); a late approve is a 409.
- A crash between the decision and its effect is finished at the next boot.
- No autonomy level covers the kind, and it can be neither answered nor revised.

The size is checked again when an item runs: a file that changed since the proposal fails with `file-changed`.

## Agent tools

`search_downloads {provider?, query}`, `propose_downloads {items, title?, destination?}` and `list_downloads` are the
same on the chat server (`zibby`) and the run server (`zibby-run`, only with a verified run id). They search, propose
and list; no tool starts, approves, resumes or cancels. File names are remote text, so they come back as one JSON row
per file inside the untrusted-data envelope. In the chat, `propose_downloads` also drops a `downloads` card
(`{ kind: "downloads", batchId }`). The `downloads` router is on the self-API's deny list.

## States

`proposed` -> `queued` -> `resolving` -> `downloading` -> `done`, plus `waiting` (retries by itself at `wait.until`,
with `wait.reason`), `paused`, `needs-operator`, `failed` and `cancelled`.

`acceptedAt` is set by the approved start and by nothing else. The queue only takes items that have it, retry and
resume refuse items without it, and a state file that claims otherwise is read back as a proposal.

While ZIBBY is paused no transfer starts: accepted items wait with `wait: { until: null, reason: "zibby-paused" }`,
running transfers finish, and the queue continues after the resume.

## Queue

- `systemConfig.maxConcurrentDownloads` (default 3) caps all providers together; each provider's own cap applies
  beneath it. Both are checked live: raising the limit starts queued items at once, lowering it lets running transfers
  finish.
- After a transfer ends its provider slot counts as taken for another `slotReleaseMs` (Webshare: 2 s).
- "No free slot" holds back the whole provider. If one of our transfers is running, the next try comes when one ends
  (at the latest after 300 s); otherwise another program on the same IP holds the slots and the waits are 30, 60, 120,
  then 300 s.
- A retryable failure is retried after 10, 30 and 60 s, each time with a fresh link, then the item fails.
- Only the primary instance runs the queue and accepts changes (409 elsewhere); a secondary reads the files.
- Shutdown aborts the transfers, stores them as `queued` and waits at most 3 s. After a restart interrupted items are
  queued again; a provider without resume starts from byte 0.

## Transfer

- HTTPS on the default port only, to hosts matching the provider's `transferHosts`; private and local addresses are
  refused in the socket's DNS lookup. Redirects are never followed.
- The reply must be a 200 (206 for a resumed part) whose `Content-Length` matches the size the provider announced. The
  size of the written file is checked again.
- Data goes to `<name>.part`, then the file gets its final name. An existing file is never replaced: the new one is
  saved as `name (1).ext`.
- Needs the remaining size of all running transfers plus 256 MB free.
- Remote names are sanitised (separators, control and bidi characters, leading dots, length). The folder must pass
  `fileDenial`, the file panel's policy: under home, nothing hidden, no `~/Library`, no ZibbyOS data or recipes, no
  secret-looking name. The file must pass it too, except for the words "secret", "token" and "credential": a new file
  from outside cannot leak anything. Key files (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_*`) stay refused.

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

Implement `DownloadProvider` (`providers/provider.ts`) and add it to `providers/index.ts`. Report expected outcomes as
values: `ready`, `wait`, `needs-operator` or `failed`. `resolve` already takes an optional account, but nothing stores
one yet.

## Tests

`apps/api/test/fake-webshare.ts` and `fake-fastshare.ts` are local fakes of the hosters. Tests inject its transport through the
`DOWNLOAD_TRANSPORT` provider; no environment variable or setting can do that, and the URL checks run before the
transport either way.
