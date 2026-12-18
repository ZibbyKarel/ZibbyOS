# TODO 3 — Downloads page rework: implementation plan

Repo: `/Users/zibar/Workspace/ZibbyOS`. Contract-first. TDD: every task writes or updates the test first, sees it fail, then implements.
Paths below are relative to the repo root.

## Rulings on ambiguous requirements (read first)

| #   | Ambiguity                                                                                                                                                                                                | Ruling (default)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Items 1 and 5 conflict. Item 1: the dialog adds links, then the page switches to the collector, "where I see all links not yet downloading". Item 5: "Přidat odkazy" adds links to the end of the queue. | The dialog puts the pasted links into the **collector** (new operator route), then switches to `?tab=collector`. Item 5 then applies to adding links **to downloads**: the collector's "Přidat ke stažení" / "+" button, `POST /downloads/batches`, and the chat tool all go **straight to the end of the queue, with no approval**. This departs from a literal reading of item 5 for the dialog. If the operator wants the dialog to queue directly instead, the change stays inside `AddLinksDialog` and costs more than one line: switch to `useCreateDownloadBatchMutation` (a different result shape and error mapping), set the cap back to `MAX_BATCH_ITEMS`, and switch tab to `progress`. **Confirm R1 with the operator before T9.**                                                                                         |
| R2  | Gate (item 5).                                                                                                                                                                                           | An operator action is not gated: a UI click with the operator token, or an **interactive** chat turn. ZIBBY's own adds keep today's approval: `zibby-run` MCP runs and **remote** chat turns (operator channel, briefing, handoff). The autonomy table has **no download action**, and `GateEvaluatorService` fails closed to `ask` on no match, so "whatever the table says" means the approval stays. No new autonomy row is invented (see open decision D1).                                                                                                                                                                                                                                                                                                                                                                         |
| R3  | Restart safety of an ungated start. `DownloadsService.revalidate()` fails every batch with accepted items unless `approvedBatch()` finds an approved `download-batch` approval.                          | Keep that invariant. The operator add writes an approval record that is **already approved**, through a new `ApprovalsService.recordOperatorApproval()`. That write happens after validation and probing, just before the batch's first store write, so a 422 leaves no orphan. It records no `approval-requested` activity, so no "approval waiting" operator-channel event fires. `DownloadApprovalService.add()` then calls `downloads.start()` directly, which keeps start-calls inside the approval service. A failed start **throws**: it does not reuse `resume()`, which swallows errors. Crash cases: approval written but no batch → an orphan approved record, harmless. Batch written but not started → `reconcile()` at boot sees an approved, linked approval and resumes it. The batch file is never trusted on its own. |
| R4  | 6.3 drag and drop "also for packages as a whole" — collector or queue?                                                                                                                                   | **Collector only.** Native HTML5 drag and drop is already wired there for links, multi-selection and packages. No dnd library exists, and none is added. The ⋯ menu's "Posunout nahoru/dolů" items **stay** as the keyboard/a11y path. 6.3 asks for real drag and drop that covers packages; it does not ask to delete the keyboard path, and keeping them is the smaller diff. What is fixed is drag and drop of **selected packages as blocks** (today a picked package dragged with other picks gets ungrouped, see T12). Reordering the **queue** (Progress tab) needs a new API and is deferred (D2).                                                                                                                                                                                                                              |
| R5  | 6.4 "packages" on the Progress tab.                                                                                                                                                                      | Packages exist only in the collector. A started batch has exactly one destination, which `itemProblem` enforces, so "a path different from the package's" can only occur in the collector. The Progress tab stays a flat list, and each row shows its batch folder.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| R6  | 6.2 control set "play, stop, skip".                                                                                                                                                                      | Per state (icon-only DS `Button`, `aria-label` = existing `row.actionAria`):<br>• queued / waiting / resolving / downloading: **pause** (`pause` icon; keeps the existing loses-progress confirm) + **skip** (= cancel the item, new `skip` icon).<br>• paused: **play** (resume) + **skip**.<br>• needs-operator: **play** (retry) + **skip** + `external` (open the file page, https only).<br>• failed / cancelled with `acceptedAt`: **play** (retry).<br>• done: `folder` (show in folder, desktop only). Clicking the name opens the file (6.6).<br>• Collector rows and package headers: **"+"** = add to downloads now.<br>"Stop" is read as pausing this one file; the global stop stays in the header.                                                                                                                        |
| R7  | 6.1 says the second line is "only progress and info". Queued items have no progress.                                                                                                                     | Line 2 holds `Progress` and "received of size · speed · remaining" while bytes are flowing or partly received. Otherwise it holds one short state note: "Ve frontě", "Pozastaveno", or the waiting reason and countdown (`row.retryIn`). The rank labels ("1. ve frontě") are removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| R8  | Item 3: which failures get a label.                                                                                                                                                                      | `Tag tone="bad"` on line 1, shown only when `state` is `failed` or `needs-operator`. The text is **"Nedostupný"** for the reasons `not-found`, `not-public`, `password-protected` and `file-changed`, and **"Chyba"** for anything else. The label links to `/activity/log?runRef=<batchId>&itemId=<itemId>`. Cancelled items get no label. Collector rows keep their availability icon and get no label.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| R9  | Item 3: entries that are not loaded or are hidden.                                                                                                                                                       | The deep link looks only in the loaded feed pages. If the entry is loaded but not rendered (its kind is hidden or merged by the activity view, or it was filtered out), the existing auto-open dialog fallback opens it, generalised from `api-error` to this entry. If it is not loaded at all, nothing is highlighted. This is acceptable because failures are recent (D4).                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| R10 | 6.5: bulk controls on Progress.                                                                                                                                                                          | Checkboxes on rows. "Fronta a běžící" gets a toolbar with Pozastavit / Pokračovat / Přeskočit, each applied to the selected items whose state allows it. "Historie" gets Zkusit znovu. All of these are client-side loops over the existing per-item mutations, with no new route. A bulk pause that would lose progress asks once, using the same warning text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| R11 | Unsupported links pasted in the dialog.                                                                                                                                                                  | The new route returns the existing `AddClipboardLinksResult` counts. The dialog closes and switches tab only when `added > 0`. Otherwise it stays open and says "nothing supported / all already collected or queued".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| R12 | Destination field of the old form.                                                                                                                                                                       | Dropped from the dialog. The folder is set in the collector: the toolbar field, a package folder, or a per-link folder.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| R13 | Dialog link cap.                                                                                                                                                                                         | The new route uses `AddClipboardLinksSchema`, so the dialog validates against `MAX_CLIPBOARD_LINKS_PER_PASTE` (50), not `MAX_BATCH_ITEMS`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R14 | Internal link component for the error label.                                                                                                                                                             | Import `NavLink` from `apps/web/features/inbox/components/links.tsx`, which is the only shared adapter today. Moving it to `apps/web/components/` is optional cleanup, not part of this TODO.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## Investigation findings (what exists today)

