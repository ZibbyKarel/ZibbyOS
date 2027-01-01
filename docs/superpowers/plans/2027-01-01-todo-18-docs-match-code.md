# Docs ↔ code drift (TODO 18) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring four drifted doc areas (concurrency cap, worktree base, PR-output gate, discovery module) back in line with the code as it is today.

**Architecture:** Docs and code comments only. Code is the source of truth for every claim below; no behaviour changes. Each task fixes one drift theme in every file that carries it, and its "test" is a grep that finds the stale phrase before the edit and nothing after.

**Tech Stack:** Markdown docs, TS JSDoc comments, `tools/docs-sync/manifest.mjs`.

**Spec:** docs/superpowers/specs/2027-01-01-todo-18.md

## Verified state (checked against code, 2027-01-01)

The referenced plan `docs/superpowers/plans/2026-12-27-todo-g9-docs-ci.md` does not exist; this plan is built from the code. All four claims hold, and there is more drift of the same kind:

1. **Concurrency.** `maxConcurrentRuns` is live: `libs/contracts/src/system/system.schema.ts:279` (`z.number().int().positive().default(3)`), `apps/api/src/run-slots/run-slots.service.ts:49`, with the interim `maxWorkingAgents` migrated into it (`apps/api/src/system/system-config.store.ts:14-22`). There are no "employees" and no `waitingForStaff`. Stale: `docs/api/roadmap.md:194-199`, `docs/run-states.md:36` (`queued` row), `docs/ops/environment.md:150`, and the JSDoc at `apps/api/src/roadmap/roadmap-gate.service.ts:108-111`. `docs/api/tasks.md` § Run slots and `docs/api/system.md:45-51` are already correct, so they are the reference.
2. **Worktree base.** `WorkspaceService.createWorktree` (`apps/api/src/workspace/workspace.service.ts:115-161`, `resolveWorktreeBase` :192-238) runs `git fetch origin`, then cuts from `origin/<projectBaseBranch>` if that resolves, else `origin/<remote default>`. A hand-over `baseBranch` (`refs/heads/<b>`) wins over both. If the fetch fails it falls back to local `HEAD`. `docs/api/workspace.md` Flow step 2 still says "off the project's current `HEAD`". Only the "Project base branch" section at the bottom is right.
3. **PR output.** `WorkflowRunnerService.runOutputs` (:2441-2466) calls `openPrOutput` at once. If no PR opens but the worktree holds work, `parkUndeliveredPr` parks it (`parkedReason: "retries"`, writes `pr-undelivered.md`). Nothing sets `parkedReason = "output"` / `pendingOutput` any more. `workflow-output` is registered (:489) only to drain legacy parked runs. `docs/api/tasks.md:1073-1083` and `libs/contracts/src/gates/system-rules.ts:76` (`pr.open` = notify) are correct. Stale: the delivery recipe's `## Výstup` (recipes repo), the fixture `apps/api/data-test/zibbyos/workflows/delivery.workflow.md` (phase 5 `pr-autor`), `docs/api/workflows.md:169` + :173-178, `docs/api/workspace.md:29-31,66-71,145-146`, `docs/api/approvals.md:18`, the `openPr` JSDoc `workspace.service.ts:478-483`, and the `workflow-output` comment `libs/contracts/src/approvals/approval.schema.ts:24-27`.
4. **Discovery.** `apps/api/src/discovery/` and `libs/contracts/src/discovery/` were deleted in `a47b75f74` (F0a). `proposed-task` survives only as a read-compat enum value (`approval.schema.ts:19-23`). Stale: `docs/api/discovery.md` (the whole file), `tools/docs-sync/manifest.mjs:34`, `docs/README.md:49`, `docs/api/overview.md:55` + :133, `docs/architecture.md:24`, `docs/api/approvals.md:22` + :138.

## Global Constraints

- Docs/comments only: no runtime behaviour change, no contract change.
- Leave historical plans/specs alone (`docs/plans/**`, `docs/superpowers/**`): they are records, not reference docs.
- pnpm only. After each edited file: `pnpm exec prettier --write <file>`; for `.ts`/`.mjs` also `pnpm exec eslint --fix <file>` (docs/ops/validation-policy.md §1).
- Recipe body copy stays Czech; repo docs stay English.

## Review Focus

