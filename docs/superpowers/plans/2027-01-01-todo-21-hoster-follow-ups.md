# Hoster follow-ups (Sdilej free-limit backoff, approximate size, collector parallel limit) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the code-verifiable follow-ups of the hoster work: a growing wait for Sdilej's free limit (and a tested recovery), the rounded page size shown to the operator as approximate, and a collector availability check that respects each provider's parallel limit.

**Architecture:** All in the downloads module. `DownloadsService.attempt()` computes a growing `until` for `free-limit` like the torrent `no-peers` wait already does. The probe's `approxSize` is stored on the item (new optional contract field) and the web shows it as "asi 120 MB" while `size` is `null`. `DownloadCollectorService.checkAvailability()` runs one worker pool per provider, sized `min(PROBE_CONCURRENCY, provider.capabilities.anonymous.maxParallel)`, the pattern `DownloadsService.propose` already uses (`PROBE_PARALLEL`).

**Tech Stack:** NestJS (apps/api), ts-rest + zod (libs/contracts), Next.js 15 + next-intl + TanStack Query (apps/web), vitest.

**Spec:** docs/superpowers/specs/2027-01-01-todo-21.md

## Current state (verified in code, 2027-01-01)

- `free-limit` exists: `SdilejProvider.probe()` returns `{ kind: "file", …, unavailable: "free-limit" }` (`apps/api/src/downloads/providers/sdilej.provider.ts:119-126`); `DownloadsService.attempt()` calls `waitForLink(item, provider, { until: null, reason: unavailable })` (`downloads.service.ts:1625`), so every wait is the flat `UNSPECIFIED_WAIT_MS = 5 * 60_000` until `maxWaitMs` (24 h). **No growth.** The growing pattern exists for torrents (`waitForPeers`, `downloads.service.ts:1719-1725`, `MAX_PEER_WAIT_FACTOR = 12`).
- Recovery path in code: a `ready` resolve deletes `waitingSince` (`downloads.service.ts:1644`), so a later wait starts fresh. No test covers free-limit → recovery → done.
- `approxSize` is read from the Sdilej file page and only used for the half/double sanity check (`downloads.service.ts:1679`). It is **not** on `DownloadItemSchema` (`libs/contracts/src/downloads/download.schema.ts:88`), so the web shows "velikost zatím neznámá" (`DownloadItemRow.tsx:131-134`, `DownloadProposalForm.tsx:125`). Search hits already carry `sizeApproximate`.
- `DownloadCollectorService.checkAvailability()` (`download-collector.service.ts:124-136`) runs `PROBE_CONCURRENCY = 3` workers over one mixed queue: three Sdilej/FastShare links (`maxParallel: 1`) are probed at once. Test `"probes at most 3 links at a time"` (`download-collector.service.test.ts:519`) pins the old behaviour with Webshare (`maxParallel: 2`) and must change.
- Dropbox: no Dropbox-specific code exists; a Dropbox link goes through `DirectProvider`, and `?dl=0` already fails as `bad-response` (documented, `docs/api/downloads.md:732`).

## Global Constraints

- pnpm only. Contract-first: the `DownloadItemSchema` change lands in `libs/contracts` before the API/web use it.
- `apps/web` composes UI from `libs/design-system` only; no Tailwind classes, no inline `style`. Czech UI copy through next-intl (`apps/web/i18n/messages/cs.json` + `en.json`, namespace `downloads`).
- No `any`; `strict` + `noUncheckedIndexedAccess`.
- Per-file validation after each edit: `pnpm exec prettier --write <file>` and `pnpm exec eslint --fix <file>`; run only the related test file (`pnpm exec vitest run <path> --project api|web|contracts`).
- Docs under `docs/api/downloads.md` are updated in the task that changes the behaviour.
- After code changes: `graphify update .`.

## Rulings

