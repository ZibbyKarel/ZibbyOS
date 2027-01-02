import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { BlackboardController } from "./blackboard.controller";
import { BlackboardModule } from "./blackboard.module";

/** The operator's REST side, apart from the leaf module: it needs the operator token guard. */
@Module({
  imports: [BlackboardModule, ApprovalsModule],
  controllers: [BlackboardController],
})
export class BlackboardApiModule {}
