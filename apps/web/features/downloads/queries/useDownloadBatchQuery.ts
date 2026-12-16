import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";
import { useRunEventsConnected } from "../../runs/runEvents";
import { getDownloadBatchQueryKey } from "./keys";

export { getDownloadBatchQueryKey };

const DOWNLOADS_POLL_MS = 3_000;

/** One batch (`GET /api/downloads/batches/:id`); `null` id = idle. */
export function useDownloadBatchQuery(id: string | null) {
  const connected = useRunEventsConnected();
  return apiClient.downloads.getBatch.useQuery({
    queryKey: getDownloadBatchQueryKey(id ?? ""),
    queryData: { params: { id: id ?? "" } },
    enabled: Boolean(id),
    refetchInterval: connected ? false : DOWNLOADS_POLL_MS,
    select: selectApiResponseBody,
  });
}
