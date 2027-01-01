import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Add the chosen files of a `.torrent` file to the download queue. */
export function useUploadTorrentMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloads.uploadTorrent.useMutation({
    // The dialog shows the problem next to its button.
    meta: { inlineError: true },
    onSettled: () => invalidateDownloads(queryClient),
  });
}
