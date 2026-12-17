import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Propose the selected collected links as a batch, like pasted links; they leave the collector. */
export function useCollectorToBatchMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadCollector.collectorToBatch.useMutation({
    // The collector shows the problem next to its button.
    meta: { inlineError: true },
    onSettled: () => invalidateDownloads(queryClient),
  });
}