- Approval today: `DownloadsService.propose()` → `create()` → `requestApproval()` **always** parks a `download-batch` approval (`apps/api/src/downloads/downloads.service.ts:331-372`). This gate is hardcoded and does not come from the autonomy table. All of these reach it:
  - `POST /downloads/batches` (`downloads.controller.ts` `createBatch`)
  - collector `toBatch` (`download-collector.service.ts:257`)
  - the chat MCP tool `propose_downloads` (`chat-mcp.controller.ts:836`)
  - the run MCP tool (`runner/run-mcp.controller.ts:207`, `requestedBy: runId`)
- `DownloadApprovalService` is the only caller of `start()`, through `resume()`. `revalidate()` at boot cross-checks accepted items against an approved approval.
- Chat profile: `ChatTurnProfile` is `"interactive" | "remote"` (`chat/chat-turn-profile.ts`). Both kinds of turn get a per-turn MCP token (`chat-session.service.ts:1482` remote, `:1738` interactive, `:1865` re-accept of durable interactive turns after a restart). The token carries no profile today, and `buildServer(conversationId)` cannot tell the two apart.
- Activity deep link: `ActivityLogScreen` already supports `?error=<traceId>` for `api-error` only. It highlights with `tint="focus"`, scrolls into view once, and auto-opens a dialog when the row is not rendered. This mechanism is reused and generalised.
- Download activity is batch-level only: `downloads.started`, `downloads.end` (when the whole batch ends), `downloads.startFailed`. A file failing inside a running batch has no entry, so one is added.
- Open a file in its default app: `getDesktopOpenPath()` / `getDesktopShowInFolder()` in `apps/web/features/web/desktopWeb.ts`, already used by `DownloadItemRow`. No new IPC is needed.
- Drag and drop: there is no dnd dependency. `DownloadCollector` uses native `draggable` with `collectorOrder.ts` (`blocksOf`, `dropBefore`, `stepOrder`), and packages are draggable.
- DS has: `Checkbox`, `Dialog`, `Progress`, `Tag`, `TextLink` (`linkComponent={NavLink}` from `apps/web/features/inbox/components/links.tsx`), icon-only `Button` (`icon` with no children), and the icons `play`, `pause`, `stop`, `plus`, `x`, `folder`, `external`, `retry`. There is **no `skip` icon**; it is added to the DS (decision: DS, because it is a generic glyph).
- Keep `DownloadProposalForm` and `DownloadBatchApproval`. `ApprovalSheet`, `ApprovalsWidgetCard` and `DownloadsWidgetCard` still use them for ZIBBY's own proposals. `DownloadItemRow` is shared with the chat `DownloadsWidgetCard`.
- Vitest projects: `api`, `contracts`, `web` (i18n catalog checks), `web-components` (features/**/components, screens). The design-system config has **no name\*\*, so run it by path from the package directory.

