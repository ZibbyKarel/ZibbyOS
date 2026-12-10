import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { receiptsContract } from "@zibby/contracts";
import { ReceiptLogService } from "./receipt-log.service";

/** Implements `receiptsContract`: read-only views of the receipt chain. */
@Controller()
export class ReceiptsController {
  constructor(private readonly receipts: ReceiptLogService) {}

  @TsRestHandler(receiptsContract)
  handler() {
    return tsRestHandler(receiptsContract, {
      listReceipts: async ({ query }) => ({
        status: 200 as const,
        body: { receipts: await this.receipts.list(query.limit) },
      }),
      verifyReceipts: async () => ({ status: 200 as const, body: await this.receipts.verify() }),
    });
  }
}
