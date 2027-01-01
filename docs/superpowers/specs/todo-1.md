# todo-1 — inline agent/tool branches in a `parallel` phase

Raw TODO item:

> Rozšiř větve fáze typu parallel: kromě celého workflow ať jde paralelně pustit i fázi typu
> agent a tool (s vlastním modelem, skilly a příkazy), bez nutnosti balit je do jednofázových
> workflows

## Context found in the code

- `ParallelBranchSchema` (`libs/contracts/src/workflows/workflow.schema.ts`) is
  `{ id, workflow, produces? }` — a branch can only be a whole workflow.
- `WorkflowRunnerService.startBranches` / `applyBranches` start one child run per branch via
  `this.start(workflowId, …, { parentRunId, maxCostUsd })`; the child's latest artifact is copied
  to `<stage>/<branch produces>` and all branches are joined into the phase's `produces`.
- Every runner path (resume, restart replay, stop, artifact reads, advisor, ticket tools) looks a
  run's workflow up with `WorkflowsStorageService.get(run.workflowId)`.

## Intended behaviour

- A branch may declare `type: "agent"` (with `agent`, `model`, `thinking`, optional `prompt`,
  `skills`, `reviewPacks`, `engine`, `engineModel`, `openaiModel`, `include`) or `type: "tool"`
  (with `commands`). No `type` (or `type: "workflow"`) keeps today's `workflow` branch — every
  committed `.workflow.md` parses unchanged.
- The engine runs such a branch as a child run of a **synthetic one-phase workflow** derived from
  the parent definition, so all existing child-run machinery (budget share, parking, stop,
  restart replay, artifact join) applies unchanged. The synthetic workflow id is
  `<parentWorkflowId>.branch-<phaseIndex>-<branchIndex>`; `WorkflowsStorageService.get()`
  resolves it from the parent file when no real file of that id exists, so it is restart-safe
  and needs no extra storage. It cannot be updated or deleted.
- The synthetic phase: `id` = branch id, the branch's own fields, `consumes` = the parallel
  phase's `consumes`, `produces` = the branch's produces (default `<id>.md`). The synthetic
  workflow inherits the parent's `instructions`, `complexity`, `department`, `advisor`; no
  outputs, no budget (the child gets its share as today), no `requires`.
- Validation mirrors the phase rules: an agent branch needs `agent`/`model`/`thinking` and must
  not set `workflow`/`commands`; a tool branch needs `commands` and must not set `workflow` or
  anything agent-shaped; a workflow branch needs `workflow` and nothing else.
- The join section header names the branch target: the workflow id, or `agent <id>` / `tool`.
- The web editors keep inline branches losslessly (they already copy `branches` as-is) and label
  an inline branch by its agent (or "tool") instead of an empty workflow name.
- `docs/api/workflows.md` documents inline branches.
