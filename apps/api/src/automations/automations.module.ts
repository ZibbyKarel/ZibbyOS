import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { AgentFactoryModule } from "../agent-factory/agent-factory.module";
import { AgentsModule } from "../agents/agents.module";
import { BriefingModule } from "../briefing/briefing.module";
import { ExternalSkillsModule } from "../external-skills/external-skills.module";
import { GapsModule } from "../gaps/gaps.module";
import { ArchModule } from "../arch/arch.module";
import { MachineConfigModule } from "../machine/machine-config.module";
import { MemoryModule } from "../memory/memory.module";
import { MemoryDistillerModule } from "../memory/memory-distiller.module";
import { PatternsModule } from "../patterns/patterns.module";
import { WorkflowsModule } from "../workflows/workflows.module";
import { ReviewLearningModule } from "../review-learning/review-learning.module";
import { SelfKnowledgeModule } from "../self-knowledge/self-knowledge.module";
import { SlackDigestModule } from "../slack-digest/slack-digest.module";
import { SecurityModule } from "../security/security.module";
import { dataDir, recipesDir } from "../shared/data-dir";
import { TasksModule } from "../tasks/tasks.module";
import { SignalBusModule } from "./signal-bus.module";
import { AUTOMATION_FIRES_DIR, AutomationFiresStore } from "./automation-fires.store";
import { AUTOMATIONS_DIR, AutomationsStorageService } from "./automations.storage.service";
import { AutomationsController } from "./automations.controller";
import { AutomationFireLogsController } from "./automation-fire-logs.controller";
import { SCHEDULER_HEARTBEAT_FILE, SchedulerHeartbeatStore } from "./scheduler-heartbeat.store";
import { SchedulerService } from "./scheduler.service";

/** Default automations dir, anchored to `apps/api/data/automations`. */
export function resolveAutomationsDir(): string {
  return process.env.AUTOMATIONS_DIR ?? recipesDir("automations");
}

/**
 * Automations + the scheduler daemon. Imports the runner modules so the scheduler
 * can start agent/workflow runs on a trigger (those modules export their runner
 * services). No cycle — the runner modules don't depend on this one. Discovery and
 * Research are no longer imported here (Phase 116a): the scheduler dropped their
 * targets, and both modules are registered directly in `app.module.ts` so their
 * controllers keep working. Phase 116b: also imports `TasksModule` so the `task`
 * target can dispatch through `TaskSchedulerService.createTask` — still no cycle,
 * `TasksModule` doesn't (and must never) import this module back (see
 * `attachment-set-refs.module.ts` for how the reverse reference the sweep needs is
 * wired without one). F4c: also imports `SelfKnowledgeModule` so the `self-knowledge`
 * target can dispatch straight to `SelfKnowledgeService` — no cycle, `SelfKnowledgeModule`
 * only imports Agents/Workflows/GateRules/Gates/Memory, none of which import this module.
 * NS2 F5a: also imports `SecurityModule` (a leaf, same position as `GapsModule`) so the
 * `security-scan` target can dispatch to `SecurityService.scan`. NS2 F5c: also imports
 * `ArchModule` (same leaf position) so the `arch-audit` target can dispatch to
 * `ArchService.audit`. PR review
 * learning v1: also imports `ReviewLearningModule` so the `review-learn` target
 * can dispatch to `ReviewLearningService.learn` — no cycle, `ReviewLearningModule`
 * imports Projects/ResolvedProject/Integrations/Artifacts/ScheduledTasksStorage/
 * Approvals, none of which import this module back (verified transitively —
 * only `attachment-set-refs.module.ts` and `health.module.ts` import
 * `AutomationsModule`, and neither sits on this chain). External skills: also imports
 * `ExternalSkillsModule` so `external-skills-sync` dispatches to `syncAll` — a leaf
 * (it only imports `SkillsModule`).
 */
@Module({
  imports: [
    AgentFactoryModule,
    ApprovalsModule,
    AgentsModule,
    BriefingModule,
    ExternalSkillsModule,
    GapsModule,
    ArchModule,
    MachineConfigModule,
    MemoryDistillerModule,
    MemoryModule,
    PatternsModule,
    WorkflowsModule,
    ReviewLearningModule,
    SelfKnowledgeModule,
    SecurityModule,
    SignalBusModule,
    SlackDigestModule,
    TasksModule,
  ],
  controllers: [AutomationsController, AutomationFireLogsController],
  providers: [
    { provide: AUTOMATIONS_DIR, useFactory: resolveAutomationsDir },
    AutomationsStorageService,
    {
      provide: AUTOMATION_FIRES_DIR,
      useFactory: () => process.env.AUTOMATION_FIRES_DIR ?? dataDir("automation-fires"),
    },
    AutomationFiresStore,
    {
      provide: SCHEDULER_HEARTBEAT_FILE,
      useFactory: () => process.env.SCHEDULER_HEARTBEAT_FILE ?? dataDir("scheduler-heartbeat.json"),
    },
    SchedulerHeartbeatStore,
    SchedulerService,
  ],
  exports: [AutomationsStorageService, SchedulerService, AutomationFiresStore],
})
export class AutomationsModule {}
