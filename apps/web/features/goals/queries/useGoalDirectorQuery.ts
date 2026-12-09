import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

export function getGoalDirectorQueryKey(id: string, instance: string) {
  return ["goals", "director", id, instance] as const;
}

/**
 * A director instance's criteria, ledger, journal and session
 * (`GET /api/goals/:id/instances/:instance/director`). Under the `["goals"]` prefix, so the
 * goals SSE invalidation refreshes it with the rest.
 */
export function useGoalDirectorQuery(id: string, instance: string) {
  return apiClient.goals.getGoalDirector.useQuery({
    queryKey: getGoalDirectorQueryKey(id, instance),
    queryData: { params: { id, instance } },
    retry: false,
    select: selectApiResponseBody,
  });
}
