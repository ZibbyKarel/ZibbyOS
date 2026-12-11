import { Controller, Req } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { healthContract } from "@zibby/contracts";
import { MachineConfigService } from "../machine/machine-config.service";
import { ClaudePreflightService } from "../runner/claude-preflight.service";
import { DepartmentHealthService } from "./department-health.service";
import { WatcherHealthRegistry } from "./watcher-health.registry";
import {
  type InstanceAuthMark,
  SkipInstanceAuth,
  lacksInstanceToken,
} from "../instance-auth/instance-token.guard";

/**
 * Implements `healthContract`. Process liveness needs no I/O — if the process
 * can answer, it is alive — but readiness includes the Claude CLI preflight AND a
 * per-department probe (vault, integrations, scheduler). Overall status degrades if
 * claude-shaped runs would be refused OR any department is not `ok`, so the dashboard
 * never has to infer a fault from silence (M8). The detail needs the instance token; an
 * unauthenticated caller gets only a liveness stub (security audit run-1).
 */
@Controller()
@SkipInstanceAuth()
export class HealthController {
  constructor(
    private readonly preflight: ClaudePreflightService,
    private readonly departments: DepartmentHealthService,
    private readonly watchers: WatcherHealthRegistry,
    private readonly machine: MachineConfigService,
  ) {}

  @TsRestHandler(healthContract)
  handler(@Req() req: InstanceAuthMark) {
    return tsRestHandler(healthContract, {
      getHealth: async () => {
        // Open for liveness (desktop shell, Playwright readiness, other instances' probes);
        // without the instance token it is a fixed stub, no probe runs and no detail (the
        // claude version, department/watcher notes, the machine's id and name) leaves.
        if (lacksInstanceToken(req)) {
          return {
            status: 200,
            body: {
              status: "ok" as const,
              uptime: 0,
              timestamp: new Date().toISOString(),
              claude: { ok: true },
              departments: [],
              watchers: [],
            },
          };
        }
        const [claude, departments, identity] = await Promise.all([
          this.preflight.probe(),
          this.departments.probeAll(),
          // Health never fails on fs — a broken config file only drops `instance`.
          this.machine.getIdentity().catch(() => undefined),
        ]);
        // F6c: `watchers[]` is informational — a stale watcher deliberately does
        // NOT flip the overall status to degraded in v1 (fail-open; it surfaces
        // as a briefing line and a settings-HUD indicator instead).
        const degraded = !claude.ok || departments.some((s) => s.status !== "ok");
        return {
          status: 200,
          body: {
            status: degraded ? ("degraded" as const) : ("ok" as const),
            uptime: process.uptime(),
            timestamp: new Date().toISOString(),
            claude,
            departments,
            watchers: this.watchers.all(),
            ...(identity ? { instance: { id: identity.id, name: identity.name } } : {}),
          },
        };
      },
    });
  }
}
