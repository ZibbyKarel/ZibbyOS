# Instance auth (todo-39)

Every `/api` route needs this machine's **instance token**. The exceptions are
`GET /api/health` and the agent-callback MCP routes, which keep their own per-boot
bearer guards. The operator token (`docs/api/approvals.md`) stays the inner,
agent-proof layer; the instance token is the outer layer.

Enforcement is on: `main.ts` calls `applyInstanceAuth(app)` right after
`NestFactory.create`. Every production entry point (desktop `apiEntry()`, `pnpm api:dev`,
`pnpm api:start`) runs `main.ts`. No env switch turns it off.

## Token

`InstanceTokenService` (`apps/api/src/instance-auth/instance-token.service.ts`) resolves:

1. env `ZIBBY_INSTANCE_TOKEN` (trimmed), else
2. the file `ZIBBY_INSTANCE_TOKEN_FILE ?? ~/.config/zibby/instance-token`, created at boot
   with mode 0600 and 32 random bytes as hex (`readOrCreateTokenFile`,
   `apps/api/src/shared/token-file.ts`, shared with the operator token).

No token resolved means fail closed: every guarded route 401s. Boot logs the file
path, never the token. It is per OS user, so the packaged app and the dev API share
one token. The token is not in `machine/config.json`, because that file is served by
`GET /api/machine/config`.

## Guard

`InstanceTokenGuard` (`apps/api/src/instance-auth/instance-token.guard.ts`) is applied
globally by `applyInstanceAuth(app)`, not as an `APP_GUARD`. It checks, in order:

1. `@SkipInstanceAuth()` on the handler or controller → pass.
2. Header `x-zibby-instance-token`, else cookie `zibby_instance` → timing-safe compare.
3. Otherwise `401 { message: "This ZibbyOS instance requires its access token.", code: "instance-token-required" }`.
4. A request authenticated by the **cookie** (no header) with a method other than GET, HEAD
   or OPTIONS must come from an allowed browser origin: its `Origin` is in `CORS_ORIGIN`
   (`allowedOrigins()`, the same list `enableCors` uses), or `Sec-Fetch-Site` is
   `same-origin`. A present `Origin` outside the list (including `null` from a sandboxed
   frame), or `Sec-Fetch-Site: same-site` / `cross-site` without an allowed `Origin`, gets
   `403`. No `Origin` and no cross-origin `Sec-Fetch-Site` is a non-browser client and passes.
   Header-authenticated requests and reads are not checked. This closes the cross-port form
   CSRF: every `localhost` port (and every port of a tailnet host) is same-site, so the
   `SameSite=Strict` cookie alone rode a form posted from another local server.

`main.ts` creates the app with `bodyParser: false` and registers only the JSON parser, so a
form-encoded body is never parsed (nothing legitimate posts one; multipart uploads use multer
per route).

There is no loopback bypass and no query-string token.

Exempt controllers: `HealthController`, `ChatMcpController`, `ChatGateController`,
`KbMcpController`, `RunMcpController`, `EntityMcpController`.
On an exempt route the guard still checks the token and marks the request
(`INSTANCE_AUTHED`, read with `lacksInstanceToken(req)`); `HealthController` uses it to serve
its detail only to token holders (`docs/api/health.md`).
`apps/api/test/instance-auth.e2e.test.ts` walks every registered route and pins the
exact set that does not answer with the instance 401.

## Routes (`instanceAuthContract`)

All three are guarded. None is exempt.

| Route                             | Result                                                                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/instance-auth/session`  | `200 {ok:true}`: the caller holds the token                                                                                                                                   |
| `POST /api/instance-auth/session` | Token in the header → `200 {ok:true}` + `Set-Cookie: zibby_instance=…; HttpOnly; SameSite=Strict; Path=/api; Max-Age=31536000`, plus `Secure` when `x-forwarded-proto: https` |
| `GET /api/instance-auth/token`    | `200 {token}`, so a paired browser can copy the token to another device                                                                                                       |

`POST /session` and `GET /token` re-check the credential inside the handler, so they
stay closed even if the global guard is ever not applied. `POST /session` accepts only
the header (a cookie alone cannot mint a session). Both send `Cache-Control: no-store`.
When no token can be resolved they answer `503`, never an empty token or cookie.

## Clients

- **Desktop app.** Electron main reads the token file once the API is healthy and, before
  the window loads, injects it as the `x-zibby-instance-token` header for exactly the local
  API origin (`installInstanceAuth` → `installRemoteAuth`, the same rule as remote mode
  below), never as a cookie. It also removes the `zibby_instance` cookie older versions
  stored on `http://localhost:4333` (in remote mode too). No Unlock ever shows. The
  updater's busy-run check sends the header.
- **Web.** The ts-rest client and every raw `fetch` send `credentials: "include"`; every
  `EventSource` gets `withCredentials: true`. `<img>`, `<iframe>` and `<a>` carry the
  cookie because the web and the API are same-site. Writes carry the web's `Origin`, which
  must be in `CORS_ORIGIN` (a tailnet web origin already has to be, for CORS). An instance
  401 on any call shows the Unlock screen.
