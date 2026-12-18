import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Set or clear the destination of single collected links (`POST /api/downloads/collector/destination`). */
export function useSetCollectorDestinationMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadCollector.setCollectorDestination.useMutation({
    // The collector shows the problem next to its toolbar.
    meta: { inlineError: true },
    onSettled: () => invalidateDownloads(queryClient),
  });
}
