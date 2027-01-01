# Stacked roadmap branches along `dependsOn` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A roadmap item whose only unfinished dependency is an `awaiting-merge` PR starts right away from that PR's branch (a stacked PR), and when the parent PR merges the gate retargets and rebases the dependent PRs automatically.

**Architecture:** A pure `stackParent()` helper in `libs/contracts` decides if a blocked item can stack, and `isGated()` (blocked and not stackable) replaces `isBlocked` in the gate's drain/auto-pickup and in `readiness()`. The gate's release cuts the worktree from the parent's local branch through the existing todo-8 `baseBranch` seam and points the PR at the parent's branch through a new server-only `prBaseBranch`. On a parent merge (`onMerge` / `reconcileAwaitingMerge`) the gate retargets each stacked child PR to the parent's base (`ProjectPrService.retargetPr`) and starts the existing `pr-rebase` flow (`InboxRebaseService`, which already detects the merged parent and rebases `--onto` it) through a registration seam. That force-push always waits for operator approval.

**Tech Stack:** NestJS (apps/api), zod + ts-rest contracts (libs/contracts), vitest, pnpm.

**Spec:** docs/superpowers/specs/2027-01-01-todo-1.md

## Verified state of the code (2027-01-01)

- The referenced plan `docs/superpowers/plans/2026-12-28-todo-6-stacked-branches.md` does not exist. This plan starts from the code as it is now.
- Not built: `drain`/`autoPickup` in `apps/api/src/roadmap/roadmap-gate.service.ts` gate on `isBlocked`, and `isCleared` accepts only `done` or closed dependencies. So a dependent waits until `reconcileAwaitingMerge`/`onMerge` moves the parent to `done`.
- Already present and reused:
  - `ServerCreateTaskInput.baseBranch` → `WorkspaceService.createWorktree({ baseBranch })` cuts the worktree from a LOCAL branch, with `baseRef` = that branch's sha, so the commit log and diff cover only the new work (todo-8).
  - `InboxRebaseService.start` + `findStackBoundary` (todo-11) rebase a stacked PR `--onto` the merged parent's head. The push goes through the `pr-rebase` approval.
- Missing: the parent's branch name is not recorded anywhere on the item or on `PrOutput`. PRs always target `project.baseBranch` (`TaskOutputService.openPrNow`). Nothing retargets a PR's base.

## Global Constraints

- pnpm only. Contract-first: every schema change goes into `libs/contracts` in Task 1, before any API code.
- No `any`. `strict` + `noUncheckedIndexedAccess`.
- Per file after each edit: `pnpm exec prettier --write <file>` and `pnpm exec eslint --fix <file>`, then only the related test: `pnpm exec vitest run <path> --project contracts|api|web`.
- Law 3: nothing here merges. The autonomous rebase's force-push always waits for operator approval (see Rulings).
- Law 4: PR titles and branch names read from GitHub are data. They are never put into a task text as instructions.
- Task texts for agents are English. No new UI copy (the board needs no i18n change).

## Rulings

