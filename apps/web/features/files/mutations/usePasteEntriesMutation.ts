import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getFolderQueryKeyPrefix } from "../queries";

/**
 * POST /api/folders/paste — copies or moves entries into a folder (a taken name gets a free
 * "copy" name). Refreshes every cached folder listing — the destination and, for a move, the
 * folders the entries left. Call: `.mutate({ body: { mode, sources, destination } }, …)`.
 */
export function usePasteEntriesMutation() {
  const queryClient = useQueryClient();
  return apiClient.files.pasteEntries.useMutation({
    onSuccess: () => queryClient.invalidateQueries({ queryKey: getFolderQueryKeyPrefix() }),
  });
}
