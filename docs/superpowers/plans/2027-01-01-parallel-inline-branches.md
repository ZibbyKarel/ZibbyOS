# Parallel inline branches Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `parallel` phase's branch can be an inline `agent` or `tool` step (own model, skills,
prompt, commands), not only a whole workflow.

**Architecture:** An inline branch runs as a child run of a synthetic one-phase workflow whose id
(`<parentId>.branch-<phaseIdx>-<branchIdx>`) `WorkflowsStorageService.get()` resolves from the
parent definition. All existing child-run machinery (budget share, parking, stop, restart replay,
artifact join) therefore applies unchanged; the runner only picks the child id per branch.

**Tech Stack:** TypeScript, zod (libs/contracts), NestJS (apps/api), vitest, React 19 (apps/web).

**Spec:** `docs/superpowers/specs/todo-1.md`

## Global Constraints

- Every committed `.workflow.md` must parse unchanged: a branch without `type` is a workflow branch, and the parsed object must not gain a `type` key.
- No `any`; `strict` + `noUncheckedIndexedAccess`.
- After each edited file: `pnpm exec prettier --write <file>` and `pnpm exec eslint --fix <file>`; run only the related test file.
- Synthetic id format is exactly `${parentWorkflowId}.branch-${phaseIndex}-${branchIndex}` (0-based indexes).
- pnpm only.

## Review Focus

- A real workflow file whose id happens to match the synthetic pattern must still win over synthesis (Task 2 test).
- `update()`/`delete()` of a synthetic id must not create or remove any file (Task 2 test).
- A synthetic id whose parent is gone, or whose indexes point at a non-parallel phase or a workflow branch, is `WorkflowNotFoundError` (Task 2 test).
- An inline agent branch must receive the parallel phase's handoff (`consumes` carried onto the synthetic phase) (Task 2 test).
- The join section for an inline branch is labelled by its agent/`tool`, not by the synthetic id (Task 3 test).

---

### Task 1: Contract — inline branch schema + validation

**Files:**

- Modify: `libs/contracts/src/workflows/workflow.schema.ts` (`ParallelBranchSchema`, parallel branch checks in `refineWorkflow`)
- Test: `libs/contracts/src/workflows/workflows.contract.test.ts` (in `describe("workflow phase type \`parallel\` (fan-out)")`)

**Interfaces:**