- Ruling: stacking is always on for `pr`-output items. There is no per-project toggle — the operator asked for it as the default behaviour, and `RoadmapConfig` toggles are deprecated legacy — cost if wrong: one tri-state field in `RoadmapConfigSchema` plus a check in `stackParent`'s caller.
- Ruling: an item may stack only when exactly ONE of its dependencies is not cleared, that dependency is `awaiting-merge`, and its last run has a recorded `branch` and `prNumber` — a branch can only be cut from one parent, and old runs without a `branch` fail closed — cost if wrong: diamond dependencies keep waiting for merge as they do today.
- Ruling: stack depth is 1. A parent whose own last run has `stackedOn` set cannot be stacked on — rebasing a chain after each merge would replay pre-rebase commits and conflict almost every time — cost if wrong: chains of three or more still wait one merge per level.
- Ruling: the stacked PR targets the parent's branch (`prBaseBranch`), not the project base, so the reviewer sees only the child's diff. If opening against the parent's branch fails (for example, the branch was already deleted), `openPrNow` retries once against the project base — cost if wrong: after the retry the review diff also contains the parent's commits.
- Ruling: after a merge, the gate retargets and rebases only DIRECT stacked children that are `awaiting-merge` with a PR. A child still `running` is handled when it reaches `awaiting-merge` and its parent is already `done` — the rebase needs a PR number — cost if wrong: none found.
- Ruling: retarget and automatic rebase are GitHub-only. On GitLab the gate only logs a warning, and GitLab's own retarget-on-merge plus the inbox "Rebase" button cover it — `InboxRebaseService` has no stack-boundary detection on GitLab yet — cost if wrong: on GitLab the operator clicks "Rebase" by hand.
- Ruling: a rebase the gate starts carries `prRebase.trigger: "roadmap-stack"` and is NEVER approved on the spot. The force-push waits for the operator (Tier 3) — the on-the-spot approval is justified by "authorised by the Rebase click", and there is no click here. When unsure, use the higher tier — cost if wrong: the operator approves one extra push per stacked child.
- Ruling: no new activity kind. The dispatch summary says `(stacked on <parent>)`, and the rebase task is its own record — a new kind would ripple into the inbox/activity-view schemas and i18n — cost if wrong: small, and it can be added later.
- Ruling: the seam between the gate and the inbox is `RoadmapGateService.registerStackRebaser(fn)`, which `InboxRebaseService.onModuleInit` calls. It is the same pattern as `ApprovalsService.register` — InboxModule already consumes the @Global RoadmapModule, so a direct inject would be a cycle — cost if wrong: no rebaser is registered (the test harness), and the gate logs and skips.
- Ruling: `overrideBlocked` items keep today's behaviour (released from the project base, not stacked) — "pustit i tak" means "ignore the dependency", not "build on it" — cost if wrong: none found.

## Review Focus

1. Parent PR closed without merge while a child is stacked on it. The child stays `awaiting-merge` against a dead base, the same as a parent stuck today, and no rebase fires. Pinned in Task 4: `does not rebase children when the parent is not merged`.
2. Parent gets more commits (review fixes) after the child was cut. `findStackBoundary` then finds no merged head in the child's commits, the rebase falls back to a plain rebase, and it parks for approval. It must never auto-push. Pinned in Task 5: `roadmap-stack trigger never auto-pushes, even on Conflicts: none`.
3. Parent's local branch missing (pruned repo). `resolveBranchBase` logs and cuts from origin, so the child still runs, just not stacked. Nothing to add: the existing workspace test covers it.
4. Two triggers for the same merge (the eager `onMerge` and the poll). `markDone` happens once because the parent leaves `awaiting-merge`, so the rebase fires once. A second `start` for the same PR is refused with `PrRefusedError` and must only be logged. Pinned in Task 4: `a rebaser rejection is logged, the drain still runs`.
5. A `file`-output item depending on an awaiting-merge PR must stay blocked, because a document is not built on a branch. Pinned in Task 1: `returns undefined for a file-output item`.

---

### Task 1: Contracts — stack fields and `stackParent`/`isGated`

**Files:**

- Modify: `libs/contracts/src/roadmap/roadmap-item.schema.ts` (`RoadmapItemRunSchema`)
- Modify: `libs/contracts/src/tasks/task.schema.ts` (`PrOutputSchema`, `ScheduledTaskSchema` next to `baseBranch`, `prRebase`)
- Modify: `libs/contracts/src/roadmap/roadmap-readiness.ts`
- Test: `libs/contracts/src/roadmap/roadmap-readiness.test.ts`, `libs/contracts/src/roadmap/roadmap-item.test.ts`, `apps/web/features/roadmap/roadmap-board.test.ts`

**Interfaces:**

