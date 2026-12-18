const LIMIT_PATTERN = /usage limit|rate limit|rate_limit|limit reached|429/i;

/**
 * todo-10 — is a failed turn's error text a usage / rate limit? The CLI's
 * "Claude AI usage limit reached|<unix seconds>" form also says when it resets.
 */
export function classifyChatError(message: string): { kind: "limit"; resetsAt?: string } | null {
  if (!LIMIT_PATTERN.test(message)) return null;
  const seconds = /\|(\d+)\s*$/.exec(message)?.[1];
  return seconds
    ? { kind: "limit", resetsAt: new Date(Number(seconds) * 1000).toISOString() }
    : { kind: "limit" };
}
