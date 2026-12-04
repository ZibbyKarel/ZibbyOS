# TODO night run 2026-12-03 — progress

Source: vault `~/AI/Vault/projects/ZibbyOS/TODO.md` open items + extra request (new task / new goal
displayed like the new-note dock). Sonnet implementers, Opus orchestrates/reviews/commits on `main`.
Ends with `pnpm release:minor`.

| Cluster | Items | Status | Commit |
| --- | --- | --- | --- |
| A1 | extra: task/goal dock like note | done | e2cccd255 |
| A2 | 32, 62 topbar Zibby component | done | (see log) |
| A3 | 40, 55 shortcuts | done | |
| B1 | 34, 54 chat right panel + pinned artifacts | done | |
| B2 | 48 MD edit in chat panel | done | |
| B3 | 35 goals self-API | done | |
| C1 | 38, 42, 49, 52, 56 widgets | done (52 partial) | |
| B4 | 63 chat-driven browser in the side panel | done (read-only live view; hand-made playwright-*.json still headed) | |
| B5 | 64 hide decided approval cards in chat | done | |
| D1 | 33, 39 workflow detail inline expand | done | |
| D2 | 37 goal detail tasks | done | |
| D3 | 57 summary previews | done | |
| E1 | 51, 50, 43 autonomy/rules | done (51 already shipped fce43fb4b) | |
| F1 | 41, 61 PR detail | done | |
| F2 | 46 stack rebase | done (recipes in iCloud) | |
| G1 | 9 Printables/Etsy services | done (recipes in iCloud only; operator sets up Etsy shop, connects services, runs backfills) | |
| G2 | 28 multi-company phase 1 | done (phase 1) | |
| G3 | 59 Instagram | done (already implemented earlier) | |

## Decisions / deferred

- #52 GitLab avatar: initial fallback only; real avatars likely need VPN/session (glab proxy = follow-up).
- #63 browser live view is read-only; hand-made playwright-*.json configs and connect/login stay headed.
- #57 previews cover direct children only (no grandchildren).
- #46 stack update untested live; no in-flight guard against double start.
- #28 phase 1 only; units without a company are armed on every machine.
- #35 chat-created goals forced to enabled:false; ceiling/enabled changes denied via self-API.
- #9 Etsy default price $4.99 and per-listing $0.20 fee gated by approval; Etsy/Printables UI labels unverified.
- Pre-existing test failures: DS density.test.tsx (localStorage under Node 26), 2 goal-engine tests.

