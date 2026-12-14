import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Cache key for the autonomy state. Exported so mutations can invalidate it. */
export function getAutonomyQueryKey() {
  return ["autonomy"] as const;
}

/** Autonomy levels, paused flag + pending-approval count from `GET /api/autopilot`. */
export function useAutonomyQuery() {
  return apiClient.autonomy.getAutonomy.useQuery({
    queryKey: getAutonomyQueryKey(),
    select: selectApiResponseBody,
  });
}
