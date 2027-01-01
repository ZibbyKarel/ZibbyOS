import { ApprovalsModule } from "../approvals/approvals.module";
import { GatesModule } from "../gates/gates.module";
import { AgentsModule } from "../agents/agents.module";
import { Module } from "@nestjs/common";
import { LoopsModule } from "../loops/loops.module";
import { WorkflowsModule } from "../workflows/workflows.module";
import { MachineModule } from "../machine/machine.module";
import { CanvasModule } from "../canvas/canvas.module";
import { BriefingModule } from "../briefing/briefing.module";
import { CompaniesModule } from "../companies/companies.module";
import { DownloadsModule } from "../downloads/downloads.module";
import { FilesModule } from "../files/files.module";
import { KbReaderService } from "../kb/kb-reader.service";
import { KbModule } from "../kb/kb.module";
import { MemoryModule } from "../memory/memory.module";
import { DepartmentsModule } from "../departments/departments.module";
import { ProjectsModule } from "../projects/projects.module";
import { SkillsModule } from "../skills/skills.module";
import { TasksModule } from "../tasks/tasks.module";
import { TeamsModule } from "../teams/teams.module";
import { dataDir } from "../shared/data-dir";
import { ChatCommandsService } from "./chat-commands.service";
import { ChatHandoffService } from "./chat-handoff.service";
import { ChatController } from "./chat.controller";
import { ChatGateController } from "./chat-gate.controller";
import { ChatGateService } from "./chat-gate.service";
import { ChatEventsService } from "./chat-events.service";
import { ChatMcpAuthGuard } from "./chat-mcp-auth.guard";
import { ChatMcpAuthService } from "./chat-mcp-auth.service";
import { ChatMcpController } from "./chat-mcp.controller";
import { ChatSessionService } from "./chat-session.service";
import { ChatRunWatchService } from "./chat-run-watch.service";
import { ChatRunWatchStore } from "./chat-run-watch.store";
import { ChatToolResultRegistry } from "./chat-tool-result.registry";
import { ChatToolsService } from "./chat-tools.service";
import { resolveSkillsDir } from "../skills/skills.module";
import { resolveGoalsDir } from "../goals/goals.module";
import { resolveAgentsDir } from "../agents/agents.module";
import { resolveWorkflowsDir } from "../workflows/workflows.module";
import { SELF_API_PROPOSALS_DIR, SelfApiProposalStore } from "./self-api/self-api-proposal.store";
import {
  SELF_API_ENTITY_DIRS,
  type SelfApiEntityDirs,
  SelfApiProposalService,
} from "./self-api/self-api-proposal.service";
import {
  SELF_API_CLIENT,
  SelfApiExecutor,
  createLoopbackSelfApiClient,
} from "./self-api/self-api.executor";
import { InstanceTokenService } from "../instance-auth/instance-token.service";
import { CHAT_DIR, ChatTranscriptStore } from "./chat-transcript.store";
import { ChatTurnStore } from "./chat-turn.store";

/** Default chat dir, anchored to `apps/api/data/chat` (gitignored), overridable by env. */
export function resolveChatDir(): string {
  return process.env.CHAT_DIR ?? dataDir("chat");
}

/**
 * Chat (chat-first conversational layer, replaces the Voice UI). Owns the streaming
 * `claude` session engine, the append-only JSONL transcript store, the live token
 * event bus, and the in-process HTTP MCP tool server. Imports Tasks/Memory/Briefing
 * so the chat tools (`create_task` / `recall_memory` / `get_status`) delegate to the
 * real services. Exports the transcript store so the nightly distiller can read
 * conversations.
 *
 * Task 8 adds `KbModule` — `ChatSessionService` needs `KbMcpAuthService` (the KB
 * endpoint's per-boot CHAT token) to mount the `zibby-kb` server in its own
 * `--mcp-config`. `KbModule` re-exports the leaf `KbAuthModule` (see both modules'
 * docs), so importing it here resolves `KbMcpAuthService` without pulling in a
 * second, independently-constructed instance. `KbModule` does not import
 * `ChatModule` (directly or transitively), so this is a one-directional edge — no
 * cycle, unlike the `KbModule → ProjectsModule → MemoryModule → McpModule →
 * KbModule` ring `KbAuthModule` exists to dodge for `McpModule`/`ClaudeRunModule`.
 */
@Module({
  // DepartmentsModule (NS2 F3c) feeds the per-department `get_status` lens — a
  // one-directional edge (departments never imports chat).
  // TODO 13: Skills/Projects/Companies/Teams resolve a turn's `/skill`, `#project`,
  // `#company`, `#team`
  // tags (one-directional edges; none import chat).
  imports: [
    AgentsModule,
    FilesModule,
    TasksModule,
    // todo-4: the run-watch service subscribes to workflow and loop run status.
    WorkflowsModule,
    LoopsModule,
    MemoryModule,
    BriefingModule,
    MachineModule,
    DepartmentsModule,
    KbModule,
    SkillsModule,
    ProjectsModule,
    CompaniesModule,
    TeamsModule,
    CanvasModule,
    // The operator's gate rules decide which gated actions an opencode chat turn may run.
    GatesModule,
    // Inline chat approvals: `kind:"chat"` approvals for held tool calls (no runner registered).
    ApprovalsModule,
    // `propose_downloads` / `search_downloads` / `list_downloads`.
    DownloadsModule,
  ],
  controllers: [ChatController, ChatMcpController, ChatGateController],
  providers: [
    { provide: CHAT_DIR, useFactory: resolveChatDir },
    ChatTranscriptStore,
    ChatTurnStore,
    ChatRunWatchStore,
    ChatRunWatchService,
    ChatEventsService,
    ChatSessionService,
    ChatGateService,
    ChatHandoffService,
    ChatCommandsService,
    ChatToolsService,
    KbReaderService, // stateless; KbModule does not export it
    ChatToolResultRegistry,
    // Single source of truth for the per-boot MCP bearer token — injected into both
    // the guard (verifies) and ChatSessionService (propagates to the spawned CLI).
    ChatMcpAuthService,
    ChatMcpAuthGuard,
    SelfApiExecutor,
    SelfApiProposalService,
    SelfApiProposalStore,
    {
      provide: SELF_API_PROPOSALS_DIR,
      useFactory: () => process.env.SELF_API_PROPOSALS_DIR ?? dataDir("self-api-proposals"),
    },
    {
      provide: SELF_API_ENTITY_DIRS,
      useFactory: (): SelfApiEntityDirs => ({
        agents: resolveAgentsDir(),
        workflows: resolveWorkflowsDir(),
        skills: resolveSkillsDir(),
        goals: resolveGoalsDir(),
      }),
    },
    {
      provide: SELF_API_CLIENT,
      inject: [InstanceTokenService],
      useFactory: (instance: InstanceTokenService) =>
        createLoopbackSelfApiClient(undefined, () => instance.token() ?? ""),
    },
  ],
  // ChatEventsService: the operator channel (Slack DM) follows its turns' events.
  exports: [ChatSessionService, ChatTranscriptStore, ChatEventsService, ChatRunWatchService],
})
export class ChatModule {}
