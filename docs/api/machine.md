# Machine — controlling the computer behind the gate (N5a)

ZIBBY reaches beyond the repo onto the operator's machine — **Tier-3 only**.
Proposing an action never executes anything: it computes a dry-run preview,
stores a durable record (`<data>/machine`)
and parks an approval of `kind: "machine"` (risk high). Only the operator's
approval executes the action — exactly once. The pattern mirrors the
jira-issue flow (`ResumableRunner` registry), but the pending state is a
DURABLE file: a restart doesn't lose the gate, and the preview remains an audit
map of old→new (reversible by default).

## Per-machine config (`/machine/config`)

`GET`/`PUT /api/machine/config` — this machine's never-synced settings
(`<data>/machine/config.json`, gitignored):

- `cloneRoot` — where project clones land (`<cloneRoot>/<project.id>`).
- `generatedRoot` — root folder for run deliverables (default `~/Documents/AI/Generated`,
  isolated roots/tests keep it inside the data root). Workflow `folder`
  sinks and `file` sinks with `dest: generated` resolve relative targets under it, and tool
  phases get it as `ZIBBY_GENERATED_DIR`. Changing it never moves existing files; the UI
  warns, and the brain's `generated-artifacts` note is updated to the new root (see
  `memory.md`). A config file from before a key existed keeps its keys and defaults the rest.
- `recipesPath` / `recipesRemote` (optional) — the recipes checkout and its `origin` (Settings →
  Runtime → Recipes repository). Changing either needs the operator token (401); a path that is
  relative or inside the data / install root is a 422, a remote that is not `https://` / ssh without
  credentials a 400. `null` removes the key. See "Recipes sync" in [overview.md](./overview.md).
- `vaultPath` (optional) — the Obsidian vault ("mozek") folder, absolute or `~/…` (Settings →
  Stroj). Precedence in `resolveVaultDir()`: `TEST_VAULT_DIR` env (tests only), then an isolated root
  (`ZIBBY_DATA_DIR`/tests: `<root>/vault`, config never read), then `vaultPath`, then
  `~/Documents/AI/Vault`. A missing/garbage file or empty value falls through to the default. The
  vault dir is injected once at boot, so a change applies after restarting ZibbyOS. `PUT` accepts
  `vaultPath: null` to remove the key (back to the default); an empty string is rejected.
- `companies` (optional `string[]`) — multi-company instances, phase 1: the company ids this
  machine arms work for. Missing or empty = every company (today's behaviour). One shared
  predicate, `isCompanyArmed(companyId, config)` (`libs/contracts`, `machine.schema.ts`), gates:
  channel and monitor watchers (per integration), the task scheduler's boot recovery (per
  project), the automation cron tick and signal bus (per `automation.companyId`), and the goal
  engine tick (`isGoalScopeArmed`: company scope, or every listed project's company). A unit with
  no company is not company-owned and always armed — personal accounts/integrations are shared
  across machines and never filtered. Unarmed units stay visible with an "Other machine" badge
  (projects, automations, goals, dashboard goals widget), read-only and idle here. Set in
  Settings → Machine (company checkboxes; none ticked = all). Manual triggers are not filtered.
- `instanceId` (optional uuid, todo-38) — this instance's persistent identity. Generated lazily by
  `MachineConfigStore.ensureInstanceId()` on the first identity read (`GET /machine/identity` or
  `/api/health`), never at boot. It reads the raw file and writes back only the keys already there
  plus `instanceId` (the computed `cloneRoot`/`generatedRoot` defaults are not materialised);
  concurrent first calls share one memoised id. A file that exists but is not a JSON object is
  never overwritten: `ensureInstanceId()` logs and throws (health drops `instance`, the identity
  route errors) until the operator fixes the file. **Not patchable**: `PUT` with `instanceId` →
  400 (strict schema). Every `write()` first pins the id (`ensureInstanceId()`) and writes it back,
  so neither a `PUT` racing the first generation nor `read()`'s fallback to defaults (an invalid
  key on disk) can drop it.
- `name` (optional, `MachineNameSchema`: trimmed, 1–64 chars, todo-38) — the operator-given name of
  this computer, set via `PUT /machine/config { name }` (first-open naming dialog, Settings →
  Machine) and shown in the header. It can be changed but never cleared back to unset.