- Ruling: free-limit wait = `freeLimitRetryMs` (new `DownloadsOptions` field, default `300_000`) × `2^misses`, capped at factor 12 → 5, 10, 20, 40, 60, 60 … minutes — mirrors the existing `no-peers` backoff the operator already accepted; the 24 h `maxWaitMs` cap is unchanged — cost if wrong: recovery noticed up to 1 h late instead of 5 min.
- Ruling: recovery is proven by a fake-provider test (free-limit twice, then a free link → `done`), not live — the live recovery check is out of scope per the task note — cost if wrong: the real site may recover differently (e.g. never within 24 h), which only a live check shows.
- Ruling: store the rounded size as `approxSize?: number` on `DownloadItem` (optional, so old batch files still parse) and keep it after the real size arrives; the UI prefers `size` whenever it is non-null — simplest, no clearing logic — cost if wrong: a stale field in finished batch files, harmless.
- Ruling: Czech copy `"approxSize": "asi {size}"`, English `"about {size}"` — plain words over a `≈` symbol, readable by screen readers — cost if wrong: one string change.
- Ruling: the collector's cap becomes per provider (`min(3, anonymous.maxParallel)`), with no extra global cap — matches `DownloadsService.propose`, and the original comment's concern is "must not hammer the provider" — cost if wrong: up to 3 × number-of-providers probes in flight at once (6 providers, at most ~11 requests), still small.
- Ruling: collector probes are not coordinated with the download queue's live slots — a probe is a page read, not a transfer, and Sdilej's one-slot rule is about transfers — cost if wrong: a probe during a running Sdilej download might see a "busy" page; the entry would read `available: null` (unknown), never `false`.
- Ruling: no Dropbox code change — the item says only that it was never tried live; the existing offline tests already cover `?dl=0` HTML refusal — cost if wrong: none beyond the already documented gap.

## Review Focus

- A free-limit item that the operator pauses and resumes mid-backoff: the resume resets the count (existing `waitingSince` clearing), so the next wait is 5 min again, not the grown one. Pinned in Task 1 (`"a resume starts the free-limit wait from 5 minutes again"`).
- The grown wait must still respect the 24 h cap: an item whose next grown wait would end past `maxWaitMs` fails with `temporarily-unavailable` (existing `it.each` test at `downloads.service.test.ts:976` keeps passing; Task 1 runs it).
- A batch file written before this change (no `approxSize`) must still load and render "velikost zatím neznámá". Pinned in Task 2 (contract test) and Task 3 (row test without `approxSize`).
- A torrent or direct item with `size: null` and no `approxSize` keeps showing "velikost zatím neznámá" / "velikost neznámá"; a finished item with a real size never shows "asi". Pinned in Task 3.
- A collector list mixing providers must still check every entry, and a provider that never answers must not stall another provider's pool. Pinned in Task 4 (`"a provider that never answers does not hold back another provider's checks"`).

## Out of scope

- Live recovery check of Sdilej's free limit, capturing the real "paid only" page as a fixture, and trying a real Dropbox link — need the live sites (task note).
- Coordinating collector probes with the download queue's slot holds (see Ruling).

---

### Task 1: Growing free-limit wait and tested recovery

**Files:**

- Modify: `apps/api/src/downloads/downloads.service.ts` (`DownloadsOptions` ~l.87, `DEFAULT_DOWNLOADS_OPTIONS` ~l.112, constants ~l.127-134, `attempt()` ~l.1625)
- Test: `apps/api/src/downloads/downloads.service.test.ts` (next to the free-limit `it.each` at ~l.976)
- Docs: `docs/api/downloads.md` (Sdilej "Free limit" bullet ~l.670-673; wait list ~l.390)

**Interfaces:**

- Produces: `DownloadsOptions.freeLimitRetryMs: number` (default `300_000`); constant `MAX_FREE_LIMIT_WAIT_FACTOR = 12`.

- [ ] **Step 1: Write the failing tests** (in the describe that holds the free-limit `it.each`; hoist or copy the `waitMs` helper from ~l.2237 — `Date.parse(item.wait?.until ?? "") - Date.parse(item.updatedAt)`)

