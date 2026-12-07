import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Cache key for the instance-session probe. */
export function getInstanceSessionQueryKey() {
  return ["instance-session"] as const;
}

/**
 * `GET /api/instance-auth/session`: 200 when this browser carries the instance token (cookie),
 * else the instance 401 that shows the Unlock screen. Checked once per load; the Unlock
 * mutation invalidates every query, this one included.
 */
export function useInstanceSessionQuery() {
  return apiClient.instanceAuth.getInstanceSession.useQuery({
    queryKey: getInstanceSessionQueryKey(),
    retry: false,
    staleTime: Infinity,
    select: selectApiResponseBody,
  });
}