- **Non-browser callers** (scripts, the self-API client, the Playwright harness) send the
  header: `curl -H "x-zibby-instance-token: $(cat ~/.config/zibby/instance-token)" …`.

## Pairing a browser or phone

1. Open the web. Unlock shows. (It no longer names the computer: `/api/health` gives an
   unpaired browser only a liveness stub.)
2. On the Mac, Settings → Access & notifications → Copy token (Universal Clipboard
   carries it to an iPhone). Or `cat ~/.config/zibby/instance-token`.
3. Paste it and Unlock. The browser keeps the cookie for a year.

The recovery path is always the token file. Phone setup over the tailnet is in
`docs/api/operator-channel.md`.

**Never pair a phone against `next dev`; only pair against the built web**
(`pnpm web:build && pnpm web:start`, or the packaged app). Dev mode serializes request
cookies into the page's inline RSC debug payload. `Path=/api` keeps the instance cookie
away from the Next server today, but a dev server is not a surface to expose to another
device.

## Recovery

- **Locked out, the app included.** Run `cat ~/.config/zibby/instance-token` in Terminal on
  the Mac and paste the result into Unlock. The Unlock copy says this too, because Settings
  sits behind the same gate.
- **Bad or unwanted token file.** Delete the file (`rm ~/.config/zibby/instance-token`) or
  replace its contents, then restart the API (quit and reopen the app, or restart
  `pnpm api:dev`). A missing file is created at boot; an empty or whitespace-only file is
  replaced at boot with a fresh token. Every browser and phone then shows Unlock once and
  needs the new token; the desktop app picks it up on its own after the restart.
- **`ZIBBY_INSTANCE_TOKEN` set.** The env value wins over the file. Change or unset it for
  both the packaged and the dev API, then restart.

## Remote mode (todo-40)

The desktop app can point its local web (`localhost:4000`) at another instance's API
over the tailnet. Main lives in `apps/desktop/src/main.ts`, the pure logic in
`apps/desktop/src/remote.ts`.

- **Header injection, not a cookie.** Electron main adds `x-zibby-instance-token` in
  `session.defaultSession.webRequest.onBeforeSendHeaders` (filter `<all_urls>`, see
  Redirects). The token
  never reaches renderer JS or localStorage. A `SameSite=None` cookie would need `Secure`
  (it fails on plain `http://100.x:3333`) and would ride on foreign frames' requests. The
  side-panel browser runs on the `zibby-web` partition and never gets the header.
- **Injection rule** (`shouldInjectToken`). Only when the request origin equals the remote
  origin exactly (no prefix match, so another port or `host.evil.com` never matches), and
  then only for:
  - a top-level `GET` navigation (these only happen in the guarded API window, because
    the main window reroutes them there);
  - a `subFrame` `GET` whose **parent** frame is on `http://localhost:4000` or the remote
    origin. Electron reports the navigating child as `details.frame` (its origin is
    `"null"` for a `sandbox=""` file preview), so the parent decides. `top` never counts,
    because a foreign frame's nested iframe has the web as its top;
  - any other request (fetch, EventSource, img) whose frame is on `http://localhost:4000`
    or the remote origin.
- **Redirects.** The listener runs on every request (`<all_urls>`), redirect hops
  included, and strips `x-zibby-instance-token` from every request it does not inject, so
  a 30x from the remote to another origin goes out without it. The guarded API window also
  refuses (`will-redirect`) any server redirect off the API origin. A remote-served page
  in that window (same origin, any method) is trusted like the Strict cookie is locally;
  the API serves files with `CSP: sandbox`, which gives them an opaque origin.
- **Always a way back.** ZibbyOS → **Back to This Computer** in the app menu (remote mode
  only) writes `active: null` and relaunches; it needs neither the web nor the remote. The
  chip and the Unlock screen offer the same, and so does the screen the web shows when the
  instance-session probe gets no answer within 8 s (a remote Mac asleep). Deleting
  `remote-instances.json` also boots local.
- **Store.** `userData/remote-instances.json`, mode 0600:
  `{ active, local: { instanceId, name }, instances: [{ instanceId, name, apiUrl, token }] }`.
  `token` is `safeStorage` (Keychain) ciphertext as base64. When encryption is not
  available, adding an instance fails with `"storage"`; plaintext is never written. An
  `active` id that cannot be used (unknown, or its token no longer decrypts) boots local and
  is cleared, so a later boot does not drop back into remote. Entries whose `apiUrl` does not
  parse are dropped when the store loads.
- **Adding.** The URL is reduced to its origin (http/https only, no userinfo). Main checks
  `GET <origin>/api/machine/identity` with the header, `redirect: "error"` and a 5 s
  timeout: 401 means a wrong token, anything else that is not an identity body means
  unreachable, and this machine's own id is refused as `"self"`. Re-adding the same
  instance overwrites it by `instanceId`.
