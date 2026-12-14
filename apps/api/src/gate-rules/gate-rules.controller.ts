import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { gateRulesContract } from "@zibby/contracts";
import { GateRulesStorageService } from "./gate-rules.storage.service";

/**
 * Implements `gateRulesContract`: the read-only overview of the computed gate rules (system
 * rules at the root plus the `pushBranches` rules). They are set in the autonomy levels.
 */
@Controller()
export class GateRulesController {
  constructor(private readonly store: GateRulesStorageService) {}

  @TsRestHandler(gateRulesContract)
  handler() {
    return tsRestHandler(gateRulesContract, {
      listGateRules: async () => ({ status: 200, body: { rules: await this.store.list() } }),
    });
  }
}
