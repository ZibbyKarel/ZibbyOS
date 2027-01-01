/**
 * Workflow stages run the real engine unless a test or dev harness asks for the token-free
 * demo stand-in. The agent runner has no demo mode; harnesses pin `CLAUDE_BIN` for it.
 */
export function isDemoRunner(env: Record<string, string | undefined> = process.env): boolean {
  return env.TEST_AGENT_RUNNER_MODE === "demo";
}
