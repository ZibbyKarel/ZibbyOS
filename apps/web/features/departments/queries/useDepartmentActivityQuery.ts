import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Window (days) the department activity panel looks back over. */
const ACTIVITY_WINDOW_DAYS = 14;

/** Cache key for a department's recent activity. */
export function getDepartmentActivityQueryKey(id: string) {
  return ["departments", id, "activity"] as const;
}

/**
 * The department's recent activity (`GET /api/activity?department=…`), newest-first over a
 * 14-day window. Only dispatch entries carry a department, so this is what was routed here.
 */
export function useDepartmentActivityQuery(id: string) {
  return apiClient.activity.listActivity.useQuery({
    queryKey: getDepartmentActivityQueryKey(id),
    queryData: { query: { department: id, days: ACTIVITY_WINDOW_DAYS, limit: 20 } },
    select: selectApiResponseBody,
  });
}