## Validation commands (per task)

```bash
pnpm exec prettier --write <touched files>
pnpm exec eslint --fix <touched files>
pnpm exec vitest run <test file> --project <api|contracts|web-components>
# i18n catalog parity whenever cs.json/en.json change:
pnpm exec vitest run --project web
# DS (unnamed project):
cd libs/design-system && pnpm exec vitest run src/components/Icon/Icon.test.tsx
```

Before handoff (once, at the end): `pnpm check:types`, then `graphify update .` (see the memory note on the self-knowledge pre-commit gate).

---

## Tasks (ordered; each one is independently testable)

### T1 — Contracts: operator "add links to collector" route + direct-add wording

Files:

- `libs/contracts/src/downloads/download-collector.contract.ts`
  - Change `CollectorEntrySchema.source` from `z.literal("clipboard")` to `z.enum(["clipboard", "manual"])`. Old files still parse.
  - Add the route `addCollectorLinks`: `POST /downloads/collector/links`, body `AddClipboardLinksSchema`, responses `200: AddClipboardLinksResultSchema, 401, 409`. Summary: "Collect pasted links (operator token; not tied to the clipboard watch)".
- `libs/contracts/src/downloads/downloads.contract.ts`
  - Change the `createBatch` summary/doc to "Add links to the end of the download queue (operator token; no approval)". The response shape does not change (201 `DownloadBatch`, now already started).

Tests first: `libs/contracts/src/downloads/download-collector.contract.test.ts`. Add cases for the route path/method and for `source: "manual"` parsing.
`pnpm exec vitest run libs/contracts/src/downloads --project contracts`

### T2 — API: `ApprovalsService.recordOperatorApproval()`

File: `apps/api/src/approvals/approvals.service.ts`

- New method `recordOperatorApproval(input: RequestApprovalInput): Promise<Approval>`. It persists the record with `status: "approved"`, `requestedAt = decidedAt = now`, and **no** `decidedBy`, because absent means the operator. It goes through `storage.create`. It records **no** `approval-requested` activity and does not call `runners.resume`, because the caller starts the effect itself. Callers: only `DownloadApprovalService.add()`, which is reached only through operator-token routes and interactive chat tokens. Write that on the docblock. **Security review**: this is a way to mint an approved record, so T2 and T5 get a focused review before merge.

Tests first: `apps/api/src/approvals/approvals.service.test.ts`:

- the stored record is approved with `decidedAt`;
- `activity.record` was not called with `approval-requested`;
- no runner `resume` call.

`pnpm exec vitest run apps/api/src/approvals/approvals.service.test.ts --project api`

### T3 — API: operator add goes straight to the end of the queue (item 5 core)

Files:

