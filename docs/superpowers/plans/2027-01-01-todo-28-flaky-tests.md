# Flaky API tests (workflows ENOTEMPTY, downloads `.part` race) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make two flaky `apps/api` tests deterministic: workflows "start keeps a ref that did not resolve" (ENOTEMPTY in `afterEach`) and the downloads failure the TODO could not identify.

**Architecture:** Both are test-side races against background work the service starts and does not await. Both fixes stay in the test files: wait for, or stub out, the background work the assertion or teardown races. No production code changes.

**Tech Stack:** NestJS services, vitest (`--project api`), node `fs/promises`.

**Spec:** docs/superpowers/specs/2027-01-01-todo-28.md

## Findings (verified against current code, 2027-01-01)

1. **Workflows, ENOTEMPTY.** `apps/api/src/workflows/workflow-runner.service.test.ts:275` calls `h.service.start("release", undefined, "gone")` and returns at once. `start()` (`workflow-runner.service.ts:764`) fires `void this.trace.run(..., () => this.drive(...))`, and `fakeTrace.run` calls it synchronously. With the harness's fake core (`core.get` → `status: "running"` forever), `drive()` dispatches the `build` stage, which creates the stage folder and writes the aggregate under `dir`. It then polls `waitForStage` every 25 ms for good. The describe's `afterEach` (line 253, `fs.rm(dir, { recursive, force, maxRetries: 3, retryDelay: 50 })`) races those writes. Under load the writes outlast the 150 ms of retries, so the test fails with ENOTEMPTY. The driver also leaks a 25 ms poll timer past the test. It did not fail in 5 isolated runs or 3 full-file runs: it needs load.
2. **Downloads, now identified.** I reproduced it in 2 of 10 runs of `pnpm exec vitest run apps/api/src/downloads --project api`:
   `downloads.service.test.ts > DownloadsService > bad transfers > cut fails as network and leaves nothing behind` — `AssertionError: expected [ 'a.bin.part' ] to deeply equal []` at line 828.
   Cause: in `DownloadsService.run()`'s catch (`downloads.service.ts:~1585-1590`), `this.fail(...)` sets `state: "failed"` synchronously and only then does `await this.dropPart(item)` unlink the `.part`. `untilStates(..., ["failed"])` can see `failed` before the unlink lands, so the immediate `readdir(dir)` still sees `a.bin.part`. It did not fail in 15 isolated runs of `-t "bad transfers"`: it needs load. The same "state is final, then readdir at once" pattern also appears at lines 765-767, 1158-1160 and 1946-1948.

## Global Constraints

- pnpm only. Tests run scoped: `pnpm exec vitest run <file> --project api`.
- Per edited file: `pnpm exec prettier --write <file>` and `pnpm exec eslint --fix <file>` (docs/ops/validation-policy.md).
- No `any`. Use the existing `as unknown as { … }` casts the test files already use.
- No production (`*.service.ts`) changes in this plan.
- After the code change, run `graphify update .` from the repo root.

## Rulings

- Ruling: fix the downloads race in the test (poll `readdir` until the expected listing, with the existing `until` helper), not by reordering `fail()`/`dropPart()` in `DownloadsService` — whether `fail()` is final is decided inside `fail()` and `dropPart` reads the new state, so a reorder touches retry, keepPart and resumable logic for a window of a few ms that no user-visible path depends on; line 1432 already uses the same `until(readdir)` pattern — cost if wrong: for a moment after a final failure, the UI/API shows `failed` while the `.part` still exists, and a later operator request could ask for the production reorder.
- Ruling: apply the same `until` wait to the three sibling sites (765, 1158, 1946), not only the one that was caught failing — they have the identical race, and fixing one leaves the next flake to be found later — cost if wrong: none beyond three lines; the assertions stay strict (exact listing), they only wait up to 5 s for it.
- Ruling: in the workflows test, replace `drive` with `vi.fn(async () => {})` before `start()` (the pattern used at line ~1834), rather than raising `maxRetries` or calling `onModuleDestroy()` — the test asserts only fields that `start()` sets before it returns, so the driver is noise; more retries only make the race rarer, and `onModuleDestroy` still leaves the pre-wait writes in flight — cost if wrong: the test no longer covers that the driver really runs for an unresolved ref, so the plan adds an assertion that `drive` was called with that run.

## Review Focus

- A `.part` that appears only after the state is final (the real race): covered by the `until` waits in Task 2, verified by repeated full-dir runs.
- A stubbed `drive` that hides a `start()` that stopped launching the driver: pinned by `expect(drive).toHaveBeenCalledWith(run, expect.anything(), null)` in Task 1.
- Teardown racing other fire-and-forget drivers in the same describe: the other three tests in `todo-32` call `onStageIntent` directly and start no driver. Nothing to add.
- `until` hiding a real leak (a `.part` that is never removed): `until` times out after 5 s with the same AssertionError, so a real leak still fails.
- The `readdir(root)` site (1158), where `dir` is a symlink to `root`, so a late `.part` would land in `root`: covered because the same `until` wait is applied there.

---

### Task 1: Workflows — stop the background driver racing teardown

