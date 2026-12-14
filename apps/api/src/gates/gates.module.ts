import { Module } from "@nestjs/common";
import { GateRulesModule } from "../gate-rules/gate-rules.module";
import { GateEvaluatorService } from "./gate-evaluator.service";
import { PolicyStorageService } from "./policy.storage.service";

/**
 * The gate policy engine. Deliberately has NO dependency on the agents module: the evaluator
 * is pure (the floor computed from the autonomy actions), so the runners and the gates
 * controller can all depend on it without a cycle.
 */
@Module({
  imports: [GateRulesModule],
  providers: [PolicyStorageService, GateEvaluatorService],
  exports: [PolicyStorageService, GateEvaluatorService],
})
export class GatesModule {}
