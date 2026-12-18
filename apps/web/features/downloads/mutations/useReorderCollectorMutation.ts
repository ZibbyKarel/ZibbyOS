import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Set the order of the collected links (`POST /api/downloads/collector/reorder`). */
export function useReorderCollectorMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadCollector.reorderCollector.useMutation({
    // The collector shows the problem next to its toolbar.
    meta: { inlineError: true },
    onSettled: () => invalidateDownloads(queryClient),
  });
}