1. A reader following `docs/api/workspace.md` offline: the doc must still say the offline fallback is local `HEAD`, not just "from origin".
2. A reader seeing a legacy parked `workflow-output` / `task-output` approval: the docs must still explain that approving one opens the PR. Don't delete that, reword it as legacy.
3. A reader of `docs/api/workflows.md` whose PR failed to open: the doc must describe the `parkUndeliveredPr` park (`parkedReason: "retries"`, `pr-undelivered.md`) and the no-work case (run ends `done`, no PR).
4. `pnpm check:docs-sync` must not go red after `discovery.md` is removed (the manifest row goes with it).
5. Dangling links to `discovery.md` in non-historical docs. Task 4's grep covers them.

---

### Task 1: Concurrency cap docs (`maxConcurrentRuns`, no employees)

**Files:**

- Modify: `docs/api/roadmap.md:194-199`
- Modify: `docs/run-states.md:36` (`queued` row: the "what it means" and "what moves it" cells)
- Modify: `docs/ops/environment.md:150`
- Modify: `apps/api/src/roadmap/roadmap-gate.service.ts:108-111` (JSDoc only)

**Interfaces:** none.

- [ ] **Step 1: Confirm the drift**

Run: `grep -n 'maxWorkingAgents\|employee\|waitingForStaff\|hire lands' docs/api/roadmap.md docs/run-states.md docs/ops/environment.md apps/api/src/roadmap/roadmap-gate.service.ts`
Expected: hits in all four files.

- [ ] **Step 2: Rewrite**

- roadmap.md: "a released task queues until a run slot is free: the global `maxConcurrentRuns` (default `3`) and the project's optional `budget.maxConcurrent` — see [tasks.md](./tasks.md) → _Run slots_. (A roadmap-only cap was removed; there is no per-stage staffing.)" Also change "while three actually execute" so it says this depends on the cap ("while at most `maxConcurrentRuns` actually execute").
- run-states.md `queued`: "No run slot free: the global `maxConcurrentRuns` or the project's `budget.maxConcurrent` is full." Moves when: "A run ends or parks (gives its slot back), or the cap is raised → `drainQueues()` dispatches the next `queued` task." Keep the ordering clause (ranked progress → project round-robin → FIFO) only if `task-scheduler.service.ts` `drainQueues` still orders that way; otherwise copy the order `docs/api/tasks.md` § Run slots states.
- environment.md: key `maxConcurrentRuns`, default `3`: "Global run-slot cap — most task runs (single-agent, orchestrator, whole workflow, loop) in flight at once; over it → `queued`. Read live. The interim key `maxWorkingAgents` migrates to it on read."
- roadmap-gate.service.ts: replace "the machine fuse (`maxWorkingAgents`)" with "run slots (`RunSlots`: global `maxConcurrentRuns` + the project's `budget.maxConcurrent`)".

- [ ] **Step 3: Verify**

Run the Step 1 grep again. Expected: no hits. Only the migration mention `maxWorkingAgents … migrates` may remain in environment.md.
Run: `pnpm exec prettier --write docs/api/roadmap.md docs/run-states.md docs/ops/environment.md apps/api/src/roadmap/roadmap-gate.service.ts && pnpm exec eslint --fix apps/api/src/roadmap/roadmap-gate.service.ts`. Expected: clean.

- [ ] **Step 4: Commit**

`git commit -m "docs: run slots (maxConcurrentRuns) replace the removed employee/fuse wording"`

### Task 2: Worktree is cut from origin (`workspace.md`)

**Files:**

- Modify: `docs/api/workspace.md` (Flow step 2, lines ~41-56)

**Interfaces:** none.

- [ ] **Step 1: Confirm**

Run: `grep -n "current \`HEAD\`" docs/api/workspace.md`. Expected: 1 hit (step 2).

- [ ] **Step 2: Rewrite step 2's first sentence**

Say that it first runs `git fetch origin` (its only network call besides the `worktree add` timeout bound). It then cuts the worktree at `dir` in this order: a hand-over `baseBranch` (`refs/heads/<b>`, todo-8) if it resolves; else `origin/<projectBaseBranch>` if it resolves; else `origin/<remote default branch>` (`originDefaultBranch`: `symbolic-ref origin/HEAD` → `git remote show origin` → fallback). If the fetch fails (offline / no remote), it falls back to local `HEAD`, logs a warning and never throws. `baseRef` is the resolved sha of that ref. The operator's checkout is never checked out, reset or pulled. Keep the rest of step 2 (branch naming, Jira, `WorkspaceSetupError`, timeout). Link forward to "Project base branch" and don't repeat it.

- [ ] **Step 3: Verify**

