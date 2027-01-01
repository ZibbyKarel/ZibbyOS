import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module";
import { ApprovalsModule } from "../approvals/approvals.module";
import { BudgetModule } from "../budget/budget.module";
import { ChannelsModule } from "../channels/channels.module";
import { InboxModule } from "../inbox/inbox.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { MemoryModule } from "../memory/memory.module";
import { ProjectsModule } from "../projects/projects.module";
import { ResolvedProjectModule } from "../projects/resolved-project.module";
import { ScheduledTasksStorageModule } from "../tasks/scheduled-tasks-storage.module";
import { TasksModule } from "../tasks/tasks.module";
import { TeamsModule } from "../teams/teams.module";
import { LoopsModule } from "../loops/loops.module";
import { SkillsModule } from "../skills/skills.module";
import { WorkflowsModule } from "../workflows/workflows.module";
import { GOAL_DIRECTOR_TOOLS } from "../runner/run-mcp-director.port";
import { GoalActionExecutor } from "./goal-action-executor";
import { MachineConfigModule } from "../machine/machine-config.module";
import { GoalEngineService } from "./goal-engine.service";
import { GOAL_FACTS_SOURCES, GoalFactsService, TaskFactsSource } from "./goal-facts";
import { GoalDecisionService } from "./goal-decision.service";
import { ApprovalFactsSource, PrFactsSource, ReplyFactsSource } from "./goal-facts-sources";
import { GOAL_PLANNER } from "./goal-planner";
import { GoalCatalogService } from "./goal-catalog.service";
import { GoalDirectorRunRegistry } from "./goal-director-run.registry";
import { GoalDirectorToolsService } from "./goal-director-tools.service";
import { GOAL_DIRECTOR, GOAL_DIRECTOR_ENGINE } from "./goal-director.port";
import { GoalDirectorService } from "./goal-director.service";
import { GoalVerifierService } from "./goal-verifier.service";
import { GoalMergeService } from "./goal-merge.service";
import { GoalMessageService } from "./goal-message.service";
import { GoalPlannerService } from "./goal-planner.service";
import { GoalRoadmapMirrorService } from "./goal-roadmap-mirror";
import { GoalTicketTriage, TicketFactsSource } from "./goal-ticket-triage";
import { GoalWorkHandlers } from "./goal-work-handlers";
import { GoalsModule } from "./goals.module";

/**
 * The goal engine, apart from {@link GoalsModule} so the briefing and the events channel
 * can import the goal stores without pulling the engine's dependencies (budget, tasks).
 * Add a facts source to the {@link GOAL_FACTS_SOURCES} factory. The planner is
 * {@link GoalPlannerService} (one model run through the agent runner) behind {@link GOAL_PLANNER}.
 */
@Module({
  imports: [
    GoalsModule,
    MachineConfigModule,
    ProjectsModule,
    ScheduledTasksStorageModule,
    BudgetModule,
    ApprovalsModule,
    AgentsModule,
    MemoryModule,
    // The work-starting handlers and the wake sources (none of these import the engine).
    TasksModule,
    InboxModule,
    ChannelsModule,
    TeamsModule,
    WorkflowsModule,
    LoopsModule,
    SkillsModule,
    ResolvedProjectModule,
    // The `message` action: Slack accounts, their credentials and the outbound adapter.
    IntegrationsModule,
  ],
  providers: [
    TaskFactsSource,
    PrFactsSource,
    ApprovalFactsSource,
    ReplyFactsSource,
    TicketFactsSource,
    {
      provide: GOAL_FACTS_SOURCES,
      useFactory: (
        tasks: TaskFactsSource,
        prs: PrFactsSource,
        approvals: ApprovalFactsSource,
        replies: ReplyFactsSource,
        messages: GoalMessageService,
        tickets: TicketFactsSource,
      ) => [tasks, prs, approvals, replies, messages, tickets],
      inject: [
        TaskFactsSource,
        PrFactsSource,
        ApprovalFactsSource,
        ReplyFactsSource,
        GoalMessageService,
        TicketFactsSource,
      ],
    },
    GoalFactsService,
    { provide: GOAL_PLANNER, useClass: GoalPlannerService },
    GoalCatalogService,
    GoalVerifierService,
    // The goal director: on-disk store, the registry of its runs and its `zibby-run` MCP tools
    // (RunMcpController resolves GOAL_DIRECTOR_TOOLS lazily through ModuleRef).
    // (GoalDirectorStore lives in GoalsModule, next to the controller that serves it.)
    GoalDirectorRunRegistry,
    GoalDirectorService,
    { provide: GOAL_DIRECTOR, useExisting: GoalDirectorService },
    GoalDirectorToolsService,
    { provide: GOAL_DIRECTOR_TOOLS, useExisting: GoalDirectorToolsService },
    GoalActionExecutor,
    GoalWorkHandlers,
    // `triage-ticket` (RoadmapModule is global).
    GoalTicketTriage,
    GoalMessageService,
    GoalDecisionService,
    // The `merge` action under an operator-set merge grant (ProjectPrService from ProjectsModule).
    GoalMergeService,
    // Steps → roadmap items (RoadmapModule is global).
    GoalRoadmapMirrorService,
    GoalEngineService,
    { provide: GOAL_DIRECTOR_ENGINE, useExisting: GoalEngineService },
  ],
  exports: [
    GoalActionExecutor,
    GoalEngineService,
    GoalCatalogService,
    GoalVerifierService,
    GoalDirectorRunRegistry,
    GoalDirectorService,
    GOAL_DIRECTOR,
    GOAL_DIRECTOR_ENGINE,
    GoalDirectorToolsService,
    GOAL_DIRECTOR_TOOLS,
  ],
})
export class GoalEngineModule {}
