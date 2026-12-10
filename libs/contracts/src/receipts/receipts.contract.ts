import { initContract } from "@ts-rest/core";
import {
  ReceiptListQuerySchema,
  ReceiptListSchema,
  ReceiptVerificationSchema,
} from "./receipt.schema";

const c = initContract();

/**
 * Receipts: the hash-chained record of every action with an outside effect that went
 * through the broker. Read-only over HTTP; only the broker writes.
 */
export const receiptsContract = c.router(
  {
    listReceipts: {
      method: "GET",
      path: "/receipts",
      query: ReceiptListQuerySchema,
      responses: { 200: ReceiptListSchema },
      summary: "List receipts, newest first",
    },
    verifyReceipts: {
      method: "GET",
      path: "/receipts/verify",
      responses: { 200: ReceiptVerificationSchema },
      summary: "Walk the receipt hash chain and report the first break",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type ReceiptsContract = typeof receiptsContract;