Step 1 grep → no hit. `grep -n 'fetch origin' docs/api/workspace.md` → hits in step 2 and in "Project base branch". Run `pnpm exec prettier --write docs/api/workspace.md`.

- [ ] **Step 4: Commit**

`git commit -m "docs(workspace): worktrees are cut from the fetched origin, HEAD only offline"`

### Task 3: PR output opens immediately (Tier-2), repo side

**Files:**

- Modify: `docs/api/workflows.md:169` (the `pr` row) and :173-178 (the park paragraph)
- Modify: `docs/api/workspace.md:29-31` (Callers, task-output bullet), :66-71 (step 5 `openPr`), :145-146 (Cross-references)
- Modify: `docs/api/approvals.md:18` (`workflow-output` row)
- Modify: `apps/api/src/workspace/workspace.service.ts:478-483` (`openPr` JSDoc only)
- Modify: `libs/contracts/src/approvals/approval.schema.ts:24-27` (comment only)
- Modify: `apps/api/data-test/zibbyos/workflows/delivery.workflow.md` (body only, phase 5 + surrounding text)
- Test (regression only): `apps/api/src/roadmap/phase-role.test.ts` (reads that fixture dir)

**Interfaces:** none.

- [ ] **Step 1: Confirm**

Run: `grep -n -i 'always parks for approval\|after the operator\|approved the gate\|only ever called after\|(gate approval)\|awaiting sign-off\|waiting for sign-off\|Tier-3: hook\|pr-autor' docs/api/workflows.md docs/api/workspace.md docs/api/approvals.md apps/api/src/workspace/workspace.service.ts libs/contracts/src/approvals/approval.schema.ts apps/api/data-test/zibbyos/workflows/delivery.workflow.md`
Expected: hits in every file.

