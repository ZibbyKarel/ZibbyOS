# Web app — overview

**Stack:** Next.js 15 App Router, React 19, TanStack Query v5, Tailwind v4, next-intl
**Port:** 3000
**Entry point:** `apps/web/app/layout.tsx`

## Routing (App Router)

```
app/
├── layout.tsx              Root server layout
├── page.tsx                Landing → redirect to /overview
├── globals.css             Global CSS (minimal)
└── (dashboard)/            Route group — dashboard shell
    ├── layout.tsx          Dashboard server layout (AppShell)
    ├── loading.tsx         Suspense fallback
    ├── agents/
    │   ├── page.tsx        Agent catalog
    │   └── [id]/page.tsx   Agent detail (edit, rules, used-by; N4c)
    ├── automations/
    │   ├── page.tsx        Automations
    │   └── [id]/page.tsx   Automation detail (edit, run-now, delete; N4f)
    ├── commands/
    │   ├── page.tsx        Command catalog
    │   └── [id]/page.tsx   Command detail (edit; N4d — same pattern as skills/[id])
    ├── companies/
    │   ├── page.tsx        Company portfolio
    │   ├── new/page.tsx    Create company
    │   └── [id]/page.tsx   Company detail
    ├── gates/page.tsx      Gate rules
    ├── hooks/[id]/page.tsx Hook detail (edit; N4e — mcp/[id] follows the same pattern)
    ├── mcp/
    │   ├── page.tsx        MCP server catalog
    │   └── [id]/page.tsx   MCP server detail
    ├── memory/page.tsx     Vault browser
    ├── overview/page.tsx   Overview (briefing + activity)
    ├── workflows/
    │   ├── page.tsx        Workflow list
    │   └── [id]/page.tsx   Workflow detail + run history
    ├── projects/
    │   ├── page.tsx        Project portfolio
    │   ├── new/page.tsx    Create project
    │   ├── [id]/page.tsx   Project detail (team, autonomy, integrations + inbox)
    │   └── [id]/integrations/[integrationId]/page.tsx  Integration detail (N4h)
    ├── runs/page.tsx       Run history
    ├── settings/page.tsx  Workspace settings
    ├── skills/
    │   ├── page.tsx        Skill inventory
    │   └── [id]/page.tsx   Skill detail (edit; N4d)
    └── teams/
        ├── page.tsx        Team catalog
        ├── new/page.tsx    Create team
        └── [id]/page.tsx   Team detail (basics, read-only knowledge base,
                             member projects)
```

There is no standalone `/approvals`, `/tasks`, or `/limits` route — those concerns
live either on `/overview` (approvals badge, queued tasks) or inline on their
owning domain page.

## Root layout (`app/layout.tsx`)

Server component — loads the locale + messages and mounts:

1. `next/font/google` — Geist (`--font-sans`) + JetBrains Mono (`--font-mono`)
2. `NextIntlClientProvider` — internationalization
3. `<Providers>` — all client-side providers

## Providers (`app/providers.tsx`)

Client component (`"use client"`):

```tsx
<QueryClientProvider client={client}>
  {" "}
  // TanStack Query, with a global MutationCache.onError → toastBus wiring
  <apiClient.ReactQueryProvider>
    {" "}
    // ts-rest client
    <RunEventsProvider>
      {" "}
      // single SSE channel driving run/activity query invalidation
      <DesignSystemProvider theme="dark">
        {" "}
        // dark theme
        <BootSplash>{children}</BootSplash>
        <Toaster /> // renders queued mutation-error toasts
      </DesignSystemProvider>
    </RunEventsProvider>
  </apiClient.ReactQueryProvider>
</QueryClientProvider>
```

`QueryClient` configuration: `staleTime: 30_000`, `refetchOnWindowFocus: false`.
The `MutationCache.onError` hook (`state/toastBus`) surfaces every failed
mutation — network, server, or contract-schema-drift errors — as a toast, so a
failed create/delete/toggle is never silent.

### Deletes: light ones undo, heavy ones hold

One delete semantics per call site:

- **Light deletes: undo.** A simple registry row (MCP server, hook, skill, command,
  automation) is deleted without a dialog. `useUndoableDelete`
  (`components/Toaster/undoableDelete.ts`) hides the row from the cached list at once,
  the Toaster shows the inverted ink pill "Deleted “X” · Undo" (5 s, pauses on hover and
  focus, ⌘Z / Ctrl+Z outside text fields), and the real DELETE is a deferred commit:
  sent only when the pill expires or is closed, when another undoable delete starts,
  on `pagehide` / `beforeunload` (with `keepalive`), or when the Toaster unmounts. Undo
  sends nothing. A failed commit puts the row back and toasts the error (a 401 shows the
  operator-token copy). Never delete-then-recreate.
