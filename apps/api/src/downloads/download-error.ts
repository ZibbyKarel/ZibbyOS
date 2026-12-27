import type { DownloadReason } from "@zibby/contracts";

/**
 * A failed attempt. `retryable` = trying again by itself can help; `keepPart` = the partial data
 * stays even when the item fails for good, for the operator's own retry.
 */
export class DownloadError extends Error {
  constructor(
    readonly reason: DownloadReason,
    message: string,
    readonly retryable: boolean,
    readonly keepPart = false,
    /** Fewer automatic retries than the queue's own, for a failure that hammering makes worse. */
    readonly maxRetries?: number,
  ) {
    super(message);
  }
}
