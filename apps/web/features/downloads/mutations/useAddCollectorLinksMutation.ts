import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getDownloadCollectorQueryKey } from "../queries/keys";

/** Put pasted links into the collector (the operator's own paste; not tied to the clipboard watch). */
export function useAddCollectorLinksMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadCollector.addCollectorLinks.useMutation({
    // The dialog shows the problem next to its button.
    meta: { inlineError: true },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: getDownloadCollectorQueryKey() }),
  });
}
