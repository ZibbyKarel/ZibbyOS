# AGENTS.md — rules for any coding agent (Claude, Codex, Cursor, …) working here

Project context lives in `CLAUDE.md` (North Star, conventions); this file holds the
tool-agnostic working rules. They apply to humans too.

## Validation: scope it, CI guards the rest

- Run only the checks **relevant to what you changed**: format/lint the touched files,
  and the test file(s) next to them (`pnpm test <path>` or
  `pnpm exec vitest run <path> --project <name>`).
- **Do not run the full suite** (`pnpm test` with no path, bare `vitest run`,
  repo-wide `check:lint` / `check:types` / `web:build`) as a routine step. CI runs
  them on every PR; that is its job. `pnpm test` with no arguments refuses locally
  unless `ALLOW_FULL=1` (pre-handoff only, and only if the task truly needs it).
- Policy detail: `docs/ops/validation-policy.md`.

## Long or noisy commands: log to a temp file, read the tail first

- Send output of tests, builds, installs and other long commands to a temp file
  (`tools/run-logged.sh <cmd…>` does it and prints the last 40 lines + the log path).
- Read the **end** of the log first (`tail -n 40`); search it (`grep -n`) or read
  further only if needed. Never re-run a command just to see its output again —
  re-read the log.
- Use the OS temp dir / your scratchpad for these files, not the repo.

## Resources

- Don't run things in parallel that each saturate the machine (multiple test runs,
  installs alongside builds). One heavy process at a time.
- Don't place throwaway worktrees or files where a test's temp-dir cleanup can
  delete them.
