# Security posture — accepted risks

**Phase 20.** Three risks the system-audit surfaced and a decision was made to
**accept, not fix**, for the current single-operator self-hosted deployment. Each
entry says why it's acceptable today and what would make it not acceptable — revisit
when that condition starts to hold, not on a schedule.

For the runtime dependency vulnerabilities that WERE patched this phase (nodemailer,
multer), see the phase 20.1 commit and `pnpm audit`. This document only covers risks
that were deliberately left in place.

---

## 1. Credentials at rest as plaintext JSON

**What:** `CredentialsStore` (`apps/api/src/integrations/credentials.store.ts`) and
`McpCredentialsStore` (`apps/api/src/mcp/mcp-credentials.store.ts`) persist
integration/MCP secrets (tokens, passwords) as unencrypted JSON files under
`ZIBBY_DATA_DIR/credentials` and `ZIBBY_DATA_DIR/mcp-credentials`. `DownloadAccountStore` does the same
in `ZIBBY_DATA_DIR/download-credentials`, with a login digest instead of the password.

**Why it's contained today:**

- Both directories sit under `<data>` (outside the repo by default), so they never
  enter version control; `.gitignore` also excludes `.zibby/data/` in case a dev run
  points the data root into the checkout.
- The HTTP API never returns secret values, only a `hasCredentials: boolean` —
  the plaintext never crosses the network boundary to the web client.
- `apps/api/scripts/backup.sh` excludes `credentials/` from the rsync set **by
  default**; an operator must pass `--include-credentials` explicitly to copy it,
  and that copy is still plaintext at the destination.
- The deployment model is one operator, one machine (or a small mounted-volume
  backup target they control) — there is no multi-tenant boundary for the plaintext
  to leak across.

**What it means operationally:** anyone with filesystem read access to
`ZIBBY_DATA_DIR` (or a `--include-credentials` backup destination) has the secrets in
the clear. Protect that with normal OS file permissions and physical/disk security —
this is not a substitute for those.

**Revisit when:**

- ZIBBY grows a multi-tenant or multi-operator mode (a filesystem boundary is no
  longer the security boundary).
- Backups start syncing to a remote / cloud target (`ZIBBY_BACKUP_DIR` pointed at
  anything not physically controlled by the operator) — at that point encrypt
  `credentials/` at rest with a key sourced from the OS keychain
  (Keychain on macOS, libsecret on Linux) rather than shipping plaintext off-box.

---

## 2. `vitest` critical vulnerability (dev-only, accepted)

**What:** `pnpm audit` reports one critical finding — when the Vitest UI server is
listening, an arbitrary file can be read and executed. Fixed upstream in Vitest 3;
this repo pins `vitest@^2.1.8`.

**Why it's accepted:** the exposure requires **running `vitest --ui`** (or otherwise
exposing Vitest's dev/API server) on a reachable network interface. This repo's test
scripts (`pnpm test`, `pnpm api:test`, `pnpm web:test`) run `vitest run` — no UI
server, no listening port, CI-safe. The vulnerability has no exposure surface as long
as that stays true.

**Mitigation (the actual control):** never run `vitest --ui` or any Vitest dev/API
server bound to a non-loopback address, in dev or CI. `vitest run` (used everywhere
in this repo) is unaffected.

**Revisit when:** the Vitest 2 → 3 migration happens — that's a deliberate, separate
decision (breaking changes across the whole test suite), not bundled into this
phase. Until then, the mitigation above is the control, not a version bump.

---

## 3. Fail-open approval-hook classifier (accepted contract)

**What:** `apps/api/src/runner/claude-approval-hook.mjs` gates specific Bash/Task
patterns (deletes, `git push`/force-push, `gh pr create`/`merge`, mutating `gh api`
calls, and every `Task` delegation). A Bash command the classifier **does not
recognize** is allowed immediately (exit 0) — the denylist is a best-effort matcher,
not a sandbox. It does not catch a push/merge hidden behind unresolvable `$(…)`
nesting, an aliased binary, or a raw `curl` call to the GitHub API that bypasses `gh`
entirely.

**Why it's an accepted, documented contract — not a bug:** the file's own header
spells this out (`claude-approval-hook.mjs`, "Denylist honesty" section). The real
guarantees are the **locked floor** (Law 1: approval-first is structural) and the
non-interactive run shape, not exhaustive command-pattern coverage. A classifier gap
routes to default-allow (Tier 1, logged), never to a privilege escalation — inbound
content still can't reach the gate directly (Law 4), and every gated action still
requires an explicit RunnerCore-mediated decision when it IS recognized.

**Mitigated in phase 17.1:** mutating `gh api` calls (`-X`/`--method` PUT/POST/PATCH/
DELETE, or a field flag implying an implicit POST body) used to fall through
unclassified (fail-open) and now route to `pr.merge`/`pr.open` or the generic
`gh.api_write` intent, closing the previously-largest gap in the denylist.

**Revisit when:** a new mutating CLI surface is added to agent runs (a new `gh`
subcommand shape, a different git-hosting CLI, direct API calls via `curl`/`http`) —
extend the classifier the same way 17.1 extended it, rather than treating the
denylist as complete.