- **Heavy deletes: hold-to-confirm.** Anything with children, files or history that
  cannot be restored (project, goal, integration account, marketplace) keeps
  `ConfirmDeleteDialog` with its hold button. Company and team use the two-click
  `ConfirmDeleteButton`; agent, workflow and connected-service deletes still use their own
  plain danger dialogs (not yet on the hold).
- Non-delete confirmations (stop, reject, close PR, unlink) keep their plain dialog.

## Dashboard layout (`(dashboard)/layout.tsx`)

Server component — renders `AppShell` with children.

## AppShell (`components/layout/AppShell/`)

Client component (`"use client"`):

**Current shell (2026-10-30, supersedes the rail notes below).** There is no side
rail: the Pinned / Needs-you / Tasks dock is gone, and those live on their pages and
bridge widgets. The `AutonomyToggle` icon sits in the top bar on every page. Phones
(`useIsPhone`, below `md`) get a different chrome:

- `MobileToolbar` replaces `AppHeader`. The `MobileMenu` hamburger is on the left: a
  left `Sheet` with the sections as an expandable tree of sub-pages. On the right are
  the page actions slot, autonomy, pin, new task and notifications. On the
  dashboard, the page actions slot holds the manage-layouts button.
- There is no sub-nav row.
- Zibby (the chat overlay, below) is `compact`: an icon-only orb chip in the toolbar opens it full screen, with the large round push-to-talk button.
- The bridge board stacks widgets full width, with no drag or resize. A widget row
  that has a detail page (`BridgeSelection.href`) navigates to it instead of opening
  the sheet.

Every new screen has to work at 390px wide.

- Uses `usePathname()` to derive the active nav item
- Mounts `CatalogProvider` → `NewTaskProvider` → `ChatProvider` (in that
  nesting order; `NewTaskProvider` stays the outer task provider — the
  position the now-removed `VoiceProvider` used to hold — so the chat page can
  reach the task flow). **Phase 108** deleted the Fáze-11/Phase-24 app-wide
  "active project" scope (`ProjectProvider`/`useActiveProject`, persisted in
  the `activeProject` cookie) entirely — every screen now shows every
  project's data at once. The only project control left is `ProjectSelect`,
  mounted inline in `CommandLine` (Phase 102); it scopes just the task being
  launched, never any view.
- Renders `MainLayout` with `navItems`, `railSlot` (`RightRail`), `chatSlot`
  (`ChatButton`), `taskSlot` (`NewTaskButton`), and `walletSlot`
  (`LimitsRings`) slots
