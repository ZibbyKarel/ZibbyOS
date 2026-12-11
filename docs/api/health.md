# Health (M8 — never fail silently)

The **health** module answers "is ZIBBY actually working right now," beyond plain
process liveness. `DepartmentHealthService` (`apps/api/src/health/department-health.service.ts`)
probes every department the operator depends on; `HealthController`
(`apps/api/src/health/health.controller.ts`) folds those probes together with the
Claude CLI preflight into one readiness payload.

## Pieces

| Piece      | File                                               | Role                                                                                                                                                                     |
| ---------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Contract   | `libs/contracts/src/health/health.schema.ts`       | `HealthSchema`, `DepartmentHealthSchema` (`name`/`status`/`detail`), `ClaudeHealthSchema`                                                                                |
| Contract   | `libs/contracts/src/health/health.contract.ts`     | `healthContract` — `getHealth` under `/api/health`, kept separate from the agents resource since it's a cross-cutting operational concern                                |
| Service    | `apps/api/src/health/department-health.service.ts` | `DepartmentHealthService.probeAll()` — probes vault, integrations, scheduler concurrently                                                                                |
| Controller | `apps/api/src/health/health.controller.ts`         | implements `healthContract`; also calls the Claude CLI preflight probe                                                                                                   |
| Module     | `apps/api/src/health/health.module.ts`             | imports `ClaudeRunModule`, `MemoryModule`, `IntegrationsModule`, `AutomationsModule` for their exported probe targets, and the leaf `MachineConfigModule` for `instance` |

## Flow

1. `probeAll()` runs three checks concurrently:
   - **vault** — `VaultService.index()` must be readable; `ok` if it resolves,
     `down` with the caught error's message otherwise.
   - **integrations** — `IntegrationsStorageService.list()` must be listable; same
     `ok`/`down` pattern.
   - **scheduler** — reads `SchedulerService.health()`. `ok` if the tick loop is
     armed and running (with a `detail` noting the last tick time if known); also
     `ok` (not degraded) if the loop is intentionally disabled (`tickMs <= 0`, the
     test/CI posture) — only `degraded` when the loop was configured to run but
     failed to arm.
   - **backend** is not probed — it is `ok` by definition, since the process
     answered the request at all.
2. Each probe is defensive by construction: it can only resolve to a
   `DepartmentHealth` row, never throw, so one unreachable department degrades only
   its own line rather than failing the whole health check.
3. `HealthController.getHealth` runs the Claude CLI preflight
   (`ClaudePreflightService.probe()`) and `probeAll()` concurrently, then composes
   the overall `status`: `"degraded"` if the Claude preflight fails **or** any
   department is not `ok`; `"ok"` otherwise. The payload also carries `uptime`
   (`process.uptime()`) and an ISO `timestamp`.

This is the M8 "never fail silently" floor: the dashboard never has to infer a fault
from an absence of data — a broken department shows up as its own named, `down` or
`degraded` row in the same response the liveness check already returns.

## Endpoints (`/api/health`)

- `GET /health` — liveness + readiness in one payload:
  `{ status: "ok" | "degraded", uptime, timestamp, claude, departments }`, where
  `claude` is `{ ok, version?, reason? }` from the CLI preflight and `departments`
  is the array of `{ name, status, detail? }` rows from `probeAll()` (currently
  `backend`, `vault`, `integrations`, `scheduler`).
  Optional `instance: { id, name }` (todo-38) — this ZibbyOS instance's persistent id and
  operator-given name (`null` until named), from `MachineConfigService.getIdentity()`. The first
  health read may generate the id; a failing config file only drops the field, never the health
  response. Optional so older instances' payloads still parse.
- **Who gets the detail.** The route is exempt from the instance guard (liveness for the desktop
  shell's `waitForHealthy`/`isHealthy`, Playwright's `webServer.url` readiness and other
  instances' online probes, all of which read only the 2xx). The guard still marks whether the
  request presented the instance token (`lacksInstanceToken(req)` in `instance-token.guard.ts`);
  without it the controller runs no probe and returns a fixed stub
  `{ status: "ok", uptime: 0, timestamp, claude: { ok: true }, departments: [], watchers: [] }`
  — no claude version, department or watcher detail, and no `instance` id/name (security audit
  run-1). The web sends the token, so the dashboard gets the full payload; an unpaired
  browser's Unlock screen no longer shows the machine name. In an app built without
  `applyInstanceAuth` (most e2e suites) the mark is absent and the full payload is served.
