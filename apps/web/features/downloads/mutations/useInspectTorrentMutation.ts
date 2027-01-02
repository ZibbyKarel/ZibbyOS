import { apiClient } from "../../../state/api";

/** List what a `.torrent` file holds; stores nothing, so nothing is refetched. */
export function useInspectTorrentMutation() {
  // The dialog shows the problem next to its button.
  return apiClient.downloads.inspectTorrent.useMutation({ meta: { inlineError: true } });
}