```ts
it("the free-limit wait doubles up to an hour", async () => {
  const advance = freezeClock();
  let probes = 0;
  const limited: DownloadProvider = {
    ...otherProvider(fake),
    probe: async () => (
      probes++,
      { kind: "file", name: "a.bin", size: null, unavailable: "free-limit" }
    ),
  };
  const { service, config } = await boot(3, {}, { providers: [limited] });
  const id = await startAll(service, [other("a")]);
  for (const [i, minutes] of [5, 10, 20, 40, 60, 60].entries()) {
    await until(() => expect(probes).toBe(i + 1));
    await until(async () => {
      const item = await first(service, id);
      expect(item).toMatchObject({ state: "waiting", wait: { reason: "free-limit" } });
      expect(waitMs(item)).toBe(minutes * MINUTE);
    });
    advance(minutes * MINUTE + 1);
    await config.write(config.current()); // the queue looks again
  }
});

it("recovers once the site offers the free download again", async () => {
  // probe: free-limit for the first 2 calls, then { kind: "file", name: "a.bin", size: null }
  // resolve/transfer: otherProvider(fake) with fake.add("a")
  // drive with freezeClock + advance(5 / 10 min + 1) + config.write as above
  // expect: untilStates(service, id, ["done"]); item.retries === 0; item.error === null
});

it("a resume starts the free-limit wait from 5 minutes again", async () => {
  // free-limit always; after the 10-minute wait is observed: service pause + resume of the item
  // (use the same pause/resume calls the existing "time held by a ZIBBY pause" tests use for items)
  // expect: the next wait is 5 * MINUTE
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm exec vitest run apps/api/src/downloads/downloads.service.test.ts --project api -t "free"`
Expected: "doubles" FAILS (second wait is 5 min, not 10); the recovery test may already pass (it pins existing behaviour — keep it).

- [ ] **Step 3: Implement** in `attempt()`: when `unavailable` is set, read `misses` from `this.waitingSince.get(item)?.misses ?? 0` and call `waitForLink(item, provider, { until: new Date(Date.now() + Math.min(2 ** misses, MAX_FREE_LIMIT_WAIT_FACTOR) * this.options.freeLimitRetryMs), reason: unavailable })`. Add `freeLimitRetryMs` to `DownloadsOptions` (doc comment: "The first wait after a site's free limit; it doubles with every miss, up to 12 times this.") and `DEFAULT_DOWNLOADS_OPTIONS`.

- [ ] **Step 4: Run the whole file**

Run: `pnpm exec vitest run apps/api/src/downloads/downloads.service.test.ts --project api`
Expected: PASS, including the existing `"waits for a free download the site does not offer"` `it.each`.

- [ ] **Step 5: Docs** — Sdilej bullet: "waits (`free-limit`) 5, 10, 20, 40, then 60 minutes between looks and gives up after 24 h. Recovery is covered by tests with a fake site only; **not observed live.**" Add "free limit" to the list in the "keeps waiting for its link" bullet (~l.390).

- [ ] **Step 6: Validate and commit**

```bash
pnpm exec prettier --write apps/api/src/downloads/downloads.service.ts apps/api/src/downloads/downloads.service.test.ts docs/api/downloads.md
pnpm exec eslint --fix apps/api/src/downloads/downloads.service.ts apps/api/src/downloads/downloads.service.test.ts
git add apps/api/src/downloads/downloads.service.ts apps/api/src/downloads/downloads.service.test.ts docs/api/downloads.md
git commit -m "feat(api): grow the wait for a hoster's free limit up to an hour"
```

### Task 2: `approxSize` on the download item (contract + API)

**Files:**

- Modify: `libs/contracts/src/downloads/download.schema.ts` (`DownloadItemSchema`, after `size`)
- Test: `libs/contracts/src/downloads/downloads.contract.test.ts`
- Modify: `apps/api/src/downloads/downloads.service.ts` (`probe()` ~l.1439-1463)
- Modify: `apps/api/src/downloads/download-tools.service.ts` (`itemRows` ~l.57)
- Test: `apps/api/src/downloads/downloads.service.test.ts`, `apps/api/src/downloads/download-tools.service.test.ts`
- Docs: `docs/api/downloads.md` (Sdilej "rounded size" bullet ~l.669)

**Interfaces:**

- Produces: `DownloadItem.approxSize?: number` — `z.number().int().positive().optional()`, doc comment "The rounded size the provider's page shows while `size` is unknown (Sdilej); only for display."

