import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";
import { useRunEventsConnected } from "../../runs/runEvents";
import { getDownloadBatchesQueryKey } from "./keys";

export { getDownloadBatchesQueryKey };

/** Fallback cadence while the SSE channel is down (the `downloads` scope covers the live path). */
const DOWNLOADS_POLL_MS = 3_000;

/** All batches, newest first (`GET /api/downloads/batches`). */
export function useDownloadBatchesQuery({ enabled = true }: { enabled?: boolean } = {}) {
  const connected = useRunEventsConnected();
  return apiClient.downloads.listBatches.useQuery({
    queryKey: getDownloadBatchesQueryKey(),
    enabled,
    refetchInterval: connected ? false : DOWNLOADS_POLL_MS,
    select: selectApiResponseBody,
  });
}
