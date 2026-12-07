import { Module } from "@nestjs/common";
import { GateRulesModule } from "../gate-rules/gate-rules.module";
import { GateEvaluatorService } from "./gate-evaluator.service";
import { PolicyStorageService } from "./policy.storage.service";

/**
 * The gate policy engine. Deliberately has NO dependency on the agents module: the
 * evaluator is pure (floor + caller-supplied rules), so both the runner and the
 * gates controller can depend on it without a cycle (they live in the agents
 * module, which imports this). NS2 F3a adds the one data dependency the evaluator
 * does take: the global gate-rule catalog ({@link GateRulesModule}), read-only, as
 * the source of the per-department rule bucket — one-directional (gate-rules
 * depends on nothing in gates), so still no cycle.
 */
@Module({
  imports: [GateRulesModule],
  providers: [PolicyStorageService, GateEvaluatorService],
  exports: [PolicyStorageService, GateEvaluatorService],
})
export class GatesModule {}
