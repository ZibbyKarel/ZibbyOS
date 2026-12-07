import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Cache key for the instance token read. */
export function getInstanceTokenQueryKey() {
  return ["instance-token"] as const;
}

/**
 * `GET /api/instance-auth/token`, fetched only on demand (`refetch()` from the Copy button) and
 * dropped from the cache at once, so the secret never lingers in memory.
 */
export function useInstanceTokenQuery() {
  return apiClient.instanceAuth.getInstanceToken.useQuery({
    queryKey: getInstanceTokenQueryKey(),
    enabled: false,
    gcTime: 0,
    select: selectApiResponseBody,
  });
}