- `apps/api/src/downloads/downloads.service.ts`: `create()` (make it public as `createBatch`, with no route) takes an optional `approve?: (batch: DownloadBatch) => Promise<string>`. The callback is called **after** provider/folder validation and probing and **right before** `store.write`. Its returned id is written as `approvalId` (with `expiresAt: null`) in that first write. When the callback throws, nothing is written.
- `apps/api/src/downloads/download-approval.service.ts`: new `add(input: CreateDownloadBatch): Promise<DownloadBatch>`:
  1. `batch = await downloads.createBatch(input, undefined, { approve: async (b) => (await approvals.recordOperatorApproval({ runId: b.id, kind: "download-batch", skill: "downloads", action: "downloads.start", risk: "medium", detail: "Operator added N file(s) to <folder>\n<name · size · provider>…" })).id })`. An unsupported link or a refused folder throws `DownloadInvalidError` here (422) and leaves no approval behind.
  2. If no item is `proposed` (every probe failed): `cancelBatch(id, { reason: "start-failed", message: "none of the links can be downloaded" })`, then **throw** `DownloadInvalidError`. T6 records the per-file entries.
  3. `await downloads.start(id, {})`. This puts every `proposed` item in the queue with `acceptedAt = now`, so they land at the end (the pump sorts by `acceptedAt`). On error: `cancelBatch(id, { reason: "start-failed", message })`, record `downloads.startFailed`, then **rethrow**. `prepareFolder` raises `DownloadInvalidError` → 422 `folderRefused`, as today.
  4. Record `downloads.started` through the existing private `record()`.
  5. Return `downloads.get(id)`.
     Do **not** route this through `resume()`: it swallows a failed start, and `toBatch` would then delete the collector links of a batch that never queued.
- `apps/api/src/downloads/downloads.controller.ts`: `createBatch` calls `approval.add(body)`, which needs `DownloadApprovalService` injected. The error mapping is unchanged (422 / 409).
- `apps/api/src/downloads/download-collector.service.ts`: `toBatch` calls `approval.add(...)` instead of `downloads.propose(...)`. Inject `DownloadApprovalService`, which is in the same module (`downloads.module.ts` already provides it). Watch for a DI cycle: `DownloadApprovalService` does not depend on the collector, so there is none. Update the docblocks that say "nothing starts: the approval decides".

Tests first:

- `download-approval.service.test.ts`:
  - "operator add starts at once": items are `queued`, `acceptedAt` is set, `startedAt` is set, the approval is `approved`, and there is no pending approval;
  - "a later add queues behind an earlier one" (`acceptedAt` order);
  - "**an operator-added batch survives a restart**": a new `DownloadsService` over the same store → `onModuleInit` → the items are still `queued`/accepted, not `start-failed`;
  - "crash after create, before start": the batch is stored with an approved, linked approval → `onApplicationBootstrap` reconcile starts it;
  - "a refused folder throws 422 and leaves no approval record";
  - "all links fail the probe → throws, the batch is cancelled `start-failed`".
- `download-collector.service.test.ts`:
  - `toBatch` returns a started batch and removes the links;
  - "**a failed add keeps the links in the collector**" (folder refused / nothing startable).
- Controller-level: update any `createBatch` e2e/unit expectations from "proposed" to "queued" (grep `createBatch` in `apps/api` tests).

`pnpm exec vitest run apps/api/src/downloads/download-approval.service.test.ts apps/api/src/downloads/download-collector.service.test.ts --project api`

### T4 — API: collector accepts pasted links from the operator

Files:

- `apps/api/src/downloads/download-collector.service.ts`: split `ingest(urls)` into `ingest(urls, source: "clipboard" | "manual" = "clipboard")`. Only `clipboard` checks `downloadClipboardWatch` (and throws 409 when the watch is off). Entries store `source`. Everything else is shared: dedupe against the collector and the open queue, the full limit, the background availability check, and the `unsupported` count.
- `apps/api/src/downloads/download-collector.controller.ts`: `addCollectorLinks` behind `operator(headers)` → `collector.ingest(body.urls, "manual")`, with 409 mapping as for the clipboard route.

Tests first: `download-collector.service.test.ts`:

- manual links are collected while the watch is off;
- they are deduped against queued URLs;
- unsupported links are counted;
- the clipboard route still refuses while the watch is off.

`pnpm exec vitest run apps/api/src/downloads/download-collector.service.test.ts --project api`

### T5 — API: chat adds directly in an interactive session only

Files:

