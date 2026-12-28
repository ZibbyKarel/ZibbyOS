# Self (Phase 79 — is ZIBBY up to date?)

The **self** module answers "is the ZIBBY install itself up to date," backing the
top-bar freshness indicator. Unlike every other resource, this is about the ZIBBY
**install repo** the operator checked out (`installRoot()`, the parent of `.zibby`)
— not a delivered project.

## Pieces

| Piece      | File                                       | Role                                                                                                                                                                |
| ---------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contract   | `libs/contracts/src/self/self.schema.ts`   | `SelfPrSchema`, `SelfStatusSchema` (incl. `projectId`, `projectUsesInstallTree`), `SelfUpdateResultSchema`, `EnsureSelfProjectResultSchema`                         |
| Contract   | `libs/contracts/src/self/self.contract.ts` | `selfContract` — `getSelfStatus` (`GET /api/self/status`), `updateSelf` (`POST /api/self/update`, 200/409), `ensureSelfProject` (`POST /api/self/project`, 200/409) |
| Service    | `apps/api/src/self/self.service.ts`        | `SelfService` — git/`gh` reads via bounded `execFile`, all soft-fail                                                                                                |
| Helpers    | `apps/api/src/self/app-release.ts`         | `pickLatestDesktopVersion`, `isNewer`, `LatestDesktopReleaseCache` (GitHub releases, 1 h cache, never throws)                                                       |
| Helpers    | `apps/api/src/self/self-remote.ts`         | `normalizeRemote` (match key `host/owner/repo`), `redactRemote` (strip credentials)                                                                                 |
| Controller | `apps/api/src/self/self.controller.ts`     | implements `selfContract`; maps the two refusal errors to 409                                                                                                       |
| Module     | `apps/api/src/self/self.module.ts`         | imports `ProjectsModule` + `MachineConfigModule` (for `ensureSelfProject` only)                                                                                     |

## `getSelfStatus` (polled STATE, like `health`/`limits`)

Reads local git state in `installRoot()`:

- `git rev-parse --git-dir` guard — a non-git install returns a benign all-zero
  payload (`ghAvailable: false`, empty `prs`) rather than an error.
- `git fetch origin` (bounded ~60s) — offline/unreachable degrades gracefully to
  the last-known local refs; `fetchedAt` is only set when the fetch succeeds.
- `defaultBranch` via `git symbolic-ref --short refs/remotes/origin/HEAD`
  (fallback `"main"`); `currentBranch` via `git branch --show-current`.
- `behind`/`ahead` via `git rev-list --count` against `origin/<default>`;
  `upToDate = behind === 0`; `dirty` via `git status --porcelain`, with paths
  under the data dir (`<data>/` by default, derived from `resolveDataRoot()`
  relative to `installRoot()`) filtered out — ZIBBY's own runtime writes never
  block Upgrade. `git pull --ff-only` still refuses to overwrite a modified file.
- `projectId` / `projectUsesInstallTree` — see `ensureSelfProject` below; the
  same matcher recognises the self project (needs `git remote get-url origin`).
- Open PRs via `gh pr list --state open --json number,title,url` when the `gh`
  CLI is available (`gh --version` succeeds) — any `gh` failure (missing, not
  authenticated, API error) soft-fails to `ghAvailable: false, prs: []`, never
  throws.
- App release (also for a non-git install): `appVersion` is `ZIBBY_APP_VERSION`
  (the desktop app passes `app.getVersion()` when it spawns the API), else the
  `version` of `apps/desktop/package.json` under `installRoot()` (`readAppVersion()`,
  `apps/api/src/shared/app-version.ts`, shared with `GET /machine/identity`).
  `latestAppVersion` / `latestAppReleaseUrl` are the highest non-draft,
  non-prerelease `desktop-v*` release from
  `api.github.com/repos/ZibbyKarel/ZibbyOS/releases?per_page=30`, cached in
  memory 24 h (a failed lookup is retried after 5 min). The first status read
  after API boot is the startup check. `appUpdateAvailable` is
  `true` only when both are known and the latest is strictly newer (numeric
  `major.minor.patch`). Offline / 403 rate limit / garbage body → no
  `latestAppVersion`, `appUpdateAvailable: false`.

Every sub-step is defensive — the endpoint never 500s on a normal machine.

## `checkAppUpdate` — the operator's "Check for updates"

`POST /api/self/app-update/check` (empty body) drops the cached release lookup
and returns the full `SelfStatus` with a fresh one. Never 409s — a failed
GitHub lookup is just a status without `latestAppVersion`.

## `updateSelf` — the one sanctioned self-update

`git pull --ff-only origin <default>` in `installRoot()`. Operator-triggered
only, never called autonomously (no UI calls it since the top-bar button moved to
the desktop updater — kept as an API surface), and NEVER falls
back to `--force`/`reset --hard`:

- Dirty tree → 409 (`SelfDirtyError`) — never touches uncommitted work.
- Already up to date (`behind === 0`) → 200, `{ updated: false, behind: 0 }`.
- Non-fast-forward / any pull failure → 409 (`SelfUpdateConflictError`) with a
  readable message.
- Successful pull → 200, `{ updated: true, behind: 0 }`.

## `ensureSelfProject` — register ZIBBY as its own project