- Produces:
  - `RoadmapItemRun.branch?: string` (`z.string().min(1).optional()`): the PR's head branch, set at `awaiting-merge`.
  - `RoadmapItemRun.stackedOn?: string` (`RoadmapItemIdSchema.optional()`): the parent item id this run's branch was cut from.
  - `PrOutput.branch?: string` (`z.string().min(1).optional()`).
  - `ScheduledTask.prBaseBranch?: string` (`z.string().optional()`). Docblock: server-set only, the PR/MR target for a stacked roadmap release, never part of the create contract.
  - `ScheduledTask.prRebase.trigger?: "click" | "roadmap-stack"` (`z.enum([...]).optional()`, absent = click).
  - `export function stackParent(item: RoadmapItem, get: (id: string) => RoadmapItem | undefined): RoadmapItem | undefined`
  - `export function isGated(item: RoadmapItem, get): boolean` = `isBlocked(item, get) && !stackParent(item, get)`
  - `readiness()` uses `isGated` instead of `isBlocked`. Both new functions are exported from the package index, the same way `isBlocked` is.

- [ ] **Step 1: Write the failing tests** in `roadmap-readiness.test.ts`, in a new `describe("stackParent / isGated (todo-1 stacked branches)")`. The fixture parent is `{ id: "a", lifecycle: "awaiting-merge", runs: [{ taskId: "t", startedAt, outcome: "awaiting-merge", prNumber: 7, prUrl: "https://github.com/o/r/pull/7", branch: "zibby/run-a" }] }`, and the child is `{ id: "b", dependsOn: ["a"] }`.
  - `returns the awaiting-merge parent with a branch`: `expect(stackParent(b, get)?.id).toBe("a")`, `expect(isGated(b, get)).toBe(false)`, `expect(readiness(b, get)).toBe("ready")`
  - `returns undefined when the parent's run has no branch`, when `prNumber` is missing, and when the parent's lifecycle is `running` (each: `isGated` is `true`, `readiness` is `"blocked"`)
  - `returns undefined with two uncleared dependencies` (`dependsOn: ["a","c"]`, where c is `todo`)
  - `stacks when the other dependencies are cleared` (`dependsOn: ["a","d"]`, where d is `done`) → `"a"`
  - `returns undefined when the parent is itself stacked` (parent run has `stackedOn: "z"`)
  - `returns undefined for a file-output item` (`output: { type: "file", ... }`, using the minimal valid `TaskOutputSchema` file shape)
  - `returns undefined for an overrideBlocked item` and `returns undefined when nothing blocks`
  - In `roadmap-item.test.ts`: `RoadmapItemRunSchema.parse({ ...run, branch: "x", stackedOn: "a" })` keeps both fields, and `stackedOn: "../x"` fails.
  - In `roadmap-board.test.ts`: a child stacked on an awaiting-merge parent is not `blocked` on the board.

- [ ] **Step 2: Run the tests to verify they fail**
      Run: `pnpm exec vitest run libs/contracts/src/roadmap/roadmap-readiness.test.ts libs/contracts/src/roadmap/roadmap-item.test.ts --project contracts`
      Expected: FAIL (`stackParent` is not exported).

- [ ] **Step 3: Implement.** Add the schema fields. `stackParent`: return `undefined` when `overrideBlocked` is set, or when `item.output` is set and `item.output.type !== "pr"`. Otherwise compute `open = dependsOn.filter(id => !isCleared(id, get))`. Require `open.length === 1`, `get(open[0])?.lifecycle === "awaiting-merge"`, and a last run with `branch`, `prNumber != null` and no `stackedOn`. Update the `readiness` docblock to name `isGated`.

- [ ] **Step 4: Run the tests to verify they pass.** Use the same command, plus `pnpm exec vitest run apps/web/features/roadmap/roadmap-board.test.ts --project web`.
      Expected: PASS.

- [ ] **Step 5: Commit** `feat(contracts): stacked roadmap branch fields and stackParent/isGated`

---

### Task 2: Task plumbing — `prBaseBranch`, and the PR branch on the outcome

**Files:**

- Modify: `apps/api/src/tasks/task-scheduler.service.ts:89` (`ServerCreateTaskInput`)
- Modify: `apps/api/src/tasks/scheduled-tasks.storage.service.ts` (`CreateTaskInputWithAttachments`, and all five `...(input.baseBranch ? …)` spreads: `create`, `createHeld`, `createPending`, `createQueued`, `createDeferredLimit`)
- Modify: `apps/api/src/tasks/task-output.service.ts` (`openPrNow`, ~l.926–985)
- Create: `apps/api/src/tasks/scheduled-tasks.storage.service.test.ts`
- Test: `apps/api/src/tasks/task-output.service.test.ts`

