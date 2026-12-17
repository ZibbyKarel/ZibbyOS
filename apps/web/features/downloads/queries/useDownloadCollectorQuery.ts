import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";
import { useRunEventsConnected } from "../../runs/runEvents";
import { getDownloadCollectorQueryKey } from "./keys";

export { getDownloadCollectorQueryKey };

/** Fallback cadence while the SSE channel is down (the `downloads` scope signals a change). */
const COLLECTOR_POLL_MS = 5_000;

/** The collected links (`GET /api/downloads/collector`, which needs the operator token). */
export function useDownloadCollectorQuery({ enabled = true }: { enabled?: boolean } = {}) {
  const connected = useRunEventsConnected();
  return apiClient.downloadCollector.listCollector.useQuery({
    queryKey: getDownloadCollectorQueryKey(),
    enabled,
    // A missing operator token is the common failure; asking again does not help.
    retry: false,
    refetchInterval: connected ? false : COLLECTOR_POLL_MS,
    select: selectApiResponseBody,
  });
}