- `apps/api/src/chat/chat-mcp-auth.service.ts`: `mintTurnToken(conversationId, profile: ChatTurnProfile = "remote")` and `acceptTurnToken(token, conversationId, profile = "remote")`. Store the profile next to the conversation id. Add `isInteractive(token): boolean`, constant-time like `conversationFor`; unknown or boot token gives `false`.
- `apps/api/src/chat/chat-session.service.ts`: pass `"interactive"` at `:1738` (`startDurableTurn`). At `:1865` (re-accept after a restart), pass the record's own `record.profile`, which is stored on the turn record at `:1786`; do not hardcode it. Leave `:1482` (remote) on the default.
- `apps/api/src/chat/chat-mcp.controller.ts`: read the bearer token off `req.headers.authorization` next to `conversationIdFromUrl`, call `buildServer(conversationId, interactive)`, and pass `{ direct: interactive }` to `registerDownloadTools`.
- `apps/api/src/downloads/download-mcp-tools.ts`: with `opts.direct`, the tool `propose_downloads` (name kept, so prompts and skills don't break) gets the description "ADD files to the end of the download queue (the operator's own session)…" and calls `tools.add(...)`. Without it, the current text and behaviour stay. The run MCP server never passes `direct`.
- `apps/api/src/downloads/download-tools.service.ts`: new `add(input)` → `approval.add(input)`. The result text says "Added N file(s) to the end of the download queue" and never "NOTHING IS DOWNLOADING". Keep `onProposed` pushing the `downloads` widget, which then shows live rows.

Tests first:

- `apps/api/src/chat/chat-mcp-auth.guard.test.ts`, or a new `chat-mcp-auth.service.test.ts`: interactive vs remote vs boot token.
- `download-tools.service.test.ts`: `add` starts the batch and its text has no "NOTHING IS DOWNLOADING"; `propose` is unchanged.
- If a chat-mcp controller test exists (grep `registerDownloadTools` in tests): a remote token still proposes.

`pnpm exec vitest run apps/api/src/chat/chat-mcp-auth.guard.test.ts apps/api/src/downloads/download-tools.service.test.ts --project api`

### T6 — API: one activity entry per failed file (item 3 data)

Files:

- `apps/api/src/downloads/downloads.service.ts`: inject `@Optional() activity?: ActivityLogService`, which is global (follow the existing optional-injection comment style). Add a private `recordProblem(batch, item)` that writes `activity.record({ kind: "download-batch", summary: "download failed: <name>: <message>", summaryKey: "downloads.itemFailed" | "downloads.itemNeedsOperator", summaryParams: { name, message, reason }, refs: { runRef: batch.id, itemId: item.id, action: "downloads.item", status: item.state } })`. Call it:
  - in `fail()`'s terminal branch: change the signature to `fail(batch, item, error)` and update the two callers at `:833` and `:902`;
  - at the `needs-operator` transition (`:933`; the batch is in scope in `run`);
  - for items that are **already `failed` right after the probe**. `proposeItem` sets `failed` at `:772` without going through `fail()`, and this is the main "Nedostupný" case (`not-found` and similar). Expose `recordProblem` publicly (or as a `recordProbeFailures(batch)` helper), and have `DownloadApprovalService.add()` call it once after `createBatch` for every item with `state === "failed"`. This happens before the "nothing startable" throw too, so those rows' labels have an entry to link to.
    Do not call it from boot `revalidate`.
- `apps/web/i18n/messages/{cs,en}.json` → `activitySummary.downloads.itemFailed` / `itemNeedsOperator`.

Tests first: `downloads.service.test.ts`:

- a non-retryable failure records exactly one entry with `runRef` and `itemId`;
- a retryable failure that waits records none;
- needs-operator records one;
- in `download-approval.service.test.ts`: an operator add with one `not-found` link and one good link records one `downloads.itemFailed` entry with that item's `itemId`.

`pnpm exec vitest run apps/api/src/downloads/downloads.service.test.ts --project api` + `pnpm exec vitest run --project web`

### T7 — DS: `skip` icon

Files: `libs/design-system/src/assets/icons/skip.tsx` (skip-forward glyph in the same stroke style as `play.tsx`), imported and added to the `paths` / `iconNames` registry in `libs/design-system/src/assets/icons/index.ts`. The DS skill ("Icons") says **no per-icon tests and no per-icon stories**: the shared all-icons story picks it up automatically.
Check: the existing `libs/design-system/src/components/Icon/Icon.test.tsx` stays green (`cd libs/design-system && pnpm exec vitest run src/components/Icon/Icon.test.tsx`), and `pnpm check:types` passes once T11 uses `name="skip"`. This is the only task without a new test, by DS rule.

### T8 — Web: Activity deep link to one entry (item 3 target)

File: `apps/web/features/activity/screens/ActivityLogScreen.tsx`