- **Prefer the tailnet or https.** An `http://` remote sends the token unencrypted; that is
  fine over a tailnet address (`100.x`, `*.ts.net`), where WireGuard encrypts the link, and
  plaintext on any other network. Use `tailscale serve` (below) or another https endpoint.
  A direct `100.x` address needs `ZIBBY_API_HOST` on the remote (see _Not covered_).
- **Switching relaunches the app.** `active` is written, then `app.relaunch()`. In remote
  mode the app takes no lock and starts no API or canvas server, only the web. Leaving
  local mode asks first when runs are busy or the count is unknown, because the relaunch
  stops this machine's API. `active` persists, so the app reopens in the mode it quit in.
  The updater keeps checking the local `http://localhost:4333` in both modes.
- **Remote mode turns off host-bound features.** `zibby:open-path`, `zibby:show-in-folder` (Downloads "Open folder": reveals the file in Finder after the same home/hidden/Library/secret-name checks) and `zibby:pick-directory` (the native folder dialog behind `DirectoryPickerField`) are refused in main, and
  the web disables path actions (open folder, open file), turns canvases off and notes on
  Settings → Machine that the paths are on the remote.
- **CORS.** The packaged API already allows `http://localhost:4000` with credentials. A
  remote that is a dev API (`pnpm api:dev`) needs `http://localhost:4000` added to
  `CORS_ORIGIN` in `apps/api/.env`.
- **Exposing an instance on the tailnet.** On the remote Mac:
  `tailscale serve --bg --https=8443 http://localhost:4333`, then add
  `https://<host>.<tailnet>.ts.net:8443` with that Mac's token (Settings → Access &
  notifications → Copy token).

## Not covered

- **`/docs` (swagger) needs the instance token too.** It is express middleware outside the
  Nest guards, so `main.ts` puts `requireInstanceToken` (the guard's check as middleware) in
  front of it. The instance cookie is scoped to `/api`, so a browser no longer opens `/docs`
  directly: send the `x-zibby-instance-token` header (curl, or a header extension). Nothing
  in the web or desktop app loads it.
- **Loopback bind.** The API listens on `127.0.0.1` and `::1` only (both, because
  `localhost` resolves to either family and the agent CLIs may try just one). The LAN and
  a direct `http://100.x:<port>` tailnet address no longer reach it; `tailscale serve`
  (which proxies to `localhost`) is the way in from the phone or a remote desktop app. To
  serve another interface set `ZIBBY_API_HOST` (for example `0.0.0.0`, then the IPv6
  loopback listener is not started): in `apps/api/.env` for the dev API, in the launchd
  plist for the daemon, and for the packaged app with `launchctl setenv ZIBBY_API_HOST
0.0.0.0` before it starts (the app passes its environment to the API).
- **No loopback exemption.** `tailscale serve` proxies the phone to `localhost`, so
  tailnet traffic arrives from loopback. `LoopbackOnlyGuard` (files) therefore does not
  keep the phone out; the instance token does.
- **The canvas listener** (`127.0.0.1:4334`, its own server) is out of scope.

## Limitations

- The cookie is HttpOnly, but `GET /api/instance-auth/token` returns the token to any
  caller that already holds the cookie. Script running on an allowed web origin (an XSS
  in the web app) can therefore `fetch` the token with `credentials: "include"` and read
  it. HttpOnly protects the cookie, not the token. The window is narrowed by the CORS
  allow-list and by `CSP: sandbox` on served chat files.
- Like the operator token, the instance token is no boundary against the same OS user:
  anything running as that user can read `~/.config/zibby/instance-token`.
- In a **paired regular browser** (dev on `:3000`, the phone) the cookie is host-only on
  `localhost` (or the tailnet host), and cookies ignore ports. With `SameSite=Strict` it is
  still sent to **every** `http://localhost:*` server that browser requests, because those
  are same-site, so agent-authored content pointing at an agent-run localhost listener
  hands that listener the token. Writes from such a page are refused by the `Origin` check
  (guard step 4); the leak of the token itself is not. The desktop app no longer stores a
  cookie at all (header injection for the exact API origin). This sits inside the
  same-OS-user ceiling above.
- One token per `localhost`. Because cookies ignore ports, the packaged app (4333) and
  the dev API (3333) must resolve the same token, which they do by default (the
  per-user file). Setting `ZIBBY_INSTANCE_TOKEN` for only one of them (for example in
  `apps/api/.env`) makes the two `zibby_instance` cookies overwrite each other in one
  browser, and each side keeps re-locking the other.
- `POST /api/memory/mcp` uses `KbMcpAuthGuard`, which accepts the chat bearer as well
  as the run bearer, and the controller ignores which one matched. That is wider than
  needed but harmless: chat MCP configs never mount `zibby-entities`, and run-facing
  recall is global-only.
