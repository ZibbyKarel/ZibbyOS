import { useRunEventsConnected } from "../../runs/runEvents";
import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";
import { getWorkflowRunQueryKey } from "./keys";

/** Fallback poll interval used only when the SSE status channel is down. */
const WORKFLOW_RUN_POLL_MS = 1000;

/**
 * Several runs at once (client-side fan-out of `GET /api/tasks/runs/:runId`) on the SAME cache
 * keys as {@link useWorkflowRunQuery}, so a run the thread's card already loads is not fetched
 * twice. Returns one `{ data, isPending, isError }` per id, in order.
 */
export function useWorkflowRunsByIdQuery(runIds: readonly string[]) {
  const streamConnected = useRunEventsConnected();
  return apiClient.taskRuns.getTaskRun.useQueries({
    queries: runIds.map((runId) => ({
      queryKey: getWorkflowRunQueryKey(runId),
      queryData: { params: { runId } },
      refetchInterval: streamConnected ? (false as const) : WORKFLOW_RUN_POLL_MS,
      select: selectApiResponseBody,
    })),
    combine: (results) =>
      results.map((r) => ({ data: r.data, isPending: r.isPending, isError: r.isError })),
  });
}
