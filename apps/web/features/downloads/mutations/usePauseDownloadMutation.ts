import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Pause one download. */
export function usePauseDownloadMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloads.pauseItem.useMutation({
    // Also on an error: a 409 means the card shows a state that is no longer true.
    onSettled: () => invalidateDownloads(queryClient),
  });
}
