# ZibbyOS desktop

Electron shell that runs the packaged API and web app as child processes.

## Install

Build (from the repo root):

```bash
pnpm desktop:dist
# = pnpm --filter @zibby/desktop stage:resources && pnpm --filter @zibby/desktop build && pnpm --filter @zibby/desktop dist
```

Artifacts land in `apps/desktop/release/`: `ZibbyOS-<version>-arm64.dmg` and `mac-arm64/ZibbyOS.app`.

1. Open the DMG and drag **ZibbyOS** to **Applications**.
2. The app is signed with a self-signed certificate (see [Code signing](#code-signing)), not notarized. macOS blocks the first launch of a downloaded copy: open it once, then **System Settings → Privacy & Security → Open Anyway** (the DMG background says the same; its source is `build/dmg-background.svg`), or run `xattr -dr com.apple.quarantine /Applications/ZibbyOS.app`. Only once per Mac: in-app updates never carry the quarantine flag.

## Releases and updates

A push to main never builds the app. A release is cut explicitly:

```bash
pnpm release:patch   # 0.1.0 → 0.1.1
pnpm release:minor   # 0.1.0 → 0.2.0
pnpm release:major   # 0.1.0 → 1.0.0
```

The script bumps `apps/desktop/package.json`, commits only that file, tags `desktop-v<version>` and pushes main plus the tag. The tag triggers `.github/workflows/desktop-release.yml`: a macOS runner builds the app and publishes a GitHub Release with `ZibbyOS-<v>-arm64.zip`, its `.sha256` and the DMG. Running the workflow by hand (workflow_dispatch) builds main into a **draft** release, which the updater never sees, so you can test the pipeline.

### Smoke of the packaged app

`node apps/desktop/scripts/smoke-packaged.mjs [buildOutputDir]` (default `apps/desktop/release`) runs the packaged app with a throwaway home: it checks the signature, runs the ZIP's copy, waits for the API, the web and the window, loads the dashboard, loads the native modules and checks that quitting stops everything. The release workflow runs it before publishing, so a build that does not start is never released. On Linux it takes a `--linux dir` build (`xvfb-run -a node …/smoke-packaged.mjs <dir>`) and needs ports 4000, 4333 and 4334 free.

### Releasing

`pnpm release:*` is guarded so a failed build never leaves an orphan tag:

1. **Preflight** (before anything is committed): checks that the local pnpm and Node majors, and the Node major inside Electron, match `packageManager` and `.nvmrc`, then builds a clean temporary worktree of HEAD (`pnpm install --frozen-lockfile` + `pnpm desktop:dist`, same env as CI — uncommitted local files can't make it pass), and asserts `ZibbyOS.app` exists with no `.env*` in its resources. Any failure aborts with nothing tagged. `--skip-preflight` skips it (with a warning); `--dry-run` runs only the preflight, on any branch.
2. **Push**, then **watch CI** via `node apps/desktop/scripts/watch-release.mjs desktop-v<x.y.z>`. If GitHub never acquired a macOS runner (job cancelled, no steps run), it reruns the same tag, up to 3 attempts, instead of burning a version. A real step failure prints the run URL and the failed log tail. On success it checks the release is published with the zip, `.sha256` and DMG. `--no-watch` skips the watch; run `watch-release.mjs` on its own later for an already pushed tag.
3. The workflow publishes as a **draft**, verifies the three assets, and only then flips it to published, so the updater never sees a half-uploaded release. Rerunning a tag is idempotent (existing release assets are overwritten).

Links to anything outside the app (GitHub PRs, Jira, docs) open in the default browser, not inside the ZibbyOS window.

The installed app checks the releases at launch and then every 24 hours, or on demand via **ZibbyOS → Check for Updates…** or **Settings → General → Updates** (whose **Download and install** skips the question below). When a newer `desktop-v*` release exists it asks **Update now / Later / Skip this version** in the app (see [In-app update prompt](#in-app-update-prompt)), or in a native dialog when the web UI doesn't answer. On **Update** it:

1. downloads the zip, checks the sha256 against the sidecar, unpacks it with `ditto` and verifies the version, the signature and that it is signed by the same certificate as the running app (skipped while the running app is still ad-hoc signed, so the first cert-signed update goes through);
2. checks the app's own API for `running`/`pending` runs. If any are active it offers **Install When Runs Finish** (polls every 30 s), **Restart Now** or **Cancel**;
3. quits, and a detached script swaps `/Applications/ZibbyOS.app` for the new bundle and relaunches it. The previous bundle is kept at `~/Library/Application Support/ZibbyOS/updates/previous/` for a manual rollback.

There is no Apple Developer ID, so Squirrel/`electron-updater` is not used. The download goes through Node's `fetch`, so the new bundle never gets a quarantine flag and Gatekeeper doesn't block it. The updater only works when the app runs from a writable location such as `/Applications`, not from the DMG. It logs to `~/Library/Logs/ZibbyOS/updater.log`. `ZIBBY_UPDATE_RELEASES_URL` points it at another feed for testing.

### In-app update prompt

The question is a dialog in the web UI (`apps/web/features/desktop-update/DesktopUpdateHost.tsx`, mounted once in the app shell), not a native box. The contract (`src/updater/index.ts`, `src/preload.ts`, wired in `src/main.ts`):

- **State, main → web:** IPC `zibby:update-state` carries `{ status: "idle" | "available" | "downloading" | "ready" | "error", version?, notes?, progress? (0–1), error? }`. Main sends it only to the main window, and only while that window shows the app's own web origin. The preload keeps the last state and replays it to a new `window.zibbyDesktop.update.onState(cb)` subscriber, so an offer sent before React mounts isn't lost. Main also keeps the last state and sends it again after every page load of the main window, so a reload doesn't drop an open offer.
- **Web → main:** `ack()` (IPC `zibby:update-ack`) says the offer is on screen; `intent("install" | "later" | "skip")` (IPC `zibby:update-intent`) is the answer. Both handlers drop anything not sent from the app's own origin, the same check as the other preload APIs.
- **Invariants:** the web never sends a version, URL or path. Main validates the intent and ignores an unknown one, one sent before the ack, and one sent while no offer is open (idle, after a fallback, after the offer was settled). Which release is installed, where it downloads and what it replaces come only from the updater's own state. The rest of the install path is unchanged: sha256 against the sidecar, the version and signer check in `install.ts`, then the running-runs question.
- **Fallback:** if nothing acks within 3 s (no window, web not loaded, an older web bundle, a page without the host), main publishes `idle` and asks with the native **Update / Later / Skip This Version** dialog. A late ack or intent is ignored. A new check (menu, Settings, the 24 h timer) settles an open in-app offer as Later first, so there is never a second download.
- **After Update now:** only an offer answered in the app follows the download there (`downloading` with whole-percent progress, then `ready`, or `error` instead of the native download-error box, unless the window is gone, in which case the native box still shows). The **Install When Runs Finish / Restart Now / Cancel** question for live runs stays native.
- **Skip** writes `skippedVersion` to `~/Library/Application Support/ZibbyOS/updates/state.json`. The scheduled check stays quiet about that version; **Check for Updates…** ignores the skip.

The web shows and acknowledges the offer only after its boot splash has left the screen, so an offer that arrives during start-up falls back to the native dialog instead of hiding under the splash.

The dialog shows "N runs in progress — you will be asked whether to wait for them" (amber) when `running`/`pending` runs are live on this computer. It is hidden in remote mode, where the runs belong to the other machine.

CI builds bake `~/Workspace/ZibbyOS` as the source checkout (expanded at runtime); a local `pnpm desktop:dist` bakes the checkout it was built from.

### Code signing

Since 1.12.1 every release is signed with one stable self-signed certificate, **ZibbyOS Code Signing** (`scripts/sign.cjs`, the electron-builder `afterSign` hook), so the code identity and the macOS privacy (TCC) grants tied to it survive updates. An ad-hoc signature changes with every build and re-prompts for every permission.

- **CI** imports the certificate from the repo secrets `MAC_SIGNING_CERT_P12` (base64 .p12) and `MAC_SIGNING_CERT_PASSWORD` into a temporary keychain (`ZIBBY_MAC_SIGN_KEYCHAIN`). Without the identity a CI build fails instead of shipping ad-hoc.
- **Locally** the identity must be in `~/Library/Keychains/login.keychain-db` (`security find-identity -p codesigning`). If it is missing, a local build signs ad-hoc with a warning; that is fine for the release preflight, whose build is not published. `ZIBBY_MAC_SIGN_IDENTITY` overrides the identity name.
- If `codesign` hangs on a keychain password prompt that the Mac password does not unlock, a foreign locked keychain is in the search list (`security list-keychains -d user`). Reset it with `security list-keychains -d user -s ~/Library/Keychains/login.keychain-db`. For the login keychain the Mac password works; choose **Always Allow**.

### Where things live

- Data: `~/Library/Application Support/ZibbyOS/data`
- Vault: `~/AI/Vault`
- Logs: `~/Library/Logs/ZibbyOS/{api,web}.log`
- Source checkout: the repo the app was built from (baked into `Contents/Resources/build-info.json`)

### API crash

In local mode main restarts the API when its process ends on its own: after 1 s, 5 s, 15 s and 60 s, also when it crashes during startup (the startup wait of 10 minutes still applies). The fifth crash in a row gives up with a native dialog (**Try Again** starts over, **Quit** closes the app). An API that stayed up for 10 minutes starts the count again. Nothing is restarted while the app quits, updates or switches machines. A process that hangs without ending is not restarted; the web shows the API-down warning after a minute without a sign of life.

While a download transfers, the Mac stays awake. An API that does not answer the check for 2 minutes lets the Mac sleep again; one that is not running counts as no download.

While the API is unreachable for 3 s or more, the web shows a warning above the page; it goes away when the connection returns. Every start and exit of the API is written to `~/Library/Logs/ZibbyOS/api.log`. Runs that were in progress may be interrupted. Without the agent sandbox, unfinished downloads come back paused after the restart (`docs/api/downloads.md`).

### Ports

The app always starts its own API on **4333** and web on **4000**. The dev servers (`pnpm api:dev` on 3333, `pnpm web:dev` on 3000) can run at the same time. If 4333 or 4000 is taken, the app shows an error and quits. Only one instance owns background work: if a live instance on another port holds `data/.instance.lock`, the app refuses to start until that one is stopped. Start order matters: start ZibbyOS first, then the dev server, which then joins as secondary (a dev server started first takes the lock itself).

Closing the window keeps ZibbyOS running in the Dock; Cmd+Q quits it and stops its servers.

### Clipboard watch (link collector)

While Settings -> Runtime has "Collect links from the clipboard" on (off by default), main polls `clipboard.readText()` once a
second (`src/clipboardWatch.ts`), in local mode only. It forwards only `https` links on the hosts the supported download
services declare (`GET /api/downloads/providers`, `linkHosts`), at most 50 per paste; any other clipboard text is dropped in
this process and never sent, stored or logged, and only a hash of the previous text is kept. Links go to
`POST /api/downloads/collector/clipboard` with the instance token and `x-zibby-clipboard-token`, a secret generated at every
launch that exists only in main's memory: the API it spawns gets just its SHA-256 (`ZIBBY_CLIPBOARD_INGEST_HASH`), so no agent
can add links. Details: `docs/api/downloads.md`.

### Remote mode

The app can drive another ZibbyOS instance over the tailnet instead of this Mac. Add the other instance's API URL and its instance token from the top-bar machine switcher; the token is checked against `GET /api/machine/identity` and stored encrypted with Keychain (`safeStorage`) in `~/Library/Application Support/ZibbyOS/remote-instances.json`. Switching relaunches the app. In remote mode it starts only the web on 4000 (no API, no instance lock, no canvas server) and Electron main adds the remote token as the `x-zibby-instance-token` header to requests for that exact origin. "Back to this computer" relaunches into local mode. Details: `docs/api/instance-auth.md`, section _Remote mode_.
