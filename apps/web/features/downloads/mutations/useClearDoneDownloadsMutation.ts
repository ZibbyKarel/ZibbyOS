import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Remove every successfully finished download from the history; files stay. */
export function useClearDoneDownloadsMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloads.clearDoneItems.useMutation({
    // The screen shows the problem itself.
    meta: { inlineError: true },
    onSettled: () => invalidateDownloads(queryClient),
  });
}