---

## 4. Web app security headers; CSP enforced

**What:** every web route gets these headers:

| Header                    | Value                                       | Set by                        | Mode     |
| ------------------------- | ------------------------------------------- | ----------------------------- | -------- |
| `X-Content-Type-Options`  | `nosniff`                                   | `next.config.mjs` `headers()` | enforced |
| `Referrer-Policy`         | `no-referrer`                               | `next.config.mjs` `headers()` | enforced |
| `X-Frame-Options`         | `SAMEORIGIN`                                | `next.config.mjs` `headers()` | enforced |
| `Content-Security-Policy` | `contentSecurityPolicy()` in `utils/csp.ts` | `apps/web/middleware.ts`      | enforced |

`X-Frame-Options` is `SAMEORIGIN`, not `DENY`: the chat page panel (`ZibbyPagePanel`) frames
the app's own pages. The desktop shell loads the UI top-level in a `BrowserWindow`; its
`WebContentsView`s (side-panel browser, find bar) load other URLs, never the web UI.

**The policy:** `default-src 'self'`; `script-src 'self' 'unsafe-inline'` (App Router inline
bootstrap, no nonce; `'unsafe-eval'` only under `next dev`); `style-src 'self' 'unsafe-inline'`
(DS inline style attributes); `font-src 'self'` (next/font self-hosts Geist);
`img-src` self + API origins + `data:` `blob:` + `https://github.com`
`https://*.githubusercontent.com` `https://gitlab.com` `https://secure.gravatar.com`;
`media-src` self + API origins + `blob:`; `connect-src` self + API origins (fetch, SSE; `'self'`
covers the dev HMR websocket); `frame-src` self + API origins (file/PDF previews) + canvas
origins; `worker-src 'self' blob:`; `object-src 'none'`; `base-uri 'self'`;
`form-action 'self'`; `frame-ancestors 'self'`. No bare `*`, no scheme-wide `https:`.
There is no report endpoint: violations show in the browser console as `Refused to …`
(DevTools in the desktop app).

**Where the origins come from:**

- Build time (inlined into the middleware like into the client bundle): `NEXT_PUBLIC_API_URL`,
  `NEXT_PUBLIC_REMOTE_API_URL` (the tailnet page), the canvas listener
  (`NEXT_PUBLIC_CANVAS_URL`, else the API port + 1, plus its `*.canvas.localhost:<port>` hosts)
  and `NEXT_PUBLIC_REMOTE_CANVAS_URL`. The packaged app is built with the staging env from
  `apps/desktop/scripts/stage-resources.mjs` (API 4333, canvas 4334, remote URLs blank).
- Run time: `ZIBBY_DESKTOP_REMOTE_API_URL`. In desktop **remote mode** (todo-40) the API is
  picked at run time, so `apps/desktop/src/main.ts` `bootstrapRemote()` passes the remote
  instance's API URL in the env of the web server it spawns (switching instances relaunches
  the app, so the server always starts with the current target). The middleware reads it per
  request and adds that origin to `connect-src`, `img-src`, `media-src` and `frame-src`.
  Remote mode has no canvas origin, so nothing is added to canvases.

Only `http(s)` origins are used; blank, unparsable and `file:`/`data:`/`javascript:` values
are skipped. The CSP moved from `headers()` to middleware because `headers()` is evaluated at
`next build` and baked into `routes-manifest.json`, so it can't see run-time env.

**The way back (no code change):** start the web server with `ZIBBY_CSP_REPORT_ONLY=1` and
the same policy is sent as `Content-Security-Policy-Report-Only` again: violations are logged,
nothing is blocked. For the packaged app it has to be in the environment ZibbyOS is launched
with (the web child inherits it), e.g. `launchctl setenv ZIBBY_CSP_REPORT_ONLY 1` and relaunch.

**Knowingly blocked now:**

