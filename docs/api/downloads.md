# Downloads

Downloads files from file hosters into a folder under the home directory. A batch of links is first only
**proposed**; nothing is transferred until it is explicitly started. Webshare.cz without an account is the only
provider so far. There is no UI, chat tool or approval card yet.

| Piece           | File                                                                               |
| --------------- | ---------------------------------------------------------------------------------- |
| Contract        | `libs/contracts/src/downloads/` (`downloadsContract`)                              |
| Queue           | `apps/api/src/downloads/downloads.service.ts`                                      |
| Transfer engine | `apps/api/src/downloads/transfer.ts`                                               |
| Network access  | `apps/api/src/downloads/download-http.ts`, `apps/api/src/shared/net/ssrf-guard.ts` |
| Names, folders  | `apps/api/src/downloads/destination.ts`                                            |
| Providers       | `apps/api/src/downloads/providers/` (`index.ts` is the list)                       |
| State           | `apps/api/src/downloads/downloads.store.ts`: `<data>/downloads/<batchId>.json`     |

## Endpoints

- `GET /api/downloads/providers`, `GET /api/downloads/search?provider=&q=` (404 unknown provider, 502 provider error).
- `GET /api/downloads/batches` (newest first), `GET /api/downloads/batches/:id`.
- `POST /api/downloads/batches` `{ urls, title?, destination? }` -> 201, every item `proposed` (or `failed` when the
  link is dead, protected or its name is refused). 422 for an unsupported link or a refused folder.
- `POST /api/downloads/batches/:id/start` `{ itemIds?, destination? }`: the only operation that accepts items into the
  queue. Unselected items stay `proposed` and can be started later. The folder can be changed only by the first start.
- `POST /api/downloads/batches/:id/cancel`, and per item
  `POST /api/downloads/batches/:id/items/:itemId/{pause,resume,cancel,retry}`.

404 = unknown id, 409 = the state does not allow it. `GET /api/events` carries `{ scope: "downloads", batchId }` on
every state change and at most once a second while bytes arrive; refetch the batch.

None of these routes is on the chat's self-API allowlist.

## States

`proposed` -> `queued` -> `resolving` -> `downloading` -> `done`, plus `waiting` (retries by itself at `wait.until`,
with `wait.reason`), `paused`, `needs-operator`, `failed` and `cancelled`.

`acceptedAt` is set by a start and by nothing else. The queue only takes items that have it, retry and resume refuse
items without it, and a state file that claims otherwise is read back as a proposal.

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
- Remote names are sanitised (separators, control and bidi characters, leading dots, length). Folder and file must pass
  `fileDenial`, the file panel's policy: under home, nothing hidden, no `~/Library`, no ZibbyOS data or recipes, and no
  secret-looking names. The last rule also refuses harmless files with "secret", "token" or "credential" in the name.

## Adding a provider

Implement `DownloadProvider` (`providers/provider.ts`) and add it to `providers/index.ts`. Report expected outcomes as
values: `ready`, `wait`, `needs-operator` or `failed`. `resolve` already takes an optional account, but nothing stores
one yet.

## Tests

`apps/api/test/fake-webshare.ts` is a local fake of the hoster. Tests inject its transport through the
`DOWNLOAD_TRANSPORT` provider; no environment variable or setting can do that, and the URL checks run before the
transport either way.
