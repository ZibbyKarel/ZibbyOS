import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { RecipesSyncController } from "./recipes-sync.controller";

/** `POST /api/system/recipes-sync`. `ApprovalsModule` provides the operator-token guard's service. */
@Module({ imports: [ApprovalsModule], controllers: [RecipesSyncController] })
export class RecipesSyncModule {}