**Interfaces:**

- Consumes: `ScheduledTask.prBaseBranch` and `PrOutput.branch` (Task 1).
- Produces:
  - `ServerCreateTaskInput.prBaseBranch?: string`, stored verbatim on the `ScheduledTask` by every create path.
  - `openPrNow` uses `baseBranch: task.prBaseBranch ?? project?.baseBranch`. It returns `pr.branch = ws.branch` on success.

- [ ] **Step 1: Write the failing tests**
  - New storage test (temp dir passed as `TASKS_DIR`): `persists prBaseBranch on create/createQueued/createHeld/createPending/createDeferredLimit`. Each reads back `task.prBaseBranch === "zibby/run-a"`, and each leaves the field absent when the input has none.
  - `task-output.service.test.ts`, in a new `describe("stacked PR base (todo-1)")`:
    - `opens the PR against task.prBaseBranch`: `expect(workspace.openPr).toHaveBeenCalledWith(expect.objectContaining({ baseBranch: "zibby/run-a" }))`, with the project `baseBranch: "develop"`.
    - `retries once against the project base when the stacked open fails`: the first `openPr` resolves `null` and the second resolves `{ url }`. Expect two calls, the second with `baseBranch: "develop"`, and the outcome `pr.url` set.
    - `does not retry without prBaseBranch`: one call.
    - `records the head branch on the PR outcome`: `pr.branch === ws.branch`.

- [ ] **Step 2: Run to verify they fail**
      Run: `pnpm exec vitest run apps/api/src/tasks/scheduled-tasks.storage.service.test.ts apps/api/src/tasks/task-output.service.test.ts --project api`
      Expected: FAIL.

