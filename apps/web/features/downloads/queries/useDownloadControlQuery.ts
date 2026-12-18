import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";
import { getDownloadControlQueryKey } from "./keys";

/** Whether the whole queue is stopped (`GET /api/downloads/control`). */
export function useDownloadControlQuery() {
  return apiClient.downloads.getDownloadControl.useQuery({
    queryKey: getDownloadControlQueryKey(),
    select: selectApiResponseBody,
  });
}
