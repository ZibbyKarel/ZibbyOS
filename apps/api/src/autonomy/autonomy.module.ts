import { Global, Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { TeamsModule } from "../teams/teams.module";
import { dataDir } from "../shared/data-dir";
import { AutonomyController } from "./autonomy.controller";
import { AUTONOMY_DIR, AUTONOMY_GATE_RULES_DIR, AutonomyService } from "./autonomy.service";

/** Default dir (`AUTONOMY_DIR`, else the legacy `AUTOPILOT_DIR`): the data root itself (`<data>/autopilot.json`). */
export function resolveAutonomyDir(): string {
  return process.env.AUTONOMY_DIR ?? process.env.AUTOPILOT_DIR ?? dataDir();
}

/**
 * Phase 4 — Autonomy. `@Global` like the activity log: its readers span the gate
 * evaluator, the task-output / channel / workflow park sites and the chat tool, and
 * import edges to each would be noise. Depends only on ApprovalsModule (the pending
 * count and the token), which imports nothing back — no cycle.
 */
@Global()
@Module({
  // TeamsModule: a project's company may come through its team (`actionAt`).
  imports: [ApprovalsModule, TeamsModule],
  controllers: [AutonomyController],
  providers: [
    { provide: AUTONOMY_DIR, useFactory: resolveAutonomyDir },
    // The one-shot actions migration reads `gate-rules.json` here; same env var the chat gate protects.
    {
      provide: AUTONOMY_GATE_RULES_DIR,
      useFactory: () => process.env.GATE_RULES_DIR ?? dataDir(),
    },
    AutonomyService,
  ],
  exports: [AutonomyService],
})
export class AutonomyModule {}