- Generalise `target`. It comes from `?error=<traceId>` (as today) **or** `?runRef=<id>&itemId=<id>`, and resolves to the newest loaded entry whose `refs.runRef` and `refs.itemId` match. Read both with `useSearchParams` as today.
- Reuse the existing `focusId` / `focusRef` / `tint="focus"` / auto-open-once logic unchanged.
- Generalise the dialog from `openError` to `openDetail`. `api-error` entries keep their current table. Any other entry shows a `DetailTable` with summary (`summaryOf`), time, `refs.status` and the `runRef` / `itemId`. So a download failure that is hidden or merged by the view still opens.

Tests first: `apps/web/features/activity/screens/ActivityLogScreen.test.tsx`:

- `?runRef=dl-1&itemId=2` highlights that row (focus tint / `aria-current`, whatever the error case asserts today);
- when that kind is hidden by the view, the detail dialog opens with the summary.

`pnpm exec vitest run apps/web/features/activity/screens/ActivityLogScreen.test.tsx --project web-components`

### T9 — Web: page header and sections (items 1, 4, 5)

Files:

- `apps/web/features/downloads/screens/DownloadsScreen.tsx`:
  - Header: two ghost buttons side by side. **"Spustit stahování"** is enabled only when `stopped` and calls `setStopped(false)`. **"Zastavit vše"** is enabled only when not stopped and keeps the existing loses-progress confirm. The "Přidat odkazy" primary button opens `AddLinksDialog`.
  - Remove the `Section` "Čeká na schválení", the `proposals` and `isProposal` usage, and the `DownloadsScreenTestId.Approval` id. Remove the inline "Přidat odkazy" section.
  - Pass `onAdded={() => setTab("collector")}` to the dialog.
- `apps/web/features/downloads/components/DownloadLinksForm.tsx` → rename to `AddLinksDialog.tsx` (a DS `Dialog` with the textarea, same http(s) validation but capped at `MAX_CLIPBOARD_LINKS_PER_PASTE` (R13), no destination field). It submits through the new `useAddCollectorLinksMutation`. On `added > 0` it closes and calls `onAdded`. Otherwise it shows R11's message.
- `apps/web/features/downloads/mutations/useAddCollectorLinksMutation.ts` (+ `index.ts` export) invalidates the collector query key. Delete `useCreateDownloadBatchMutation` if `grep` shows no remaining user.
- i18n `downloads.page.startDownloads`; `downloads.links.*`: new dialog title/submit ("Přidat do sběrače") and the hint without the approval wording, "nothing added" texts. Remove `page.approval`, `page.noApproval`, `page.startAll`. Change `page.queueHint` to "v pořadí přidání" (not "schválení"). Remove the "Složku jde změnit i při schválení." sentences.

Tests first: `apps/web/features/downloads/screens/DownloadsScreen.test.tsx`:

- replace "splits proposals, the ordered queue and the history" with "shows no approval section";
- "Přidat odkazy opens a dialog; submitting collects the links and switches to the collector tab";
- "stays open and explains when nothing was added";
- "start button enabled only when stopped; stop only when running";
- drop the destination-picker test of the pasted form.

`pnpm exec vitest run apps/web/features/downloads/screens/DownloadsScreen.test.tsx --project web-components` + `--project web`

### T10 — Web: one row layout for collector and downloads (6, 6.2, 6.4 display)

New local domain composite (no DS addition; it is downloads-specific): `apps/web/features/downloads/components/LinkRow.tsx`. It is a slot layout, built only from DS `Stack` / `Container` / `Typography`:

```
line 1: [select?] [ProviderIcon] [status icon] [link: grow, truncate] [label?] [destination?: max 16rem, truncate] [actions]
line 2 (optional): children (progress + info)
```

- Rework `CollectorRow.tsx` onto `LinkRow`:
  - `destination` becomes optional and is shown only when given;
  - add a **"+"** icon button (`onAdd`) before the ⋯ menu;
  - keep the move up/down menu items (R4) and the drag handlers.
- `DownloadCollector.tsx` `row()`:
  - inside a package, pass `destination` only when `(entry.destination ?? pkg.destination) !== pkg.destination`; outside a package, always pass it (6.4);
  - wire `onAdd` to add that one entry, reusing `addSelected` logic for `[entry]`.
- i18n: `collector.addOne` ("Přidat ke stažení"). Update `collector.hint` / `destinationHint` to drop the approval wording.

Tests first: `DownloadCollector.test.tsx`:

