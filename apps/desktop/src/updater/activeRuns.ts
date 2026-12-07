import { INSTANCE_HEADER } from "../instanceToken";

/** Statuses whose work dies with the API process. Everything else is on disk and resumes. */
const BUSY_STATUSES = new Set(["running", "pending"]);

export function countBusyRuns(runs: unknown): number {
  if (!Array.isArray(runs)) return 0;
  return runs.filter((run) => {
    const status = (run as { status?: unknown } | null)?.status;
    return typeof status === "string" && BUSY_STATUSES.has(status);
  }).length;
}

/**
 * How many runs a restart would interrupt right now. An unreachable API counts as
 * zero: nothing it isn't serving can be protected by waiting for it. An API that
 * answers but refuses (a 401 without the instance token, a 500) rejects instead:
 * that is "unknown", never "no busy runs".
 */
export async function fetchBusyRunCount(
  apiBaseUrl: string,
  instanceToken?: string,
): Promise<number> {
  let res: Response;
  try {
    res = await fetch(`${apiBaseUrl}/api/tasks/runs`, {
      headers: instanceToken ? { [INSTANCE_HEADER]: instanceToken } : {},
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return 0;
  }
  if (!res.ok) throw new Error(`run check refused: HTTP ${res.status}`);
  return countBusyRuns(await res.json());
}
