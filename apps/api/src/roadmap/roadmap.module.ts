import { Global, Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module";
import { ApprovalsModule } from "../approvals/approvals.module";
import { BudgetModule } from "../budget/budget.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { ProjectsModule } from "../projects/projects.module";
import { ResolvedProjectModule } from "../projects/resolved-project.module";
import { dataDir } from "../shared/data-dir";
import { TasksModule } from "../tasks/tasks.module";
import { WorkflowsModule } from "../workflows/workflows.module";
import { RoadmapBoardService } from "./roadmap-board.service";
import { RoadmapController } from "./roadmap.controller";
import { RoadmapDecompositionService } from "./roadmap-decomposition.service";
import { RoadmapGateService } from "./roadmap-gate.service";
import { RoadmapPlanService } from "./roadmap-plan.service";
import { ROADMAP_PLANS_DIR, RoadmapPlanStore } from "./roadmap-plan.store";
import { RoadmapTickService } from "./roadmap-tick.service";
import { ROADMAP_DIR, RoadmapStore } from "./roadmap.store";
import { ROUTING_PROPOSALS_DIR, RoutingProposalStore } from "./routing-proposal.store";
import { RoutingProposalService } from "./routing-proposal.service";
import { TicketToolsService } from "./ticket-tools.service";

/** Default roadmap dir, anchored to `<data>/roadmap`. */
export function resolveRoadmapDir(): string {
  return process.env.ROADMAP_DIR ?? dataDir("roadmap");
}

/**
 * NS2 F10 — parked Tier-3 routing questions.
 *
 * A SIBLING of the roadmap dir, deliberately not a child of it:
 * `RoadmapStore.projectIds()` treats every subdirectory of its root as a project id,
 * so a proposals dir nested under `roadmap/` would surface as a phantom project in
 * every project-wide sweep.
 */
export function resolveRoutingProposalsDir(): string {
  return process.env.ROUTING_PROPOSALS_DIR ?? dataDir("routing-proposals");
}

/** Direction-intake plans; a sibling of the roadmap dir for the same reason as above. */
export function resolveRoadmapPlansDir(): string {
  return process.env.ROADMAP_PLANS_DIR ?? dataDir("roadmap-plans");
}

/**
 * 125e — `ProjectPrService.recordMerge` (in `ProjectsModule`) needs to call
 * `RoadmapGateService.onMerge`. Rather than have `ProjectsModule` import
 * `RoadmapModule` back (which — through `ProjectsModule` also being a dependency of
 * `AgentsModule`/`TasksModule`, both imported by `app.module.ts` BEFORE
 * `RoadmapModule` — produces a genuine four-file `require()` cycle:
 * `agents.module.ts` → `projects.module.ts` → `roadmap.module.ts` →
 * `tasks.module.ts` → `agents.module.ts`, which crashes Nest's scanner no matter
 * how the individual edges are `forwardRef`d, because `forwardRef` only defers
 * NestJS's OWN read of a wrapped reference — it does nothing about the underlying
 * `import` statements, which Node still evaluates eagerly in file order), this
 * module is `@Global()`: its providers (`RoadmapStore`, `RoadmapGateService`) are
 * available everywhere once this module loads ONCE (from `app.module.ts`), with NO
 * module needing to add it to its own `imports: []`.
 *
 * `project-pr.service.ts` still needs a real (non-type-only) `import {
 * RoadmapGateService } from "../roadmap/roadmap-gate.service"` for
 * `@Inject(forwardRef(() => RoadmapGateService))`, and `roadmap-gate.service.ts`
 * symmetrically imports `ProjectPrService` — a two-file cycle, but an ISOLATED one
 * (neither file's other imports reach back through it), so `forwardRef` on both of
 * those two provider injections resolves it cleanly with no wider blast radius.
 */
@Global()
@Module({
  // 125e — `RoadmapGateService` needs `TaskSchedulerService`/
  // `ScheduledTasksStorageService`/`TaskRunsService` (TasksModule) to create/read
  // the tasks it dispatches, and `ProjectPrService` (exported by ProjectsModule)
  // for the merge-state poll. See this file's docblock for why `@Global()`
  // replaces a `ProjectsModule -> RoadmapModule` import edge rather than adding
  // one — every import below stays a plain, non-circular edge.
  //
  // 125g — `RoadmapDecompositionService` additionally needs `AgentRunnerService`
  // (AgentsModule) to read a decomposition run's own log back (the terminal
  // artifact never rides `ScheduledTask.outcome.summary` — see the service's
  // own docblock). AgentsModule is already loaded well before RoadmapModule
  // (`app.module.ts`) and imports nothing that reaches back here, so this is a
  // plain, non-circular edge, same as the others in this list.
  //
  // NS2 F10 — `RoadmapGateService` parks an ambiguous stage-1 verdict behind a
  // `routing-proposal` approval, so it needs `ApprovalsService` (ApprovalsModule).
  // A plain, non-circular edge: ApprovalsModule imports nothing at all, and by
  // design never imports a runner module — runners register themselves with it at
  // startup instead (`RoutingProposalService.onModuleInit`).
  imports: [
    ProjectsModule,
    ResolvedProjectModule,
    // The gate reads a ticket's spend from the ledger.
    BudgetModule,
    IntegrationsModule,
    TasksModule,
    AgentsModule,
    ApprovalsModule,
    // The board reads each run's phase from its workflow definition.
    WorkflowsModule,
  ],
  controllers: [RoadmapController],
  providers: [
    { provide: ROADMAP_DIR, useFactory: resolveRoadmapDir },
    RoadmapStore,
    // 125g — Play on a childless epic (RoadmapGateService.playEpic's other
    // branch). Declared before RoadmapGateService only because it's a plain
    // constructor dependency of it; Nest's DI doesn't care about array order.
    RoadmapDecompositionService,
    // NS2 F10 — the parked-routing store is a plain constructor dependency of the
    // gate; `RoutingProposalService` is the `ResumableRunner` seam that resolves an
    // approved/rejected one (it depends on the gate, never the reverse).
    { provide: ROUTING_PROPOSALS_DIR, useFactory: resolveRoutingProposalsDir },
    RoutingProposalStore,
    RoadmapGateService,
    RoutingProposalService,
    // Direction intake: the stored plan and its `roadmap-plan` approval runner.
    { provide: ROADMAP_PLANS_DIR, useFactory: resolveRoadmapPlansDir },
    RoadmapPlanStore,
    RoadmapPlanService,
    // 125h — the gate-poll + auto-pickup heartbeat. Its own extra deps
    // (SystemConfigStore, WatcherHealthRegistry, ActivityLogService) are all
    // `@Global()` already, so no new import above is needed for it.
    RoadmapTickService,
    RoadmapBoardService,
    // Reached by `RunMcpController` through `ModuleRef`, so it needs no export.
    TicketToolsService,
  ],
  // RoadmapStore is exported so attachment-set-refs.module.ts can provide
  // RoadmapAttachmentRefProvider (which depends on it) without RoadmapModule
  // importing back into tasks/ — same seam as AutomationsModule/
  // AutomationsStorageService. RoadmapGateService is exported (and, being
  // `@Global()`, needs no importer) so `ProjectPrService` can inject it (125e).
  // RoadmapDecompositionService is exported too (125g) so a future consumer —
  // 125h's tick, or anything else — can reach `reconcile()` the same way.
  exports: [RoadmapStore, RoadmapGateService, RoadmapDecompositionService, RoadmapPlanService],
})
export class RoadmapModule {}
