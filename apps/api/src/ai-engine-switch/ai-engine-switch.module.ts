import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module";
import { ApprovalsModule } from "../approvals/approvals.module";
import { ChatModule } from "../chat/chat.module";
import { WorkflowsModule } from "../workflows/workflows.module";
import { AiEngineSwitchController } from "./ai-engine-switch.controller";
import { AiEngineSwitchService } from "./ai-engine-switch.service";

/** Runtime AI-engine switch. `SystemConfigStore` comes from the global `SystemModule`. */
@Module({
  imports: [AgentsModule, WorkflowsModule, ChatModule, ApprovalsModule],
  controllers: [AiEngineSwitchController],
  providers: [AiEngineSwitchService],
  exports: [AiEngineSwitchService],
})
export class AiEngineSwitchModule {}
