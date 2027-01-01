# Backlog run 2027-01-01 — handoff

Run: `/zibby:todo-driven-development all --no-jira --no-pr` (vault TODO.md, project ZibbyOS). Plans below were written
from the code as of 2027-01-01 (the 2026-12-2x plan files the TODO items cite never existed). Specs are the raw TODO text.

## Merged into main

| TODO                 | Merge     | Notes                                                                                                                                                                      |
| -------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 18 docs ↔ code       | fbccfd88e | Not done: delivery recipe `## Výstup` in the zibby-recipes repo still says Tier-3 (operator's checkout).                                                                   |
| 28 flaky tests       | 7934b02c1 |                                                                                                                                                                            |
| 21 hoster follow-ups | 68380abf0 | Final review: ready. Follow-ups: collector limit is per call, not service-wide; store failure clears other providers' `checking` ids; proposal total ignores `approxSize`. |
| 1 stacked branches   | ef9125651 | Task 5 and the whole-branch final review were NOT reviewed (operator asked to stop) — review before relying on it. GitHub only.                                            |
| 29–30 chat overlay   | f660f4ddb | Task 3 (stop square) NOT task-reviewed; no final whole-branch review.                                                                                                      |
| 34–35 automations    | 82ebd9410 | Item 34 was already done in code; recipes JSONs still carry old `lastFiredAt` (other repo).                                                                                |
| 20 memory wall       | ad0e5d68f | **Partial: Task 1 of 7 only.** Resume `2027-01-01-todo-20-memory-wall-follow-ups.md` at Task 2. TODO 20 stays open.                                                        |

## Planned, not started (plan → `docs/superpowers/plans/2027-01-01-todo-<n>.md`)

| Group                             | TODO items     | Plan                                                                                       |
| --------------------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| planning structure                | 2, 3, 4        | todo-2                                                                                     |
| priority / WIP / stuck runs       | 5, 24          | todo-5                                                                                     |
| PR review feedback → same ticket  | 6              | todo-6                                                                                     |
| todo workflow + unused mechanisms | 7, 8           | todo-7 (recipes-repo step: operator)                                                       |
| torrents v2                       | 10, 25         | todo-10                                                                                    |
| E2E CI signal                     | 13             | todo-13                                                                                    |
| Electron upgrade                  | 15             | todo-15                                                                                    |
| run-context follow-ups            | 19             | todo-19                                                                                    |
| downloads & desktop follow-ups    | 22             | todo-22                                                                                    |
| tickets & board follow-ups        | 23             | todo-23                                                                                    |
| chat edits entity bodies          | 31             | todo-31                                                                                    |
| env var cleanup                   | 32, 33         | todo-32 (check its ruling that flips the `TEST_AGENT_RUNNER_MODE` default before building) |
| downloads widget + page           | 36, 37, 38, 39 | todo-36                                                                                    |

## Skipped — need the operator

9, 26 (live checks in the packaged app), 12 (which download services), 14 (worktree cleanup: review changed files, irreversible deletes),
16 (list of screens to keep), 17 (split big files at the next touch).

## Notes for the next session

- vitest: web component tests run under `--project web-components`, not `--project web`.
- `graphify update .` fails on the viz step (graph too large), even with `--no-viz`.
- Spec file names are `2027-01-01-todo-<n>.md` because `docs/superpowers/specs/todo-<n>.md` names were already taken.
