# Instance auth (todo-39)

Every `/api` route needs this machine's **instance token**. The exceptions are
`GET /api/health` and the agent-callback MCP routes, which keep their own per-boot
bearer guards. The operator token (`docs/api/approvals.md`) stays the inner,
agent-proof layer; the instance token is the outer layer.

> Status: the guard, the token and the session routes exist, but enforcement is not
> switched on yet. `main.ts` starts calling `applyInstanceAuth(app)` once every client
> sends the token (todo-39, Task 4).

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

There is no loopback bypass and no query-string token.

Exempt controllers: `HealthController`, `ChatMcpController`, `ChatGateController`,
`KbMcpController`, `RunMcpController`, `EntityMcpController`.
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

## Limitations

- The cookie is HttpOnly, but `GET /api/instance-auth/token` returns the token to any
  caller that already holds the cookie. Script running on an allowed web origin (an XSS
  in the web app) can therefore `fetch` the token with `credentials: "include"` and read
  it. HttpOnly protects the cookie, not the token. The window is narrowed by the CORS
  allow-list and by `CSP: sandbox` on served chat files.
- Like the operator token, the instance token is no boundary against the same OS user:
  anything running as that user can read `~/.config/zibby/instance-token`.
- The cookie is host-only on `localhost`, and cookies ignore ports. With
  `SameSite=Strict` it is still sent to **every** `http://localhost:*` server the app
  window requests, because those are same-site. Agent-authored content rendered in the
  window (a chat markdown image, a page-panel iframe) that points at an agent-run
  localhost listener hands that listener the token. This is inside the same-OS-user
  ceiling above: such an agent can read the token file anyway, and the token only
  restores pre-#39 access; the operator token still gates the inner layer.
- One token per `localhost`. Because cookies ignore ports, the packaged app (4333) and
  the dev API (3333) must resolve the same token, which they do by default (the
  per-user file). Setting `ZIBBY_INSTANCE_TOKEN` for only one of them (for example in
  `apps/api/.env`) makes the two `zibby_instance` cookies overwrite each other in one
  browser, and each side keeps re-locking the other.
- `POST /api/memory/mcp` uses `KbMcpAuthGuard`, which accepts the chat bearer as well
  as the run bearer, and the controller ignores which one matched. That is wider than
  needed but harmless: chat MCP configs never mount `zibby-entities`, and run-facing
  recall is global-only.