- [ ] **Step 1: Write the failing tests**
  - contracts: `it("an item may carry a rounded size and still reads without one")` — `DownloadItemSchema.safeParse({ ...validItem, approxSize: 120_000_000 }).success === true`, parsed `approxSize === 120_000_000`; without the field `success === true` and `approxSize` is `undefined`; `approxSize: 0` and `1.5` fail.
  - api service: `it("keeps the page's rounded size on a proposed item")` — a provider whose `probe` returns `{ kind: "file", name: "a.bin", size: null, approxSize: 2_000 }`; after `service.propose({ urls: [other("a")] })` the item has `size: null, approxSize: 2_000`. A provider without `approxSize` leaves the key absent (`expect("approxSize" in item).toBe(false)`).
  - tools: the listed row of such an item carries `approxSize: 2_000`; a row without one has no `approxSize` key.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm exec vitest run libs/contracts/src/downloads/downloads.contract.test.ts --project contracts` and `pnpm exec vitest run apps/api/src/downloads/downloads.service.test.ts apps/api/src/downloads/download-tools.service.test.ts --project api -t "rounded"`
Expected: FAIL.

- [ ] **Step 3: Implement** — schema field; in `probe()` when `item.size === null` also set `...(found.approxSize ? { approxSize: found.approxSize } : {})`; in `itemRows` add `...(i.size === null && i.approxSize ? { approxSize: i.approxSize } : {})`.

- [ ] **Step 4: Run to verify they pass** (same commands, whole files). Expected: PASS.

- [ ] **Step 5: Docs** — Sdilej bullet: "It shows only a rounded size: `size` stays `null` until the transfer starts, the rounded one is kept as `approxSize` and shown as approximate."

- [ ] **Step 6: Validate and commit** (prettier + eslint on each changed file)

```bash
git add libs/contracts/src/downloads/download.schema.ts libs/contracts/src/downloads/downloads.contract.test.ts apps/api/src/downloads/downloads.service.ts apps/api/src/downloads/downloads.service.test.ts apps/api/src/downloads/download-tools.service.ts apps/api/src/downloads/download-tools.service.test.ts docs/api/downloads.md
git commit -m "feat(contracts,api): keep a hoster's rounded size on the download item"
```

### Task 3: Web shows the rounded size as approximate

**Files:**

- Modify: `apps/web/features/downloads/downloads.ts` (new helper next to `formatBytes`)
- Test: `apps/web/features/downloads/downloads.test.ts`
- Modify: `apps/web/features/downloads/components/DownloadItemRow.tsx` (~l.131-134)
- Modify: `apps/web/features/downloads/components/DownloadProposalForm.tsx` (~l.125)
- Test: `DownloadItemRow.test.tsx`, `DownloadProposalForm.test.tsx`
- Modify: `apps/web/i18n/messages/cs.json`, `apps/web/i18n/messages/en.json` (namespace `downloads`, next to `sizePending`)

**Interfaces:**

- Consumes: `DownloadItem.approxSize?: number` (Task 2).
- Produces: `sizeLabel(item: DownloadItem, locale: string, t: (key: "approxSize" | "sizePending" | "unknownSize", values?: { size: string }) => string): string` in `downloads.ts` — `size` non-null → `formatBytes(size)`; else `approxSize` → `t("approxSize", { size: formatBytes(approxSize) })`; else `t(isFinished(item) ? "unknownSize" : "sizePending")`.

- [ ] **Step 1: Write the failing tests**
  - `downloads.test.ts`: `sizeLabel(item({ size: null, approxSize: 120_000_000 }), "cs", t)` → `"approxSize:120 MB"` with a stub `t = (k, v) => v ? `${k}:${v.size}` : k`; `size: 5_000_000, approxSize: 120_000_000` → `"5 MB"`; `size: null` queued → `"sizePending"`; `size: null, state: "done"` → `"unknownSize"`.
  - `DownloadItemRow.test.tsx`: `it("a hoster's rounded size reads as approximate until the real one is known")` — `renderRow({ state: "queued", size: null, approxSize: 120_000_000 })` → `Row.Status` has text matching `/asi 120\sMB/`; `renderRow({ state: "queued", size: null })` → contains `"velikost zatím neznámá"` and not `"asi"`.
  - `DownloadProposalForm.test.tsx`: `it("shows a rounded size as approximate")` — `row({ providerId: "sdilej", size: null, approxSize: 120_000_000 })` has text `/asi 120\sMB/`.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm exec vitest run apps/web/features/downloads/downloads.test.ts apps/web/features/downloads/components/DownloadItemRow.test.tsx apps/web/features/downloads/components/DownloadProposalForm.test.tsx --project web`
