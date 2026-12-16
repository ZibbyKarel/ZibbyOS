import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Cancel everything unfinished in a batch (a proposal's approval is rejected with it). */
export function useCancelDownloadBatchMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloads.cancelBatch.useMutation({
    // Also on an error: a 409 means the card shows a state that is no longer true.
    onSettled: () => invalidateDownloads(queryClient),
  });
}
