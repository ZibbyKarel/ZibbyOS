import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getFolderQueryKeyPrefix } from "../queries";

/**
 * POST /api/folders/rename — renames a file / folder inside its folder (409 when the name is
 * taken). Refreshes every cached folder listing. Call: `.mutate({ body: { path, name } }, …)`.
 */
export function useRenameEntryMutation() {
  const queryClient = useQueryClient();
  return apiClient.files.renameEntry.useMutation({
    onSuccess: () => queryClient.invalidateQueries({ queryKey: getFolderQueryKeyPrefix() }),
  });
}