**Files:**

- Modify: `apps/api/src/workflows/workflow-runner.service.test.ts:275-279`

**Interfaces:**

- Consumes: `WorkflowRunnerService.start(workflowId, taskId?, projectRef?)`, and the private `drive(run, workflow, project, resume?)`, replaced through `(h.service as unknown as { drive: unknown }).drive`.
- Produces: nothing used by later tasks.

- [ ] **Step 1: Rewrite the test body**

```ts
it("start keeps a ref that did not resolve", async () => {
  // start() fires drive() without awaiting it; with the fake core the driver keeps
  // writing under `dir` while afterEach removes it (ENOTEMPTY). This test only reads
  // what start() returns, so the driver is stubbed.
  const drive = vi.fn(async () => {});
  (h.service as unknown as { drive: unknown }).drive = drive;
  const run = await h.service.start("release", undefined, "gone");
  expect(run.unresolvedProject).toBe("gone");
  expect(run.projectPath).toBeUndefined();
  expect(drive).toHaveBeenCalledWith(run, expect.anything(), null);
});
```

If `start()` passes a 4th argument on this path (it does not when the first phase has no `initialHandoff`, which is the case here, because `input` is undefined), change the assertion to `expect(drive.mock.calls[0]?.[0]).toBe(run)` instead of weakening it further.

- [ ] **Step 2: Run the describe**

Run: `pnpm exec vitest run apps/api/src/workflows/workflow-runner.service.test.ts --project api -t "todo-32"`
Expected: `Tests  4 passed`.

- [ ] **Step 3: Check it under load**

Run 3 times: `pnpm exec vitest run apps/api/src/workflows --project api`
Expected: every run passes, with no `ENOTEMPTY` in the output.

- [ ] **Step 4: Format, lint, commit**

```bash
pnpm exec prettier --write apps/api/src/workflows/workflow-runner.service.test.ts
pnpm exec eslint --fix apps/api/src/workflows/workflow-runner.service.test.ts
git add apps/api/src/workflows/workflow-runner.service.test.ts
git commit -m "test(workflows): stub the driver in 'start keeps a ref that did not resolve' (ENOTEMPTY flake)"
```

### Task 2: Downloads — wait for the `.part` cleanup after a final state

**Files:**

- Modify: `apps/api/src/downloads/downloads.service.test.ts` at lines 767, 828, 1160 and 1948

**Interfaces:**

- Consumes: the file's existing helper `until = (check) => vi.waitFor(check, { timeout: 5_000, interval: 10 })` (line ~202) and `readdir` (already imported).
- Produces: nothing.

- [ ] **Step 1: Replace each immediate listing assertion with an `until` wait**

Change only the `readdir` line at each site. Keep the expected value exactly as it is.

| Line | Before                                                    | After                                                                              |
| ---- | --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 767  | `expect(await readdir(dir)).toEqual([]);`                 | `await until(async () => expect(await readdir(dir)).toEqual([]));`                 |
| 828  | `expect(await readdir(dir)).toEqual([]);`                 | `await until(async () => expect(await readdir(dir)).toEqual([]));`                 |
| 1160 | `expect(await readdir(root)).toEqual(["home", "state"]);` | `await until(async () => expect(await readdir(root)).toEqual(["home", "state"]));` |
| 1948 | `expect(await readdir(dir)).toEqual([]);`                 | `await until(async () => expect(await readdir(dir)).toEqual([]));`                 |

Above the line-828 site, add a one-line comment: `// failed is set before the attempt unlinks its .part (DownloadsService.run catch): wait for it.`

- [ ] **Step 2: Run the file**

Run: `pnpm exec vitest run apps/api/src/downloads/downloads.service.test.ts --project api`
Expected: all tests pass (159 in the file at the time of writing).

- [ ] **Step 3: Check it under load (the failure showed in 2 of 10 runs before the fix)**

Run 8 times: `pnpm exec vitest run apps/api/src/downloads --project api`
Expected: 8 of 8 runs print `Tests  772 passed | 1 skipped`, and none mention `a.bin.part`. If a different downloads test fails, record its name and assertion in the commit message body, then fix it in this task only if it shows the same "final state, then immediate readdir or file check" shape. Otherwise leave it under Out of scope.

- [ ] **Step 4: Format, lint, commit, update graph**

```bash
pnpm exec prettier --write apps/api/src/downloads/downloads.service.test.ts
pnpm exec eslint --fix apps/api/src/downloads/downloads.service.test.ts
git add apps/api/src/downloads/downloads.service.test.ts
git commit -m "test(downloads): wait for the .part cleanup after a final state (flaky 'cut fails as network')"
graphify update .
```

## Out of scope

- Reordering `fail()` and `dropPart()` in `DownloadsService.run()` so that `failed` is only visible once the `.part` is gone (see the first Ruling).
- Replacing the fixed 80 ms `settle()` sleeps (28 uses in `downloads.service.test.ts`). None failed in 10 loaded runs.
- `workflow-runner.service.test.ts:3093` (`start` with no wait): the run lands `failed` synchronously and started no driver in the observed runs.
