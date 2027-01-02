import { Module } from "@nestjs/common";
import { BlackboardToolsService } from "./blackboard-tools.service";
import { BlackboardStore } from "./blackboard.store";

/**
 * The agent blackboard. A leaf module (no imports), so memory, the runners and the events
 * channel can all share the one store without a DI cycle.
 */
@Module({
  providers: [BlackboardStore, BlackboardToolsService],
  exports: [BlackboardStore, BlackboardToolsService],
})
export class BlackboardModule {}
