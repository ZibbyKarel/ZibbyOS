import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { RecipesSyncController } from "./recipes-sync.controller";
import { RecipesSyncService } from "./recipes-sync.service";

/** `/api/system/recipes-*`. `ApprovalsModule` provides the operator-token guard's service. */
@Module({
  imports: [ApprovalsModule],
  controllers: [RecipesSyncController],
  providers: [RecipesSyncService],
})
export class RecipesSyncModule {}