- "+ on a row adds just that link";
- "a link in a package shows no folder when it equals the package's, and shows it when it differs".

`pnpm exec vitest run apps/web/features/downloads/components/DownloadCollector.test.tsx --project web-components` + `--project web`

### T11 — Web: download row redesign (6.1, 6.2, 6.6, items 2, 3)

File: `apps/web/features/downloads/components/DownloadItemRow.tsx`, rebuilt on `LinkRow`:

- Line 1:
  - optional `Checkbox` (`picked` / `onPick` props; absent in the chat widget);
  - `ProviderIcon`;
  - availability icon: `check`/ok while not failed, `x`/bad for R8 "unavailable" reasons, `help`/faint otherwise;
  - the link: for `done` with a desktop bridge, a text button (DS `Button intent="ghost"` or `TextLink` with `onClick`) that calls `getDesktopOpenPath()(item.path)` (6.6). Otherwise a `TextLink` to `item.url` (http(s) only) labelled with `item.name`;
  - the R8 error `Tag` wrapped in `TextLink linkComponent={NavLink} href="/activity/log?runRef=…&itemId=…"`;
  - `batch.destination` on the right;
  - the R6 icon buttons.
- Line 2 per R7 (`Progress` + "received of size · speed · remaining", or the state note).
- Remove the `position` prop and `DownloadItemRowTestId.Position`. Remove the separate "Otevřít soubor" button and the `MenuButton`; "show in folder" becomes the `folder` icon button. Keep the pause confirm (inline on line 2) and the error/openProblem alerts.
- Update callers: `DownloadsScreen.tsx` (drop `positions`), `features/zibby/widgets/DownloadsWidgetCard.tsx` (drop `positions`). Delete `queuePositions` from `downloads.ts` only if no other user remains (`activeEntries` uses it for sorting, so it probably stays).
- i18n: `row.skip` ("Přeskočit"), `row.unavailable` ("Nedostupný"), `row.error` ("Chyba"), `row.showInFolder`, `row.queued` ("Ve frontě"). Remove `row.position`.

Tests first: `DownloadItemRow.test.tsx`:

- "one line of controls: queued shows pause+skip, paused shows play+skip, failed shows play, done shows folder";
- "no queue-position label";
- "failed row shows 'Chyba' linking to /activity/log?runRef=…&itemId=…; not-found shows 'Nedostupný'";
- "done: clicking the name opens the file via the desktop bridge" (replaces the open-file button test);
- keep the speed/ETA and open-failure tests, adjusted to the new markup.
  Also update `features/zibby/widgets/DownloadsWidgetCard.test.tsx` where it asserts positions or buttons.

`pnpm exec vitest run apps/web/features/downloads/components/DownloadItemRow.test.tsx apps/web/features/zibby/widgets/DownloadsWidgetCard.test.tsx --project web-components` + `--project web`

### T12 — Web: selectable packages and package-as-a-whole drag (6.3, 6.4)

Files:

