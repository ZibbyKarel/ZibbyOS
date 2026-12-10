import { setTimeout as sleep } from "node:timers/promises";
import type { AgentRunnerService } from "../agents/agent-runner.service";

/** How often a goal's synthetic run (planner, verifier) is polled. */
export const SYNTHETIC_POLL_MS = 1000;

/** Stop a run, ignoring one that already ended or was swept. */
export function stopRun(runner: AgentRunnerService, runId: string): void {
  try {
    runner.stop(runId);
  } catch {
    // Already ended or swept.
  }
}

/**
 * Poll until the run leaves `running`; a gated (`awaiting-approval`) or limit-paused run is
 * stopped and its status returned. An abort stops the run and rethrows. A limit pause gets its
 * reset time a moment after the status flips, so that one flip is waited out.
 */
export async function waitForRun(
  runner: AgentRunnerService,
  runId: string,
  signal: AbortSignal,
): Promise<string> {
  try {
    for (;;) {
      const { status, resumeAt } = runner.get(runId);
      if (status !== "running" && !(status === "paused-limit" && resumeAt == null)) {
        if (status === "awaiting-approval" || status === "paused-limit") stopRun(runner, runId);
        return status;
      }
      await sleep(SYNTHETIC_POLL_MS, undefined, { signal });
    }
  } catch (error) {
    stopRun(runner, runId);
    throw error;
  }
}
