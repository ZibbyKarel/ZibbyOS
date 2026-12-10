import { Global, Module } from "@nestjs/common";
import { dataDir } from "../shared/data-dir";
import { BrokerService } from "./broker.service";
import { RECEIPTS_DIR, ReceiptLogService } from "./receipt-log.service";
import { ReceiptsController } from "./receipts.controller";

/** Default receipts dir: `<data>/receipts`. */
export function resolveReceiptsDir(): string {
  return process.env.RECEIPTS_DIR ?? dataDir("receipts");
}

/**
 * The broker and its receipt log. `@Global` like the activity log and Autopilot (whose
 * pause it reads): every module with an outside effect injects {@link BrokerService}, and
 * it imports nothing back.
 */
@Global()
@Module({
  controllers: [ReceiptsController],
  providers: [
    { provide: RECEIPTS_DIR, useFactory: resolveReceiptsDir },
    ReceiptLogService,
    BrokerService,
  ],
  exports: [ReceiptLogService, BrokerService],
})
export class BrokerModule {}
