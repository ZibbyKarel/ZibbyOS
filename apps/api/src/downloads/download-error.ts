import type { DownloadReason } from "@zibby/contracts";

/** A failed attempt. `retryable` = trying again by itself can help. */
export class DownloadError extends Error {
  constructor(
    readonly reason: DownloadReason,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}