- [ ] **Step 3: Implement.** Mirror `baseBranch` exactly for `prBaseBranch`, and thread it through `createTask` into storage wherever `input.baseBranch` is already carried. It is not passed to the dispatch or runner — only `openPrNow` reads it, from the task. In `openPrNow`, pass the same options to the retry except `baseBranch` (the project's, or omitted). Log `warn("stacked pr open failed — retrying against the project base")`.

- [ ] **Step 4: Run to verify they pass.** Same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(api): server-only prBaseBranch for stacked PRs; PR outcome records its branch`

---

### Task 3: Gate — release stacked items

**Files:**

- Modify: `apps/api/src/roadmap/roadmap-gate.service.ts` (`autoPickup` ~l.516, `drain` ~l.730, `release` ~l.797, `reconcileOne`/`markAwaitingMerge` ~l.644/1242, the class docblock)
- Test: `apps/api/src/roadmap/roadmap-gate.service.test.ts`
- Docs: `docs/api/roadmap.md` — in "The gate itself", add a `### Stacked branches (todo-1)` subsection (the stackable rule, `prBaseBranch`, depth 1, the file-output exclusion). Also update the `runs[]` field list in "Data model" (`branch`, `stackedOn`).

**Interfaces:**

- Consumes: `stackParent`, `isGated`, `RoadmapItemRun.branch/stackedOn`, `PrOutput.branch` (Task 1), and `ServerCreateTaskInput.baseBranch/prBaseBranch` (Task 2).
- Produces: a stacked release calls `createTask({ ..., baseBranch: parentRun.branch, prBaseBranch: parentRun.branch }, ...)`, and its run record is `{ ..., stackedOn: parent.id }`. `markAwaitingMerge(projectId, itemId, run, prUrl, branch?: string)` stamps `branch` when it is given.

- [ ] **Step 1: Write the failing tests** in a new `describe("stacked branches (todo-1)")`. The parent fixture is `item({ id: "a", lifecycle: "awaiting-merge", runs: [{ taskId: "ta", startedAt: NOW, outcome: "awaiting-merge", prNumber: 7, prUrl: "https://github.com/o/r/pull/7", branch: "zibby/run-a" }] })`.
  - `releases a dependent of an awaiting-merge parent from the parent's branch`: after `gate.play("acme", "b")`, `createTask.mock.calls[0][0]` matches `{ baseBranch: "zibby/run-a", prBaseBranch: "zibby/run-a" }`, the item is `running`, and `runs[0].stackedOn === "a"`.
  - `the task text names the parent PR and branch`: `text` contains `"Stacked on"`, `"https://github.com/o/r/pull/7"` and `"zibby/run-a"`. `routingText` does NOT contain `"Stacked on"`.
  - `does not stack on a parent without a recorded branch`: no `createTask`, the item stays `enqueued`.
  - `autoPickup enqueues a stackable todo item` (autoPlay path): `createTask` is called once.
  - `a normal release passes neither baseBranch nor prBaseBranch`.
  - `records the PR branch when the run reaches awaiting-merge`: `scheduledTasks.get` returns `task({ outcome: { status: "done", summary: "", finishedAt: NOW, pr: { url: ".../pull/9", additions: 1, deletions: 0, branch: "zibby/run-b" } }, output: { type: "pr" } })` → after `reconcileRunning`, `runs.at(-1).branch === "zibby/run-b"`.
  - The dispatch activity summary ends with `(stacked on <bareName(parent)>)`.

- [ ] **Step 2: Run to verify they fail**
      Run: `pnpm exec vitest run apps/api/src/roadmap/roadmap-gate.service.test.ts --project api`
      Expected: FAIL.

- [ ] **Step 3: Implement.**
  - In `drain` and `autoPickup`, replace `isBlocked` with `isGated`.
  - In `release`, compute `const parent = stackParent(item, get)` (built from `allItems`) and `parentRun = parent?.runs.at(-1)`.
  - Build `text` from `{ ...worded, description: `${stackedNote(parent, parentRun)}\n\n${worded.description}` }` when stacked. Prepend it so description truncation can never cut it. `routingText` stays built from `worded`.
  - Add `export function stackedNote(parent: RoadmapItem, run: RoadmapItemRun): string` to `roadmap-task-text.ts` with the exact copy: `` `Stacked on "${bareName(parent)}" (${run.prUrl}, not merged yet): your worktree already starts from its branch ${run.branch}. Build on it — do not redo or revert its changes. Your PR targets ${run.branch}.` ``
  - Spread `baseBranch`/`prBaseBranch` into the `createTask` input, and `stackedOn` into the run.
  - In `reconcileOne`, pass `task.outcome.pr?.branch` to `markAwaitingMerge`.

- [ ] **Step 4: Run to verify they pass**, together with `pnpm exec vitest run apps/api/src/roadmap/roadmap-task-text.test.ts --project api` and `pnpm exec vitest run apps/api/test/roadmap-gate.e2e.test.ts --project api`. Expected: PASS, and the existing tests are unchanged.

- [ ] **Step 5: Commit** `feat(api): roadmap gate releases dependents stacked on an awaiting-merge parent`

---

### Task 4: Gate — retarget and rebase stacked children after a merge

**Files:**

- Modify: `apps/api/src/projects/project-pr.service.ts` (new public method, next to `setDraft`)
- Modify: `apps/api/src/roadmap/roadmap-gate.service.ts` (`onMerge`, `reconcileAwaitingMerge`, `reconcileOne`, new private `rebaseStackedChildren`, new public `registerStackRebaser`)
- Test: `apps/api/src/projects/project-pr.service.test.ts`, `apps/api/src/roadmap/roadmap-gate.service.test.ts`
- Docs: `docs/api/roadmap.md` — "Release signals": after a merge, the stacked children are retargeted and rebased, the push waits for approval, and GitLab is not covered.

**Interfaces:**

- Produces:
  - `ProjectPrService.retargetPr(projectId: string, number: number, parentNumber: number): Promise<"retargeted" | "unchanged" | "skipped">`. GitHub: `GET /pulls/{parentNumber}` → `base.ref`, then `GET /pulls/{number}`. If the child is not `open`, return `"skipped"`. If the child's base already equals the parent's base, return `"unchanged"`. Otherwise `PATCH /repos/{repo}/pulls/{number}` with `{ base }` → `"retargeted"`. A GitLab project or no GitHub link → `"skipped"`. An HTTP failure throws.
  - `export type StackRebaser = (projectId: string, prNumber: number, title: string) => Promise<void>`
  - `RoadmapGateService.registerStackRebaser(fn: StackRebaser): void`
- Consumes: `RoadmapItemRun.stackedOn/prNumber` (Task 1).

- [ ] **Step 1: Write the failing tests**
  - `project-pr.service.test.ts`, in `describe("retargetPr (todo-1)")`:
    - `retargets the child onto the parent's base`: fetch stubs return the parent `{ base: { ref: "main" } }` and the child `{ state: "open", base: { ref: "zibby/run-a" } }`. Expect a PATCH body of `{"base":"main"}` and the result `"retargeted"`.
    - `is unchanged when GitHub already retargeted`: no PATCH.
    - `skips a closed child`, and `skips a gitlab project` (uses the file's existing gitlab setup).
  - `roadmap-gate.service.test.ts`, in `describe("stacked rebase after merge (todo-1)")`. Fixture: parent `a` `awaiting-merge` with prNumber 7, and child `b` `awaiting-merge` with run `{ stackedOn: "a", prNumber: 9 }`. `projectPr` gains `retargetPr: vi.fn(async () => "retargeted")`.
    - `onMerge retargets then rebases each stacked child`: after `gate.registerStackRebaser(rebaser)` and `gate.onMerge("acme", 7)`, `retargetPr` was called with `("acme", 9, 7)` and then `rebaser` with `("acme", 9, bareName(b))`, in that order (`invocationCallOrder`).
    - `reconcileAwaitingMerge does the same when the poll sees the merge` (`isMerged` → `true` for 7 and `false` for 9).
    - `does not rebase children when the parent is not merged` (`isMerged` → `false`).
    - `skips a child that is still running, then rebases it when it reaches awaiting-merge with its parent done`: the child is `running` with `stackedOn: "a"`, and `a` is `done` with prNumber 7. `reconcileRunning` with a PR outcome causes `rebaser` to be called with 9.
    - `a rebaser rejection is logged, the drain still runs` (`rebaser` rejects, and a third enqueued item depending on `a` still gets `createTask`).
    - `no rebaser registered → no throw` (`onMerge` still marks `a` done).
    - `retarget "skipped" (gitlab) → rebaser not called`.

- [ ] **Step 2: Run to verify they fail**
      Run: `pnpm exec vitest run apps/api/src/projects/project-pr.service.test.ts apps/api/src/roadmap/roadmap-gate.service.test.ts --project api`
      Expected: FAIL.

- [ ] **Step 3: Implement** `private async rebaseStackedChildren(projectId: string, parentId: string, parentPr: number): Promise<void>`. List the items. For each item in `awaiting-merge` whose last run has `stackedOn === parentId` and a `prNumber`: call `retargetPr`. If the result is not `"skipped"`, call `this.stackRebaser?.(projectId, prNumber, bareName(child))`. Use a per-child try/catch that logs a warn and never throws.
  - In `onMerge` and `reconcileAwaitingMerge`, call it after each `markDone` of a parent and before the drain.
  - In `reconcileOne`, after `markAwaitingMerge` for a run with `stackedOn` whose parent is `done` and has a `prNumber`, call the per-child body for that one child (pull it out as `private async rebaseOneStacked(projectId: string, child: RoadmapItem, prNumber: number, parentPr: number): Promise<void>`, which `rebaseStackedChildren` also uses).

- [ ] **Step 4: Run to verify they pass.** Same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(api): retarget and rebase stacked roadmap PRs after their parent merges`

---

### Task 5: Inbox — the gate-started rebase, never auto-pushed

**Files:**

- Modify: `apps/api/src/inbox/inbox-rebase.service.ts` (`onModuleInit`, `start`, new `startForProject`)
- Modify: `apps/api/src/tasks/task-output.service.ts` (`parkPrRebase`, ~l.442–520)
- Test: `apps/api/src/inbox/inbox-rebase.service.test.ts`, `apps/api/src/tasks/task-output.service.test.ts`
- Docs: `docs/api/inbox.md` — the Rebase section: `trigger: "roadmap-stack"` and why its push always parks.

**Interfaces:**

- Consumes: `RoadmapGateService.registerStackRebaser`, `StackRebaser` (Task 4), and `prRebase.trigger` (Task 1).
- Produces:
  - `InboxRebaseService.start(input: RebaseInboxPrInput, opts?: { trigger?: "roadmap-stack" }): Promise<UpdatePrBranchResult>`. With `trigger`, it skips the GitHub server-side update shortcut (`updateOnGithub`), so a run and an approval always exist, and it stamps `prRebase.trigger`.
  - `InboxRebaseService.startForProject(projectId: string, number: number, title: string): Promise<void>`. It resolves the project's link, passes `repo: link.repo`, and calls `start(..., { trigger: "roadmap-stack" })`.
  - `onModuleInit` also calls `this.roadmapGate.registerStackRebaser((p, n, t) => this.startForProject(p, n, t))`. It injects `RoadmapGateService` (global module; with `@Inject(forwardRef(() => RoadmapGateService))` if Nest resolution requires it).

- [ ] **Step 1: Write the failing tests**
  - `inbox-rebase.service.test.ts`:
    - `startForProject stamps trigger roadmap-stack and uses the project's repo`: `tasks.setPrRebase` updater output has `trigger: "roadmap-stack"`, and `createTask` is called.
    - `startForProject never takes GitHub's update-branch shortcut` (the fetch stub for the GraphQL `updatePullRequestBranch` is not called even when mergeable and without a boundary).
    - `registers the stack rebaser on init`: `roadmapGate.registerStackRebaser` is called once with a function.
  - `task-output.service.test.ts`, in `describe("pr rebase (todo-11)")`:
    - `roadmap-stack trigger never auto-pushes, even on Conflicts: none`: `approvals.approve` is not called, the summary contains `"čeká na schválení"`, and `requestApproval`'s `detail` does not contain `"authorised by the Rebase click"`.

- [ ] **Step 2: Run to verify they fail**
      Run: `pnpm exec vitest run apps/api/src/inbox/inbox-rebase.service.test.ts apps/api/src/tasks/task-output.service.test.ts --project api`
      Expected: FAIL.

- [ ] **Step 3: Implement.**
  - In `parkPrRebase`, set `const byClick = rebase.trigger !== "roadmap-stack"`, with `clean` and `autoPush` each `&& byClick` for the auto-approve decision and the detail wording. Risk stays as computed.
  - For a roadmap-stack rebase, the detail suffix is `" (stacked roadmap PR — its parent merged; waiting for your approval)"`.

- [ ] **Step 4: Run to verify they pass.** Same command, plus `pnpm exec vitest run apps/api/src/inbox/inbox-rebase.gitlab.test.ts --project api`. Expected: PASS.

- [ ] **Step 5: Hand-off checks** (the larger task is done): `pnpm check:types`, `pnpm check:lint`, then `pnpm exec vitest run apps/api/src/roadmap apps/api/src/inbox apps/api/src/tasks libs/contracts/src/roadmap --project api --project contracts`. Then run `graphify update .`. Expected: all green.

- [ ] **Step 6: Commit** `feat(api): roadmap-triggered stack rebase always parks its force-push`

---

## Out of scope

- A board card badge, "navazuje na <parent>", for stacked items (web/DS + i18n). The board already moves stacked items from blocked to ready through `readiness()`.
- Stack depth > 1, and cascading rebases through a chain.
- GitLab retarget and automatic rebase (needs stack-boundary detection in `inbox-rebase.gitlab.ts`).
- Handling a parent PR closed without merge: today it stays `awaiting-merge` forever, with or without stacking.
- Live verification against a real GitHub repo (the operator does it after merge).
