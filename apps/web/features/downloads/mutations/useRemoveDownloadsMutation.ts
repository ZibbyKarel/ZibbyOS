import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Remove chosen downloads from the history, optionally with their files. */
export function useRemoveDownloadsMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloads.removeItems.useMutation({
    // The screen shows the problem itself.
    meta: { inlineError: true },
    onSettled: () => invalidateDownloads(queryClient),
  });
}
