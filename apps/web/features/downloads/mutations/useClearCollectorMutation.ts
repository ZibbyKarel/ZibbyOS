import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Remove every collected link (`POST /api/downloads/collector/clear`). */
export function useClearCollectorMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadCollector.clearCollector.useMutation({
    onSettled: () => invalidateDownloads(queryClient),
  });
}
