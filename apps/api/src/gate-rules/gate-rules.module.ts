import { Module } from "@nestjs/common";
import { GateRulesController } from "./gate-rules.controller";
import { GateRulesStorageService } from "./gate-rules.storage.service";

/**
 * The computed gate rules (system rules + `pushBranches` rules), read-only. Pure computation
 * over the autonomy actions: no data directory, no stored rules.
 */
@Module({
  controllers: [GateRulesController],
  providers: [GateRulesStorageService],
  exports: [GateRulesStorageService],
})
export class GateRulesModule {}
