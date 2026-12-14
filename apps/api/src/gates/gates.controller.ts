import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { gatesContract } from "@zibby/contracts";
import { GateEvaluatorService } from "./gate-evaluator.service";

/** Implements `gatesContract`: the floor and a dry-run evaluation (at the root place). */
@Controller()
export class GatesController {
  constructor(private readonly evaluator: GateEvaluatorService) {}

  @TsRestHandler(gatesContract)
  handler() {
    return tsRestHandler(gatesContract, {
      getSystemPolicy: async () => ({ status: 200, body: { rules: await this.evaluator.floor() } }),

      evaluate: async ({ body: { action } }) => ({
        status: 200,
        body: await this.evaluator.evaluateAt(action),
      }),
    });
  }
}
