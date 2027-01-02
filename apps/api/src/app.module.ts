import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ActivityLogModule } from "./activity/activity-log.module";
import { ActivityRecorderModule } from "./activity/activity-recorder.module";
import { ActivityViewModule } from "./activity-view/activity-view.module";
import { AiEngineSwitchModule } from "./ai-engine-switch/ai-engine-switch.module";
import { RecipesSyncModule } from "./recipes-sync/recipes-sync.module";
import { AgentsModule } from "./agents/agents.module";
import { ApprovalsModule } from "./approvals/approvals.module";
import { ArtifactsModule } from "./artifacts/artifacts.module";
import { CanvasModule } from "./canvas/canvas.module";
import { AutonomyModule } from "./autonomy/autonomy.module";
import { AutomationsModule } from "./automations/automations.module";
import { BlackboardApiModule } from "./blackboard/blackboard-api.module";
import { BriefingModule } from "./briefing/briefing.module";
import { BriefingTranscriptSinkModule } from "./briefing/briefing-transcript-sink.module";
import { BudgetModule } from "./budget/budget.module";
import { BrowserLiveModule } from "./browser-live/browser-live.module";
import { ChatModule } from "./chat/chat.module";
import { ChannelsModule } from "./channels/channels.module";
import { CommandsModule } from "./commands/commands.module";
import { CompaniesModule } from "./companies/companies.module";
import { EventsModule } from "./events/events.module";
import { FilesModule } from "./files/files.module";
import { GateRulesModule } from "./gate-rules/gate-rules.module";
import { GoalEngineModule } from "./goals/goal-engine.module";
import { GoalsModule } from "./goals/goals.module";
import { LoopsModule } from "./loops/loops.module";
import { HealthModule } from "./health/health.module";
import { InstanceAuthModule } from "./instance-auth/instance-auth.module";
import { WatcherHealthModule } from "./health/watcher-health.module";
import { HooksModule } from "./hooks/hooks.module";
import { IntegrationsModule } from "./integrations/integrations.module";
import { KbModule } from "./kb/kb.module";
import { LimitResumeModule } from "./limits-resume/limit-resume.module";
import { LimitsModule } from "./limits/limits.module";
import { ReleaseModule } from "./release/release.module";
import { MandateModule } from "./mandate/mandate.module";
import { BrokerModule } from "./broker/broker.module";
import { McpModule } from "./mcp/mcp.module";
import { MemoryModule } from "./memory/memory.module";
import { RunRecorderModule } from "./memory/run-recorder.module";
import { MachineModule } from "./machine/machine.module";
import { MonitorsModule } from "./monitors/monitors.module";
import { AiProvidersModule } from "./ai-providers/ai-providers.module";
import { OperatorChannelModule } from "./operator-channel/operator-channel.module";
import { WebPushModule } from "./web-push/web-push.module";
import { InventoryModule } from "./inventory/inventory.module";
import { ProposalsModule } from "./proposals/proposals.module";
import { InitiativeModule } from "./initiative/initiative.module";
import { ProjectHealthModule } from "./project-health/project-health.module";
import { ProjectCiModule } from "./project-ci/project-ci.module";
import { WorkflowsModule } from "./workflows/workflows.module";
import { ProjectsModule } from "./projects/projects.module";
import { RegistriesModule } from "./registries/registries.module";
import { ReviewLearningModule } from "./review-learning/review-learning.module";
import { HttpConnectionReaperModule } from "./shared/http/http-connection-reaper.module";
import { LoggingModule } from "./shared/logging/logging.module";
import { InboxModule } from "./inbox/inbox.module";
import { NotesModule } from "./notes/notes.module";
import { ConnectedServicesModule } from "./connected-services/connected-services.module";
import { DownloadsModule } from "./downloads/downloads.module";
import { PinsModule } from "./pins/pins.module";
import { QuickActionsModule } from "./quick-actions/quick-actions.module";
import { ExternalSkillsModule } from "./external-skills/external-skills.module";
import { MarketplacesModule } from "./marketplaces/marketplaces.module";
import { TodoModule } from "./todo/todo.module";
import { RoadmapModule } from "./roadmap/roadmap.module";
import { SelfModule } from "./self/self.module";
import { SelfKnowledgeModule } from "./self-knowledge/self-knowledge.module";
import { SkillsModule } from "./skills/skills.module";
import { SpeechModule } from "./speech/speech.module";
import { DepartmentsModule } from "./departments/departments.module";
import { DepartmentsStoreModule } from "./departments/departments-store.module";
import { SystemModule } from "./system/system.module";
import { AttachmentSetRefsModule } from "./tasks/attachment-set-refs.module";
import { TasksModule } from "./tasks/tasks.module";
import { TeamsModule } from "./teams/teams.module";
import { InstanceLockReleaser } from "./shared/instance-role";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    LoggingModule,
    // Lets SIGTERM actually kill the process: an open SSE stream otherwise keeps
    // Node's `server.close()` pending forever. See the service doc.
    HttpConnectionReaperModule,
    // todo-39: @Global InstanceTokenService; the guard itself is switched on by applyInstanceAuth.
    InstanceAuthModule,
    // F6c: @Global — every TickingWatcherBase watcher self-registers its heartbeat
    // probe here; listed early (like LoggingModule) so it exists before any watcher.
    WatcherHealthModule,
    SystemModule,
    NotesModule,
    PinsModule,
    ConnectedServicesModule,
    DownloadsModule,
    BrowserLiveModule,
    QuickActionsModule,
    MarketplacesModule,
    TodoModule,
    BlackboardApiModule,
    RoadmapModule,
    InboxModule,
    ActivityLogModule,
    BrokerModule,
    AutonomyModule,
    ActivityViewModule,
    AgentsModule,
    SkillsModule,
    ExternalSkillsModule,
    ProjectsModule,
    CompaniesModule,
    TeamsModule,
    DepartmentsStoreModule,
    WorkflowsModule,
    GoalsModule,
    GoalEngineModule,
    LoopsModule,
    ApprovalsModule,
    ArtifactsModule,
    CanvasModule,
    GateRulesModule,
    MemoryModule,
    RunRecorderModule,
    ActivityRecorderModule,
    BriefingModule,
    AutomationsModule,
    IntegrationsModule,
    HooksModule,
    McpModule,
    KbModule,
    CommandsModule,
    MandateModule,
    ChannelsModule,
    MachineModule,
    MonitorsModule,
    // Slack operator channel, Phase 1: outbound notifications to the operator DM.
    OperatorChannelModule,
    WebPushModule,
    AiProvidersModule,
    // TODO 11: per-project health checks (state + transition activity).
    ProjectHealthModule,
    ProjectCiModule,
    // TODO 13: read-only machine inventory (Claude Code MCP/skills/plugins) + skill install.
    InventoryModule,
    // TODO 14: structured automation proposals (list / dismiss / edit).
    ProposalsModule,
    // Initiative engine I1: the read-only watchlist (OSV findings → raw notes + briefing alerts).
    InitiativeModule,
    ReleaseModule,
    ReviewLearningModule,
    HealthModule,
    DepartmentsModule,
    RegistriesModule,
    SelfModule,
    SelfKnowledgeModule,
    LimitsModule,
    LimitResumeModule,
    EventsModule,
    AiEngineSwitchModule,
    RecipesSyncModule,
    BudgetModule,
    ChatModule,
    FilesModule,
    SpeechModule,
    TasksModule,
    // Phase 116b: the automation attachment-sweep contributor — see the module doc
    // for why this can't just be TasksModule importing AutomationsModule directly.
    AttachmentSetRefsModule,
    // F8a (O6): the no-cycle briefing→chat-transcript announcer — see the module
    // doc for why this can't just be BriefingModule importing ChatModule directly.
    BriefingTranscriptSinkModule,
  ],
  // Releases the primary-instance lock once shutdown hooks have reaped every run.
  providers: [InstanceLockReleaser],
})
export class AppModule {}
