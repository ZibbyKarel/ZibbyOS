# HANDOFF — chat overlay TODO items + session panel ("Relace")

Paused 2026-12-07 (operator went offline). Resume from here.

## Where

- Worktree: `worktrees/todo-overlay-session-panel`, branch `todo-overlay-session-panel` (from `main` d561669d9).
- Design reference (mock subset, gitignored): `design-ref/chat-overlay-v3/` (README, `session-panel.css`, `session-panel.html`).
  Source: claude.ai artifact "ZibbyOS" → `project/Zibby Chat Redesign.dc.html` (artboard 14d9d6fae5b2). Only sections A, B, B2 are current; C1/D/E and the rail peek still draw the old rail.
- Operator decision: **when verified, merge straight into `main`** (no PR). No push/release without the operator.

## Committed on the branch

1. `739866480` feat(chat): persist context fill (`ChatMessage.usage` = last top-level call's prompt tokens / model context window; claude engine only, opencode has no usage). Sent on the `done` SSE event too. Doc: `docs/api/chat.md` "Context fill".
2. `51724457a` feat(zibby): web panel forward navigation (TODO #27; Back already existed). Desktop bridge `web.forward()` + `canGoForward`.
3. `65c721b62` feat(zibby): session panel replaces the rail:
   - DS `ZibbyOverlay`: grid history 248 | chat | session panel 336; a detail opens in place of the panel behind the divider (default ratio 0.49 ≈ 580 px at 1440, key `zibby.side.ratio.v2`); history stays open (#35, #37, #2); thread 820 / dock 860 px (#33). `ZibbyArtifactRail` deleted.
   - New DS `ZibbySessionPanel` (header, collapsible sections, subagent group/rows, context footer, breadcrumb).
   - Pinned narrow cards (`widgets/PinnedWidgetCard.tsx`, `ChatWidgetFrame` `narrow`) (#3, #36 — per the mock they live in the panel, not floating in the chat).
   - Subagents = runs started in the session + their stages (`features/zibby/session/ZibbySession.tsx`, `useWorkflowRunsByIdQuery`).
   - Context footer from `usage`, amber > 80 % + "Kompaktovat" (`/compact`).
   - No orb per message (#34). Hands-free pause slider 0.5–5 s, default 1.5 s (old fixed value was 0.8 s — **open question to the operator: default 1.0 s?**) (#31).

Verified: typecheck web/api/desktop/DS clean; related tests pass; Storybook screenshots of `ZibbyOverlay` Overview and `ZibbySessionPanel` Active at 1440×900 match mock A/B structurally. NOT verified in the running app (real pinned cards, live context footer, forward button in the desktop app).

## Uncommitted in the worktree — TODO #28 folder "Finder" (agent stopped near the end, at "Now docs")

Typecheck web/api/desktop = 0 errors at pause. Tests NOT run yet. Files:

- contracts: `libs/contracts/src/files/` (new), `app.contract.ts`, `index.ts`, `chat/chat.schema.ts` (+test) — folder widget kind.
- api: `apps/api/src/files/*` (directory listing endpoint, path confinement), `chat/chat-mcp.controller.ts` (+test) (`show_folder` tool), `chat-persona.ts`, `chat-turn-pipeline.ts`.
- desktop: `apps/desktop/src/openPath.ts` (+test) — open with default app, `main.ts`, `preload.ts`.
- web: `ZibbyFolderPanel.tsx` (+test), `ZibbyFilePanel.tsx`, `ChatContext.tsx` (openFolder), `ZibbyHost.tsx`, `sessionArtifacts.ts`, `widgets/FolderWidgetCard.tsx`, `PinnedWidgetCard.tsx`, `ChatWidgetCard.tsx`, `features/files/{queries/useFolderQuery,mutations/useRegisterFileMutation}.ts`, `features/web/desktopWeb.ts`, i18n.
- DS: `components/FolderView/` (new), icons `folder`, `image`, `FilePreview.tsx`.
- `docs/api/chat.md` partially updated.

## Next steps

1. Review the #28 diff, especially the **trust boundary**: listing/open confined to the existing file-registry roots, realpath + symlink escape rejected, hidden files off; desktop `openPath` re-checks on the main side. Run escape-attempt tests.
2. Finish docs for the new endpoint + `show_folder` tool (`docs/api/chat.md`, files doc).
3. Run scoped tests: api `pnpm exec vitest run apps/api/src/files apps/api/src/chat/chat-mcp.controller.test.ts`, web `pnpm exec vitest run apps/web/features/zibby apps/web/features/chat --project web-components`, DS FolderView/ZibbySessionPanel/ZibbyOverlay, desktop openPath. Typecheck with `PATH="$PWD/node_modules/.bin:$PATH" tsc -p <app>/tsconfig.json --noEmit`.
4. Commit #28 (`PATH="$PWD/node_modules/.bin:$PATH" git commit …`; if the self-knowledge drift gate fires: `pnpm self-knowledge:generate`, add the note, retry).
5. Check in the running app (1440×900): session panel with real pinned cards, detail + breadcrumb ↑↓, ⌘1–9 / ⌘., context footer after a turn, hands-free slider, folder panel list/icon views + back/forward/up, web panel Forward (desktop app).
6. `pnpm web:build` once (typed routes), then merge into `main`, remove the worktree.
7. Tick vault TODO (`~/AI/Vault/projects/ZibbyOS/TODO.md`) items 2, 3, 27, 28, 31, 33, 34, 35, 36, 37 with the main SHA — only those verified.

## Skipped / not done (tell the operator)

- No data source: context breakdown by category + context detail view, per-subagent context, "napsat subagentovi".
- Unpin (no persisted pin state), hidden-panel state not persisted across reloads, context ring in the composer footer, context strip in the detail footer.
- `Agent`/`Task` subagents: code path exists but chat turns disallow those tools → normally empty.
- Out of scope this round: TODO 8, 13, 9/11/12, 4.