Expected: FAIL.

- [ ] **Step 3: Implement** — add `"approxSize": "asi {size}"` (cs) / `"about {size}"` (en); `sizeLabel` in `downloads.ts`; use it in both components in place of their inline ternaries. In `DownloadItemRow`, `row.progressOf` still needs `item.size !== null` (unchanged) — an approximate size gets no percent.

- [ ] **Step 4: Run to verify they pass** (same command). Expected: PASS.

- [ ] **Step 5: Validate and commit** (prettier + eslint on each changed file)

```bash
git add apps/web/features/downloads apps/web/i18n/messages/cs.json apps/web/i18n/messages/en.json
git commit -m "feat(web): show a hoster's rounded size as approximate"
```

### Task 4: Collector availability check respects the provider's parallel limit

**Files:**

- Modify: `apps/api/src/downloads/download-collector.service.ts` (`checkAvailability` ~l.124-136, `PROBE_CONCURRENCY` comment)
- Test: `apps/api/src/downloads/download-collector.service.test.ts` (replace `"probes at most 3 links at a time"` ~l.519)
- Docs: `docs/api/downloads.md` (collector availability bullet ~l.163-166)

**Interfaces:**

- Consumes: `provider.capabilities.anonymous.maxParallel` (existing).

- [ ] **Step 1: Write the failing tests** (replace the old test; spy `FastshareProvider.prototype.probe` the same way as Webshare's)

```ts
it("probes a provider's links no more at a time than it allows downloads, at most 3", async () => {
  // per-provider live/peak counters; each probe awaits 5 ms and returns { kind: "file", name: "x", size: 1 }
  // ingest 6 WS(`m${i}`) and 6 FS(i)
  await service.settled();
  expect(peak.webshare).toBe(2); // Webshare anonymous maxParallel 2
  expect(peak.fastshare).toBe(1); // FastShare maxParallel 1
  expect((await service.list()).entries.every((e) => e.available === true)).toBe(true);
});

it("a provider that never answers does not hold back another provider's checks", async () => {
  // Webshare probe never resolves (the default spy); service.probeTimeoutMs = 50
  // FastShare probe resolves { kind: "file", name: "x", size: 1 }
  // ingest 3 WS links then 1 FS link; list(); settled()
  // expect: the FS entry is true, the WS entries are null
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm exec vitest run apps/api/src/downloads/download-collector.service.test.ts --project api`
Expected: the first FAILS (Webshare peak 3, FastShare peak > 1 or mixed).

- [ ] **Step 3: Implement** — group the queued entries by `providerId`; for each provider run `Math.min(PROBE_CONCURRENCY, provider?.capabilities.anonymous.maxParallel ?? 1)` workers over its own list (an unknown provider id: one worker, `probeOne` already returns `null`); `await Promise.all` over the providers. Update the `PROBE_CONCURRENCY` doc comment: "Availability probes in flight at once per provider; a provider that allows fewer downloads gets that many."

- [ ] **Step 4: Run to verify they pass** (same command, whole file). Expected: PASS.

- [ ] **Step 5: Docs** — collector availability bullet: "Each link is checked once per process, in the background, at most 3 at a time per provider and never more than the provider allows downloads (Sdilej and FastShare: 1)."

- [ ] **Step 6: Validate, graph update, commit**

```bash
pnpm exec prettier --write apps/api/src/downloads/download-collector.service.ts apps/api/src/downloads/download-collector.service.test.ts docs/api/downloads.md
pnpm exec eslint --fix apps/api/src/downloads/download-collector.service.ts apps/api/src/downloads/download-collector.service.test.ts
graphify update .
git add apps/api/src/downloads/download-collector.service.ts apps/api/src/downloads/download-collector.service.test.ts docs/api/downloads.md
git commit -m "fix(api): collector availability check respects the provider's parallel limit"
```

### Final check before hand-off

- [ ] `pnpm check:types` and `pnpm exec vitest run apps/api/src/downloads --project api`, `pnpm exec vitest run apps/web/features/downloads --project web`, `pnpm exec vitest run libs/contracts/src/downloads --project contracts` — all PASS.
