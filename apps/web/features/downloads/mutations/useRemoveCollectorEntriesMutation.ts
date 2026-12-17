import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Remove collected links (`POST /api/downloads/collector/remove`). */
export function useRemoveCollectorEntriesMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadCollector.removeCollectorEntries.useMutation({
    onSettled: () => invalidateDownloads(queryClient),
  });
}
