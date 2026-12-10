# Night run prompt — close the gap to the North Star

Usage: `/goal` followed by the block below (everything under "PROMPT").

## PROMPT

Goal: bring ZibbyOS as close as possible to the vision in the North Star
(`~/Documents/AI/Vault/projects/ZibbyOS/NORTH-STAR.md`, source of truth: where code and
North Star disagree, the North Star wins and the code is fixed).

### Mandate
- Full mandate over everything in the North Star roadmap (chapter 14, steps 1-5), including
  tightening gates, broker, receipts, sandbox, provenance/taint, the backbone/mandate/inbox
  rework and the initiative engine (I1; I2-I4 only once steps 1-4 stand firm).
- Work directly on `main`, small commits, no PRs, no worktrees, no release, no version bump.
  Push is NOT part of the mandate: commit locally only.
- Out of scope: UI/redesign (apps/web visual work, DS). Only the minimum web change a
  contract change forces, and the dashboard must keep working.
- Hard limits that no mandate lifts: never loosen any gate, gate rule, budget or Never-rule;
  never auto-merge/deploy/spend/delete irreversibly; no credentials entry; changes may only
  tighten or add (new behaviour off/shadow by default when it could surprise the operator).
- Respect TLP markings and brand-name spelling from the org instructions.

### Phase 0 — gap analysis (before any code)
1. Read the North Star, `CLAUDE.md` (root + apps/api, apps/web, libs/design-system),
   `docs/api/autopilot.md`, `docs/api/goals.md`, `docs/api/channels.md`, `docs/api/roadmap.md`,
   the vault TODO, and `docs/plans/` handoffs of earlier runs. Use `graphify query` first.
2. For each item of chapter 14 and chapters 3-13 (concepts, tiers, laws, security base,
   integrations, operator surfaces) mark: DONE / PARTIAL / MISSING, with file evidence.
3. Write `docs/plans/north-star-gap-analysis.md` (English): table of gaps, ordered by the
   North Star's binding order (1 fail-closed gate + provenance + git/gh broker; 2 merged
   goal=mandate + one backbone + one decision inbox; 3 read-only initiative I1 + Confluence KB
   + email/calendar shadow; 4 receipts with undo, then OS sandbox; 5 rest). Skip what is
   already DONE; re-order only if the evidence demands it, and say why.
4. Commit it. This is the plan; no operator approval needed (mandate given).

### Execution rules
- One layer at a time, in order; a layer is done only when it is useful on its own, tested
  (scoped tests per `docs/ops/validation-policy.md`, never a repo-wide run as a gate),
  documented in `docs/api/*`, and committed.
- Contract-first (`libs/contracts`), files as source of truth, everything through the
  backbone Signal -> Intent -> Work -> Result -> Decision/Briefing -> Memory.
- Apply the North Star chapter 16 test to every feature: worst case if the model reads a
  hostile message must equal exactly the mandate, with receipt and undo; nothing may depend
  on the model refusing.
- Use subagents: Sonnet for reading/writing routine code, Opus for planning, code review and
  the critical parts (gate, broker, receipts). Review each layer before moving on.
- If a layer fails twice (tests, review) or needs an operator decision, park it in the
  handoff with context and move to the next independent layer. Do not thrash.
- Known traps: full test suite is nondeterministic and main is red at baseline (verify only
  your own scoped tests); apps/web component tests need `--project web-components`; pre-commit
  self-knowledge gate may need the documented clean-commit procedure; no concurrent commits on
  main while an executor runs; run `graphify update .` after code changes.
- Update the mozek at the end: indexes, a memory note for the run, `vault-log`.

### Done when (stop condition)
Either (a) every chapter-14 item is DONE per the gap analysis, or (b) the budget/time is spent
or the remaining layers are all parked. In both cases:
1. `docs/plans/north-star-night-run-handoff.md` exists: per layer status, commits, what was
   verified and how, what is parked and why, open decisions for the operator (chapter 15 items
   touched), and what to run first in the morning.
2. `git status` is clean, the scoped tests of every touched area pass, `pnpm check:types`
   passes for touched projects, and `git log` shows only small, self-explanatory commits on main.
3. A short briefing (max 10 lines, butler style) is the final message.
