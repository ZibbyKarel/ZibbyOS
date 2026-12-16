import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Propose a batch of links; nothing starts until it is approved. */
export function useCreateDownloadBatchMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloads.createBatch.useMutation({
    // The caller shows the problem next to its button.
    meta: { inlineError: true },
    // Also on an error: a 409 means the card shows a state that is no longer true.
    onSettled: () => invalidateDownloads(queryClient),
  });
}
