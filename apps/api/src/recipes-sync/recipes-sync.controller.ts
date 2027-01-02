import { Controller, UseGuards } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { recipesSyncContract } from "@zibby/contracts";
import { OperatorTokenGuard } from "../approvals/operator-token.guard";
import { RecipesSyncService } from "./recipes-sync.service";

/** Implements `recipesSyncContract` — the POST needs the operator token, the status is a read. */
@Controller()
@UseGuards(OperatorTokenGuard)
export class RecipesSyncController {
  constructor(private readonly recipes: RecipesSyncService) {}

  @TsRestHandler(recipesSyncContract)
  handler() {
    return tsRestHandler(recipesSyncContract, {
      sync: async () => ({ status: 200, body: await this.recipes.sync() }),
      status: async () => ({ status: 200, body: await this.recipes.status() }),
    });
  }
}
