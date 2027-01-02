# Connected services

Websites ZIBBY's agents drive through Playwright MCP servers (Amazon KDP, MakerWorld, ...), each with its own
persistent Chrome profile at `<zibbyHome>/browser-profiles/<profile>`. The operator signs in once by hand in
the same Chrome and profile the agents use (see Connect); this module shows which services are
signed in and opens that login window.

| Piece    | File                                                                   |
| -------- | ---------------------------------------------------------------------- |
| Contract | `libs/contracts/src/connected-services/` (`connectedServicesContract`) |
| Service  | `apps/api/src/connected-services/connected-services.service.ts`        |

## Endpoints

- `GET /api/connected-services` -> `ConnectedService[]` (`{ id, name, landingUrl, loginUrl, iconUrl?, profile, authCookies, status }`,
  `status` is `connected` | `disconnected`; `profileInUse: true` when a live Chrome holds the profile).
- `POST /api/connected-services` `{ name, loginUrl, landingUrl?, iconUrl?, authCookies? }` -> 201 `ConnectedService`, 409
  when the id is taken. `id` = `profile` = the name slugged to `[a-z0-9-]` (diacritics dropped), `landingUrl` defaults to
  the origin of `loginUrl`, `authCookies` (`[{ host, names[] }]`, `names` non-empty) defaults to `[]`. Writes
  `<dir>/<id>.json` atomically (tmp + rename) and the Playwright MCP server (below).
- `PATCH /api/connected-services/:id` `{ name?, loginUrl?, landingUrl?, iconUrl?, authCookies? }` -> 200
  `ConnectedService`, 404 for an unknown id. Rewrites the definition's own file; `id` and `profile` never change.
  `iconUrl: null` clears the icon; `authCookies` replaces the whole list (`[]` = the any-cookie fallback). The generated
  MCP server is not touched.
- `DELETE /api/connected-services/:id` -> 204, 404 for an unknown id. Removes the definition file and the MCP server file
  the create generated (only that one: a definition without the `mcpServer` marker, e.g. a hand-written KDP, keeps its
  MCP file). **The browser profile directory is never deleted**, the sign-in stays on disk.
- `POST /api/connected-services/:id/connect` -> 200 `ConnectedService`, 404 for an unknown id.

Settings -> Accounts lists, adds, edits (name, login URL, icon URL, auth cookies as `host: name1, name2` lines) and
deletes services (confirm dialog that says the profile stays). The Bridge "Connected services" widget has an "Add
service" button opening the same dialog. Without `iconUrl` the UI shows `<landingUrl origin>/favicon.ico`, and the
generic plug icon when that fails to load.

## Generated MCP server

Create also writes `recipesDir("mcp-servers")/playwright-<id>.json`, the same shape as the
hand-made `playwright-kdp` / `playwright-makerworld`: stdio, `grantOnly: true`, switched on for this machine (not in the file; home paths written as `$HOME`), args
`--browser chrome --headless --user-data-dir <browser-profiles>/<profile> --config <browser-profiles>/.live-cdp.json --allow-unrestricted-file-access`
(headless + a CDP port for the live view, see [browser-live.md](browser-live.md); Connect below stays a real window). `command` is `playwright-mcp` next to
the running node binary when present, else `playwright-mcp` from PATH. An existing file is never overwritten: the
definition is still created, the file is left untouched (logged) and not marked as owned, so delete will not remove it.
A create that fails part-way leaves no orphan MCP file behind. An agent still has to be granted the server
(`playwright-<id>`) to use it.

## Known services

Addable through the UI, not created in the recipes dir. Cookie names are UNVERIFIED, leave `authCookies` empty
(the fallback rule below covers it) until a real sign-in shows them.

| Service    | Name       | Login URL                          | Auth cookies                                                                                |
| ---------- | ---------- | ---------------------------------- | ------------------------------------------------------------------------------------------- |
| Printables | Printables | `https://www.printables.com/login` | UNVERIFIED (landing `https://www.printables.com`), empty                                    |
| Etsy       | Etsy       | `https://www.etsy.com/signin`      | UNVERIFIED (landing `https://www.etsy.com`; maybe `.etsy.com`: `uaid`, `user_prefs`), empty |

Publishing workflows for them are out of scope.

## Definitions

One JSON per service in `recipesDir("connected-services")`. Profiles root:
`<zibbyHome>/browser-profiles` (override: `TEST_BROWSER_PROFILES_DIR`).