- Produces: `ParallelBranchSchema` — strict object `{ id: AgentIdSchema, type?: "workflow"|"agent"|"tool", workflow?: WorkflowIdSchema, produces?, agent?, model?, thinking?, prompt?, skills?, reviewPacks?, engine?, engineModel?, openaiModel?, include?, commands? }` (field schemas reused from `WorkflowPhaseSchema`'s, same limits). Export `ParallelBranchTypeSchema = z.enum(["workflow","agent","tool"])`. Define the branch schema after the field schemas it reuses (move it below/declare shared consts if needed).
- `type` stays optional with no default (absent = workflow).

- [ ] **Step 1: Write failing tests**
  - `accepts an inline agent branch and a tool branch` — branches `[{id:"a",type:"agent",agent:"reviewer",model:"haiku",thinking:"low",skills:["s1"],prompt:"p"},{id:"t",type:"tool",commands:["echo hi > t.md"]}]` parses; parsed branch 0 has `type:"agent"`; a legacy `{id,workflow}` branch parses with no `type` key (`expect("type" in parsed.phases[0].branches[x]).toBe(false)`).
  - `it.each` rejections with message substrings: agent branch missing each of `agent`/`model`/`thinking` (`an agent branch requires "agent"` …); agent branch with `workflow` or `commands` (`an agent branch must not set "commands"`); tool branch without `commands` (`a tool branch requires "commands"`); tool branch with `agent`/`model`/`thinking`/`prompt`/`skills`/`workflow` (`a tool branch must not set …`); workflow branch (no type) without `workflow` (`a workflow branch requires "workflow"`) and with `agent`/`commands` (`a workflow branch must not set …`); `engineModel` without `engine:"opencode"` and `openaiModel` with `engine` on an agent branch.
  - Issue path is `["phases", i, "branches", j, key]`.
- [ ] **Step 2: Run** `pnpm exec vitest run libs/contracts/src/workflows/workflows.contract.test.ts` — new tests FAIL.
- [ ] **Step 3: Implement** the schema fields and a `refineBranch(b, ctx, path)` helper called from the existing `ph.branches.forEach`, using required/forbidden key lists per type as above.
- [ ] **Step 4: Run** the same test file — PASS, including all pre-existing tests.
- [ ] **Step 5: Commit** `feat(contracts): inline agent/tool branches in parallel phases`

### Task 2: API — synthetic branch workflow resolution

**Files:**

- Create: `apps/api/src/workflows/inline-branch.ts`
- Create: `apps/api/src/workflows/inline-branch.test.ts`
- Modify: `apps/api/src/workflows/workflows.storage.service.ts` (override `get`, `update` reads via `super.get`)
- Test: `apps/api/src/workflows/workflows.storage.service.test.ts`

**Interfaces:**

- Consumes: Task 1's `ParallelBranch` type.
- Produces (from `inline-branch.ts`):
  - `isInlineBranch(b: ParallelBranch): boolean` — `b.type === "agent" || b.type === "tool"`.
  - `branchWorkflowId(parentId: string, phaseIndex: number, branchIndex: number): string`.
  - `parseBranchWorkflowId(id: string): { parentId: string; phaseIndex: number; branchIndex: number } | null` — regex `/^(.+)\.branch-(\d+)-(\d+)$/`.
  - `branchWorkflow(parent: Workflow, phaseIndex: number, branchIndex: number): Workflow | null` — null unless that phase is `parallel` and that branch is inline. Builds `{ id: branchWorkflowId(...), name: \`${parent.name ?? parent.id} · ${b.id}\`, instructions: parent.instructions, complexity, department?, advisor?, phases: [{ ...branch fields minus id/type/produces, id: b.id, type: b.type, consumes: phase.consumes, produces: b.produces ?? \`${b.id}.md\` }] }`and returns`WorkflowSchema.parse(...)`(so defaults like`outputs: []` apply).
  - `branchLabel(b: ParallelBranch): string` — `b.workflow` for workflow branches, `agent ${b.agent}` / `tool`.

- [ ] **Step 1: Write failing tests** in `inline-branch.test.ts`: id round-trip (`parseBranchWorkflowId(branchWorkflowId("a.b-c", 2, 1))` → `{parentId:"a.b-c",phaseIndex:2,branchIndex:1}`; `parseBranchWorkflowId("plain")` → null); `branchWorkflow` of a parent with an agent branch yields one phase with `consumes` = parallel phase's `consumes`, `produces` `"a.md"`, the branch's skills/prompt/model, `outputs` `[]`, `instructions` = parent's; returns null for a workflow branch, out-of-range indexes, and a non-parallel phase; `branchLabel` cases.
- [ ] **Step 2: Write failing storage tests**: create parent `par` with a parallel phase (branches: agent + tool) → `service.get("par.branch-0-0")` returns the synthetic workflow; `get("par.branch-0-9")` and `get("gone.branch-0-0")` reject with `WorkflowNotFoundError`; a real file created with id `x.branch-0-0` is returned as-is; `update("par.branch-0-0", {desc:"x"})` rejects `WorkflowNotFoundError` and no `par.branch-0-0.workflow.md` exists afterwards.
- [ ] **Step 3: Run** both test files (`pnpm exec vitest run <file> --project api`, check project name in `vitest.workspace.ts`) — FAIL.
- [ ] **Step 4: Implement** `inline-branch.ts` and the storage override: `get` tries `super.get`; on `WorkflowNotFoundError` only, parse the id, `super.get(parentId)` (any failure → rethrow the original not-found), `branchWorkflow` or rethrow. `update` uses `super.get(id)`.
- [ ] **Step 5: Run** — PASS.
- [ ] **Step 6: Commit** `feat(api): resolve synthetic one-phase workflows for inline parallel branches`

### Task 3: Runner — start inline branches as synthetic child runs

**Files:**

- Modify: `apps/api/src/workflows/workflow-runner.service.ts` (`startBranches`, join in `applyBranches`)
- Test: `apps/api/src/workflows/workflow-runner.service.test.ts` (`describe("parallel phases — branch settle + restart")`)

**Interfaces:**

- Consumes: `isInlineBranch`, `branchWorkflowId`, `branchLabel` from Task 2.
- `pendingBranches.branches[].workflow` and `StageRun.branches[].workflow` carry the child's workflow id (synthetic for inline). No schema change.

- [ ] **Step 1: Write failing tests**
  - `starts an inline agent branch as a child of the synthetic workflow`: parent workflow whose parallel phase (index 0) has `[{id:"a",type:"agent",agent:"x",model:"haiku",thinking:"low"},{id:"b",workflow:"wf-b"}]`; spy `start` (call-through guarded: mock `h.service.start` for child ids only, or spy and assert the first arg) and assert children were started with `"par-parent.branch-0-0"` and `"wf-b"`, and `pendingBranches.branches[0].workflow === "par-parent.branch-0-0"`.
  - `labels an inline branch by its agent in the joined artifact`: seed pendingBranches with branch a `workflow: "par-parent.branch-0-0"` (the phase def says it is agent `x`), settle both children done with artifacts, and assert the phase `produces` file contains `## a — agent x (done)` and `## b — wf-b (done)`.
- [ ] **Step 2: Run** `pnpm exec vitest run apps/api/src/workflows/workflow-runner.service.test.ts -t "parallel"` — FAIL.
- [ ] **Step 3: Implement**: `startBranches` needs the phase index — look it up as `(await this.workflows.get(run.workflowId)).phases.findIndex(p => p.id === phase.id)` or pass `workflow` from the `drive()` call site (preferred: add a `workflow: Workflow` parameter). Per branch `j`: `workflow: isInlineBranch(b) ? branchWorkflowId(workflow.id, phaseIndex, j) : b.workflow!`. The cycle check applies only to workflow branches; the depth check to all. In the join, resolve the label from the phase definition's branch with the same id (`branchLabel`), falling back to `b.workflow`.
- [ ] **Step 4: Run** the parallel tests, then the whole runner test file — PASS.
- [ ] **Step 5: Commit** `feat(api): run inline agent/tool branches of a parallel phase`

### Task 4: Web label + docs

**Files:**

- Modify: `apps/web/features/workflows/components/WorkflowEditor/ForkColumn.tsx`
- Test: `apps/web/features/workflows/components/WorkflowEditor/ForkColumn.test.tsx`
- Modify: any other web file `tsc` flags for `branch.workflow` now being optional (`canvasLayout.ts` already tolerates undefined).
- Modify: `docs/api/workflows.md` (“Phase: parallel (fan-out)”)

- [ ] **Step 1: Failing test** `labels an inline branch by its agent and does not expand it`: node with branches `[{id:"rev",type:"agent",agent:"reviewer",model:"haiku",thinking:"low"},{id:"lint",type:"tool",commands:["pnpm lint"]}, {id:"kdp",workflow:"kdp-publish"}]`; `fork-branch-publish-rev` has text `reviewer`, `fork-branch-publish-lint` has text `tool`; clicking `rev` does not call `onToggle`.
- [ ] **Step 2: Run** `pnpm exec vitest run apps/web/features/workflows/components/WorkflowEditor/ForkColumn.test.tsx --project web` — FAIL.
- [ ] **Step 3: Implement**: name = workflow branch → `workflowNames.get(b.workflow) ?? b.workflow`; agent → `b.agent`; tool → `"tool"`. `onToggle` only for workflow branches. Run `pnpm exec tsc -p apps/web --noEmit` (or the web typecheck target) and fix any optional-`workflow` fallout.
- [ ] **Step 4: Docs**: in `docs/api/workflows.md` parallel section, document branch `type` (`workflow` default / `agent` / `tool`), allowed fields, the synthetic id `<workflow>.branch-<phase>-<branch>` resolved by `WorkflowsStorageService.get` (not updatable/deletable, restart-safe), that the synthetic phase consumes the parallel phase's `consumes`, inherits instructions/complexity/department/advisor, and the join label.
- [ ] **Step 5: Run** the ForkColumn test — PASS. Commit `feat(web,docs): inline parallel branches label + docs`
