# todo-1 — goal summaries carry real results

TODO item (raw):

> goal summaries: summaryLine() (apps/api/src/agents/agent-run-summary.ts) bere první řádek
> summary.md, což bývá ozvěna zadání; workflow outcomes (task-scheduler.service.ts ~2327) padají na
> počet stages místo shrnutí posledního stage — oprav, aby goal planner dostával skutečné výsledky

## Problem

The goal planner reads each finished task's `outcome.summary` (`apps/api/src/goals/goal-facts.ts`).

1. Agent runs: `summaryLine()` returns the first meaningful line of `output/summary.md`. The
   `run-summary` skill tells agents to start with "Asked — what the task was", so the first line is
   an echo of the prompt, not the result.
2. Workflow runs: `writeWorkflowOutcome()` falls back to `"<n> stages, <status>"`. `goal-facts.ts`
   even classes that string as a placeholder (`isUsableSummary` → false), so a done workflow task
   looks like a failed verification to the planner. The engine already writes the run's
   `output/summary.md` (`## Summary` section with the last phase's prose) before the outcome.

## Fix

- `summaryBody()` understands both shapes: the agent one (frontmatter + `## Summary`) and the
  workflow one (frontmatter, blockquote, optional "Waiting on you", Facts table, then `## Summary`).
  Body = the `## Summary` section (to the next `## ` heading or EOF); both placeholder bodies count
  as empty.
- `summaryLine(md, max, echo?)` skips: italic placeholder lines (`_No run summary was written; last
handoff below._`), lines labelled as the ask (`Asked:`, `Zadání:`, `Úkol:`, `Task:` …), and lines
  echoing the task text when `echo` is given. `**Blocked:**` / `**Failed:**` leads still win.
  If everything is skipped, fall back to the first meaningful line (never return empty when the
  body has text).
- Agent outcome: pass the task text as `echo`.
- Workflow outcome: replace only the stage-count fallback with `summaryLine()` of the run's
  `summary.md` (via `workflowRunner.readArtifact(run.workflowRunId, "summary.md")`); PR,
  `failedReason` and `operatorTodos` precedence unchanged; keep the stage count as the last
  fallback. Check the other `writeXOutcome` writers (loop iterations) for the same pattern.