## Instance identity (`/machine/identity`, todo-38)

`GET /api/machine/identity` → `{ id, name, hostname, version? }` (`MachineIdentitySchema`): `id` is
the `instanceId` (generated on first call), `name` is `null` until the operator names the computer
(the web app then shows a non-dismissable naming dialog prefilled with `hostname`), `hostname` is
`os.hostname()` without a trailing `.local`, and `version` is the running app version
(`readAppVersion()` in `apps/api/src/shared/app-version.ts`: `ZIBBY_APP_VERSION`, else
`apps/desktop/package.json` in the install). There is no separate write route — the name goes
through `PUT /machine/config`. `/api/health` carries `{ id, name }` as `instance`.

## Action vocabulary (closed, grows explicitly)

- `rename-files` `{folder, find, replace}` — rename files in a NAMED folder:
  literal substring match on the basename. Risk high. Guards (fail-closed):
  - `folder` must be an absolute, existing directory;
  - `find`/`replace` must contain no path separators (no traversal);
  - an empty preview → 422; colliding targets → 422;
  - execution re-verifies every rename (source exists, target doesn't) — a
    failure → state `failed` + `error`, never a crash; renames already applied
    stay in the preview map.
- `open-maps` `{query}` (N5b) — opens Apple Maps with a search
  (`open "maps://?q=<enc>"`). Only opens a window (reversible, risk low), but
  STILL behind the gate — nothing executes silently on the machine. The opener
  is injectable (tests never actually launch anything).
- `open-folder` `{path}` (N5c) — opens a folder in the operator's file manager
  (`open <path>`). Only opens a window (reversible, risk low), but STILL behind
  the gate. Guards (fail-closed, same shape as `rename-files`):
  - `path` must be an absolute, existing directory — checked at propose time
    (the dry-run) AND again right before execute (the world may have moved);
  - the path (judged on its realpath, so a symlink counts as its target) must not be a
    launchable bundle: a `.app`/`.bundle`/`.framework`/`.plugin`/`.workflow`/… directory or
    any directory with `Contents/Info.plist` is refused, because `open` would launch it
    behind an "Open folder" approval (security audit lead 18); a plain folder inside a
    bundle is still fine;
  - preview is always empty (nothing to preview beyond the existence check).
- `open-url` `{url}` (N5d) — opens an arbitrary web address in the operator's
  default browser (`open <url>`). Only opens a browser tab (reversible, risk
  low), but STILL behind the gate. Guard (fail-closed, `assertHttpUrl` in
  `machine.service.ts`): the URL's scheme must be `http:` or `https:` — checked
  at propose time (the dry-run) AND again right before execute — so inbound
  content can never coax a `file:`/`javascript:` (or any other) scheme through
  the browser. Unlike `rename-files`/`open-maps`/`open-folder`, there is
  currently no chat-MCP tool entry point for this action (no `machine_open_url`
  in `chat-tools.service.ts`) — it can only be proposed via
  `POST /api/machine/actions` directly.

## Record lifecycle

`proposed` → (approve) `executed` / (reject) `rejected` / (execution error)
`failed`. Execution writes a `machine-action` activity entry (approvals group).
A second resume, or resuming a lost record, is an idempotent no-op.

## HTTP

```
POST /api/machine/actions        propose {action} → 201 record with preview (422 on guard failure)
GET  /api/machine/actions        list records (newest-first)
GET  /api/machine/actions/:id    a single record
GET  /api/machine/identity       this instance's {id, name, hostname, version?} (todo-38)
```

## Operator input: chat tools (N5b)

`machine_rename {folder, find, replace}`, `open_maps {query}` and
`open_folder {path}` in the chat MCP
(`ChatToolsService.proposeRename`/`proposeOpenMaps`/`proposeOpenFolder`) — chat
may only PROPOSE (propose never executes); a rejected guard comes back as a
message, not a crash. The gate renders a multi-line machine-approval preview
via `CodeBlock` (preserving the old → new lines).

No execute endpoint exists — the only path to execution is the approval gate
(Law 1: the gate is structural). The approval shows up in the ordinary
approval queue.