- [ ] **Step 2: Rewrite. Facts to state (copy them, don't invent)**

- A `pr` output is **Tier-2 (act-then-report): opened immediately** when the phases finish (`runOutputs` → `openPrOutput`) and recorded in `WorkflowRun.prOutput`. `pr.open` is a notify rule (`system-rules.ts`), so the PR shows up in the briefing. The gate is the operator's review and merge of the opened PR (`pr.merge` is a locked deny). A project's `prOpenMode` can open it as a draft.
- If no PR opens and the worktree holds work (dirty, or `commitsAhead > 0`), the run parks `parked` + `parkedReason: "retries"` with `pr-undelivered.md`, and the operator resumes or opens it by hand. With no work, the run ends `done` without a PR.
- `workflow-output` / `task-output` approvals and `parkedReason: "output"` are **legacy**: nothing produces them. They remain so that runs parked before the change can still be approved (which opens the PR) or rejected.
- workspace.md step 5 / the JSDoc: `openPr` is the one sanctioned autonomous push (Tier-2). It is called when a `pr` output is delivered, or when a legacy parked gate is approved. The work-branch guard is unchanged.
- Fixture delivery.workflow.md: drop phase 5 `pr-autor`, and say the `outputs: pr` sink opens the PR automatically (Tier-2). Czech, same wording as Task 4's `## Výstup`. Don't touch the frontmatter.

- [ ] **Step 3: Verify**

Re-run the Step 1 grep. Expected: no hits, except `pr-autor` in `workspace.service.ts`/`workflow-runner.outputs.test.ts` history comments if you kept "the deleted `pr-autor` agent" there (allowed).
Run: `pnpm exec vitest run apps/api/src/roadmap/phase-role.test.ts --project api` → PASS.
Run: `pnpm exec prettier --write` and `pnpm exec eslint --fix` on the two `.ts` files, `prettier --write` on the three docs and the fixture.

- [ ] **Step 4: Commit**

`git commit -m "docs: workflow pr output opens immediately (Tier-2); output gate is legacy"`

### Task 4: Delivery recipe `## Výstup` (zibby-recipes repo)

**Files:**

- Modify: `~/Documents/AI/ZibbyOS/recipes/zibbyos/workflows/delivery.workflow.md` (the `## Výstup` section and phase 5's last sentence "vstup pro PR výstup", body only)

**Interfaces:** none.

- [ ] **Step 1: Confirm**

Run: `grep -n 'Tier-3\|zaparkuje na schválení\|PR je brána' ~/Documents/AI/ZibbyOS/recipes/zibbyos/workflows/delivery.workflow.md` → hits in `## Výstup`.

- [ ] **Step 2: Rewrite `## Výstup` (Czech)**

Keep the first sentence (no agent does it; it's a workflow-level `outputs`). Replace the rest with: the system builds the title and body from `docs.md` and **opens the PR straight away**, `git push -u origin <branch>` plus `gh pr create` (`glab mr create` on GitLab). This is Tier-2: do it, then report; it shows up in the briefing. **The gate is the operator's review and merge of the opened PR**, not its opening. ZIBBY never merges it. If a PR fails to open but the branch holds work, the run parks for a decision (`pr-undelivered.md`). Everything before that already happened on the run's branch.

- [ ] **Step 3: Verify**

Step 1 grep → no `Tier-3` / `zaparkuje na schválení`. Run `pnpm check:recipes` from the ZibbyOS repo → passes. `git -C ~/Documents/AI/ZibbyOS/recipes diff --stat` shows only this file, apart from the operator's files that were already dirty.

- [ ] **Step 4: Commit in the recipes repo, this file only, no push**

```bash
git -C ~/Documents/AI/ZibbyOS/recipes add zibbyos/workflows/delivery.workflow.md
git -C ~/Documents/AI/ZibbyOS/recipes commit -m "delivery: PR output opens immediately (Tier-2), merge is the gate"
```

### Task 5: Remove the docs for the deleted discovery module

**Files:**

- Delete: `docs/api/discovery.md`
- Modify: `tools/docs-sync/manifest.mjs:34` (remove the `discovery` row)
- Modify: `docs/README.md:49` (remove the link line)
- Modify: `docs/api/overview.md:55` (remove the `DiscoveryModule` row) and :133 (remove the `proposals/` tree line)
- Modify: `docs/architecture.md:24` (drop `discovery` from the module list)
- Modify: `docs/api/approvals.md:22` (`proposed-task` row → "Legacy, read-compat only: the discovery module was deleted (NS2 F0a), so no producer or handler exists; a pre-existing parked one re-parses but approving or rejecting it is a logged no-op.") and :138 (drop `proposed-task → ProposedTaskFlowService` from the registrations)

**Interfaces:** none.

- [ ] **Step 1: Confirm**

Run: `grep -rn 'discovery\.md\|DiscoveryModule\|ProposedTaskFlowService\|discovery proposals' docs/README.md docs/architecture.md docs/api tools/docs-sync`
Expected: hits in the files listed above.

- [ ] **Step 2: Apply the edits above** (`git rm docs/api/discovery.md`).

- [ ] **Step 3: Verify**

Re-run the Step 1 grep. Expected: no hits (the `docs/plans/**` and `docs/superpowers/**` history is outside this grep's paths).
Run: `pnpm docs-sync:check` → no `missing-doc` / `missing-mapping` errors.
Run: `pnpm exec prettier --write` on the edited docs, and `pnpm exec eslint --fix tools/docs-sync/manifest.mjs`.

- [ ] **Step 4: Commit**

`git commit -m "docs: drop discovery.md; the module was deleted in F0a"`

## Rulings

- Ruling: code wins every conflict (tasks.md's "PR opens immediately" is right; delivery recipe/workflows.md are wrong) — matches the code paths and root CLAUDE.md's "PR is opened autonomously, the merge is the gate" — cost if wrong: a reverse doc edit, no behaviour at stake.
- Ruling: delete `docs/api/discovery.md` rather than keep a tombstone — the module and contract are gone, `approvals.md` keeps the one surviving fact (`proposed-task` read-compat) — cost if wrong: restore the file from git.
- Ruling: widen scope to same-theme drift in `run-states.md`, `ops/environment.md`, `workflows.md`, `approvals.md`, `overview.md`, `architecture.md` and three stale code comments — leaving them would reintroduce the same contradictions the item is about — cost if wrong: a slightly larger docs diff.
- Ruling: edit the delivery recipe in the zibby-recipes clone and commit that one file there on its current branch, with no push and no branch switch — the recipe is the live source of truth, the clone is the operator's working checkout with unrelated dirty files, and pushing is a shared-branch push (Tier-3) — cost if wrong: the operator has to move or amend one local commit in the recipes repo.
- Ruling: don't touch historical plans/specs under `docs/plans/` and `docs/superpowers/` — they record past decisions — cost if wrong: stale mentions that grep-based readers may find.

## Out of scope

- Any behaviour change (e.g. removing the legacy `workflow-output` / `task-output` / `proposed-task` handlers).
- Re-auditing docs beyond the four themes of TODO 18.
- Pushing the recipes commit.