- `CollectorPackage.tsx`: add a `Checkbox` (`picked` = every member picked, `onPick` toggles all members) and a **"+"** icon button (`onAdd` adds the package's links as one batch).
- `DownloadCollector.tsx`: wire both. **Fix the multi-selection drag so packages move as blocks.** Today a row's `onDragStart` puts every picked id into `{ ids }` without `packageId`. `dropOnEntry` then sees a "regroup" and **moves the picked packages' links out of their packages**. Change it so that when the selection contains whole packages, the dragged set is the selected blocks in displayed order: `blocksOf(entries)` filtered to blocks with any picked member, whole packages included. Only loose picked links change package on drop; whole packages keep their `packageId`, and the drop is a pure `reorder` of the concatenated ids before the target block. A package header's own drag (`{ ids, packageId }`) uses the same block path when the package is picked together with other selections. `collectorOrder.ts` gets a small pure helper for this (`selectedBlocks(entries, picked)`) with its own unit test in `collectorOrder.test.ts`.

Tests first:

- `collectorOrder.test.ts`: `selectedBlocks` keeps whole packages as blocks and loose links as singletons, in displayed order.
- `DownloadCollector.test.tsx`:
  - "checking a package selects all its links";
  - "dragging a package header onto a link reorders the whole package" (`fireEvent.dragStart` / `dragOver` / `drop`; assert the `reorderCollector` body, no `moveCollectorEntries` call);
  - "**two picked packages dragged together stay packages**" (no `moveCollectorEntries` with `packageId: null`);
  - "dragging two selected loose links into a package moves both into it".

`pnpm exec vitest run apps/web/features/downloads/collectorOrder.test.ts --project web-components` (the `features/*/*.test.ts` glob covers it)

`pnpm exec vitest run apps/web/features/downloads/components/DownloadCollector.test.tsx --project web-components`

### T13 — Web: selection and bulk controls on the Progress tab (6.5)

Files:

- `DownloadsScreen.tsx`:
  - `picked: Set<entryKey>` state per section (one set is enough: keys are unique). Pass `picked` / `onPick` to `DownloadItemRow`.
  - Above each list, a `Stack` row with "Vybrat vše" and the R10 buttons, each disabled when no selected entry is eligible.
  - The actions run `mutateAsync` in a loop over the eligible selected entries with the existing per-item mutations (`usePauseDownloadMutation`, `useResumeDownloadMutation`, `useCancelDownloadMutation`, `useRetryDownloadMutation`), then clear the selection. On an error they show the existing `row.failed` / `row.conflict` text.
  - The bulk pause confirm reuses `row.pauseWarning` when any selected running item would lose progress (provider `resumable !== true`, as in `stopLosesProgress`).
- i18n: `page.selectAll`, `page.selected`, and the bulk button labels (reuse `row.pause` / `row.resume` / `row.skip` / `row.retry` texts where they read well).

Tests first: `DownloadsScreen.test.tsx`:

- "queue toolbar pauses only the selected pausable items";
- "history toolbar retries the selected failed items";
- "history has no pause/skip; queue has no retry".

`pnpm exec vitest run apps/web/features/downloads/screens/DownloadsScreen.test.tsx --project web-components` + `--project web`

### T14 — Handoff checks

- `pnpm exec vitest run --project api apps/api/src/downloads apps/api/src/approvals apps/api/src/chat`
- `pnpm exec vitest run --project web-components apps/web/features/downloads apps/web/features/activity apps/web/features/zibby/widgets apps/web/features/approvals`
- `pnpm exec vitest run --project web` (i18n parity), `pnpm check:types`, `graphify update .`
- Manual smoke (desktop app):
  - paste links → collector tab;
  - "+" → the item is at the end of the queue with no approval card;
  - restart the API → the item is still queued;
  - an interactive chat "stáhni X" → queued;
  - a failing link → "Chyba" → the Activity row is highlighted.

---

## Open decisions for the operator (defaults already applied above)

- **D1 — Autonomy row for downloads.** ZIBBY's own adds (runs, remote chat) stay behind an approval because the table has no download action and the evaluator fails closed to `ask`. If you want to be able to set that to auto, the follow-up is a `download` action in `AUTONOMY_ACTIONS` (default `semi`) plus an `evaluateAt` check in `DownloadsService.propose`. Not done here.
- **D2 — Queue reordering on Progress.** Deferred. Cheapest path: a `POST /downloads/queue/order` that permutes the existing `acceptedAt` values of the listed queued items (the pump and `activeEntries` already sort by it). Reuse `dropBefore` and the collector drag handlers, with batch headers as the "package".
- **D3 — Approvals history.** Every operator add leaves one already-approved `download-batch` record (the durable start proof). It will appear in the approvals history and is never pending.
- **D4 — Old failures.** The Activity deep link only finds entries in the already-loaded feed pages. Failures recorded before T6 have no per-file entry, so their label links to a page with nothing highlighted.
- **D5 — ZIBBY proposals on the Downloads page.** With the approval section removed, a run's proposal is visible only in Approvals and in its chat card, not on `/work/downloads`.

## Risks

- **DI:** `DownloadCollectorService` and `DownloadsController` now depend on `DownloadApprovalService`. All three are in `DownloadsModule` and there is no cycle, but verify that the Nest boot e2e still starts.
- **The `propose_downloads` name is kept** in interactive mode while it now starts downloads. The description must say so clearly. A rename to `add_downloads` is possible, but agent prompts and skills that mention `propose_downloads` would need a sweep.
- **The `DownloadItemRow` rewrite also changes the chat widget card.** Keep its test green in T11.
- **Native drag and drop** has no keyboard path of its own. The move up/down menu items are kept for that (R4). If the operator really wants them gone, note the a11y regression in the PR.
- **T12 changes the drop semantics for mixed selections** (packages plus loose links). The new `collectorOrder` unit test pins them.
