import type { DownloadAccountErrorReason } from "@zibby/contracts";

/** The provider answered, and the answer is no. Messages never contain credentials. */
export class AccountError extends Error {
  constructor(
    readonly reason: Exclude<DownloadAccountErrorReason, "network">,
    message: string,
  ) {
    super(message);
  }
}