`POST /api/self/project` (empty body) registers the install as project `zibby`
so ZIBBY edits itself in a **separate clone** (`<cloneRoot>/zibby`) and lands
changes as **draft PRs** (Builder != Subject, see `docs/ops/self-development.md`).

**Recognising an existing self project.** Before creating anything, every
project in the registry is matched against the install:

- `normalizeRemote(project.gitRemote) === normalizeRemote(origin)` —
  `apps/api/src/self/self-remote.ts` maps `git@host:o/r(.git)`,
  `ssh://git@host/o/r(.git)` and `https://[userinfo@]host/o/r(.git)` to
  `host/o/r` (host lowercased, `.git` and trailing `/` stripped); or
- `realpath(project.path) === realpath(installRoot())` (falls back to
  `path.resolve` when the path doesn't exist).

A match (a `zibby`-id project wins a tie) returns 200
`{ projectId: <match.id>, created: false }` and writes nothing — so a
hand-registered project such as `zibby-self` is reused, never duplicated or
modified. `getSelfStatus` uses the same matcher for its optional `projectId`,
plus `projectUsesInstallTree: boolean` — `true` when the matched project's
`path` resolves to the install root or inside it (runs would then work in the
builder's own tree; the Settings panel warns and asks the operator to change the
project's path — no runtime guard, that stays an operator decision).

**Creating it.** Without a match the new project is
`{ id: "zibby", name: "ZIBBY", desc, gitRemote: <origin>, prOpenMode: "draft" }`
— never a `path`, and no git state is mutated. Origin credentials are stripped
first (`redactRemote`: `https://` drops all userinfo, `ssh://` drops the
password, scp-like has none), so a token never lands in the git-tracked registry
or in an error message.

- 409 (`SelfProjectConflictError`, `{ message }`) when: origin missing or not a
  valid remote; a `zibby` project exists with a different remote (never
  overwritten); `<cloneRoot>/zibby` realpath-resolves to the install root itself.
- Create race: if `projects.create` throws `ProjectConflictError`, the matcher
  re-runs — a match returns `created: false`, anything else is the 409 above.
  `apps/api/src/self/self.controller.e2e.test.ts` pins every refusal → 409.

## Frontend

`apps/web/features/self/` — `useSelfStatusQuery` polls `getSelfStatus` (~2m,
`select: selectApiResponseBody`). `useEnsureSelfProjectMutation`
(`ensureSelfProject`) invalidates the status key in `onSettled` and sets
`meta: { inlineError: true }`: ts-rest throws on any non-2xx, so a 409 lands in
`onError`, the call site shows the body's `message` inline
(`updateErrorMessage`), and `providers.tsx`'s `MutationCache.onError` skips the
generic toast for such mutations (`isInlineErrorMutation`, `toastBus.ts`).

`apps/web/components/layout/SelfUpgrade/SelfUpgrade.tsx` — the header Upgrade
icon button (DS `Button intent="primary" icon="upgrade"`, no text) next to the
limits, rendered only when `appUpdateAvailable` is true. Its `aria-label`/`title`
name the newer version. In ZibbyOS.app it calls `window.zibbyDesktop.checkForUpdates()`
(the preload bridge, `apps/desktop/src/preload.ts` → IPC `zibby:check-for-updates`
→ the same updater as the menu's "Check for Updates…"); in a plain browser it opens
`latestAppReleaseUrl` in a new tab. `AppHeader`'s `version` slot (small under the
wordmark) carries this computer's name (todo-38, see `machine.md`), not the app version.

`apps/web/features/settings/components/UpdatesSection.tsx` — Settings → General →
Updates: current and latest version, "Check for updates"
(`useCheckAppUpdateMutation` → `checkAppUpdate`, writes the response into the
self-status cache so the top-bar icon follows), and when an update is out a
notice with the release link plus "Download and install". In ZibbyOS.app that
calls `window.zibbyDesktop.installUpdate()` (IPC `zibby:install-update`: the same
updater, minus the Update/Later/Skip question); in a plain browser it opens
`latestAppReleaseUrl`.

`apps/web/features/desktop-update/DesktopUpdateHost.tsx` — ZibbyOS.app's Update now /
Later / Skip this version prompt, in the app. Mounted once in `AppShell` and renders nothing
without `window.zibbyDesktop.update`, so a plain browser and the e2e build are unaffected. It
only receives state and sends one of three intents. The IPC contract and the native fallback
are in `apps/desktop/README.md` → "In-app update prompt".

`apps/web/features/settings/components/SelfDevelopmentPanel.tsx` — Settings
panel: branch, ↓/↑ vs origin, dirty, open PRs (DS `TextLink`,
`target="_blank" rel="noreferrer"`), and the "Edit ZIBBY as a project" /
"Open ZIBBY project" action. When `projectUsesInstallTree` is true it shows a
warning that the self project points at the running install and the runbook
(Builder ≠ Subject) wants a separate clone. The inline error sits in a polite
live region too.

<!-- Last reviewed 2026-09-24 (ZibbyOS rename): module code changed only by the subsystem → department rename; this doc has no subsystem references. -->

<!-- reviewed 2026-12-19: source change was comments only (decision tags removed); doc still accurate -->
