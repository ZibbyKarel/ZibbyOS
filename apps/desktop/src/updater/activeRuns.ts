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
 * How many runs a restart would interrupt right now. Only a refused connection (no API
 * listening) counts as zero: nothing it isn't serving can be protected by waiting for it.
 * Everything else rejects as "unknown", never "no busy runs": a timeout (a slow API is
 * often a busy one), any other network error, and a refusal (a 401 without the instance
 * token, a 500).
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
  } catch (err) {
    if (isConnectionRefused(err)) return 0;
    throw err;
  }
  if (!res.ok) throw new Error(`run check refused: HTTP ${res.status}`);
  return countBusyRuns(await res.json());
}

/** Node's fetch wraps the socket error in `cause`; for a name with several addresses
 * (localhost: ::1 and 127.0.0.1) the cause is an AggregateError of per-address errors. */
function isConnectionRefused(err: unknown): boolean {
  const cause = (err as { cause?: { code?: unknown; errors?: Array<{ code?: unknown }> } })?.cause;
  return (
    cause?.code === "ECONNREFUSED" ||
    (cause?.errors?.length ? cause.errors.every((e) => e.code === "ECONNREFUSED") : false)
  );
}
