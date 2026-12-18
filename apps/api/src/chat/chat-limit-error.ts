import { detectLimit } from "../runner/detect-limit";

/**
 * Generic limit wording, on top of the runner's {@link detectLimit} patterns. Safe here (unlike
 * in run output) because only a failed turn's error text is scanned, never tool output.
 * Word-bounded so a request id like `req_…429…` or `ratelimiter` does not count.
 */
const GENERIC_LIMIT = /\busage limit\b|\brate[ _]limit(?:_error)?\b|\b429\b/i;

/**
 * todo-10 — is a failed turn's error text a usage / rate limit? The CLI's messages may also
 * say when it resets ("…usage limit reached|<unix seconds>", "…limit · Resets at <ISO>").
 */
export function classifyChatError(message: string): { kind: "limit"; resetsAt?: string } | null {
  const detected = detectLimit(message);
  if (!detected.hit && !GENERIC_LIMIT.test(message)) return null;
  const reset = detected.resetsAt === null ? null : new Date(detected.resetsAt);
  return reset && Number.isFinite(reset.getTime())
    ? { kind: "limit", resetsAt: reset.toISOString() }
    : { kind: "limit" };
}
