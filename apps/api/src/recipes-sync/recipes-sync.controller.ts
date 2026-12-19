import { Controller, Logger, UseGuards } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { recipesSyncContract } from "@zibby/contracts";
import { OperatorTokenGuard } from "../approvals/operator-token.guard";
import { resolveRecipesRoot } from "../shared/data-dir";
import { syncRecipes } from "./recipes-sync";

/** Implements `recipesSyncContract` — operator-triggered fast-forward of the recipes checkout. */
@Controller()
@UseGuards(OperatorTokenGuard)
export class RecipesSyncController {
  @TsRestHandler(recipesSyncContract)
  handler() {
    return tsRestHandler(recipesSyncContract, {
      sync: async () => ({
        status: 200,
        body: await syncRecipes(resolveRecipesRoot(), new Logger("RecipesSync")),
      }),
    });
  }
}
