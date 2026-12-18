import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Stop or start the whole download queue. */
export function useSetDownloadControlMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloads.setDownloadControl.useMutation({
    meta: { inlineError: true },
    onSettled: () => invalidateDownloads(queryClient),
  });
}