- Connected-service icons (Settings → Accounts) from arbitrary hosts (`iconUrl`, else the
  landing page's `/favicon.ico`): blocked, the row falls back to the plug icon.
- GitLab avatars from a self-hosted GitLab host: blocked, the DS `Avatar` falls back to the
  initial (gitlab.com uploads and Gravatar are allowed).
- Markdown images from other hosts: `<Markdown>` without `allowImage` renders any `<img>`
  (chat messages, notes, task/issue/roadmap descriptions, PR conversation and review
  comments, briefings, goals, file previews). Images not on an allowed origin show as a broken
  image. PR bodies in `PrSheet` already allow only GitHub hosts.
- Anything loaded from a CDN or third-party script/style/font: none is used today.

---

## 5. Link collector and clipboard watch (off by default)

**What:** with `downloadClipboardWatch` on, the desktop app reads the clipboard once a second and hands links of
supported download services to the link collector (`<data>/download-collector/collector.json`); the operator later
adds them to downloads in bulk. Design and routes: `docs/api/downloads.md` -> _Link collector and clipboard watch_.

**Why agents cannot use it:**

- **Setting:** changing `downloadClipboardWatch` needs the operator token (`SystemController.putConfig`) and is on the
  self-API's `denyPaths` for `system.putConfig`, so no chat, run or raw HTTP caller without the token flips it.
- **Adding:** needs the global instance token and a second, desktop-only credential (`x-zibby-clipboard-token`). The
  instance token is not enough because agents can get it in some setups (sandbox off or non-macOS; the operator's own
  interactive chat session; the self-API client holds it). The desktop generates a secret per launch, keeps it in memory
  and gives the API only its SHA-256 (`ZIBBY_CLIPBOARD_INGEST_HASH`, also stripped from agent env by `agentBaseEnv`), so
  even reading the API's environment or process list yields no credential. An API the desktop did not start has no hash
  and refuses every add.
- **Reading and changing the list:** every other collector route, `GET` included, needs the operator token; the
  `downloadCollector` router is in the self-API `DENIED_ROUTERS` (a build-time failure if an allowlist names it) and no
  chat or run MCP tool touches it. The directory is in `storedSecretDirs()`: the macOS agent sandbox denies agents reading
  and writing it.
- **Inert anyway:** a collected link starts nothing by itself. "Add to downloads" needs the operator token, is the
  operator's own add and starts at once, with an approval stored as already approved.
- **Download folder:** any absolute folder the API can write to is allowed (the operator adds or approves every batch and sees the folder); only ZibbyOS data dirs, the vault and knowledge-base roots, and links swapped in after the check are refused (`docs/api/downloads.md`).

**Privacy:** text without a supported link never leaves the desktop process: the desktop forwards only `https` links on
the hosts providers declare (`linkHosts`) and `magnet:` links with a v1 hash (`linkSchemes`), at most 50 per paste, keeps only a hash of the previous text, and does not read
the clipboard at all while the setting is off. The API answers with counts and logs no link.

**Residual risk:** without the agent sandbox (non-macOS, `ZIBBY_AGENT_SANDBOX=0`) a process of the operator's OS user can
read the collector file (it holds only links of supported services the operator copied) but still cannot write through the
API; the operator's interactive chat session is the operator. Local desktop mode only; remote mode does not collect.
The download queue's state and approval files are unprotected there as well, so nothing is started from them: after a
restart unfinished downloads come back paused, a hand edit cannot set an accepted item running (ended ones included) nor
lift the operator's stop, and an approved but not yet started batch is closed (`docs/api/downloads.md`). Such a process can still read the operator token and call the API.

---

## 6. Automatic push of the recipes repository (sanctioned)

The one exception to "no bare push to a shared branch", authorised by the operator for the
recipes repo only: the primary instance commits local recipe changes and pushes them to its
`origin` `main` without a PR. What the recipes repo contains steers agents, so a run that
can write into the checkout can publish to every machine that syncs it.

Guards: only a checkout that is its own repo root on `main`; never in an isolated
(`ZIBBY_DATA_DIR` / test) root or on a secondary instance; `check:recipes` must pass before
the commit and again before the push; added lines and every unpushed commit are scanned for
secrets (pattern-based, not exhaustive); never force, `reset --hard` or stash; git hooks and
autostash are disabled for these calls; path and remote need the operator token and the
remote is limited to `https://` / ssh without credentials. The remote is read from the
per-machine config file, and with none set the checkout's existing `origin` is used.

## Related

- Budget caps: raising or removing a project or company cap (`PATCH /projects/:id`, `PATCH /companies/:id`)
  and releasing a budget-held task (`POST /budget/held/:taskId/release`) need the operator token (`docs/api/budget.md`).
- Chat turns from a remote channel (Slack, operator inbox, handoffs, briefings) get no browser: the
  logged-in, CDP-listening Chrome is mounted for interactive operator sessions only (`docs/api/chat.md`).
- `apps/api/scripts/backup.sh` — rsync preflight guard added phase 20.2 (fails fast,
  before the vault git commit, if `ZIBBY_BACKUP_DIR` is set but `rsync` isn't
  installed — no more half-backups from a raw `set -e` abort mid-script).
- `docs/ops/self-development.md` — the companion runbook for the loop engine's
  builder/subject separation; same "accept a documented risk, mitigate the
  realistic exposure" posture.
- Agent sandbox (macOS, on by default; `ZIBBY_AGENT_SANDBOX=0` switches it off): the kernel refuses the token directories and the stored-secret dirs (integration, MCP, AI-provider, project and download-provider credentials, `.secrets`, the chat dir and the download link collector, audit leads 3/8/9) to agent processes, including a remote opencode chat turn's `opencode serve`; see `docs/api/approvals.md`. The download state (`<data>/downloads`) and the approvals dir are read-only to them (`agentReadOnlyDirs()`): both are trusted at boot, and a forged batch or approved approval would start a transfer; the queue also re-validates every stored batch at boot (`docs/api/downloads.md`).
- `/api/health` stays open for liveness, but without the instance token it returns a fixed stub (no claude version, department/watcher detail or machine id/name); see `docs/api/health.md`. The release job runs in the `release` environment and a manual run only from `main`.
