import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Cancel one download and drop its partial file. */
export function useCancelDownloadMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloads.cancelItem.useMutation({
    // The caller shows the problem next to its button.
    meta: { inlineError: true },
    // Also on an error: a 409 means the card shows a state that is no longer true.
    onSettled: () => invalidateDownloads(queryClient),
  });
}