```json
{
  "id": "kdp",
  "name": "Amazon KDP",
  "landingUrl": "https://kdp.amazon.com",
  "loginUrl": "https://kdp.amazon.com/signin",
  "iconUrl": "https://kdp.amazon.com/favicon.ico",
  "profile": "kdp",
  "authCookies": [{ "host": ".amazon.com", "names": ["at-main", "sess-at-main"] }]
}
```

Validated with Zod; invalid files are logged and skipped, a missing dir is an empty list. `profile` must be a
plain directory name (no path separators).

## Status

No browser launch, no Keychain. The profile's cookie SQLite DB (`Default/Network/Cookies`, Chrome 96+ as the agents' Chrome writes it; legacy `Default/Cookies` as fallback) is read with `/usr/bin/sqlite3`
(`-readonly`, `file:...?immutable=1`, so Chrome's lock does not matter). `connected` = a cookie whose
`host_key` equals an `authCookies[].host` or is a subdomain of it (`www.`; leading dot ignored on both sides; never a parent domain) and whose name is in that
entry's `names`, with `has_expires = 1` and `expires_utc` in the future (Chrome epoch: microseconds since 1601).
Session-only cookies never count.

A definition with empty `authCookies` (an operator-added service; its cookie names are unknown) is `connected` when
any persistent, unexpired cookie's host equals, is a subdomain of, or is a parent domain of (`.instagram.com` for `www.instagram.com`) the `loginUrl` or `landingUrl` hostname. Cookies known
to say nothing about a login (analytics `_ga*`, consent, anti-bot `cf_clearance`/`__cf_bm`, `client-uid`, locale; see
`NON_AUTH_COOKIE_PATTERNS`) are ignored; any other long-lived cookie counts. For an exact check, fill in `authCookies` (UI or file). Missing DB or any sqlite failure = `disconnected` (failures other than a
missing DB are logged).

## Connect

One browser, one profile, for sign-in and for the agent. playwright-mcp's default browser is the `chrome` channel,
i.e. the operator's installed Google Chrome (not Playwright's bundled Chromium); `liveBrowserArgs` pins it with
`--browser chrome`, and Connect opens that same app on the same `--user-data-dir`.

Creates the profile dir if missing, then
`open -na "Google Chrome" --args --use-mock-keychain --password-store=basic --disable-blink-features=AutomationControlled --no-first-run --no-default-browser-check --user-data-dir=<profile> <url>`
(`agentChromeArgs` in `browser-live.ts`, via `execFile`, no shell). `-n` + own `--user-data-dir` = a separate Chrome
window on the service's profile, never a tab in the operator's default browser. `<url>` is the `loginUrl`, or the
`landingUrl` when the service already reads `connected` (the UI uses this for a click on a connected row).

The flags mirror what playwright-mcp passes to Chrome: the mock keychain + basic password store (cookies are encrypted
with that fixed key, so the agent can decrypt the login; the real Keychain key would make them unreadable) and
`--disable-blink-features=AutomationControlled`. Connect deliberately does NOT add `--enable-automation`, so the
sign-in window is an ordinary Chrome. Google sign-in is the exception worth knowing: Google rejects some automated
browsers, which is why the operator signs in by hand here, then the agent reuses the saved cookies.

No path opens the operator's default browser: the widget and Settings rows have no `href`, only `connect`; the
desktop shell's `shell.openExternal` (`apps/desktop/src/externalLinks.ts`) only fires for links to another origin,
which these rows never produce.

A Chrome profile can be open in one process only. `profileInUse` on the service (present and `true` only then)
is read from the profile's `SingletonLock` (symlink `<host>-<pid>`, pid alive; a stale lock is ignored). While an
agent drives the profile or the sign-in window is open, Connect hands the URL to that window; the UI shows
"Profile is open in a Chrome window". The operator must close the sign-in window before an agent uses the profile.

## Which browser the agent uses

- `playwright-<id>` (generated MCP file) and `zibby-browser-<id>`: headless Chrome on the service's profile.
- `zibby-browser`: the chat's own profile (`chat`), NOT signed in to any service.
- A chat turn (both engines) mounts `zibby-browser-<id>` for each signed-in service the message mentions by id, name or
  site hostname (`connectedServiceBrowsers`); the Claude engine gets it in `--mcp-config` and `--allowedTools`
  (`mcp__zibby-browser-<id>__*`), opencode as `zibby-browser-<id>_*`. The persona tells the agent to use that server
  for the service's site, and to ask the operator to name the service when it is missing. Mounting every service on
  every turn would add ~25 tools and a process each, so a service the message never mentions is not mounted.
