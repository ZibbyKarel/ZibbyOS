import type { PageResponse } from "../download-http";
import type { ProviderFailure } from "./provider";

/**
 * A page that keeps ZIBBY out rather than being broken: a 403 is final, a 503 challenge page gets
 * three more tries (hammering it only makes the block last longer). `null` = neither.
 */
export function wallFailure(site: string, reply: PageResponse): ProviderFailure | null {
  if (reply.status === 403)
    return {
      kind: "failed",
      reason: "not-public",
      message: `${site} blocked the request or the file needs a login`,
      retryable: false,
    };
  if (reply.status === 503 && /captcha|challenge-platform|cf-chl|just a moment/i.test(reply.text))
    return {
      kind: "failed",
      reason: "provider-error",
      message: `${site} shows a bot check instead of the page`,
      retryable: true,
      maxRetries: 3,
    };
  return null;
}