- **Phase 27:** on `/chat` (and any `/chat/*` sub-path), `AppShellInner`
  bypasses `MainLayout` entirely and renders `children` fullscreen in a
  `Container` sized to the viewport (`height="100dvh"`) — no nav rail, top bar,
  or right rail. Chat is a coequal, parallel UI to the HUD, not a screen nested
  inside it; the check sits above the nav-item/notification computation so
  those HUD-only hooks don't fire on `/chat`. The provider stack (in
  particular `ChatProvider`) still mounts around it, so the conversation
  persists across HUD ⇄ chat navigation. **Task 6 (Velín-D immersive chrome):**
  `ChatScreen`'s own glass `ChatTopBar` (status pill, ⌘K search, limits gauge,
  language switch, clock) and the right-edge `ChatToolDock` (icon links into
  the HUD's pages) are the chat surface's own chrome; the explicit Close button
  was removed entirely — the tool dock's icons are the way back to the HUD,
  alongside ⌘/Ctrl+J. New-chat (now a trash-icon control) and the voice toggle
  moved down into the composer dock, beside `VoiceStatusStrip`.

The Voice UI (JARVIS-style takeover, speech-to-text input, TTS read-back) was
removed in favor of a chat-first interface (`features/chat`); there is no
`VoiceProvider` and no `features/voice` module anymore.

**Phase 119 — voice mode lives inside chat, not as a separate surface.** A mic
toggle (`VoiceToggleButton`, rendered only when the browser supports
`SpeechRecognition`/`webkitSpeechRecognition`) arms `useSpeechRecognition`
(`features/chat/hooks`); a final transcript calls `ChatScreen`'s `send(text)`
directly, bypassing the composer. `useVoiceMode` holds the
idle → listening → thinking/streaming → speaking → listening turn-taking state
(mic stays disarmed via the recognizer's `suspended` option while a turn is in
flight or a reply is speaking, then re-arms once playback settles); a
recognition error drops voice mode off with a toast. While voice mode is on,
`useAutoSpeak` sentence-chunks each completed reply and plays it sequentially
through the `speakd` TTS proxy (`POST /api/speech/synthesize`, same player
singleton as the phase-120 manual read-aloud button — one speaks at a time).
The voice used for synthesis is a `SystemConfig` knob, `ttsVoice` (settings →
Chat UI section, alongside a compact daemon status line from
`features/speech`'s `useSpeechVoicesQuery`/`useSpeechStatusQuery`), not
per-message UI. STT goes through the backend (local Hex, `docs/api/speech.md`
_Dictation_) with the browser Web Speech API as fallback; there is no
command-grammar bridge — a spoken utterance is just a chat message.
`useDictationRecorder` streams the recording (250 ms `MediaRecorder` chunks,
uploaded strictly in order) to a dictation session (`docs/api/speech.md`
_Streaming dictation sessions_): SSE updates feed the live `interim`, `stop`
finishes the session for the final text. If any stream step fails it falls back
to one `POST /api/speech/transcribe` of the locally kept chunks (no live text,
same final transcript).

**ZB-13 — the old immersive chat UI is deleted; `/chat` has no page of its own.**
`ChatScreen`, `ChatTopBar`, `ChatToolDock`, `DepartmentOrbMap`, `StatusPill` +
`StatusFlyoutPanel`, `ChatLiveLog`, `ChatTasksPanel`, `ChatSearch`, the old glass
`ChatDock`/`ChatBottomBar`, `ChatQuickNote`/`ChatQuickTask`, `ChatTaskRow`/
`ChatTaskDetailColumn`, `ChatDetailDialog`, `CoreOverviewDialog`, the
`Flyout*Row`s, `LangSwitch`, `statusFlyout.ts`/`useStatusFlyout.ts`,
`departmentLoad.ts` and `features/chat/Screen.tsx` are all gone, along with the
DS orb-map bundle they rendered onto (`libs/design-system/src/immersive/**` —
`Orb`, `OrbMap`, `OrbNode`, `OrbitField`, `CoreOrb`, `ConnectorLayer`,
`HandoffFlare`, `ellipseLayout`, `orbState`, `canMountWebGL`). `GlassSurface`
and `ImmersiveShell` moved out of `immersive/` into
`libs/design-system/src/components/` instead of being deleted at the time;
ZB-13b (system migration) moved `apps/web` fully off both, plus `HudPanel`
and `HudCard` — every call site now composes DS `Panel`/`Card` (or the new
`EntityCard`) directly (`BriefingMessageCard` is now a plain `Card`), so
`GlassSurface`/`ImmersiveShell`/`HudPanel`/`HudCard`/`ImmersivePage` (and
the `PageHeader` wrapper) have been deleted. `/chat` itself is now a single `next.config.mjs`
permanent redirect
to `/org` (D-009) — there is no `app/(company)/chat/page.tsx` any more. See
`features/chat`'s surviving surface below (ChatContext, hooks, mutations,
queries, and the components the COO dock actually renders).

**Zibby overlay (2026-11, supersedes the dock described next).** The chat UI is now the full-screen Zibby
overlay (`features/zibby/ZibbyHost.tsx`, mounted in `AppShell`; summoned by the configurable hotkey, default
Alt+Space — the ⌘/Ctrl+J chord is gone — by the header chip, or by dragging a file over the app). See
`docs/api/chat.md` → "Web overlay". The paragraph below is the historical ZB-12 description; `CooDock` /
`ChatDock` no longer exist as the chat UI.

**Canvas (`features/canvas`).** A `canvas` chat widget (a page the agent published, see `docs/api/canvas.md`)
renders as `CanvasWidgetCard`; opening it fills the overlay's `side` slot with `ZibbyCanvasPanel` (desktop) or
pins a thumbnail linking to the system browser (phone). `ChatContext` owns `canvas` / `canvasMode` (it closes on
a conversation switch). `canvasUrl.ts` derives the canvas origin like `API_URL` (`NEXT_PUBLIC_CANVAS_URL`,
`NEXT_PUBLIC_REMOTE_CANVAS_URL`; localhost = host-based isolated frame, else path-based). `useCanvasBridge`
is the host end of the `z:*` MessageChannel protocol (status, errors, ping, `z:open-url` confirm, `z:key`).
Shortcuts: ⌘⇧↵ full/back, ⌘\ close/reopen; panel width persists in `zibby.canvas.ratio`.

**ZB-12 — chat is the shell-global COO dock (supersedes Phase 23 below).** The
`/chat` page is retired (it redirects to `/org`). `AppShell` mounts `CooDock`
(`features/chat/components/CooDock.tsx`) in `AppFrame`'s `dock` slot on every
route: the DS `ChatDock` wired to `useCooChat` (`features/chat/hooks`), which is
the single owner of the chat stream (`useChatStream` + `useSendChatMessageMutation`,
the same `claude --resume` conversation id) and of the reload hydration from
`GET /api/chat/transcript`. `ChatProvider` owns the conversation plus the dock's
`dockOpen` and `dockTarget` state; ⌘/Ctrl+J toggles the dock, and `open(target?)`
opens it. A department page opens it with an explicit department target (O-20),
shown as a clearable chip. A per-turn `@`-mention still wins for that one turn.
Voice is dictation only. The mic is idle-gated while a turn is in flight and
echo-guarded while any reply is read aloud. The composer offers no attach control
because the chat API has no attachment channel. A settled reply's
**Create task** opens the new-task sheet prefilled (text, optional department entry). ⌘/Ctrl+K opens
the `CommandPaletteHost` (`features/command-palette`), which indexes
departments, people, tasks, companies, teams, projects,
workflows, registries, automations, vault notes, settings and gate
sections, plus actions. "Approve next" never quick-approves a high-risk item: it
opens the approval sheet instead.

**Phase 23 — chat is a routed page, not an overlay.** `ChatProvider` only owns
the conversation state (`conversationId`/`messages`, minted lazily and
preserved across navigation) and the `open()`/`close()`/`toggle()` navigation
helpers (`router.push('/chat')` / `router.push('/overview')`) plus the global
⌘/Ctrl+J shortcut — it no longer mounts the chat surface itself. The `/chat`
route (`app/(dashboard)/chat/page.tsx` → `features/chat/Screen.tsx`) renders
`ChatScreen` inside the normal dashboard shell (nav rail + top bar), pulling
the provider's state down as props; landing on `/chat` any way other than
`open()`/⌘J (a direct URL, the sidebar) still needs a conversation, so
`Screen` calls `ensureConversation()` on mount. `ChatButton`
(`chatSlot`) and the `chat` nav item (`state/config.ts`, glyph `butlerSign`)
both navigate to `/chat`.

### RightRail = live log (global)

`RightRail` (`components/layout/RightRail/`) is now **purely a live log of what
the server is currently doing** (`> 10:03  Integration gmail checked for
changes`) — visible on **every** page. Data flows over the same unified SSE
channel described below (an entry is prepended via `prependActivityEntry`) plus
`useActivityFeedInfiniteQuery` ("Load older" pages the history backward). What's
visible / grouped / hidden is controlled by the **Settings → Activity** config
(`useActivityViewQuery`); grouping is a pure function in
`features/overview/activityLog.ts`.

Approvals and parked runs moved **from the rail into the `/overview` content**
(`ApprovalsPanel`, `ParkedRunsPanel`); the `/runs` tab and its nav badge are
unchanged.

## Internationalization (next-intl)

- Locale lives in a cookie (no URL prefix)
- `i18n/request.ts` reads `cookies().get('locale')`
- `NextIntlClientProvider` in the root layout
- Server: `getTranslations()`, client: `useTranslations()`
- Catalogs: `apps/web/i18n/messages/cs.json` + `apps/web/i18n/messages/en.json`
- Default locale: `cs` (Czech)
- Flat keys: `t('AgentName', { sub: 1 })`
- DS is i18n-agnostic — string props with English defaults; the app overrides
  with `t()`

## Fonts

| Variable      | Font                             | Use                  |
| ------------- | -------------------------------- | -------------------- |
| `--font-sans` | Geist                            | UI text              |
| `--font-mono` | JetBrains Mono (400/500/600/700) | Code, logs, terminal |

## API client (`state/api.ts`)

ts-rest client bound to `@zibby/contracts`:

- Type-safe HTTP calls, validated against the contract's Zod schemas at
  runtime (`validateResponse: true`) — a payload that drifts from the contract
  throws and surfaces as a query error
- Provides `ReactQueryProvider` for the query/mutation hooks
- Base URL: `NEXT_PUBLIC_API_URL` (must carry the `NEXT_PUBLIC_` prefix to
  reach the browser); no hardcoded fallback

## Features (domain modules)

```
features/
├── agents/         Agent CRUD, run launch
├── ai-providers/   Global AI provider keys (OpenAI) for Settings → AI models
├── approvals/      Approval queue
├── automations/    Cron/event triggers
├── chat/           The chat engine behind the shell-global COO dock (ZB-12):
│                   `ChatContext`, hooks (`useChatStream`, `useCooChat`,
│                   `useVoiceMode`, `useSpeechRecognition`, `useAudioPlayback`),
│                   mutations/queries, and the dock's own components
│                   (`CooDock`, `ChatTranscript`, `ChatMessage`, `ChatRunCard`,
│                   `TargetIdentity`, `BriefingMessageCard`, `VoiceStatusStrip`,
│                   `VoiceToggleButton`, `ChatButton`). The old immersive orb-map
│                   backdrop (`DepartmentOrbMap`) and the rest of the pre-ZB-12
│                   chat chrome were deleted in ZB-13 (see the note above).
├── command-palette/ ZB-12 ⌘K palette — index builder, filter, host (queries
│                   mount only while open)
├── commands/       Slash-command catalog
├── companies/      Company portfolio (client/company records)
├── departments/    `/org/departments/[id]/[tab]` — department detail; "Chat with"
│                   opens the COO dock with an explicit department target
├── downloads/      File-hoster and torrent downloads — `/work/downloads`, proposal form and item row
├── gates/          `/governance/gates` — read-only overview of the gate rules as a deny / ask /
│                   notify / allow matrix (one global row + collapsible project rows; badge =
│                   name + glyph; no editing, set in `/governance/autonomy`)
├── goals/          Goals (mandates) — `/work/goals` list + presets + create dialog,
│                   `/work/goals/[id]` detail (plan, timeline, merge grant); the
│                   Bridge "Cíle" widget and its `GoalSheet` live in `features/bridge`
├── loops/          Loop engine — loop definitions + runs (maker ⇄ verifier); the former
│                   "goals" feature, renamed — its screens and nav entry are gone, the
│                   `/api/loops` CRUD stays (the task "Loop" form uses it)
├── health/         System health status
├── hooks/          Hook catalog
├── integrations/   Channel adapters (email, Slack), scoped under a project
├── ledger/         `/ledger/{budgets,spend}` (ZB-10)
├── limits/         Budget display
├── mcp/            MCP server catalog
├── memory/         Vault note editor
├── notifications/  In-app notifications
├── overview/       Briefing + activity feed
├── pins/           Quick-launch pins
├── workflows/      Workflow editor + history
├── projects/       Project portfolio
├── registries/     ZB-11 — `/system/registries/[kind]` (skills/mcp/hooks/commands) — routes unchanged,
│                   listed under the AI nav section:
│                   a `DataTable` per kind with a derived "Bound in" department
│                   column (`GET /api/registries/bindings`, O-09); detail/new pages
│                   reuse each domain's own unchanged create dialog + edit form
├── release/       Release department surfaces (merge queue card)
├── research/       Research workflow surfacing
├── roadmap/        Per-project delivery backlog (phase 125) — the project
│                   board lands on `/work/projects/<id>/roadmap`
├── runs/           Run history + log viewer, plus the shared SSE hooks
│                   (`runEvents`, `useRunLogStream`)
├── settings/       `/system/settings/[section]` (ZB-11) — general, appearance,
│                   coo, activity, automations, runtime, machine, status;
│                   general/runtime/activity/status are Settings sub-nav items
├── skills/         Skill inventory
├── speech/         `speakd` voices/status queries (settings voice picker);
│                   the synthesize mutation itself stays in `features/chat`
├── system/         Runtime system-config surface
├── tasks/          New task dialog (tabs: Standard task / Loop) + scheduler
└── teams/          Team catalog — the layer between Company and Project that
                     owns a read-only knowledge base (`knowledgeBase`); a team
                     has no people roster or budget of its own (company-only)
```

Each feature module follows:

```
features/<domain>/
  queries/      ← hooks (useXxxQuery.ts), re-exported from queries/index.ts
  mutations/    ← hooks (useXxxMutation.ts), re-exported from mutations/index.ts
  components/   ← domain composites (never DS primitives)
```

## Imports and module boundaries

**A feature's public surface is its barrel.** Every feature consumed by other
features exposes `features/<domain>/index.ts`, which re-exports its **data
layer** (`queries` + `mutations`; `runs` additionally re-exports the SSE/log
hooks from `runEvents`/`useRunLogStream`). Cross-feature imports go through the
barrel:

```ts
// ✅ via the public surface
import { useAgentsQuery } from "../agents";
// ❌ reaching into another feature's internals
import { useAgentsQuery } from "../agents/queries/useAgentsQuery";
```

The barrel **never** re-exports `Screen` — that would pull the entire view
graph into every consumer and reintroduce cycles (exactly like the DS
`CodeBlock ↔ index` case).

**Intentional narrow deep imports are kept:** dependency-free files holding
cache keys (`agents`/`workflows`/`runs` `queries/keys.ts`) and the SSE fan-out
in `runs/runEvents.tsx`. They exist specifically to stay cycle-safe, so they're
imported directly rather than through the barrel.

**Path alias `@/*` → `apps/web/*`** (defined in `tsconfig.base.json`, mirrored
as a Vite alias in both vitest configs and in Storybook, since Vite doesn't
read tsconfig `paths`). New imports outside a feature's own tree should use
`@/…`; existing relative `../../…` imports are left alone until touched.

**Cycle guard:** `pnpm check:cycles` (madge over `apps/web`, ignoring
type-only imports and `libs/`, see `.madgerc`) plus the CI `cycles` job. The
`apps/web` graph is acyclic and must stay that way. (`eslint-plugin-import-x`'s
`no-cycle` silently doesn't work in this ESLint 9 flat-config setup — hence
madge.)

### Feature vs. service

"Feature" is an overloaded term — not every one has its own route:

- **Route features** (have a `Screen.tsx` + a segment under `(dashboard)/`):
  agents, automations, commands, companies, gates, hooks, mcp, memory,
  overview, workflows, projects, runs, settings, skills, teams (`gates` is
  route-only, with no nav item).
- **Shared services** (no `Screen`, consumed by other features / mounted in
  chrome): approvals, chat, loops, health, integrations, limits, notifications,
  pins, research, speech, system, tasks.

### Open follow-up cleanups

- **Boundary enforcement** (`no-restricted-paths` / `eslint-plugin-boundaries`)
  doesn't exist yet — the migration to barrel-only imports is intentionally
  incomplete (part of the tree is mid-migration, plus the narrow key imports).
  Introduce once the tree settles.
- **Feature-local hook placement** is inconsistent: a `hooks/` subdir (chat,
  skills) vs. flat files in the feature root (runs, automations, projects,
  notifications). Pick one direction.
- `state/forms.ts` still carries `// TODO: split this file into correct module`.
- `@/*` lives in `tsconfig.base.json` (shared) → `libs/` would also resolve
  `@/` to `apps/web`; the cleaner home is `apps/web/tsconfig.json` (at the cost
  of duplicating `@zibby/*` paths). Minor, not a blocker.

## Testing

Vitest project: `web`
Environment: jsdom
Harness: `renderWithProviders` (from `apps/web/test-utils/`)
Primary selector: `getByTestId` (per DS component testId enums)

Run with: `pnpm web:test`

Note: `apps/web` is **not** part of the root vitest workspace — run it via
`pnpm web:test`, not `pnpm test` (the root workspace would skip it).

## Browser live view

`features/browser-live` holds `useBrowserLive(profile)`, the SSE hook behind `ZibbyBrowserPanel` (the chat
overlay's side panel): it shows the JPEG screencast frames and current URL/title of Zibby's headless chat
browser, read-only. See `docs/api/browser-live.md`.

## Connected services

`features/connected-services` holds the query/mutation hooks behind the Bridge widget `ConnectedServicesWidget`
(`features/bridge/widgets/`): one row per service with its connected/disconnected status; Connect opens the
service sign-in in system Chrome and the list re-polls. See `docs/api/connected-services.md`.

## Downloads

- **Page** `/work/downloads` (tab under Work). Header: the overall ring, "Spustit stahování" (enabled only while
  stopped), "Zastavit vše" (only while running; asks when a file would lose progress) and "Přidat odkazy", a dialog
  (`AddLinksDialog`, at most 50 links) that puts the links into the collector (`POST /downloads/collector/links`)
  and switches to `?tab=collector`; it stays open and says so when nothing was added. The Progress tab has the
  queue (running first, then in the order added) and the history, each with row checkboxes and a bulk bar (queue:
  pause / resume / skip; history: retry), client-side loops over the per-item routes. There is no approval
  section: ZIBBY's own proposals show in Approvals and in their chat card only.
- **Rows** share one layout (`LinkRow`): `[select] [favicon] [availability] [name/link] [label] [folder] [controls]`
  plus an optional second line. `DownloadItemRow`: the file name links to its page (a finished file opens in its
  default app on the desktop), a failed / needs-operator item carries a "Chyba" or "Nedostupný" tag that links to
  its own activity entry (`/activity/log?runRef=<batch>&itemId=<item>`, highlighted or opened there), icon
  controls (pause / play / skip, open page, show in folder), and on line 2 the progress and "received of size ·
  speed · remaining" or a short state note. No queue rank.
- **Magnet links.** The add dialog splits its text on whitespace and accepts `http(s)` links and magnets that
  `parseMagnet` accepts (a v1 `btih` hash); anything else blocks the submit with a message. A collected magnet shows as
  plain text, its `dn` name or `torrent-<short hash>` (`linkLabel`). A proposal row of a magnet with no size yet warns
  that the name is unverified, shows the short hash and names the hosts of its trackers. A queue row shows a magnet's name as plain text, says "looking for peers" while the magnet is
  `resolving`, adds the peer count next to the speed while downloading, and shows the number of files of a multi-file
  torrent; such a finished row has no "open file", only "show in folder".
- **Pieces** (`features/downloads`): `DownloadProposalForm` (files, folder, approve / reject) and
  `DownloadItemRow` are shared by the page and the chat card (`DownloadsWidgetCard`). The approval sheet and the approvals chat card show the same proposal
  form, so a `download-batch` is never decided with a bare yes. Provider names and limits come from
  `GET /api/downloads/providers`. Live updates: the `downloads` SSE scope; each event fetches that one batch and writes it into the list and batch caches (`refreshDownloadBatch`), the list itself holds the open batches and the newest 20 finished. API:
  `docs/api/downloads.md`.
- **Link collector** (`DownloadCollector`, the "Sběrač odkazů" tab). Holds links caught on the clipboard and links
  pasted via "Přidat odkazy". Per entry a checkbox, the link, availability, its folder (inside a package only when
  it differs from the package's), capture time, a "+" that adds just that link, and a ⋯ menu (folder, move up /
  down, remove). Package headers have a checkbox (all its links) and a "+" (the package). "Select all", a folder
  field, "Add selected to downloads" (straight to the end of the queue, no approval; at most 50 at once), "Remove
  selected" and a two-click "Clear". Drag and drop reorders; packages picked in full move as whole blocks. Every collector route needs the operator token (the web sends the one from Settings -> General);
  without it the section says so. Live: the `downloads` SSE scope's `collector` signal refetches
  `["downloads", "collector"]`. The toggle is in Settings -> Runtime (`RuntimePanels`, "Collect links from the
  clipboard"), says that only links of supported services are kept and that it works only in the desktop app, and
  saving a change needs the operator token. The overview chat card (`DownloadsWidgetCard` without a
  `batchId`) shows a `CountPill` in its header chip slot with the number of waiting links ("3 odkazy ve sběrači" as
  its accessible name), only when it is above 0; a missing or refused operator token hides the badge, there is no
  error state on the card. It rides the same `collector` SSE refetch.
- **Provider icons** (`ProviderIcon`, built on the DS `IconTile`: image with a glyph fallback, no new DS primitive).
  A small static favicon sits in front of the provider line of every collector entry, queue row and proposal row. Icons
  are bundled under `apps/web/public/providers/<providerId>.png` (webshare, fastshare, sdilej, prehrajto, hellspy; 16 px favicons taken once from
  the providers' sites) and are never fetched at runtime. A provider without a bundled file (the id is not in the
  `BUNDLED` set in `ProviderIcon.tsx`) shows the neutral `link` glyph, so a new provider needs no icon. The icon is
  decorative (`alt=""`, `aria-hidden`); the provider name stands next to it as text. A direct link (`direct`, `HTTPS`)
  shows the glyph.
- **What a download row says about its source.** The proposal form shows a direct link's host on a line of its own
  (taken from the item's `url`, never joined with the file name, which could spell a host) and, while its size is
  unknown, that the name is unverified. Proposal and queue rows of `prehrajto` and `hellspy` say the file is a
  re-encoded video, not the original (`REENCODED_PROVIDERS`). A row of a provider without resume
  that lost bytes to a broken transfer (waiting or failed) says the site cannot resume it.
- **Decided elsewhere.** `DownloadBatchApproval` keys the form by the approval id, so switching approvals
  in the sheet never carries a selection or folder over. A chat card for one batch that sees its
  proposal settle (expired, rejected, approved elsewhere) keeps a short note
  (`downloads.proposal.settledBy.*`) above the file rows instead of just losing the form.
- **Accounts.** `DownloadAccountsPanel` (Settings → Runtime) sets, tests and removes a provider
  account. No SSE, so the status is polled; the password lives only in the form field and in the one
  request. Pause warns about starting over unless the account's `resume` is `verified`.

## Board

`/dashboard/board` (tab next to the Bridge) shows every project's tickets in the seven columns the
API derives (`docs/api/roadmap.md`, "Cross-project board"), filtered by project through `?project=`.
A card opens the ticket page (`docs/api/inbox.md`, "Detail page fallback"). It polls every 15 s and
is refreshed by ticket mutations and activity events. The Bridge widget `board` shows the count per
column, reports "needs you" and links to the page; it is added from the widget catalogue, saved
layouts stay as they were.

The page has two tabs (`?tab=`, `tickets` by default) that share the project filter. The columns
above are **Tickety**. **Agenti** (`features/blackboard/`) shows the
[agent blackboard](../api/blackboard.md); its tab label counts the open questions and needs.

- Columns: **Pracují** (open `working`), **Čeká na odpověď** (open `question` / `need`),
  **Zjištění** (live `finding` and `insight`), **Vyřešeno** (everything answered, resolved, expired
  or promoted, with a chip saying which). An `answer` has no card; it is counted on its thread's
  card and shown on the thread page.
- Time filter `?window=` (`1h`, `24h`, `7d` by default), by the thread's latest record or answer.
  It limits findings and closed records; running work and open asks always show. The page says how
  many records are older.
- A card opens `/dashboard/board/thread/<id>`: root, answers in order, who read them, a link to the
  author's run (an agent run id matches the feed by prefix), the operator's reply, close and "Uložit
  do mozku" (a pin; the nightly reflection writes it). A 401 links to the operator token setting,
  a 409 shows the server's reason.
- Agent-written text is rendered as plain text. The graph from the plan is not built.

## Goals (mandates)

- **Page** `/work/goals` (nav entry "Cíle", under Work): goal cards (`GoalCard` over the DS
  `GoalLoopCard`: done-of-projects ring, roll-up pill, schedule, scope / ceiling / loop, the newest
  timeline event, actions per status), header counts and filter chips, the "Připravené cíle"
  presets (created **paused** on one click) and a create dialog (create-only, then navigates to
  the detail). `/work/goals/[id]` shows a hero (pill, outcome, tags, gauge, the meters the mandate
  carries), the loop diagram, "Co bude", the cycle timeline, waiting cards, criteria, settings
  (edit top-right), per-project status, the plan note, the merge-grant panel (operator token,
  tier3 goals only), the directional panel and the actions enable/pause, wake and resume.
  The detail and the Bridge goal sheet also list every task/run the goal started
  (`GoalRunsPanel`: runs with that `goalId`, newest first, scrollable; client-filtered from the
  shared runs feed), each opening its run.
- **Held.** The roll-up status `held` (every active instance held by a Manual
  `autoDecideGoals`) reads "Drží manuál" in the idle tone everywhere (cards, widget, sheet,
  hero, instance pills), with the reason while it is held; it is never counted as working or
  active. See `docs/api/goals.md`.
- **Loop rename.** The old maker + verifier "goals" screens, routes and nav entry were removed;
  the entity is now a `loop` (`/api/loops`) and only exists as an internal way to execute a goal's
  work.
- **Project autonomy layer.** `/governance/autonomy` gets a project row under each company (after
  its teams) and a sixth capability column `autoDecideGoals` ("Spouštění a rozhodování cílů");
  the header menu's exception list includes projects. Raising any cell still needs the operator
  token. See `docs/api/autopilot.md`.
- **Dashboard widget "Cíle"** (`features/bridge/widgets/GoalsWidget.tsx`): picked goals
  (`scope.goalIds`, none = every enabled goal) as compact goal cards in an auto-fill grid
  (DS `Grid` `minColWidth`); a click opens `GoalSheet` with the
  full log ("Co se dělo") and what comes next ("Co bude"). Live via the `goals` SSE scope. See
  `docs/api/goals.md`.
