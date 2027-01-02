/**
 * The curated secret-pattern rule set (kept deliberately small, per the plan).
 * Each rule is a `(name, pattern)` pair; the rule NAME (never the match) rides
 * into the finding. Shared with the recipes push guard.
 */
export const SECRET_RULES: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: "aws-access-key", pattern: /AKIA[0-9A-Z]{16}/ },
  { name: "github-pat", pattern: /ghp_[0-9A-Za-z]{36}/ },
  { name: "private-key", pattern: /-----BEGIN (RSA|EC|OPENSSH) PRIVATE KEY-----/ },
  { name: "slack-token", pattern: /xox[baprs]-[0-9A-Za-z-]+/ },
  {
    name: "generic-secret-assignment",
    pattern: /(password|secret|token)\s*[:=]\s*['"][^'"\s]{12,}['"]/i,
  },
];
