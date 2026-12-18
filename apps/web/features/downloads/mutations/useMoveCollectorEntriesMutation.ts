import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Move collected links into a package or out of any (`POST /api/downloads/collector/move`). */
export function useMoveCollectorEntriesMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadCollector.moveCollectorEntries.useMutation({
    // The collector shows the problem next to its toolbar.
    meta: { inlineError: true },
    onSettled: () => invalidateDownloads(queryClient),
  });
}
